import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pendingChanges, prComment, prStatus, publish, publishState } from './publish';
import { fakeRunner, publishRepo, when } from './testing';

const dirs: string[] = [];
async function tempWorkspace(diagram: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'strukt-git-'));
  dirs.push(root);
  const files: Record<string, string> = {
    'strukt.json': `${JSON.stringify({ version: 1, name: 'Loja', diagrams: [{ slug: 'a', title: 'A' }], docs: [], sketches: [] }, null, 2)}\n`,
    'diagrams/a.strukt.json': diagram,
  };
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, '.arch', path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, text, 'utf8');
  }
  return root;
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const nodeJson = (...ids: string[]) => `${JSON.stringify({ version: 1, nodes: ids.map((id) => ({ id })), connections: [] }, null, 2)}\n`;

/** A ref's `.arch/` tree: manifest + one diagram. */
const treeOf = (diagram: string) => ({
  'strukt.json': `${JSON.stringify({ version: 1, name: 'Loja', diagrams: [{ slug: 'a', title: 'A' }], docs: [], sketches: [] }, null, 2)}\n`,
  'diagrams/a.strukt.json': diagram,
});

const manifest = `${JSON.stringify({ version: 1, name: 'Loja', diagrams: [{ slug: 'a', title: 'A' }], docs: [], sketches: [] }, null, 2)}\n`;
const withArch = (...ids: string[]) => ({ '.arch/strukt.json': manifest, '.arch/diagrams/a.strukt.json': nodeJson(...ids) });

function project(files: Record<string, string> = withArch('API')) {
  const repo = publishRepo(files);
  dirs.push(repo.home);
  return repo;
}
const edit = (repo: ReturnType<typeof project>, ...ids: string[]) => repo.write('.arch/diagrams/a.strukt.json', nodeJson(...ids));
const send = (repo: ReturnType<typeof project>, extra: { branch?: string; title?: string; body?: string } = {}) => publish({ runner: repo.runner, cwd: repo.dir, title: 'Cache', ...extra });
const opened = async (result: ReturnType<typeof send>) => {
  const done = await result;
  if (!done.ok) throw new Error(done.error);
  return done;
};
const failed = async (result: ReturnType<typeof send>) => {
  const done = await result;
  if (done.ok) throw new Error('publicou quando devia falhar');
  return done.error;
};
const onRemote = (repo: ReturnType<typeof project>, branch: string, path = '.arch/diagrams/a.strukt.json') => repo.sh(repo.origin, 'show', `${branch}:${path}`);
const commitsOver = (repo: ReturnType<typeof project>, branch: string) => repo.sh(repo.origin, 'rev-list', '--count', `main..${branch}`);
const snapshotOf = (repo: ReturnType<typeof project>) => [repo.git('rev-parse', 'HEAD'), repo.git('branch', '--show-current'), repo.git('status', '--porcelain'), repo.git('diff', '--cached'), repo.git('branch', '--list')];

describe('publish', { timeout: 30_000 }, () => {
  it('opens a PR with only the architecture, leaving branch, work tree and index as they were', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    repo.write('src/app.ts', 'work in progress\n');
    repo.write('staged.txt', 'ready for the next commit\n');
    repo.git('add', 'staged.txt');
    const before = snapshotOf(repo);
    const done = await opened(send(repo));
    expect(done).toMatchObject({ url: 'https://github.com/x/y/pull/1', conflict: false, branch: expect.stringMatching(/^strukt\/cache-\d{8}-\d{6}$/) });
    expect(snapshotOf(repo)).toEqual(before);
    expect(repo.sh(repo.origin, 'diff', '--name-only', 'main', done.branch)).toBe('.arch/diagrams/a.strukt.json');
    expect(repo.prs[0]!.body).toContain('- Adicionados: `Cache`');
    expect(repo.prs[0]!.body).toContain('<!-- strukt:pr -->');
    expect(await pendingChanges(repo.runner, repo.dir)).toEqual([]);
  });

  it('describes the architecture in the first PR of a project', async () => {
    const repo = project({});
    for (const [path, text] of Object.entries(withArch('API', 'DB'))) repo.write(path, text);
    await opened(send(repo));
    expect(repo.prs[0]!.body).toContain('`API`');
    expect(repo.prs[0]!.body).not.toContain('indisponível');
  });

  it('updates the open PR instead of opening another', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    const first = await opened(send(repo));
    edit(repo, 'API', 'Cache', 'Fila');
    expect(await pendingChanges(repo.runner, repo.dir)).toHaveLength(1);
    const second = await opened(send(repo, { title: 'Outro título' }));
    expect(second).toMatchObject({ url: first.url, branch: first.branch });
    expect(repo.prs).toHaveLength(1);
    expect(commitsOver(repo, first.branch)).toBe('2');
    expect(onRemote(repo, first.branch)).toContain('Fila');
    expect(repo.prs[0]!.body).toContain('Fila');
    // Nothing new: same PR, no new commit.
    expect((await opened(send(repo))).url).toBe(first.url);
    expect(commitsOver(repo, first.branch)).toBe('2');
  });

  it.each([
    ['git push', 'ssh: Could not resolve hostname github.com', /Sem conexão/],
    ['git push', 'git@github.com: Permission denied (publickey).', /Sem permissão/],
    ['git push', 'remote: error: GH006: Protected branch update failed', /protegida/],
    ['git fetch', 'fatal: unable to access: Could not resolve host', /Sem conexão/],
    ['gh pr create', 'error connecting to api.github.com', /Sem conexão/],
  ])('%s failing is explained, changes nothing locally and can be repeated', async (step, stderr, message) => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    const before = snapshotOf(repo);
    repo.fail(step, stderr);
    expect(await failed(send(repo))).toMatch(message);
    expect(snapshotOf(repo)).toEqual(before);
    expect(await pendingChanges(repo.runner, repo.dir)).toHaveLength(step === 'gh pr create' ? 0 : 1);
    const done = await opened(send(repo));
    expect(repo.prs).toHaveLength(1);
    expect(commitsOver(repo, done.branch)).toBe('1');
  });

  it('gets someone out of the state the previous version left after a failed push, reusing that commit', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    repo.git('switch', '-q', '-c', 'strukt/cache-20260101-000000');
    repo.git('add', '.arch');
    repo.git('commit', '-qm', 'docs(arch): Cache');
    const stuck = repo.git('rev-parse', 'HEAD');
    expect(await pendingChanges(repo.runner, repo.dir)).toEqual([{ status: 'M', path: '.arch/diagrams/a.strukt.json' }]);
    const done = await opened(send(repo));
    expect(done.branch).toBe('strukt/cache-20260101-000000');
    expect(repo.sh(repo.origin, 'rev-parse', done.branch)).toBe(stuck);
    expect(await pendingChanges(repo.runner, repo.dir)).toEqual([]);
  });

  it('keeps commits others added to the PR, and refuses to overwrite their architecture changes', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    const { branch } = await opened(send(repo));
    const other = join(repo.home, 'other');
    repo.sh(repo.home, 'clone', '-q', '-b', branch, repo.origin, other);
    const push = (path: string, text: string) => {
      repo.write(path, text, other);
      repo.sh(other, 'add', '-A');
      repo.sh(other, '-c', 'user.name=Outra', '-c', 'user.email=outra@example.test', 'commit', '-qm', 'outra pessoa');
      repo.sh(other, 'push', '-q');
    };
    push('review.txt', 'ok\n');
    edit(repo, 'API', 'Cache', 'Fila');
    await opened(send(repo));
    expect(onRemote(repo, branch, 'review.txt')).toBe('ok');
    expect(onRemote(repo, branch)).toContain('Fila');
    repo.sh(other, 'pull', '-q');
    push('.arch/diagrams/a.strukt.json', nodeJson('API', 'Deles'));
    edit(repo, 'API', 'Meu');
    expect(await failed(send(repo))).toMatch(/recebeu mudanças de arquitetura/);
    expect(onRemote(repo, branch)).toContain('Deles');
  });

  it('starts a new PR once the previous one is merged', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    const first = await opened(send(repo));
    repo.sh(repo.origin, 'update-ref', 'refs/heads/main', first.branch);
    repo.prs[0]!.state = 'MERGED';
    edit(repo, 'API', 'Cache', 'Fila');
    const second = await opened(send(repo, { title: 'Fila' }));
    expect(second.url).not.toBe(first.url);
    expect(second.conflict).toBe(false);
    expect(repo.sh(repo.origin, 'diff', 'main', second.branch)).toContain('Fila');
  });

  it('says when the PR conflicts with the base branch', async () => {
    const repo = project();
    const other = join(repo.home, 'other');
    repo.sh(repo.home, 'clone', '-q', repo.origin, other);
    repo.write('.arch/diagrams/a.strukt.json', nodeJson('Deles'), other);
    repo.sh(other, '-c', 'user.name=Outra', '-c', 'user.email=outra@example.test', 'commit', '-qam', 'outra pessoa');
    repo.sh(other, 'push', '-q');
    edit(repo, 'Meu');
    expect((await opened(send(repo))).conflict).toBe(true);
  });

  it('runs the commit hooks and changes nothing when one refuses', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    repo.write('.git/hooks/pre-commit', '#!/bin/sh\necho "segredo encontrado" >&2\nexit 1\n');
    chmodSync(join(repo.dir, '.git/hooks/pre-commit'), 0o755);
    const before = snapshotOf(repo);
    expect(await failed(send(repo))).toMatch(/hook pre-commit[^]*segredo encontrado/);
    expect(snapshotOf(repo)).toEqual(before);
    expect(repo.prs).toHaveLength(0);
  });

  it('still runs the hooks on a git too old for `git hook`', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    repo.write('.git/hooks/pre-commit', '#!/bin/sh\necho "segredo encontrado" >&2\nexit 1\n');
    chmodSync(join(repo.dir, '.git/hooks/pre-commit'), 0o755);
    const old: typeof repo.runner = (command, args, options) =>
      args[0] === 'hook' ? Promise.resolve({ code: 1, stdout: '', stderr: "git: 'hook' is not a git command." }) : repo.runner(command, args, options);
    const run = () => publish({ runner: old, cwd: repo.dir, title: 'Cache' });
    expect(await failed(run())).toMatch(/hook pre-commit[^]*segredo encontrado/);
    rmSync(join(repo.dir, '.git/hooks/pre-commit'));
    await opened(run());
  });

  it('names the elements in the PR body, not their generated ids', async () => {
    const repo = project();
    repo.write('.arch/diagrams/a.strukt.json', JSON.stringify({ version: 1, nodes: [{ id: 'repo_1f', label: 'loja-api' }], connections: [] }) + '\n');
    await opened(send(repo));
    expect(repo.prs[0]!.body).toContain('`loja-api`');
    expect(repo.prs[0]!.body).not.toContain('repo_1f');
  });

  const hook = (repo: ReturnType<typeof project>, body: string) => {
    repo.write('.git/hooks/pre-commit', `#!/bin/sh\n${body}\n`);
    chmodSync(join(repo.dir, '.git/hooks/pre-commit'), 0o755);
  };

  it('runs hooks as if on the PR branch, so one that forbids commits on main lets it through', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    hook(repo, '[ "$(git symbolic-ref --short HEAD)" = main ] && exit 1\ngit rev-parse --abbrev-ref HEAD > "$(git rev-parse --show-toplevel)/.git/seen"');
    const done = await opened(send(repo));
    expect(readFileSync(join(repo.dir, '.git/seen'), 'utf8').trim()).toBe(done.branch);
    expect(repo.git('branch', '--show-current')).toBe('main');
    expect(repo.git('branch', '--list', done.branch)).toBe('');
  });

  it('keeps the folder as it was when a hook stashes unstaged work, the way lint-staged and pre-commit do', async () => {
    const repo = project();
    repo.write('README.md', '# Loja\nainda escrevendo\n');
    edit(repo, 'API', 'Cache');
    repo.git('add', 'README.md');
    repo.write('README.md', '# Loja\nainda escrevendo\nmais uma linha\n');
    const before = snapshotOf(repo);
    hook(repo, 'patch="$(git rev-parse --git-common-dir)/patch"\ngit diff --binary > "$patch"\ngit checkout -q -- .\ngit stash create >/dev/null\n[ -s "$patch" ] && git apply "$patch"\nexit 0');
    await opened(send(repo));
    expect(snapshotOf(repo)).toEqual(before);
  });

  it('refuses while a merge or a rebase is unfinished, and with conflicted files', async () => {
    const repo = project();
    repo.git('switch', '-q', '-c', 'outra');
    edit(repo, 'Fila');
    repo.git('commit', '-qam', 'outra');
    repo.git('switch', '-q', 'main');
    edit(repo, 'Cache');
    repo.git('commit', '-qam', 'minha');
    for (const command of ['merge', 'rebase']) {
      expect(() => repo.git(command, 'outra')).toThrow();
      expect(await failed(send(repo))).toContain(`git ${command} --continue`);
      repo.git(command, '--abort');
    }
    expect(repo.prs).toHaveLength(0);
  });

  it('does not send back the old architecture after the merged files are discarded without a pull', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    const done = await opened(send(repo));
    repo.sh(repo.origin, 'update-ref', 'refs/heads/main', done.branch);
    repo.prs[0]!.state = 'MERGED';
    repo.git('checkout', '--', '.arch');
    expect(await failed(send(repo))).toMatch(/Nada para publicar/);
    repo.write('.arch/docs/nova.md', '# Nova\n');
    expect(await failed(send(repo))).toMatch(/mais antiga[^]*Pull/);
    expect(repo.prs).toHaveLength(1);
  });

  it('says what a pull brings when the only change left is a file taken back', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    const done = await opened(send(repo));
    repo.sh(repo.origin, 'update-ref', 'refs/heads/main', done.branch);
    repo.prs[0]!.state = 'MERGED';
    repo.git('checkout', '--', '.arch');
    expect(await failed(send(repo))).toMatch(/Nada para publicar[^]*a\.strukt\.json[^]*Pull traz de volta a versão juntada/);
  });

  it('names only the first files of an old folder and says how many more there are', async () => {
    const repo = project();
    for (let n = 1; n <= 8; n++) repo.write(`.arch/docs/n${n}.md`, '# N\n');
    const done = await opened(send(repo));
    repo.sh(repo.origin, 'update-ref', 'refs/heads/main', done.branch);
    repo.prs[0]!.state = 'MERGED';
    for (let n = 1; n <= 8; n++) await rm(join(repo.dir, `.arch/docs/n${n}.md`));
    expect(await failed(send(repo))).toMatch(/\(\.arch\/docs\/n1\.md(, [^,]+){4} \(\+3\)\)/);
  });

  it('never lets a hook write to a branch of the person, and leaves no branch behind while it runs', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    repo.git('branch', 'meu-pr');
    const first = await opened(send(repo, { branch: 'strukt/um' }));
    // The person has a local branch with the PR's name, at a commit of their own.
    repo.git('switch', '-q', '-c', first.branch);
    repo.git('commit', '-q', '--allow-empty', '-m', 'meu');
    const mine = repo.git('rev-parse', 'HEAD');
    repo.git('switch', '-q', 'main');
    edit(repo, 'API', 'Cache', 'Fila');
    const seen = join(repo.home, 'seen');
    repo.write('.git/hooks/pre-commit', `#!/bin/sh\n{ git symbolic-ref HEAD; git rev-parse HEAD; env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE git -C "${repo.dir}" for-each-ref --format='%(refname) %(objectname)' refs/heads; } > "${seen}"\ngit commit -q --no-verify --allow-empty -m do-hook\n`);
    chmodSync(join(repo.dir, '.git/hooks/pre-commit'), 0o755);
    const branches = repo.git('for-each-ref', 'refs/heads');
    await opened(send(repo, { branch: first.branch }));
    const [ref, head, ...during] = readFileSync(seen, 'utf8').trim().split('\n');
    expect(ref).toBe(`refs/heads/${first.branch}`);
    expect(head).toBe(repo.git('rev-parse', 'main'));
    // A process killed here would leave the branches exactly like this: as the person had them.
    expect(during).toContain(`refs/heads/${first.branch} ${mine}`);
    expect(repo.git('for-each-ref', 'refs/heads')).toBe(branches);
    // Removing the throwaway git folder never follows its links into the real one.
    expect(readFileSync(join(repo.dir, '.git/hooks/pre-commit'), 'utf8')).toContain('do-hook');
  });

  it('publishes with the socket of the file system monitor inside the git folder', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    // What `core.fsmonitor=true` leaves there.
    const socket = createServer();
    const cwd = process.cwd();
    process.chdir(join(repo.dir, '.git'));
    await new Promise<void>((resolve) => socket.listen('fsmonitor--daemon.ipc', resolve));
    process.chdir(cwd);
    hook(repo, 'exit 0');
    try { await opened(send(repo)); } finally { socket.close(); }
  });

  it('runs the hooks of a hooks folder that is a link', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    rmSync(join(repo.dir, '.git/hooks'), { recursive: true, force: true });
    mkdirSync(join(repo.home, 'meus-hooks'));
    symlinkSync(join(repo.home, 'meus-hooks'), join(repo.dir, '.git/hooks'));
    hook(repo, 'echo "pelo link" >&2\nexit 1');
    expect(await failed(send(repo))).toMatch(/hook pre-commit[^]*pelo link/);
    hook(repo, 'exit 0');
    await opened(send(repo));
  });

  it('still publishes when the throwaway git folder cannot be made', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    repo.write('.git/ilegivel', 'x');
    chmodSync(join(repo.dir, '.git/ilegivel'), 0o000);
    hook(repo, 'exit 0');
    const done = await opened(send(repo));
    expect(repo.git('branch', '--list', done.branch)).toBe('');
  });

  it('never takes a merge commit, or any commit that is not its own, along with the PR', async () => {
    const repo = project();
    repo.git('switch', '-q', '-c', 'lado');
    repo.write('segredo.txt', 'x');
    repo.git('add', 'segredo.txt');
    repo.git('commit', '-qm', 'segredo');
    repo.git('rm', '-q', 'segredo.txt');
    edit(repo, 'API', 'Cache');
    repo.git('commit', '-qam', 'tira segredo');
    repo.git('switch', '-q', 'main');
    repo.git('merge', '-q', '--no-ff', '-m', 'docs(arch): junta', 'lado');
    const done = await opened(send(repo));
    expect(repo.sh(repo.origin, 'log', '--format=%s', `main..${done.branch}`).split('\n')).toEqual(['docs(arch): Cache']);
  });

  it('keeps what people wrote in the PR description, and says when it cannot be updated', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    await opened(send(repo, { body: 'Por quê' }));
    repo.prs[0]!.body = `${repo.prs[0]!.body.replace('<!-- strukt:pr -->', '- [ ] dentro\r\n<!-- strukt:pr -->')}\r\n\r\nNota depois`;
    edit(repo, 'API', 'Cache', 'Fila');
    repo.fail('gh pr edit', 'boom');
    expect(await failed(send(repo))).toMatch(/descrição não foi atualizada[^]*boom/);
    await opened(send(repo));
    const body = repo.prs[0]!.body;
    expect(body).toContain('Por quê');
    expect(body).toContain('- [ ] dentro');
    expect(body).toContain('Nota depois');
    expect(body).toContain('Fila');
    expect(body.match(/### Mudanças de arquitetura/g)).toHaveLength(1);
    expect(body.match(/Adicionados:/g)).toHaveLength(1);
  });

  it('counts a sent deletion and a staged rename as sent', async () => {
    const repo = project();
    repo.write('.arch/docs/a.md', '# A\n');
    repo.write('.arch/docs/b.md', '# B\n');
    repo.git('add', '.arch');
    repo.git('commit', '-qm', 'docs');
    repo.git('push', '-q', 'origin', 'main');
    repo.git('rm', '-q', '.arch/docs/a.md');
    repo.git('mv', '.arch/docs/b.md', '.arch/docs/c.md');
    expect((await pendingChanges(repo.runner, repo.dir))!.map((c) => c.path).sort()).toEqual(['.arch/docs/a.md', '.arch/docs/b.md', '.arch/docs/c.md']);
    await opened(send(repo));
    expect(await pendingChanges(repo.runner, repo.dir)).toEqual([]);
  });

  it('points at a publication the previous version committed and never sent', async () => {
    const repo = project();
    repo.git('switch', '-q', '-c', 'strukt/antiga');
    edit(repo, 'API', 'Cache');
    repo.git('commit', '-qam', 'docs(arch): Antiga');
    repo.git('switch', '-q', 'main');
    expect(await publishState(repo.runner, repo.dir)).toMatchObject({ stranded: 'strukt/antiga' });
    expect(await failed(send(repo))).toContain('"strukt/antiga"');
    repo.git('switch', '-q', 'strukt/antiga');
    expect(await opened(send(repo))).toMatchObject({ branch: 'strukt/antiga' });
    repo.git('switch', '-q', 'main');
    expect(await publishState(repo.runner, repo.dir)).toMatchObject({ stranded: null });
  });

  it('says there is nothing to publish in a project without .arch', async () => {
    const repo = publishRepo({ 'README.md': '# Loja\n' });
    expect(await failed(send(repo))).toMatch(/Nada para publicar/);
  });

  it('publishes from a detached HEAD and from a git worktree without moving either', async () => {
    const repo = project();
    repo.git('switch', '-q', '--detach');
    edit(repo, 'API', 'Cache');
    await opened(send(repo, { branch: 'docs/solta' }));
    expect(repo.git('branch', '--show-current')).toBe('');
    const tree = join(repo.home, 'worktree');
    repo.git('worktree', 'add', '-q', '-b', 'outra', tree, 'main');
    repo.write('.arch/diagrams/a.strukt.json', nodeJson('API', 'Fila'), tree);
    const done = await opened(publish({ runner: repo.runner, cwd: tree, title: 'Fila' }));
    expect(repo.sh(tree, 'branch', '--show-current')).toBe('outra');
    expect(onRemote(repo, done.branch)).toContain('Fila');
  });

  it('runs one publication at a time per folder', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    const results = await Promise.all([send(repo), send(repo)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toMatchObject({ error: expect.stringContaining('em andamento') });
    expect(repo.prs).toHaveLength(1);
  });

  it('refuses without changes, without a git identity, with a bad or taken branch name, and on the default branch', async () => {
    const repo = project();
    expect(await failed(send(repo))).toMatch(/Nada para publicar/);
    edit(repo, 'API', 'Cache');
    expect(await failed(send(repo, { branch: 'minha branch' }))).toMatch(/Nome de branch inválido/);
    expect(await failed(send(repo, { branch: 'main' }))).toMatch(/não publica direto/);
    repo.git('branch', 'ocupada');
    expect(await failed(send(repo, { branch: 'ocupada' }))).toMatch(/já existe/);
    repo.fail('git commit-tree', 'Author identity unknown');
    expect(await failed(send(repo))).toMatch(/user\.email/);
  });

  it('keeps the merge state readable and finds the PR without being on its branch', async () => {
    const repo = project();
    edit(repo, 'API', 'Cache');
    await opened(send(repo));
    repo.prs[0]!.mergeable = 'CONFLICTING';
    expect(await prStatus(repo.runner, repo.dir)).toMatchObject({ ok: true, text: expect.stringContaining('merge: em conflito') });
    expect(await publishState(repo.runner, repo.dir)).toEqual({ pr: { url: repo.prs[0]!.url, conflict: true }, publishing: false, stranded: null });
    repo.prs[0]!.state = 'CLOSED';
    expect(await publishState(repo.runner, repo.dir)).toEqual({ pr: null, publishing: false, stranded: null });
    expect(await pendingChanges(repo.runner, repo.dir)).toHaveLength(1);
  });

  it('explains when gh is missing or not authenticated', async () => {
    const repo = project();
    repo.fail('gh auth', 'not logged in');
    expect(await failed(send(repo))).toContain('gh auth login');
  });
});

describe('prComment', () => {
  const options = { base: 'main', head: 'feature', pr: '7' };

  it('creates the comment when there is none and includes the marker', async () => {
    const cwd = await tempWorkspace(nodeJson('API'));
    const calls: { cmd: string; args: readonly string[] }[] = [];
    const runner = fakeRunner({
      calls,
      files: { main: treeOf(nodeJson('API')), feature: treeOf(nodeJson('API', 'Cache')) },
      responses: [
        { when: when('gh', 'repo'), result: { code: 0, stdout: 'x/y\n', stderr: '' } },
        { when: when('gh', 'api'), result: { code: 0, stdout: '\n', stderr: '' } },
      ],
    });
    expect(await prComment({ runner, cwd, ...options })).toEqual({ ok: true, action: 'created', url: 'https://github.com/x/y/pull/7' });
    const post = calls.filter((call) => call.args[0] === 'api').at(-1)!;
    expect(post.args.join(' ')).toContain('repos/x/y/issues/7/comments');
    expect(post.args.join(' ')).toContain('<!-- strukt:diff -->');
    expect(post.args.join(' ')).toContain('Adicionados: `Cache`');
  });

  it('updates the existing comment (idempotent)', async () => {
    const cwd = await tempWorkspace(nodeJson('API'));
    const calls: { cmd: string; args: readonly string[] }[] = [];
    const runner = fakeRunner({
      calls,
      files: { main: treeOf(nodeJson('API')), feature: treeOf(nodeJson('API', 'Cache')) },
      responses: [
        { when: when('gh', 'repo'), result: { code: 0, stdout: 'x/y\n', stderr: '' } },
        { when: (cmd: string, args: readonly string[]) => cmd === 'gh' && args[0] === 'api' && args.includes('--paginate'), result: { code: 0, stdout: '123\n', stderr: '' } },
        { when: when('gh', 'api'), result: { code: 0, stdout: '', stderr: '' } },
      ],
    });
    expect(await prComment({ runner, cwd, ...options })).toEqual({ ok: true, action: 'updated', url: 'https://github.com/x/y/pull/7' });
    const patch = calls.filter((call) => call.args[0] === 'api').at(-1)!;
    expect(patch.args).toContain('-X');
    expect(patch.args).toContain('repos/x/y/issues/comments/123');
  });

  it('reports a missing ref', async () => {
    const cwd = await tempWorkspace(nodeJson('API'));
    const runner = fakeRunner({
      files: { feature: treeOf(nodeJson('API')) },
      responses: [{ when: when('gh', 'repo'), result: { code: 0, stdout: 'x/y\n', stderr: '' } }],
    });
    expect(await prComment({ runner, cwd, ...options })).toEqual({
      ok: false,
      error: 'Não foi possível ler .arch/ em "main" (ref inexistente ou sem workspace).',
    });
  });

  describe('artifact note', () => {
    const artifactUrl = 'https://github.com/x/y/actions/runs/99';
    const run = async (extra: object, files = { main: treeOf(nodeJson('API')), feature: treeOf(nodeJson('API', 'Cache')) }) => {
      const cwd = await tempWorkspace(nodeJson('API'));
      const calls: { cmd: string; args: readonly string[] }[] = [];
      const runner = fakeRunner({
        calls,
        files,
        responses: [
          { when: when('gh', 'repo'), result: { code: 0, stdout: 'x/y\n', stderr: '' } },
          { when: when('gh', 'api'), result: { code: 0, stdout: '\n', stderr: '' } },
        ],
      });
      const result = await prComment({ runner, cwd, ...options, ...extra });
      return { result, post: calls.filter((call) => call.args[0] === 'api').at(-1)?.args.join(' ') ?? '' };
    };

    it('mentions the strukt-diff artifact with the run link and keeps the marker', async () => {
      const { result, post } = await run({ artifactUrl });
      expect(result.ok).toBe(true);
      expect(post).toContain('Diff visual: veja o artefato `strukt-diff` desta execução');
      expect(post).toContain(`(${artifactUrl})`);
      expect(post.endsWith('<!-- strukt:diff -->')).toBe(true);
    });

    it('has no artifact note without --artifact-url', async () => {
      expect((await run({})).post).not.toContain('Diff visual');
    });

    it('has no artifact note when nothing changed in the diagrams', async () => {
      const same = { main: treeOf(nodeJson('API')), feature: treeOf(nodeJson('API')) };
      expect((await run({ artifactUrl }, same)).post).not.toContain('Diff visual');
    });

    it('refuses URLs that are not plain https links (markdown injection)', async () => {
      for (const bad of ['javascript:alert(1)', 'http://x.y/a', 'https://x.y/a) [click](https://evil', 'https://x.y/a b', 'not a url', 'https://x.y/<img>']) {
        const { result } = await run({ artifactUrl: bad });
        expect(result).toEqual({ ok: false, error: expect.stringContaining('--artifact-url') });
      }
    });
  });
});

it('never publishes the trash, which ignores itself', async () => {
  const repo = project();
  edit(repo, 'x', 'y');
  repo.write('.arch/.joinlet-trash/.gitignore', '*\n');
  repo.write('.arch/.joinlet-trash/a/docs/segredo.md', 'senha\n');
  const result = await opened(send(repo));
  expect(repo.git('ls-tree', '-r', '--name-only', `origin/${result.branch}`)).not.toContain('joinlet-trash');
});
