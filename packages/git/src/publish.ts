import { access, constants, cp, mkdir, readFile, readdir, rm, symlink, writeFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { newWorkspace } from '@strukt/workspace';
import { anyChange, diffRefs, diffWorkspaces, renderDiffMarkdown, sideFromRef, WORKTREE } from './diff';
import type { CommandResult, CommandRunner } from './run';

export interface PublishOptions {
  runner: CommandRunner;
  /** Repository working directory (the workspace root, not `.arch/`). */
  cwd: string;
  title: string;
  body?: string;
  branch?: string;
  base?: string;
  draft?: boolean;
}

export type PublishResult = { ok: true; url: string; branch: string; conflict: boolean } | { ok: false; error: string };

const slugify = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'mudanca';

/** `20260923-190000`, stable enough for a branch name and unique per minute. */
const stamp = (now: Date) => now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

export const PR_MARKER = '<!-- strukt:pr -->';
export const DIFF_MARKER = '<!-- strukt:diff -->';
/** Opens the generated part of a PR body, which ends at PR_MARKER; everything around it belongs to people. */
const SECTION_START = '<!-- strukt:pr-start -->';
const HEADING = '### Mudanças de arquitetura';
export const AGENT_CONFIG_PATHS = ['.mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', '.codex/config.toml', 'AGENTS.md'] as const;

/** Why a git or gh call failed, in words the person can act on; the tool's own message stays at the end. */
function explain(step: string, output: string): string {
  const why = /protected branch|GH006|GH013|rule violations|pre-receive hook declined/i.test(output)
    ? 'O GitHub recusou o envio por uma regra do repositório (branch protegida ou verificação de envio). Veja o detalhe; se for a proteção da branch, publique com outro nome.'
    : /permission denied|denied to|403|authentication failed|repository not found|could not read username/i.test(output)
      ? 'Sem permissão para enviar a este repositório. Confira a conta (gh auth status) e o acesso de escrita.'
      : /could not resolve|connection|timed out|timeout|network|unreachable|error connecting|failed to connect/i.test(output)
        ? 'Sem conexão com o GitHub. Confira a internet.'
        : /identity unknown|empty ident|unable to auto-detect email/i.test(output)
          ? 'O git não sabe quem você é. Rode git config --global user.name "Seu nome" e git config --global user.email "voce@exemplo.com".'
          : /no git remotes/i.test(output)
            ? 'Este repositório não tem um remoto no GitHub. Crie o repositório e adicione o remoto "origin".'
            : `Falhou em "${step}".`;
  return `${why} Sua pasta não foi alterada; tente publicar de novo. Detalhe: ${output.trim().slice(0, 600)}`;
}

/** What this checkout last published from each of its branches. Lives inside the git folder, never in the work tree. */
type Published = Record<string, { branch: string; sha?: string; pending?: string; section?: string }>;
const stateFile = (gitDir: string) => join(gitDir, 'joinlet-publish.json');
const lockFile = (gitDir: string) => join(gitDir, 'joinlet-publish.lock');
const readState = async (gitDir: string): Promise<Published> => {
  try {
    return JSON.parse(await readFile(stateFile(gitDir), 'utf8')) as Published;
  } catch {
    return {};
  }
};
const writeState = (gitDir: string, state: Published) => writeFile(stateFile(gitDir), JSON.stringify(state));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};
const publishingNow = async (gitDir: string) => {
  const pid = Number(await readFile(lockFile(gitDir), 'utf8').catch(() => ''));
  return pid > 0 && alive(pid);
};

/** One publication at a time per checkout, across the app, the CLI and MCP; a dead process releases it. */
async function lock(gitDir: string): Promise<(() => Promise<void>) | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(lockFile(gitDir), String(process.pid), { flag: 'wx' });
      return () => rm(lockFile(gitDir), { force: true });
    } catch {
      if (await publishingNow(gitDir)) return null;
      await rm(lockFile(gitDir), { force: true });
    }
  }
  return null;
}

/** The commit last sent from a branch of this checkout. */
export const lastPublished = async (gitDir: string, branch: string): Promise<string | undefined> => (await readState(gitDir))[branch || 'HEAD']?.sha;

/**
 * A git folder for the hooks: the same repository with a throwaway copy of its refs, so a hook sees the PR's branch
 * as the current one and whatever it commits or moves there never reaches the person's branches. Plain files are
 * copied, folders and links are linked, and anything else (the fsmonitor socket) is left out.
 */
async function hookGitDir(common: string, view: string, branch: string): Promise<void> {
  await mkdir(view);
  for (const entry of await readdir(common, { withFileTypes: true })) {
    const { name } = entry;
    if (name === 'HEAD' || name === 'logs' || name === 'index' || name.startsWith('joinlet-') || name.endsWith('.lock')) continue;
    const from = join(common, name);
    // What the hook may write to is copied, even when it is reached through a link.
    if (name === 'refs' || name === 'reftable' || name === 'packed-refs') await cp(await realpath(from), join(view, name), { recursive: true, dereference: true });
    else if (entry.isDirectory() || entry.isSymbolicLink()) await symlink(from, join(view, name), 'junction');
    else if (entry.isFile()) await cp(from, join(view, name));
  }
  await writeFile(join(view, 'HEAD'), `ref: refs/heads/${branch}\n`);
}

/** A git runner bound to one folder that never stops to ask for a password. */
const gitAt = (runner: CommandRunner, cwd: string) => async (args: readonly string[], env?: Record<string, string>) => {
  const result = await runner('git', args, { cwd, env: { GIT_TERMINAL_PROMPT: '0', ...env } });
  return { ...result, out: result.stdout.trim() };
};

type OpenPr = { url: string; state: string; body?: string; mergeable?: string };

async function prsOf(runner: CommandRunner, cwd: string, branch: string): Promise<OpenPr[] | { error: string }> {
  const listed = await runner('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--json', 'url,state,body,mergeable'], { cwd });
  if (listed.code !== 0) return { error: listed.stderr };
  try {
    return JSON.parse(listed.stdout || '[]') as OpenPr[];
  } catch {
    return { error: 'Resposta inesperada do gh pr list.' };
  }
}

const exists = (path: string) => access(path).then(() => true, () => false);
type Git = ReturnType<typeof gitAt>;

const UNFINISHED = [['MERGE_HEAD', 'merge'], ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']] as const;

/** A commit an earlier version made on its own branch and never sent, while the person has since gone back. */
async function stranded(git: Git, runner: CommandRunner, cwd: string): Promise<string | null> {
  const current = (await git(['branch', '--show-current'])).out;
  const local = (await git(['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads/strukt/'])).out;
  for (const branch of local.split('\n').filter(Boolean)) {
    if (branch === current || !(await git(['log', '-1', '--format=%s', branch])).out.startsWith('docs(arch): ')) continue;
    if ((await git(['for-each-ref', '--count=1', '--contains', branch, 'refs/remotes'])).out) continue;
    const files = (await git(['diff', '--name-only', '--no-renames', `${branch}^`, branch])).out.split('\n').filter(Boolean);
    // Once the folder has moved on from where that commit started, it is history, not something waiting.
    if (!files.length || (await git(['diff', '--quiet', `${branch}^`, 'HEAD', '--', ...files.map((file) => `:/${file}`)])).code !== 0) continue;
    const prs = await prsOf(runner, cwd, branch);
    if (!('error' in prs) && !prs.length) return branch;
  }
  return null;
}

/**
 * Publishes `.arch/` and project agent setup as one commit on a branch of its own, plus a PR. The commit is built
 * in a private index: the person's branch, work tree and staged files are never touched, so a failed attempt can
 * simply be repeated. Nothing is ever forced and the default branch is never written.
 */
export async function publish(options: PublishOptions): Promise<PublishResult> {
  const git = gitAt(options.runner, options.cwd);
  const inside = await git(['rev-parse', '--is-inside-work-tree']);
  if (inside.code !== 0) return { ok: false, error: 'Não é um repositório git; rode "git init" ou abra o repositório do projeto.' };
  const gitDir = (await git(['rev-parse', '--absolute-git-dir'])).out;
  const release = await lock(gitDir);
  if (!release) return { ok: false, error: 'Já há uma publicação em andamento nesta pasta. Aguarde ela terminar.' };
  const index = join(gitDir, `joinlet-index-${process.pid}-${Date.now()}`);
  try {
    return await publishLocked(options, gitDir, index);
  } finally {
    await Promise.all([index, `${index}-hook`, `${index}-message`, `${index}-git`].map((path) => rm(path, { force: true, recursive: true })));
    await release();
  }
}

async function publishLocked(options: PublishOptions, gitDir: string, index: string): Promise<PublishResult> {
  const { runner, cwd, title } = options;
  const git = gitAt(runner, cwd);
  const gh = (args: readonly string[]) => runner('gh', args, { cwd });
  const fail = (error: string) => ({ ok: false as const, error });

  for (const [file, command] of UNFINISHED) {
    if (await exists(join(gitDir, file))) return fail(`Há um ${command} em andamento. Termine (git ${command} --continue) ou desista (git ${command} --abort) e publique de novo.`);
  }
  if ((await git(['diff', '--name-only', '--diff-filter=U'])).out) return fail('Há arquivos em conflito. Resolva e marque como resolvidos (git add) antes de publicar.');

  const auth = await gh(['auth', 'status']);
  if (auth.code !== 0) {
    return fail(/could not resolve|timed? ?out|error connecting|network/i.test(auth.stderr)
      ? explain('gh auth status', auth.stderr)
      : 'O gh não está disponível ou autenticado. Instale (https://cli.github.com) e rode "gh auth login".');
  }
  const repo = await gh(['repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name']);
  if (repo.code !== 0 || !repo.stdout.trim()) return fail(explain('gh repo view', repo.stderr || 'repositório sem branch padrão'));
  const base = options.base ?? repo.stdout.trim();

  const head = (await git(['rev-parse', '--verify', 'HEAD'])).out;
  if (!head) return fail('O repositório ainda não tem commits. Faça o primeiro commit e publique de novo.');
  const current = (await git(['branch', '--show-current'])).out;
  const state = await readState(gitDir);
  const key = current || 'HEAD';
  // A branch Joinlet made: remembered here, or left checked out by an earlier version of this command.
  const madeHere = current && current !== base && (current.startsWith('strukt/') || (await git(['log', '-1', '--format=%s'])).out.startsWith('docs(arch): ')) ? current : undefined;
  const generated = `strukt/${slugify(title)}-${stamp(new Date())}`;
  const explicit = options.branch;
  let branch = explicit ?? state[key]?.branch ?? (madeHere?.startsWith('strukt/') ? madeHere : generated);
  if ((await git(['check-ref-format', '--branch', branch])).code !== 0 || branch.startsWith('-')) return fail(`Nome de branch inválido: "${branch}". Use letras, números, "-" e "/", sem espaços.`);
  if (branch === base || branch === repo.stdout.trim()) return fail(`O Joinlet não publica direto na branch "${branch}"; escolha outro nome.`);

  const remoteTip = async (name: string) => {
    const listed = await git(['ls-remote', '--heads', 'origin', `refs/heads/${name}`]);
    return listed.code === 0 ? { sha: listed.out.split(/\s/)[0] ?? '' } : { error: listed.stderr };
  };
  let tip = await remoteTip(branch);
  if ('error' in tip) return fail(explain('git ls-remote', tip.error!));
  const ours = state[key]?.branch === branch || branch === madeHere;
  if (explicit && !ours && (tip.sha || (await git(['rev-parse', '--verify', `refs/heads/${branch}`])).code === 0)) {
    return fail(`A branch "${branch}" já existe; escolha outro nome.`);
  }
  let prs = await prsOf(runner, cwd, branch);
  if ('error' in prs) return fail(explain('gh pr list', prs.error));
  let open = prs.find((pr) => pr.state === 'OPEN');
  if (!open && prs.length) {
    if (explicit) return fail(`O PR da branch "${branch}" já foi encerrado; escolha outro nome.`);
    branch = generated;
    tip = { sha: '' };
    prs = [];
  }

  const fetched = await git(['fetch', '--no-tags', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`, ...(tip.sha ? [`+refs/heads/${branch}:refs/remotes/origin/${branch}`] : [])]);
  if (fetched.code !== 0) return fail(explain('git fetch', fetched.stderr));
  const upstream = `refs/remotes/origin/${base}`;
  const forkPoint = (await git(['merge-base', head, upstream])).out;
  if (!forkPoint) return fail(`Sua branch não tem história em comum com "${base}".`);

  const status = (await git(['status', '--porcelain', '--', '.arch', ...AGENT_CONFIG_PATHS])).stdout.split('\n').map((line) => line.slice(3));
  // A PR that was merged as is (squash included) is the new starting point, not a conflict with itself.
  const lastSha = state[key]?.sha;
  const merged = lastSha && (await git(['diff', '--quiet', lastSha, upstream, '--', '.arch'])).code === 0;
  const parent = tip.sha || (merged ? (await git(['rev-parse', upstream])).out : forkPoint);
  const committed = (await git(['diff', '--name-only', '--relative', forkPoint, head, '--', ...AGENT_CONFIG_PATHS])).stdout.split('\n');
  const paths = ['.arch', ...AGENT_CONFIG_PATHS.filter((path) => status.includes(path) || committed.includes(path))];

  const snapshot = async (from: string, file: string) => {
    const env = { GIT_INDEX_FILE: file };
    const read = await git(['read-tree', from], env);
    if (read.code !== 0) return { error: read.stderr };
    // git refuses a path that matches nothing, e.g. `.arch` in a project that has none yet.
    const known = await Promise.all(paths.map(async (path) =>
      (await exists(join(cwd, path))) || (await git(['ls-tree', '--name-only', from, '--', path])).out !== ''));
    const present = paths.filter((_, i) => known[i]);
    const added = present.length ? await git(['add', '-A', '--', ...present], env) : null;
    if (added && added.code !== 0) return { error: added.stderr };
    return { env, tree: (await git(['write-tree'], env)).out };
  };
  const built = await snapshot(parent, index);
  if ('error' in built) return fail(explain('git add', built.error!));
  const treeOf = async (ref: string) => (await git(['rev-parse', '--verify', `${ref}^{tree}`])).out;
  const nothing = async () => {
    const left = await stranded(git, runner, cwd);
    return fail(`Nada para publicar: .arch/ e configurações MCP não têm mudanças.${left ? ` Há uma publicação não enviada na branch "${left}": troque para ela e publique.` : ''}`);
  };
  const unchanged = built.tree === (await treeOf(parent));
  if (unchanged && !tip.sha) return nothing();
  // Starting from a merged PR, a file the folder never brought up to date would be sent back to its old version.
  if (!tip.sha && parent !== forkPoint) {
    const changed = async (to: string) => (await git(['diff', '--name-only', '--no-renames', forkPoint, to, '--', ...paths])).out.split('\n').filter(Boolean);
    const here = new Set(await changed(built.tree!));
    const behind = (await changed(upstream)).filter((file) => !here.has(file));
    const older = behind.slice(0, 5).join(', ') + (behind.length > 5 ? ` (+${behind.length - 5})` : '');
    if (!here.size) return behind.length
      ? fail(`Nada para publicar: sua pasta está mais antiga que a "${base}" (${older}). O Pull traz de volta a versão juntada desses arquivos; se você quer a anterior, volte-os de novo depois do Pull e publique.`)
      : nothing();
    if (behind.length) return fail(`Sua pasta está mais antiga que a "${base}" (${older}). Faça Pull e publique de novo, para não desfazer o que já foi juntado. O Pull troca esses arquivos pela versão juntada (se você os voltou de propósito, volte-os de novo depois dele) e mantém suas outras mudanças sem commit.`);
  }

  let commit = unchanged ? parent : '';
  if (!commit && tip.sha) {
    // Commits added to the PR by others are kept; if they changed the architecture, overwriting them is not an option.
    const known = [state[key]?.sha, state[key]?.pending].filter(Boolean) as string[];
    const behind = (await git(['merge-base', '--is-ancestor', tip.sha, head])).code === 0 || known.includes(tip.sha);
    const untouched = !behind && known.length > 0 && (await git(['diff', '--quiet', known[0]!, tip.sha, '--', ...paths])).code === 0;
    if (!behind && !untouched) return fail(`A branch "${branch}" recebeu mudanças de arquitetura que não estão na sua pasta. Traga essas mudanças (ou junte o PR) antes de publicar, ou use outro nome de branch.`);
  }
  // Left behind by an attempt that committed and then failed to send: send that very commit.
  // Only a single-parent commit of ours: a merge would carry someone's whole side history with it.
  if (!commit && built.tree === (await treeOf(head)) && (await git(['log', '-1', '--format=%P %s'])).out.startsWith(`${parent} docs(arch): `)) commit = head;

  const prBase = (await git(['merge-base', parent, upstream])).out || parent;
  const describe = async (to: string) => {
    const after = await sideFromRef(runner, cwd, to);
    if ('error' in after) return `> Diff semântico indisponível: ${after.error}`;
    const hadArch = (await git(['cat-file', '-e', `${prBase}:./.arch/strukt.json`])).code === 0;
    const before = hadArch ? await sideFromRef(runner, cwd, prBase) : { label: base, data: newWorkspace(after.data.manifest.name) };
    if ('error' in before) return `> Diff semântico indisponível: ${before.error}`;
    return `### Mudanças de arquitetura\n\n${renderDiffMarkdown(diffWorkspaces({ ...before, label: base }, { ...after, label: WORKTREE }))}`;
  };

  if (!commit) {
    // The same commit hooks `git commit` would run, seeing what it would see: the current branch plus these files.
    const hookView = await snapshot(head, `${index}-hook`);
    if ('error' in hookView) return fail(explain('git add', hookView.error!));
    const message = `${index}-message`;
    await writeFile(message, `docs(arch): ${title}\n\n${options.body?.trim() ?? ''}\n`);
    // Hooks must see the PR's branch as the current one, as they would on a commit made there, while the person's
    // checkout and branches stay where they are.
    const view = `${index}-git`;
    const common = resolve(cwd, (await git(['rev-parse', '--git-common-dir'])).out);
    const top = (await git(['rev-parse', '--show-toplevel'])).out;
    const hookEnv = { ...hookView.env, GIT_DIR: view, GIT_WORK_TREE: top };
    const ref = `refs/heads/${branch}`;
    const copied = await hookGitDir(common, view, branch)
      .then(async () => (await git(['update-ref', ref, head], hookEnv)).code === 0, () => false);
    // When the copy cannot be made, publishing goes on with a folder that shares everything and borrows the branch.
    let borrowed = false;
    if (!copied) {
      await rm(view, { recursive: true, force: true });
      await mkdir(view);
      await writeFile(join(view, 'HEAD'), `ref: ${ref}\n`);
      await writeFile(join(view, 'commondir'), `${common}\n`);
      borrowed = (await git(['update-ref', ref, head, ''])).code === 0;
    }
    const stashed = async (env?: Record<string, string>) => (await git(['rev-parse', '--verify', '--quiet', 'refs/stash'], env)).out;
    const before = await stashed(hookEnv);
    try {
      for (const args of [['pre-commit'], ['commit-msg', '--', message]]) {
        let hook: CommandResult = await git(['hook', 'run', '--ignore-missing', ...args], hookEnv);
        // git < 2.36 has no `git hook`: run the hook file itself, when there is one.
        if (/'hook' is not a git command/.test(hook.stderr)) {
          const [name, , ...rest] = args;
          const file = resolve(cwd, (await git(['rev-parse', '--git-path', `hooks/${name}`])).out);
          const runnable = await access(file, constants.X_OK).then(() => true, () => false);
          hook = runnable ? await runner(file, rest, { cwd: top, env: hookEnv }) : { code: 0, stdout: '', stderr: '' };
        }
        if (hook.code !== 0) return fail(`O hook ${args[0]} do repositório recusou a publicação. Corrija o que ele apontou e publique de novo. Detalhe: ${`${hook.stdout}\n${hook.stderr}`.trim().slice(0, 600)}`);
      }
    } finally {
      // A hook that set work aside and never brought it back: keep it where the person can find it.
      if (borrowed) await git(['update-ref', '-d', ref, head]);
      const after = copied ? await stashed(hookEnv) : before;
      if (after && after !== before) await git(['stash', 'store', '-m', 'joinlet: guardado por um hook do repositório', after]);
    }
    // Hooks may format files; take what is on disk now.
    const final = await snapshot(parent, index);
    if ('error' in final) return fail(explain('git add', final.error!));
    const sign = (await git(['config', '--bool', 'commit.gpgsign'])).out === 'true' ? ['-S'] : [];
    const made = await git(['commit-tree', final.tree!, '-p', parent, ...sign, '-F', message]);
    if (made.code !== 0) return fail(explain('git commit', made.stderr));
    commit = made.out;
  }

  const section = await describe(commit);
  const previous = state[key]?.branch === branch ? state[key]! : undefined;
  state[key] = { branch, sha: previous?.sha, section: previous?.section, pending: commit };
  await writeState(gitDir, state);
  if (commit !== tip.sha) {
    const pushed = await git(['push', 'origin', `${commit}:refs/heads/${branch}`]);
    if (pushed.code !== 0) return fail(explain('git push', pushed.stderr));
  }
  state[key] = { branch, sha: commit, section: previous?.section };
  await writeState(gitDir, state);
  const written = async () => {
    state[key]!.section = section;
    await writeState(gitDir, state);
  };
  const block = `${SECTION_START}\n${section.trim()}\n${PR_MARKER}`;

  const conflict = (await git(['merge-tree', '--write-tree', upstream, commit])).code === 1;
  if (open) {
    // Only the generated block is replaced. Lines someone typed inside it are moved below it.
    const current = (open.body ?? '').replace(/\r\n/g, '\n');
    const from = current.indexOf(current.includes(SECTION_START) ? SECTION_START : HEADING);
    const end = from < 0 ? -1 : current.indexOf(PR_MARKER, from);
    let body = [current.trim(), block].filter(Boolean).join('\n\n');
    if (end >= 0) {
      const generated = new Set((previous?.section ?? (tip.sha ? await describe(tip.sha) : section)).split('\n'));
      const typed = current.slice(from, end).split('\n').filter((line) => line.trim() && line !== SECTION_START && !generated.has(line));
      body = `${current.slice(0, from)}${block}${typed.length ? `\n\n${typed.join('\n')}` : ''}${current.slice(end + PR_MARKER.length)}`;
    }
    const intro = options.body?.trim();
    if (intro && !body.includes(intro)) body = `${intro}\n\n${body}`;
    const edited = await gh(['pr', 'edit', open.url, '--body', body]);
    if (edited.code !== 0) return fail(`O commit foi enviado para o PR ${open.url}, mas a descrição não foi atualizada. Publique de novo para tentar. Detalhe: ${edited.stderr.trim().slice(0, 600)}`);
    await written();
    return { ok: true, url: open.url, branch, conflict };
  }
  const args = ['pr', 'create', '--base', base, '--head', branch, '--title', title, '--body', [options.body?.trim(), block].filter(Boolean).join('\n\n')];
  if (options.draft) args.push('--draft');
  const created = await gh(args);
  if (created.code !== 0) return fail(explain(`gh pr create (a branch "${branch}" já foi enviada)`, created.stderr));
  await written();
  return { ok: true, url: created.stdout.trim().split('\n').filter(Boolean).at(-1) ?? '', branch, conflict };
}

export interface PendingChange {
  status: string;
  path: string;
}

/**
 * What publishing would still send: uncommitted files and local commits no remote has, minus what already
 * matches the last publication from this branch. Offline: it only reads this repository.
 */
export async function pendingChanges(runner: CommandRunner, cwd: string): Promise<PendingChange[] | null> {
  const git = gitAt(runner, cwd);
  const scope = ['--', '.arch', ...AGENT_CONFIG_PATHS];
  const status = await runner('git', ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', ...scope], { cwd });
  if (status.code !== 0) return null;
  const found = new Map<string, string>();
  if ((await git(['for-each-ref', '--count=1', 'refs/remotes'])).out) {
    const log = await git(['-c', 'core.quotePath=false', 'log', '--name-status', '--no-renames', '--format=', 'HEAD', '--not', '--remotes', ...scope]);
    for (const line of log.stdout.split('\n')) {
      const [code, path] = line.split('\t');
      if (path) found.set(path, code!);
    }
  }
  for (const entry of status.stdout.split('\0').filter(Boolean)) found.set(entry.slice(3), entry.slice(0, 2).trim() || '?');
  const changes = [...found].map(([path, code]) => ({ status: code, path }));
  const gitDir = (await git(['rev-parse', '--absolute-git-dir'])).out;
  const sha = gitDir ? (await readState(gitDir))[(await git(['branch', '--show-current'])).out || 'HEAD']?.sha : undefined;
  if (!sha || !changes.length) return changes;
  // Two processes however many files: this runs on every poll of the panel.
  const sent = new Map<string, string>();
  for (const entry of (await git(['ls-tree', '-r', '-z', '--full-name', sha, ...scope])).stdout.split('\0').filter(Boolean)) {
    const [meta, path] = entry.split('\t');
    sent.set(path!, meta!.split(' ')[2]!);
  }
  const top = (await git(['rev-parse', '--show-toplevel'])).out;
  const here = await Promise.all(changes.map(async ({ path }) => ((await exists(join(top, path))) ? path : null)));
  const present = here.filter((path): path is string => path !== null);
  const hashes = present.length ? (await git(['hash-object', '--', ...present.map((path) => join(top, path))])).out.split('\n') : [];
  const local = new Map(present.map((path, i) => [path, hashes[i]]));
  return changes.filter(({ path }) => sent.get(path) !== local.get(path));
}

/** The open PR this checkout published from the current branch, and whether a publication is running now. */
export async function publishState(runner: CommandRunner, cwd: string): Promise<{ pr: { url: string; conflict: boolean } | null; publishing: boolean; stranded: string | null }> {
  const git = gitAt(runner, cwd);
  const gitDir = (await git(['rev-parse', '--absolute-git-dir'])).out;
  if (!gitDir) return { pr: null, publishing: false, stranded: null };
  const publishing = await publishingNow(gitDir);
  const current = (await git(['branch', '--show-current'])).out;
  const state = await readState(gitDir);
  const key = current || 'HEAD';
  const branch = state[key]?.branch ?? (current.startsWith('strukt/') ? current : undefined);
  const prs = branch ? await prsOf(runner, cwd, branch) : [];
  if ('error' in prs) return { pr: null, publishing, stranded: null };
  const open = prs.find((pr) => pr.state === 'OPEN');
  // Closed without merging: what was sent is not in the project, so it counts as pending again.
  if (!open && !publishing && state[key]?.sha && prs[0]?.state === 'CLOSED') {
    delete state[key];
    await writeState(gitDir, state);
  }
  return { pr: open ? { url: open.url, conflict: open.mergeable === 'CONFLICTING' } : null, publishing, stranded: await stranded(git, runner, cwd) };
}

export interface PrCommentOptions {
  runner: CommandRunner;
  cwd: string;
  base: string;
  head: string;
  /** PR number; defaults to the PR of the current branch. */
  pr?: string;
  /** Link to the CI run that holds the `strukt-diff` artifact (visual SVG diff); supplied explicitly by the workflow. */
  artifactUrl?: string;
}

/** Plain https links only (no query, fragment, spaces or markdown/HTML metacharacters): the URL goes into a comment body. */
const ARTIFACT_URL = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~%/-]*)?$/;

export type PrCommentResult = { ok: true; action: 'created' | 'updated'; url: string } | { ok: false; error: string };

/** Posts (or updates) the semantic diff comment on a PR; idempotent through `DIFF_MARKER`. */
export async function prComment(options: PrCommentOptions): Promise<PrCommentResult> {
  const { runner, cwd } = options;
  if (options.artifactUrl !== undefined && !ARTIFACT_URL.test(options.artifactUrl)) {
    return { ok: false, error: '--artifact-url precisa ser um link https simples (sem parâmetros, espaços ou caracteres especiais).' };
  }
  const gh = (args: readonly string[]) => runner('gh', args, { cwd });
  const repo = await gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
  if (repo.code !== 0 || !repo.stdout.trim()) return { ok: false, error: `Não foi possível consultar o PR. Confira \`gh auth status\` e a conexão. Detalhe: ${repo.stderr.trim()}` };
  const nameWithOwner = repo.stdout.trim();

  let pr = options.pr;
  if (!pr) {
    const view = await gh(['pr', 'view', '--json', 'number', '--jq', '.number']);
    if (view.code !== 0 || !view.stdout.trim()) return { ok: false, error: `Não foi possível consultar o PR. Confira \`gh auth status\` e a conexão. Detalhe: ${view.stderr.trim()}` };
    pr = view.stdout.trim();
  }
  const diff = await diffRefs(runner, cwd, options.base, options.head);
  if (!diff.ok) return { ok: false, error: diff.error };
  const visual = options.artifactUrl && diff.result.diagrams.some((d) => anyChange(d.changes))
    ? `\n\nDiff visual: veja o artefato \`strukt-diff\` desta execução ([abrir execução](${options.artifactUrl})).`
    : '';
  const body = `${renderDiffMarkdown(diff.result)}${visual}\n\n${DIFF_MARKER}`;
  const url = `https://github.com/${nameWithOwner}/pull/${pr}`;

  const existing = await gh(['api', `repos/${nameWithOwner}/issues/${pr}/comments`, '--paginate', '--jq', `.[] | select(.body | contains("${DIFF_MARKER}")) | .id`]);
  const id = existing.stdout.trim().split('\n').filter(Boolean)[0];
  if (id) {
    const updated = await gh(['api', '-X', 'PATCH', `repos/${nameWithOwner}/issues/comments/${id}`, '-f', `body=${body}`]);
    if (updated.code !== 0) return { ok: false, error: `Não foi possível atualizar o comentário: ${updated.stderr.trim()}` };
    return { ok: true, action: 'updated', url };
  }
  const created = await gh(['api', `repos/${nameWithOwner}/issues/${pr}/comments`, '-f', `body=${body}`]);
  if (created.code !== 0) return { ok: false, error: `Não foi possível comentar no PR: ${created.stderr.trim()}` };
  return { ok: true, action: 'created', url };
}

export type PrStatusResult = { ok: true; text: string } | { ok: false; error: string };

/** Read-only summary of a PR: state, review decision, mergeability and checks. */
export async function prStatus(runner: CommandRunner, cwd: string, pr?: string): Promise<PrStatusResult> {
  const git = gitAt(runner, cwd);
  const gitDir = pr ? '' : (await git(['rev-parse', '--absolute-git-dir'])).out;
  const published = gitDir ? (await readState(gitDir))[(await git(['branch', '--show-current'])).out || 'HEAD']?.branch : undefined;
  const ref = pr ?? published;
  const args = ['pr', 'view', ...(ref ? [ref] : []), '--json', 'url,state,isDraft,reviewDecision,mergeable,statusCheckRollup'];
  const res = await runner('gh', args, { cwd });
  if (res.code !== 0) return { ok: false, error: `Não foi possível consultar o PR. Confira \`gh auth status\` e a conexão. Detalhe: ${res.stderr.trim()}` };
  let data: {
    url: string;
    state: string;
    isDraft: boolean;
    reviewDecision: string | null;
    mergeable: string;
    statusCheckRollup?: { conclusion?: string; status?: string; name?: string; context?: string }[];
  };
  try {
    data = JSON.parse(res.stdout);
  } catch {
    return { ok: false, error: 'Resposta inesperada do gh pr view.' };
  }
  const checks = (data.statusCheckRollup ?? []).map((check) => `${check.name ?? check.context ?? 'check'}: ${check.conclusion ?? check.status ?? '?'}`);
  return {
    ok: true,
    text: [
      `PR ${data.url}`,
      `estado: ${data.state}${data.isDraft ? ' (rascunho)' : ''}`,
      `review: ${data.reviewDecision ?? 'pendente'}`,
      `merge: ${data.mergeable === 'CONFLICTING' ? 'em conflito com a branch de destino. Abra o PR no GitHub e use "Resolve conflicts".' : data.mergeable === 'MERGEABLE' ? 'sem conflitos' : 'o GitHub ainda está calculando; consulte de novo'}`,
      ...(checks.length ? ['checks:', ...checks.map((check) => `  ${check}`)] : ['checks: (nenhum)']),
    ].join('\n'),
  };
}
