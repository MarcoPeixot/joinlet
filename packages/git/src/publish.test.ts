import { chmodSync, rmSync } from 'node:fs';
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
const send = (repo: ReturnType<typeof project>, extra: { branch?: string; title?: string } = {}) => publish({ runner: repo.runner, cwd: repo.dir, title: 'Cache', ...extra });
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
    expect(await publishState(repo.runner, repo.dir)).toEqual({ pr: { url: repo.prs[0]!.url, conflict: true }, publishing: false });
    repo.prs[0]!.state = 'CLOSED';
    expect(await publishState(repo.runner, repo.dir)).toEqual({ pr: null, publishing: false });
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
