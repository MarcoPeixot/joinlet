import { loadWorkspace, newWorkspace, withKnowledgeHarness } from '@strukt/workspace';
import { diffWorkspaces, renderDiffMarkdown } from '@strukt/git';
import { refreshGeneratedContext } from '@strukt/workspace/context-storage';
import { assertBetaManifest, MANIFEST_PATH } from '@strukt/workspace';
import { randomBytes } from 'node:crypto';
import type { StorageAdapter } from '@strukt/workspace';
import { AGENT_INSTRUCTION_FILES, agentInstructionText } from '@strukt/workspace/repository-agents';

const API = 'https://api.github.com';
const HEADERS = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export interface GithubWorkspace extends StorageAdapter {
  readonly repo: string;
  readonly branch: string;
  readonly revision: number;
  readonly commit: string;
  setupAgents(url: string): { changed: string[]; conflicts: string[] };
  syncAgentInstructions(): { changed: string[]; conflicts: string[] };
  flush(): Promise<string | null>;
}

export class GithubHttpError extends Error {
  /** `detail` is GitHub's own message: only used to tell causes apart, never shown. */
  constructor(readonly status: number, path: string, readonly detail = '', readonly rateLimited = false) { super(`GitHub respondeu ${status} em ${path}.`); }
}

/** Why the repository cannot be written. The web app has a sentence for each one. */
export type GithubProblem = 'authorization' | 'permission' | 'archived' | 'disabled' | 'not_found' | 'branch_missing' | 'protected' | 'unavailable' | 'conflict' | 'other';
export const problemError = (problem: GithubProblem, message: string) => Object.assign(Error(message), { problem });
const PROTECTED = /protected branch|rule violation|ruleset|required status check|through a pull request/i;

export function githubProblem(error: unknown): GithubProblem {
  const known = error as { problem?: GithubProblem; code?: string; name?: string } | null;
  if (known?.problem) return known.problem;
  if (error instanceof GithubHttpError) {
    if (error.status === 401) return 'authorization';
    if (error.status === 429 || error.status >= 500 || error.rateLimited) return 'unavailable';
    if (PROTECTED.test(error.detail)) return 'protected';
    if (/archived/i.test(error.detail)) return 'archived';
    return error.status === 403 ? 'permission' : error.status === 404 ? 'not_found' : 'other';
  }
  if (known?.code?.startsWith('github_authorization')) return 'authorization';
  return /Timeout|Abort/.test(known?.name ?? '') || /Connection|ECONN|ETIMEDOUT|ENOTFOUND|Timeout/i.test(known?.code ?? '') ? 'unavailable' : 'other';
}
/** A request that never got a whole answer: GitHub or the network is out. */
const unreachable = (error: unknown) => Object.assign(error as Error, { problem: 'unavailable' as const });
const REQUEST_TIMEOUT_MS = 30_000;

/** Gateway errors GitHub asks clients to retry. */
const TRANSIENT = new Set([502, 503, 504]);
/** Waits before the 2nd and 3rd attempt of a read; a single GitHub hiccup must not fail opening a workspace. */
export const GITHUB_RETRY_DELAYS_MS: readonly number[] = [300, 1000];
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Only reads are repeated (on 502/503/504 and network failures): a write is never sent twice,
 * so a commit, ref update or pull request cannot be applied twice.
 */
export function githubApi(token: string, fetcher: typeof fetch = fetch, retryDelays: readonly number[] = GITHUB_RETRY_DELAYS_MS, sleep: (ms: number) => Promise<void> = pause) {
  return async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const read = !init.method || ['GET', 'HEAD'].includes(init.method.toUpperCase());
    for (let attempt = 0; ; attempt++) {
      const retry = read && attempt < retryDelays.length;
      let response: Response;
      try {
        response = await fetcher(`${API}${path}`, {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          ...init,
          headers: { ...HEADERS, authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
        });
      } catch (error) {
        if (!retry || !(error instanceof TypeError)) throw unreachable(error); // fetch reports network failures as TypeError
        await sleep(retryDelays[attempt]!);
        continue;
      }
      if (retry && TRANSIENT.has(response.status)) {
        await response.body?.cancel().catch(() => {});
        await sleep(retryDelays[attempt]!);
        continue;
      }
      if (!response.ok) {
        const detail = await response.json().then((body: { message?: unknown }) => String(body?.message ?? ''), () => '');
        throw new GithubHttpError(response.status, new URL(path, API).pathname, detail, response.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(detail));
      }
      if (response.status === 204) return null as T;
      return response.json().catch((error) => { throw unreachable(error); }) as Promise<T>;
    }
  };
}

type Ref = { object: { sha: string } };
type Commit = { tree: { sha: string } };
type Tree = { truncated?: boolean; tree: { path: string; type: string; sha: string; size?: number }[] };
type Blob = { content: string; encoding: string };
const DIFF_START = '<!-- joinlet:diff -->', DIFF_END = '<!-- /joinlet:diff -->';
const OLD_BODY = 'Mudanças em `.arch/` propostas pelo Joinlet.';

type Pull = { number: number; html_url: string; title: string; draft: boolean; body: string | null; base: { ref: string; sha: string }; head: { ref: string; sha: string; repo: { full_name: string } } };
type RepoInfo = { default_branch: string; permissions?: { push?: boolean }; archived?: boolean; disabled?: boolean };

export const agentBranchPrefix = (userId: number) => userId === 0 ? 'strukt/shared' : `strukt/agent-${userId}`;

export async function openAgentPull(api: ReturnType<typeof githubApi>, repo: string, userId: number, branchPrefix?: string): Promise<Pull | null> {
  const pulls = await api<Pull[]>(`/repos/${repo}/pulls?state=open&per_page=100`);
  const prefix = branchPrefix ?? agentBranchPrefix(userId);
  return pulls.find((pull) => (pull.head.ref === prefix || pull.head.ref.startsWith(`${prefix}-`)) && pull.head.repo?.full_name.toLowerCase() === repo.toLowerCase() && pull.body?.includes('<!-- strukt:remote -->')) ?? null;
}

export function validGithubRepo(repo: string) {
  return REPO.test(repo) && !repo.includes('..') && repo.split('/').every(part => part !== '.');
}

export async function listWritableRepositories(api: ReturnType<typeof githubApi>, appSlug?: string): Promise<string[]> {
  type Repository = RepoInfo & { full_name: string };
  async function pages<T>(get: (page: number) => Promise<T[]>): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await get(page);
      items.push(...batch);
      if (batch.length < 100) break;
    }
    return items;
  }
  const query = (page: number) => `per_page=100&page=${page}`;
  const repositories: Repository[] = [];
  if (appSlug) {
    type Installation = { id: number; app_slug: string; suspended_at: string | null; permissions: { contents?: string; pull_requests?: string } };
    const installations = await pages(async page => (await api<{ installations: Installation[] }>(`/user/installations?${query(page)}`)).installations);
    for (const app of installations) {
      if (app.app_slug !== appSlug || app.suspended_at || app.permissions.contents !== 'write' || app.permissions.pull_requests !== 'write') continue;
      repositories.push(...await pages(async page => (await api<{ repositories: Repository[] }>(`/user/installations/${app.id}/repositories?${query(page)}`)).repositories));
    }
  } else {
    repositories.push(...await pages(page => api<Repository[]>(`/user/repos?${query(page)}&sort=updated`)));
  }
  return [...new Set(repositories.filter(repo => repo.permissions?.push && !repo.archived && !repo.disabled && validGithubRepo(repo.full_name)).map(repo => repo.full_name.toLowerCase()))].sort();
}

export async function githubReview(options: { token: string; repo: string; fetch?: typeof fetch }, includeDiff: boolean) {
  const api = githubApi(options.token, options.fetch);
  const pull = await openAgentPull(api, options.repo, 0);
  const details = pull ? { url: pull.html_url, number: pull.number, title: pull.title, draft: pull.draft, branch: pull.head.ref, base: pull.base.ref } : null;
  if (!includeDiff || !pull) return { pull: details, markdown: null };
  const compare = await api<{ merge_base_commit: { sha: string } }>(`/repos/${options.repo}/compare/${pull.base.sha}...${pull.head.sha}?per_page=1`);
  const [before, after] = await Promise.all([compare.merge_base_commit.sha, pull.head.sha].map(async sha => {
    const snapshot = await openGithubWorkspace({ ...options, userId: 0, snapshot: sha });
    return (await loadWorkspace(snapshot))?.data;
  }));
  if (!after) throw new Error('O pull request não contém um workspace válido do Joinlet.');
  const result = diffWorkspaces({ label: pull.base.ref, data: before ?? newWorkspace(after.manifest.name) }, { label: pull.head.ref, data: after });
  return { pull: details, markdown: renderDiffMarkdown(result) };
}

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const CONFIGS = ['.mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', '.codex/config.toml', ...AGENT_INSTRUCTION_FILES] as const;
const AGENT_TEXT = '\n## Joinlet\n\nA arquitetura deste projeto fica em `.arch/`. Consulte `get_architecture` e `list_diagrams` antes de alterá-la. Use as ferramentas MCP do Joinlet para criar diagramas e documentos e mantenha ambos atualizados com o código.\n';
const isLocalStrukt = (value: unknown) => typeof value === 'object' && value !== null && typeof (value as { url?: unknown }).url === 'string' && /^http:\/\/(localhost|127\.0\.0\.1):8787\/mcp(?:\/|$)/.test((value as { url: string }).url);

/** A blob never changes under its id, so it is read once: every publication compares the whole `.arch/` again. */
const blobs = new Map<string, string>();
let blobsSize = 0;
function remember(key: string, text: string) {
  blobsSize += text.length - (blobs.get(key)?.length ?? 0);
  blobs.set(key, text);
  for (const [old, value] of blobs) {
    if (blobsSize <= 30_000_000) break;
    blobs.delete(old);
    blobsSize -= value.length;
  }
  return text;
}

/** Snapshot of one GitHub branch. Writes are staged and sent as one non-force commit and PR. */
export async function openGithubWorkspace(options: {
  token: string;
  repo: string;
  userId: number;
  fetch?: typeof fetch;
  snapshot?: string;
  baseBranch?: string;
  workBranch?: string;
  beforeCommit?: () => Promise<void>;
  /** Rewrite the description of an already open PR after each publication (costs a few extra requests). */
  describeUpdates?: boolean;
}): Promise<GithubWorkspace> {
  const { repo, token, userId, snapshot } = options;
  if (!validGithubRepo(repo) || (snapshot && !/^[0-9a-f]{40}$/i.test(snapshot))) throw new Error('Repositório ou revisão GitHub inválida.');
  const api = githubApi(token, options.fetch);
  const base = `/repos/${repo}`;
  const info = await api<RepoInfo>(base);
  if (!info.permissions?.push || info.archived || info.disabled) throw new Error('A conta não tem permissão de escrita neste repositório.');
  const openPull = snapshot ? null : await openAgentPull(api, repo, userId, options.workBranch);
  let legacyBranch: string | null = null;
  if (!snapshot && userId === 0 && !openPull && !options.workBranch) {
    const pulls = await api<Pull[]>(`${base}/pulls?state=open&per_page=100`);
    const legacy = pulls.filter((pull) => /^strukt\/agent-\d+(?:-[a-f0-9]+)?$/.test(pull.head.ref) && pull.head.repo?.full_name.toLowerCase() === repo.toLowerCase() && pull.body?.includes('<!-- strukt:remote -->'));
    if (legacy.length > 1) throw new Error('Há vários PRs anteriores do Joinlet. Revise-os antes de iniciar a branch compartilhada.');
    legacyBranch = legacy[0]?.head.ref ?? null;
  }
  let branch = openPull?.head.ref ?? options.workBranch ?? agentBranchPrefix(userId);
  const getRef = (name: string) => api<Ref>(`${base}/git/ref/heads/${encodeURIComponent(name)}`);
  let branchExists = true;
  let head: Ref;
  try { head = snapshot ? { object: { sha: snapshot } } : await getRef(branch); }
  catch (error) {
    if (!(error instanceof GithubHttpError) || error.status !== 404) throw error;
    branchExists = false;
    head = await getRef(legacyBranch ?? options.baseBranch ?? info.default_branch);
  }
  // A commit may have succeeded while creating its PR failed. Reuse that branch
  // on the next request; only rotate a branch that already had a closed/merged PR.
  let recoveringPull = false;
  if (!snapshot && !openPull && branchExists) {
    const previous = await api<Pull[]>(`${base}/pulls?state=all&head=${encodeURIComponent(`${repo.split('/')[0]}:${branch}`)}&per_page=1`);
    recoveringPull = previous.length === 0;
  }
  if (!snapshot && !openPull && branchExists && !recoveringPull) {
    // Rotating an already rotated branch must not keep growing its name.
    branch = `${(options.workBranch ?? agentBranchPrefix(userId)).replace(/(-[a-f0-9]{8})+$/, '')}-${randomBytes(4).toString('hex')}`;
    branchExists = false;
    head = await getRef(legacyBranch ?? options.baseBranch ?? info.default_branch);
  }
  let headSha = head.object.sha;
  let treeSha = (await api<Commit>(`${base}/git/commits/${headSha}`)).tree.sha;
  const rootTree = await api<Tree>(`${base}/git/trees/${treeSha}`);
  if (rootTree.truncated) throw new Error('A raiz do repositório é grande demais para sincronização remota.');
  const entries: Tree['tree'] = snapshot ? [] : rootTree.tree.filter((item) => item.type === 'blob' && CONFIGS.includes(item.path as typeof CONFIGS[number]));
  const archRoot = rootTree.tree.find((item) => item.path === '.arch' && item.type === 'tree');
  if (archRoot) {
    const arch = await api<Tree>(`${base}/git/trees/${archRoot.sha}?recursive=1`);
    if (arch.truncated) throw new Error('O .arch/ é grande demais para sincronização remota.');
    entries.push(...arch.tree.filter((item) => item.type === 'blob').map((item) => ({ ...item, path: `.arch/${item.path}` })));
  }
  for (const folder of snapshot ? [] : ['.cursor', '.vscode', '.codex']) {
    const directory = rootTree.tree.find((item) => item.path === folder && item.type === 'tree');
    if (!directory) continue;
    const nested = await api<Tree>(`${base}/git/trees/${directory.sha}`);
    entries.push(...nested.tree.filter((item) => item.type === 'blob' && CONFIGS.includes(`${folder}/${item.path}` as typeof CONFIGS[number])).map((item) => ({ ...item, path: `${folder}/${item.path}` })));
  }
  if (entries.length > 2_000 || entries.some((item) => (item.size ?? 0) > 2_000_000) || entries.reduce((size, item) => size + (item.size ?? 0), 0) > 20_000_000) {
    throw new Error('O workspace é grande demais para sincronização remota.');
  }
  const archive = new Map<string, string>();
  const files = new Map<string, string>();
  const projectFiles = new Map<string, string>();
  const fetchBlob = async (sha: string, path: string) => {
    const cached = /^[0-9a-f]{40}$/.test(sha) ? `${repo}:${sha}` : null;
    const known = cached && blobs.get(cached);
    if (typeof known === 'string') return known;
    const blob = await api<Blob>(`${base}/git/blobs/${sha}`);
    if (blob.encoding !== 'base64') throw new Error(`Formato inesperado em ${path}.`);
    const text = Buffer.from(blob.content.replace(/\s/g, ''), 'base64').toString('utf8');
    return cached ? remember(cached, text) : text;
  };
  for (const entry of entries) {
    if (entry.path.startsWith('.arch/')) archive.set(entry.path.slice('.arch/'.length), entry.sha);
    else projectFiles.set(entry.path, await fetchBlob(entry.sha, entry.path));
  }
  const dirty = new Map<string, string | null>();
  let pullUrl: string | null = openPull?.html_url ?? null;
  const baseName = options.baseBranch ?? info.default_branch;
  /** What the PR changes, with the same diff the publisher on the computer writes. Never blocks a publication. */
  const describe = async (adapter: GithubWorkspace) => {
    try {
      const after = (await loadWorkspace(adapter))?.data;
      if (!after) return null;
      const tip = (await api<Ref>(`${base}/git/ref/heads/${encodeURIComponent(baseName)}`)).object.sha;
      const before = (await loadWorkspace(await openGithubWorkspace({ token, repo, userId, fetch: options.fetch, snapshot: tip })))?.data;
      const diff = renderDiffMarkdown(diffWorkspaces({ label: baseName, data: before ?? newWorkspace(after.manifest.name) }, { label: branch, data: after }));
      const names = after.manifest.diagrams.map((item) => item.title).join(', ');
      return {
        title: `${before ? 'Atualiza' : 'Cria'} a arquitetura no Joinlet${names ? `: ${names}` : ''}`.slice(0, 120),
        section: `${DIFF_START}\n${diff.slice(0, 60_000)}${DIFF_END}`,
      };
    } catch { return null; }
  };
  let pullPending = recoveringPull;
  let flushQueue: Promise<string | null> = Promise.resolve(pullUrl);
  const pathOf = (path: string) => {
    if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw new Error('Caminho inválido no .arch/.');
    }
    return path;
  };
  const readArch = async (path: string): Promise<string | null> => {
    pathOf(path);
    if (files.has(path)) return files.get(path)!;
    const sha = archive.get(path);
    if (!sha) return null;
    const text = await fetchBlob(sha, `.arch/${path}`);
    // A slow fetch must not resurrect a removed file or replace a newer staged edit.
    if (files.has(path)) return files.get(path)!;
    if (archive.get(path) !== sha) return null;
    files.set(path, text);
    return text;
  };

  /** Replaces only Joinlet's own part of the description, keeping what people wrote around it. */
  const redescribe = async (adapter: GithubWorkspace, url: string) => {
    const text = await describe(adapter);
    if (!text) return;
    try {
      const path = `${base}/pulls/${url.split('/').at(-1)}`;
      const body = (await api<Pull>(path)).body ?? '';
      const start = body.indexOf(DIFF_START), end = body.indexOf(DIFF_END);
      const next = start >= 0 && end > start ? body.slice(0, start) + text.section + body.slice(end + DIFF_END.length) : body.replace(OLD_BODY, () => text.section);
      if (next !== body) await api(path, { method: 'PATCH', body: JSON.stringify({ body: next }) });
    } catch { /* The commit is already published; the description catches up next time. */ }
  };

  return {
    kind: 'memory',
    label: `GitHub: ${repo}/${branch}`,
    repo,
    branch,
    get commit() { return headSha; },
    get revision() { return Number.parseInt(headSha.slice(0, 12), 16); },
    syncAgentInstructions() {
      const changed:string[]=[],conflicts:string[]=[];
      for(const path of AGENT_INSTRUCTION_FILES){const before=projectFiles.get(path)??null,text=agentInstructionText(before);if(text===null){conflicts.push(path);continue;}if(text!==before){projectFiles.set(path,text);dirty.set(path,text);changed.push(path);}}
      return {changed,conflicts};
    },
    setupAgents(url) {
      const changed: string[] = [];
      const conflicts: string[] = [];
      const replace = (path: string, text: string) => {
        if (projectFiles.get(path) === text) return;
        projectFiles.set(path, text);
        dirty.set(path, text);
        changed.push(path);
      };
      for (const [path, key, entry] of [
        ['.mcp.json', 'mcpServers', { type: 'http', url }],
        ['.cursor/mcp.json', 'mcpServers', { url }],
        ['.vscode/mcp.json', 'servers', { type: 'http', url }],
      ] as const) {
        let parsed: Record<string, unknown>;
        try {
          parsed = projectFiles.has(path) ? JSON.parse(projectFiles.get(path)!) as Record<string, unknown> : {};
          if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('invalid');
        } catch { conflicts.push(path); continue; }
        const servers = parsed[key];
        if (servers !== undefined && (!servers || Array.isArray(servers) || typeof servers !== 'object')) { conflicts.push(path); continue; }
        const values = (servers ?? {}) as Record<string, unknown>;
        const current = values.strukt;
        if (current !== undefined && !isLocalStrukt(current) && JSON.stringify(current) !== JSON.stringify(entry)) { conflicts.push(path); continue; }
        if (JSON.stringify(current) === JSON.stringify(entry)) continue;
        parsed[key] = { ...values, strukt: entry };
        replace(path, `${JSON.stringify(parsed, null, 2)}\n`);
      }
      const codex = '.codex/config.toml';
      const currentCodex = projectFiles.get(codex) ?? '';
      const block = /^\s*\[mcp_servers\.strukt\]([\s\S]*?)(?=^\s*\[|$)/m;
      const existing = currentCodex.match(block);
      if (!existing) replace(codex, `${currentCodex.trimEnd()}\n[mcp_servers.strukt]\nurl = "${url}"\n`);
      else if (!existing[1]?.includes(`url = "${url}"`)) {
        if (/url\s*=\s*"http:\/\/(localhost|127\.0\.0\.1):8787\/mcp(?:\/[^\"]*)?"/.test(existing[1] ?? '')) {
          replace(codex, currentCodex.replace(block, (full) => full.replace(/url\s*=\s*"[^"]*"/, `url = "${url}"`)));
        } else conflicts.push(codex);
      }
      const agents = projectFiles.get('AGENTS.md') ?? '# Instruções para agentes';
      const nextAgents = withKnowledgeHarness(agents.includes('## Joinlet') ? agents : `${agents.trimEnd()}${AGENT_TEXT}`);
      if (nextAgents !== agents) replace('AGENTS.md', nextAgents);
      return { changed, conflicts };
    },
    trash: false,
    read: readArch,
    async write(path, text) {
      pathOf(path);
      if (Buffer.byteLength(text, 'utf8') > 2_000_000) throw new Error('Arquivo grande demais para sincronização remota.');
      const before = await readArch(path);
      if (before === text) return;
      if (path === MANIFEST_PATH) assertBetaManifest(before, text);
      files.set(path, text);
      archive.set(path, 'staged');
      dirty.set(`.arch/${path}`, text);
    },
    async remove(path) {
      pathOf(path);
      if (!archive.has(path) && !files.has(path)) return;
      files.delete(path);
      archive.delete(path);
      dirty.set(`.arch/${path}`, null);
    },
    async list() { return [...new Set([...archive.keys(), ...files.keys()])].sort(); },
    flush(this: GithubWorkspace) {
      const run = async () => {
        if (snapshot) throw new Error('A revisão do GitHub é somente leitura.');
        if (!dirty.size && !pullPending) return pullUrl;
        if (dirty.size) {
          await refreshGeneratedContext(this, dirty.has('AGENTS.md'));
          // Network awaits must not consume mutations staged after this snapshot.
          const batch = new Map(dirty);
          await options.beforeCommit?.();
          if (!branchExists) {
            await api(`${base}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: headSha }) });
            branchExists = true;
          }
          const changes: { path: string; mode: '100644'; type: 'blob'; sha: string | null }[] = [];
          for (const [path, value] of batch) {
            const sha = value === null ? null : (await api<{ sha: string }>(`${base}/git/blobs`, {
              method: 'POST', body: JSON.stringify({ content: b64(value), encoding: 'base64' }),
            })).sha;
            changes.push({ path, mode: '100644', type: 'blob', sha });
          }
          const nextTree = await api<{ sha: string }>(`${base}/git/trees`, {
            method: 'POST', body: JSON.stringify({ base_tree: treeSha, tree: changes }),
          });
          const commit = await api<{ sha: string }>(`${base}/git/commits`, {
            method: 'POST', body: JSON.stringify({ message: 'docs(arch): atualiza arquitetura no Joinlet', tree: nextTree.sha, parents: [headSha] }),
          });
          try {
            await api(`${base}/git/refs/heads/${branch}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: false }) });
          } catch (error) {
            if (!(error instanceof GithubHttpError) || ![409, 422].includes(error.status)) throw error;
            if (PROTECTED.test(error.detail)) throw problemError('protected', 'Uma regra de proteção de branch recusou a publicação. Libere as branches strukt/* nas regras do repositório.');
            throw Object.assign(Error('A branch mudou no GitHub durante a escrita. Releia a arquitetura antes de repetir.'), { transient: 'github' });
          }
          headSha = commit.sha;
          treeSha = nextTree.sha;
          for (const [path, value] of batch) {
            if (dirty.get(path) === value) dirty.delete(path);
          }
          pullPending = !pullUrl;
          if (pullUrl && options.describeUpdates) await redescribe(this, pullUrl);
        }
        if (pullPending) {
          // The previous POST may have succeeded even when its response was lost.
          const existing = await api<Pull[]>(`${base}/pulls?state=open&head=${encodeURIComponent(`${repo.split('/')[0]}:${branch}`)}&per_page=100`);
          let pull = existing.find(p => p.head.ref === branch && p.head.repo?.full_name.toLowerCase() === repo.toLowerCase());
          if (!pull) {
            const text = await describe(this);
            pull = await api<Pull>(`${base}/pulls`, {
              method: 'POST', body: JSON.stringify({ title: text?.title ?? 'Atualiza arquitetura no Joinlet', head: branch, base: baseName, body: `${text?.section ?? OLD_BODY}\n\n<!-- strukt:remote -->` }),
            });
          }
          pullUrl = pull.html_url;
          pullPending = false;
        }
        return pullUrl;
      };
      // A failed attempt must not poison later retries.
      flushQueue = flushQueue.then(run, run);
      return flushQueue;
    },
  };
}
