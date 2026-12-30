import { assertBetaGrowth, BetaLimitError } from '@strukt/workspace';
import { isAbsolute, join, resolve } from 'node:path';
import { lstat, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { AGENT_CONFIG_PATHS, diffWorktree, pendingChanges, prStatus, publish, publishState, renderDiffMarkdown, lastPublished } from '@strukt/git';
import type { CommandRunner } from '@strukt/git';
import { createMemoryAdapter, loadWorkspace, openConcerns, parseCommentsPath, workspaceFiles, writeFiles } from '@strukt/workspace';
import { checkEvidence } from '@strukt/workspace/health';
import { createFsAdapter, findArchDir, openWorkspaceAt } from '@strukt/workspace/fs';

export interface GitRepoInfo {
  root: string;
  archDir: string;
  nameWithOwner: string | null;
  branch: string;
  defaultBase: string | null;
  ghReady: boolean;
}

export interface GitChange {
  /** Two-letter porcelain code, trimmed (`M`, `A`, `D`, `??`…). */
  status: string;
  path: string;
}

/** Gives gh and git HTTPS pushes a per-process OAuth token without changing global Git config. */
export function withGithubToken(runner: CommandRunner, token: string | null, requireOAuth = false): CommandRunner {
  if (!token && !requireOAuth) return runner;
  const env = {
    // An invalid sentinel prevents gh from silently falling back to a different account already logged in on the machine.
    GH_TOKEN: token ?? 'strukt-oauth-not-connected',
    GITHUB_TOKEN: token ?? 'strukt-oauth-not-connected',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'credential.https://github.com.helper',
    GIT_CONFIG_VALUE_1: '',
    GIT_CONFIG_KEY_2: 'credential.https://github.com.helper',
    GIT_CONFIG_VALUE_2: '!gh auth git-credential',
  };
  return (cmd, args, options) => runner(cmd, args, { ...options, env: { ...options?.env, ...env } });
}

export type GitStatusReply = { ok: true; repo: GitRepoInfo; changes: GitChange[]; pr: { url: string; conflict: boolean } | null; publishing: boolean; stranded: string | null } | { ok: false; error: string };
export type GitDiffReply = { ok: true; markdown: string } | { ok: false; error: string };
export type GitPublishReply = { ok: true; url: string; branch: string; conflict: boolean } | { ok: false; error: string };
export type GitPrReply = { ok: true; text: string } | { ok: false; error: string };
export type GitDiagramReply = { ok: true; ref: string; json: string; layout: string | null; shared: string | null; flows: string | null } | { ok: false; error: string };
export type GitHealthReply = { ok: true; concerns: ReturnType<typeof openConcerns>; evidence: Awaited<ReturnType<typeof checkEvidence>> } | { ok: false; error: string };

/** Finds the exact git root before a workspace exists; used only by the first-time connection. */
export async function gitRepoRoot(runner: CommandRunner, dir: string): Promise<{ root: string } | { error: string }> {
  if (!dir.trim() || !isAbsolute(dir)) return { error: 'Informe o caminho absoluto da pasta do repositório.' };
  let directory: Awaited<ReturnType<typeof stat>>;
  try {
    directory = await stat(dir);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    return { error: code === 'ENOENT' ? 'A pasta do repositório não existe neste computador.' : `Não foi possível abrir a pasta do repositório (${code ?? 'erro de acesso'}).` };
  }
  if (!directory.isDirectory()) return { error: 'O caminho informado não é uma pasta.' };
  try {
    const result = await runner('git', ['rev-parse', '--show-toplevel'], { cwd: dir });
    const root = result.stdout.trim();
    if (result.code !== 0 || !isAbsolute(root)) return { error: 'A pasta não é um repositório git.' };
    return { root: resolve(root) };
  } catch (cause) {
    return { error: `Não foi possível executar git nesta pasta: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
}

/** Copies a browser workspace into a git repo that has no `.arch/`, without touching other repo files. */
export async function initializeRepoWorkspace(root: string, raw: unknown): Promise<{ ok: true } | { ok: false; error: string; code?: string }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'O workspace do navegador não foi enviado.' };
  const entries = Object.entries(raw);
  if (entries.length > 2_000 || entries.some(([, text]) => typeof text !== 'string') || entries.reduce((size, [, text]) => size + (typeof text === 'string' ? Buffer.byteLength(text, 'utf8') : 0), 0) > 8_000_000) {
    return { ok: false, error: 'O workspace é grande demais ou contém arquivos inválidos.' };
  }
  const files = Object.fromEntries(entries) as Record<string, string>;
  try {
    const loaded = await loadWorkspace(createMemoryAdapter(files));
    if (!loaded || loaded.warnings.length) return { ok: false, error: 'O workspace do navegador contém arquivos inválidos.' };
    assertBetaGrowth('diagrams', 0, loaded.data.manifest.diagrams.length);
    const owned = new Set(Object.keys(workspaceFiles(loaded.data)));
    for (const path of Object.keys(files)) {
      const safe = path && !path.startsWith('/') && !path.includes('\\') && !path.includes('\0') && path.split('/').every((part) => part && part !== '.' && part !== '..');
      if (!safe || (!owned.has(path) && !path.startsWith('versions/') && !path.startsWith('context/') && !['repository.json', 'repository-state.json', 'sources.json', 'sync.json'].includes(path) && parseCommentsPath(path) === null)) {
        return { ok: false, error: `Arquivo não permitido no workspace: ${path}.` };
      }
    }
  } catch (error) {
    if (error instanceof BetaLimitError) return { ok: false, ...error.toJSON() };
    return { ok: false, error: 'O workspace do navegador não pôde ser validado.' };
  }

  const target = join(root, '.arch');
  try {
    await lstat(target);
    return { ok: false, error: 'A pasta .arch/ já existe. Confira o conteúdo antes de conectar.' };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, error: 'Não foi possível verificar a pasta .arch/.' };
  }
  const temporary = await mkdtemp(join(root, '.arch-strukt-'));
  try {
    await writeFiles(createFsAdapter(temporary), files);
    await rename(temporary, target);
    return { ok: true };
  } catch {
    await rm(temporary, { recursive: true, force: true });
    return { ok: false, error: 'Não foi possível criar .arch/ no repositório.' };
  }
}

const missingWorkspace = async (dir: string) => await stat(dir).then(() => true, () => false)
  ? 'A pasta não tem um workspace do Joinlet (.arch/strukt.json).'
  : 'A pasta do repositório não existe neste computador.';

/** Resolves the repository root of a workspace directory (the browser cannot know it by itself). */
async function resolveRoot(dir: string): Promise<{ root: string; archDir: string } | { error: string }> {
  if (typeof dir !== 'string' || !dir.trim() || !isAbsolute(dir)) return { error: 'Informe o caminho absoluto da pasta do repositório.' };
  const opened = await openWorkspaceAt(dir);
  if (!opened) return { error: await missingWorkspace(dir) };
  return { root: opened.root, archDir: opened.archDir };
}

const GH_TTL_MS = 5 * 60_000;

interface GhInfo { ghReady: boolean; nameWithOwner: string | null; defaultBase: string | null }
/** `gh auth status` + `gh repo view` per repo root; `key` (the token) invalidates it on login/logout. */
export type GhCache = Map<string, { at: number; key: string | null; value: GhInfo }>;
const defaultGhCache: GhCache = new Map();

export interface GitStatusOptions {
  cache?: GhCache;
  /** Changes when the GitHub account does (the OAuth token), so a login is never masked by the cache. */
  cacheKey?: string | null;
  now?: () => number;
}

/** Root resolved once per path: later polls only stat `.arch/strukt.json`, never re-walk or re-parse the workspace. */
const rootCache = new Map<string, { root: string; archDir: string }>();

async function resolveLightRoot(dir: string): Promise<{ root: string; archDir: string } | { error: string }> {
  if (typeof dir !== 'string' || !dir.trim() || !isAbsolute(dir)) return { error: 'Informe o caminho absoluto da pasta do repositório.' };
  const cached = rootCache.get(dir);
  if (cached) {
    const still = await stat(join(cached.archDir, 'strukt.json')).then((info) => info.isFile(), () => false);
    if (still) return cached;
    rootCache.delete(dir);
  }
  const found = await findArchDir(dir);
  if (!found) return { error: await missingWorkspace(dir) };
  rootCache.set(dir, found);
  return found;
}

export type GitChangesReply = { ok: true; changes: GitChange[] } | { ok: false; error: string };

/** The badge poll: only `git status --porcelain`, no gh, no workspace parse. */
export async function gitChanges(runner: CommandRunner, dir: string): Promise<GitChangesReply> {
  const resolved = await resolveLightRoot(dir);
  if ('error' in resolved) return { ok: false, error: resolved.error };
  const changes = await pendingChanges(runner, resolved.root);
  return changes ? { ok: true, changes } : { ok: false, error: 'A pasta não é um repositório git.' };
}

export async function gitBranches(runner: CommandRunner, dir: string) {
  const resolved = await resolveLightRoot(dir);
  if ('error' in resolved) return { ok: false as const, error: resolved.error };
  const git = (args: string[]) => runner('git', args, { cwd: resolved.root });
  const [branches, current, upstream] = await Promise.all([
    git(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/']),
    git(['branch', '--show-current']),
    git(['rev-parse', '--symbolic-full-name', '@{upstream}']),
  ]);
  if (branches.code || current.code) return { ok: false as const, error: 'Não foi possível listar as branches locais.' };
  return { ok: true as const, branches: branches.stdout.trim().split('\n').filter(Boolean), current: current.stdout.trim(), upstream: upstream.code === 0 ? upstream.stdout.trim().replace(/^refs\/remotes\//, '') : null };
}

export async function updateGitWorktree(runner: CommandRunner, dir: string, action: 'switch' | 'pull', expectedBranch: string, branch?: string) {
  const error = (message: string) => ({ ok: false as const, error: message });
  const git = (args: string[]) => runner('git', args, { cwd: dir, env: { GIT_TERMINAL_PROMPT: '0' } });
  const head = () => git(['rev-parse', '--verify', 'HEAD']);
  const current = () => git(['branch', '--show-current']);
  const clean = async () => {
    const status = await git(['status', '--porcelain', '--untracked-files=all']);
    return status.code === 0 && !status.stdout;
  };
  const original = await head();
  if (original.code || (await current()).stdout.trim() !== expectedBranch) return error('A branch atual mudou. Atualize o painel e tente novamente.');
  const dirtyMessage = 'Há mudanças locais. Faça commit ou stash antes de trocar de branch ou atualizar.';
  if (action === 'switch' && !(await clean())) return error(dirtyMessage);

  let next;
  if (action === 'switch') {
    if (!branch || branch.startsWith('-') || (await git(['check-ref-format', `refs/heads/${branch}`])).code) return error('Branch local inválida.');
    next = await git(['rev-parse', '--verify', `refs/heads/${branch}^{commit}`]);
    if (next.code) return error('A branch local não existe.');
  } else {
    if (!expectedBranch || (await git(['rev-parse', '--verify', '@{upstream}'])).code) return error('A branch atual precisa de uma upstream configurada.');
    const remote = await git(['config', '--get', `branch.${expectedBranch}.remote`]);
    if (remote.code || !remote.stdout.trim()) return error('A branch atual precisa de uma upstream configurada.');
    const fetched = await git(['fetch', '--no-recurse-submodules', '--', remote.stdout.trim()]);
    if (fetched.code) return error('Não foi possível atualizar a upstream. Confira a conexão e as credenciais do Git.');
    next = await git(['rev-parse', '--verify', '@{upstream}^{commit}']);
    if (next.code) return error('A branch upstream não existe.');
  }
  const sha = next.stdout.trim();
  const manifest = await git(['ls-tree', sha, '--', '.arch/strukt.json']);
  if (manifest.code || !/^100(?:644|755) blob /.test(manifest.stdout)) return error('A branch de destino não contém um workspace do Joinlet.');
  const way = action === 'pull' ? await makeWayForPull(git, dir, sha, expectedBranch) : null;
  if (action === 'pull' && !way) return error(dirtyMessage);
  let merged = false;
  try {
    const status = await git(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']);
    const unexpected = status.code !== 0 || status.stdout.split('\0').filter(Boolean).some((entry) => !way?.left.has(entry.slice(3)));
    if (way?.failed || unexpected || (await head()).stdout !== original.stdout || (await current()).stdout.trim() !== expectedBranch) return error('O repositório mudou durante a operação. Atualize o painel e tente novamente.');
    const result = action === 'switch'
      ? await git(['switch', '--no-guess', '--no-overwrite-ignore', '--', branch!])
      : await git(['-c', 'merge.autostash=false', 'merge', '--ff-only', '--no-overwrite-ignore', sha]);
    merged = !result.code;
    return result.code ? error(result.stderr.trim() || 'Não foi possível atualizar a branch.') : { ok: true as const };
  } finally {
    if (!merged) await way?.undo();
  }
}

/**
 * After a published PR is merged, the files that were sent are still uncommitted here and would block the pull.
 * Nothing in the folder is moved, rewritten or deleted here: only the index is told what is coming, so the
 * fast-forward passes over a file that already matches it, or whose uncommitted change sits on top of what this
 * person published and nobody else touched. A file equal to HEAD is not a change of theirs and takes what comes.
 * Changes to files the pull does not touch stay. Anything else refuses. A pull that dies halfway loses nothing.
 */
async function makeWayForPull(git: (args: string[]) => ReturnType<CommandRunner>, dir: string, sha: string, branch: string) {
  const way = { left: new Set<string>(), failed: false, undo: async () => {} };
  const status = await git(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']);
  if (status.code !== 0) return null;
  const dirty = status.stdout.split('\0').filter(Boolean).map((entry) => entry.slice(3));
  if (!dirty.length) return way;
  if ((await git(['merge-base', '--is-ancestor', 'HEAD', sha])).code !== 0) return null;
  const top = (await git(['rev-parse', '--show-toplevel'])).stdout.trim();
  const prefix = (await git(['rev-parse', '--show-prefix'])).stdout.trim();
  const sent = await lastPublished((await git(['rev-parse', '--absolute-git-dir'])).stdout.trim(), branch);
  /** The blob at `ref:path`; empty when the file is not there. */
  const blob = async (name: string) => {
    const found = await git(['rev-parse', '--verify', '--quiet', name]);
    return found.code === 0 ? found.stdout.trim() : '';
  };
  const modeAt = async (ref: string, path: string) => (await git(['ls-tree', '--full-tree', ref, '--', path])).stdout.slice(0, 6);
  // Where what was sent left HEAD's history: a PR with several publications has earlier ones in between.
  const fork = sent ? (await git(['merge-base', sent, 'HEAD'])).stdout.trim() : '';
  const coming: { path: string; incoming: string }[] = [];
  for (const path of dirty) {
    if (!path.startsWith(`${prefix}.arch/`) && !AGENT_CONFIG_PATHS.some((config) => path === `${prefix}${config}`)) return null;
    const [incoming, head, staged] = await Promise.all([blob(`${sha}:${path}`), blob(`HEAD:${path}`), blob(`:0:${path}`)]);
    way.left.add(path);
    const modeChanged = !!incoming && !!head && (await modeAt(sha, path)) !== (await modeAt('HEAD', path));
    if (incoming === head && !modeChanged) continue;
    if (staged !== head && staged !== incoming) return null;
    // hash-object on the file itself, so that the attributes of its path apply.
    const local = await git(['hash-object', '--', join(top, path)]);
    if (incoming !== (local.code === 0 ? local.stdout.trim() : '')) {
      const own = fork && incoming === (await blob(`${sent}:${path}`)) && head === (await blob(`${fork}:${path}`));
      if (!own) return null;
    }
    if (staged !== incoming || modeChanged) coming.push({ path, incoming });
  }

  const told: string[] = [];
  way.undo = async () => {
    if (told.length) await git(['reset', '-q', 'HEAD', '--', ...told.map((path) => `:/${path}`)]);
  };
  for (const { path, incoming } of coming) {
    told.push(path);
    const mode = incoming ? await modeAt(sha, path) : '';
    const done = await git(incoming ? ['update-index', '--add', '--cacheinfo', `${mode},${incoming},${path}`] : ['update-index', '--force-remove', '--', join(top, path)]);
    if (done.code !== 0) { way.failed = true; break; }
  }
  return way;
}

/** Repo info + pending `.arch/` changes, for the GitHub panel. */
export async function gitStatus(runner: CommandRunner, dir: string, options: GitStatusOptions = {}): Promise<GitStatusReply> {
  const { cache = defaultGhCache, cacheKey = null, now = Date.now } = options;
  const resolved = await resolveLightRoot(dir);
  if ('error' in resolved) return { ok: false, error: resolved.error };
  const git = (args: readonly string[]) => runner('git', args, { cwd: resolved.root });
  const inside = await git(['rev-parse', '--is-inside-work-tree']);
  if (inside.code !== 0) return { ok: false, error: 'A pasta não é um repositório git.' };

  const branch = (await git(['branch', '--show-current'])).stdout.trim() || '(destacado)';
  let info: GhInfo;
  const hit = cache.get(resolved.root);
  if (hit && hit.key === cacheKey && now() - hit.at < GH_TTL_MS) info = hit.value;
  else {
    const gh = (args: readonly string[]) => runner('gh', args, { cwd: resolved.root });
    const auth = await gh(['auth', 'status']);
    info = { ghReady: auth.code === 0, nameWithOwner: null, defaultBase: null };
    if (auth.code === 0) {
      const view = await gh(['repo', 'view', '--json', 'nameWithOwner,defaultBranchRef', '--jq', '.nameWithOwner + "\\n" + .defaultBranchRef.name']);
      if (view.code === 0) {
        const [name, base] = view.stdout.trim().split('\n');
        info.nameWithOwner = name?.trim() || null;
        info.defaultBase = base?.trim() || null;
      }
    }
    cache.set(resolved.root, { at: now(), key: cacheKey, value: info });
  }
  const changes = (await pendingChanges(runner, resolved.root)) ?? [];
  const published = info.ghReady ? await publishState(runner, resolved.root) : { pr: null, publishing: false, stranded: null };
  return {
    ok: true,
    repo: { root: resolved.root, archDir: resolved.archDir, nameWithOwner: info.nameWithOwner, branch, defaultBase: info.defaultBase, ghReady: info.ghReady },
    changes,
    ...published,
  };
}

/** The semantic diff of the working tree against `base` (the default branch when omitted). */
export async function gitDiff(runner: CommandRunner, dir: string, base?: string): Promise<GitDiffReply> {
  const resolved = await resolveRoot(dir);
  if ('error' in resolved) return { ok: false, error: resolved.error };
  let reference = base?.trim();
  if (!reference) {
    const status = await gitStatus(runner, dir);
    reference = status.ok ? status.repo.defaultBase ?? 'HEAD' : 'HEAD';
  }
  const outcome = await diffWorktree(runner, resolved.root, reference);
  if (!outcome.ok) return { ok: false, error: outcome.error };
  const health = await gitHealth(dir);
  const issues = health.ok ? health.evidence : [];
  const safe = (value: string) => value.replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>#|]/g, '\\$&');
  const details = issues.length ? `\n### Evidências quebradas\n\n${issues.map((issue) => `- ${safe(`${issue.diagram}/${issue.id}`)}${issue.path ? ` (${safe(issue.path)})` : ''}: ${safe(issue.message)}`).join('\n')}\n` : '';
  return { ok: true, markdown: `${renderDiffMarkdown(outcome.result)}${details}` };
}

export async function gitHealth(dir: string): Promise<GitHealthReply> {
  const resolved = await resolveRoot(dir);
  if ('error' in resolved) return { ok: false, error: resolved.error };
  const opened = await openWorkspaceAt(resolved.root);
  if (!opened) return { ok: false, error: 'Workspace do Joinlet não encontrado.' };
  return { ok: true, concerns: openConcerns(opened.data.concerns), evidence: await checkEvidence(opened.data, resolved.root) };
}

/** Reads one diagram at a Git ref for a read-only canvas comparison. */
export async function gitDiagramAtRef(runner: CommandRunner, dir: string, ref: string, slug: string): Promise<GitDiagramReply> {
  const resolved = await resolveRoot(dir);
  if ('error' in resolved) return { ok: false, error: resolved.error };
  if (!/^[A-Za-z0-9][A-Za-z0-9_./-]{0,150}$/.test(ref) || ref.includes('..') || ref.endsWith('/')) return { ok: false, error: 'Ref do Git inválida.' };
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(slug)) return { ok: false, error: 'Nome de diagrama inválido.' };
  const show = (path: string) => runner('git', ['show', `${ref}:.arch/diagrams/${slug}.${path}`], { cwd: resolved.root });
  const json = await show('strukt.json');
  if (json.code !== 0) return { ok: false, error: `Diagrama "${slug}" não encontrado em "${ref}".` };
  const layout = await show('layout.json');
  const shared = await runner('git', ['show', `${ref}:.arch/model.json`], { cwd: resolved.root });
  const flows = await show('flows.json');
  return { ok: true, ref, json: json.stdout, layout: layout.code === 0 ? layout.stdout : null, shared: shared.code === 0 ? shared.stdout : null, flows: flows.code === 0 ? flows.stdout : null };
}

/** `publish` with the repository root resolved from the user's directory. */
export async function gitPublish(
  runner: CommandRunner,
  options: { dir: string; title: string; body?: string; branch?: string; base?: string; draft?: boolean },
): Promise<GitPublishReply> {
  const resolved = await resolveRoot(options.dir);
  if ('error' in resolved) return { ok: false, error: resolved.error };
  const result = await publish({
    runner,
    cwd: resolved.root,
    title: options.title,
    body: options.body,
    branch: options.branch,
    base: options.base,
    draft: options.draft,
  });
  return result;
}

/** Read-only PR summary (state, review, checks). */
export async function gitPrStatus(runner: CommandRunner, dir: string, pr?: string): Promise<GitPrReply> {
  const resolved = await resolveRoot(dir);
  if ('error' in resolved) return { ok: false, error: resolved.error };
  return prStatus(runner, resolved.root, pr);
}
