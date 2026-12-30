import { withAccessPlan } from '@strukt/workspace/access-context';
import { BETA_PLAN } from '@strukt/workspace';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fakeRunner } from '@strukt/git/testing';
import { newWorkspace, workspaceFiles } from '@strukt/workspace';
import { createProcessRunner } from '@strukt/git';
import type { CommandRunner } from '@strukt/git';
import { afterEach, describe, expect, it } from 'vitest';
import { gitBranches, gitChanges, gitDiagramAtRef, gitDiff, gitHealth, gitPrStatus, gitPublish, gitStatus, initializeRepoWorkspace, updateGitWorktree, withGithubToken } from './git';
import { publishRepo } from '@strukt/git/testing';
import type { FakeCall } from '@strukt/git/testing';

const dirs: string[] = [];

it('refuses a 21-diagram browser import before creating any repository workspace files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'joinlet-beta-import-'));
  dirs.push(root);
  const data = newWorkspace('Beta');
  data.manifest.diagrams = Array.from({ length: 21 }, (_, i) => ({ slug: `d-${i}`, title: `D ${i}` }));
  expect(await withAccessPlan(BETA_PLAN, () => initializeRepoWorkspace(root, workspaceFiles(data)))).toMatchObject({ ok: false, code: 'DIAGRAM_LIMIT_REACHED' });
  expect(await stat(join(root, '.arch')).catch(() => null)).toBeNull();
});

async function tempRepo(diagram: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'strukt-server-git-'));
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

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const nodeJson = (...ids: string[]) => `${JSON.stringify({ version: 1, nodes: ids.map((id) => ({ id })), connections: [] }, null, 2)}\n`;

it('switches a clean worktree and fast-forwards its configured upstream without discarding edits', async () => {
  const source = await tempRepo(nodeJson('API'));
  const clone = await mkdtemp(join(tmpdir(), 'joinlet-git-clone-'));
  dirs.push(clone);
  const runner = createProcessRunner();
  const git = async (cwd: string, ...args: string[]) => {
    const result = await runner('git', args, { cwd });
    expect(result.code, result.stderr).toBe(0);
  };
  await git(source, 'init', '-b', 'main');
  const commit = (cwd: string, message: string) => git(cwd, '-c', 'user.name=Joinlet test', '-c', 'user.email=test@example.invalid', 'commit', '-m', message);
  await git(source, 'add', '.arch');
  await commit(source, 'Initial workspace');
  await git(clone, 'clone', '--', source, '.');
  await git(clone, 'branch', 'review');
  expect(await gitBranches(runner, clone)).toMatchObject({ branches: ['main', 'review'], current: 'main', upstream: 'origin/main' });
  await writeFile(join(clone, 'draft.txt'), 'Keep this file');
  expect(await updateGitWorktree(runner, clone, 'switch', 'main', 'review')).toMatchObject({ ok: false });
  expect(await readFile(join(clone, 'draft.txt'), 'utf8')).toBe('Keep this file');
  await rm(join(clone, 'draft.txt'));
  expect(await updateGitWorktree(runner, clone, 'switch', 'main', 'review')).toEqual({ ok: true });
  expect(await updateGitWorktree(runner, clone, 'switch', 'main', 'review')).toMatchObject({ ok: false });
  expect(await updateGitWorktree(runner, clone, 'switch', 'review', 'main')).toEqual({ ok: true });
  await writeFile(join(source, '.arch/diagrams/a.strukt.json'), nodeJson('API', 'Queue'));
  await git(source, 'add', '.arch');
  await commit(source, 'Add queue');
  expect(await updateGitWorktree(runner, clone, 'pull', 'main')).toEqual({ ok: true });
  expect(await readFile(join(clone, '.arch/diagrams/a.strukt.json'), 'utf8')).toContain('Queue');
  for (const dir of [clone, source]) {
    await writeFile(join(dir, 'divergent.txt'), dir);
    await git(dir, 'add', 'divergent.txt');
    await commit(dir, 'Independent change');
  }
  expect(await updateGitWorktree(runner, clone, 'pull', 'main')).toMatchObject({ ok: false });
  expect(await readFile(join(clone, 'divergent.txt'), 'utf8')).toBe(clone);
});

describe('withGithubToken', () => {
  it('passes OAuth to gh and the per-command git credential helper without changing global config', async () => {
    let received: Parameters<CommandRunner>[2] | undefined;
    const runner: CommandRunner = async (_cmd, _args, options) => {
      received = options;
      return ok();
    };
    await withGithubToken(runner, 'oauth-token')('git', ['push'], { cwd: '/repo' });
    expect(received).toMatchObject({
      cwd: '/repo',
      env: {
        GH_TOKEN: 'oauth-token',
        GITHUB_TOKEN: 'oauth-token',
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_COUNT: '3',
        GIT_CONFIG_VALUE_2: '!gh auth git-credential',
      },
    });
  });
});

const statusRunner = () =>
  fakeRunner({
    responses: [
      { when: (cmd, args) => cmd === 'git' && args[0] === 'rev-parse', result: ok('true\n') },
      { when: (cmd, args) => cmd === 'git' && args[0] === 'branch', result: ok('feat/arch\n') },
      { when: (cmd, args) => cmd === 'gh' && args[0] === 'auth', result: ok('ok') },
      { when: (cmd, args) => cmd === 'gh' && args[0] === 'repo', result: ok('x/y\nmain\n') },
      { when: (cmd, args) => cmd === 'git' && args[0] === 'status', result: ok(' M .arch/diagrams/a.strukt.json\0?? .arch/docs/novo.md\0') },
    ],
  });

describe('gitStatus', () => {
  it('resolves the repo and lists the .arch/ changes', async () => {
    const dir = await tempRepo(nodeJson('API'));
    const result = await gitStatus(statusRunner(), dir);
    expect(result).toMatchObject({
      ok: true,
      repo: { branch: 'feat/arch', nameWithOwner: 'x/y', defaultBase: 'main', ghReady: true },
      changes: [
        { status: 'M', path: '.arch/diagrams/a.strukt.json' },
        { status: '??', path: '.arch/docs/novo.md' },
      ],
    });
  });

  it('refuses relative paths, folders without .arch/ and folders that are not a repo', async () => {
    expect(await gitStatus(statusRunner(), 'relativo')).toEqual({ ok: false, error: 'Informe o caminho absoluto da pasta do repositório.' });
    expect(await gitStatus(statusRunner(), await mkdtemp(join(tmpdir(), 'vazio-')))).toEqual({
      ok: false,
      error: 'A pasta não tem um workspace do Joinlet (.arch/strukt.json).',
    });
    const dir = await tempRepo(nodeJson('API'));
    const runner = fakeRunner({ responses: [{ when: (cmd, args) => cmd === 'git' && args[0] === 'rev-parse', result: { code: 128, stdout: '', stderr: 'not a repo' } }] });
    expect(await gitStatus(runner, dir)).toEqual({ ok: false, error: 'A pasta não é um repositório git.' });
  });
});

describe('gitChanges (light badge poll)', () => {
  const changesRunner = (calls: FakeCall[]) =>
    fakeRunner({
      calls,
      responses: [{ when: (cmd, args) => cmd === 'git' && args[0] === 'status', result: ok(' M .arch/diagrams/a.strukt.json\0') }],
    });

  it('only reads the local repository: git, never gh', async () => {
    const dir = await tempRepo(nodeJson('API'));
    const calls: FakeCall[] = [];
    const result = await gitChanges(changesRunner(calls), dir);
    expect(result).toEqual({ ok: true, changes: [{ status: 'M', path: '.arch/diagrams/a.strukt.json' }] });
    expect(calls.every((call) => call.cmd === 'git' && !['fetch', 'ls-remote', 'push'].includes(call.args[0]!))).toBe(true);
    expect(calls[0]!.args.slice(0, 2)).toEqual(['status', '--porcelain']);
  });

  it('caches the resolved root between polls and still requires .arch/strukt.json', async () => {
    const dir = await tempRepo(nodeJson('API'));
    const calls: FakeCall[] = [];
    const runner = changesRunner(calls);
    await gitChanges(runner, dir);
    const once = calls.length;
    await gitChanges(runner, dir);
    expect(calls).toHaveLength(once * 2);
    await rm(join(dir, '.arch', 'strukt.json'));
    expect(await gitChanges(runner, dir)).toEqual({ ok: false, error: 'A pasta não tem um workspace do Joinlet (.arch/strukt.json).' });
    expect(calls).toHaveLength(once * 2);
    expect(await gitChanges(runner, 'relativo')).toEqual({ ok: false, error: 'Informe o caminho absoluto da pasta do repositório.' });
  });
});

describe('gitStatus gh cache', () => {
  it('reuses gh auth/repo view for the same root and token key for 5 minutes', async () => {
    const dir = await tempRepo(nodeJson('API'));
    const calls: FakeCall[] = [];
    const runner = fakeRunner({
      calls,
      responses: [
        { when: (cmd, args) => cmd === 'git' && args[0] === 'rev-parse', result: ok('true\n') },
        { when: (cmd, args) => cmd === 'git' && args[0] === 'branch', result: ok('main\n') },
        { when: (cmd, args) => cmd === 'gh' && args[0] === 'auth', result: ok('ok') },
        { when: (cmd, args) => cmd === 'gh' && args[0] === 'repo', result: ok('x/y\nmain\n') },
        { when: (cmd, args) => cmd === 'git' && args[0] === 'status', result: ok('') },
      ],
    });
    const cache = new Map();
    const first = await gitStatus(runner, dir, { cache, cacheKey: 't1' });
    const second = await gitStatus(runner, dir, { cache, cacheKey: 't1' });
    expect(second).toEqual(first);
    expect(calls.filter((call) => call.cmd === 'gh')).toHaveLength(2);
    await gitStatus(runner, dir, { cache, cacheKey: 't2' });
    expect(calls.filter((call) => call.cmd === 'gh')).toHaveLength(4);
  });
});

describe('initializeRepoWorkspace', () => {
  it('creates .arch from the browser workspace and refuses to overwrite it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strukt-server-init-'));
    dirs.push(root);
    const files = workspaceFiles(newWorkspace('Loja'));
    expect(await initializeRepoWorkspace(root, files)).toEqual({ ok: true });
    expect(await readFile(join(root, '.arch', 'strukt.json'), 'utf8')).toBe(files['strukt.json']);
    expect((await initializeRepoWorkspace(root, files)).ok).toBe(false);
  });

  it('carries the comment files of the browser workspace, and only well-named ones', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strukt-server-init-'));
    dirs.push(root);
    const comments = '{"version":1,"threads":[]}\n';
    expect(await initializeRepoWorkspace(root, { ...workspaceFiles(newWorkspace('Loja')), 'comments/diagram-mapa.json': comments })).toEqual({ ok: true });
    expect(await readFile(join(root, '.arch', 'comments', 'diagram-mapa.json'), 'utf8')).toBe(comments);
    const other = await mkdtemp(join(tmpdir(), 'strukt-server-init-'));
    dirs.push(other);
    expect((await initializeRepoWorkspace(other, { ...workspaceFiles(newWorkspace('Loja')), 'comments/notes.json': comments })).ok).toBe(false);
  });

  it('rejects paths outside the workspace before writing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strukt-server-init-'));
    dirs.push(root);
    const files = { ...workspaceFiles(newWorkspace('Loja')), '../outside.txt': 'não' };
    expect((await initializeRepoWorkspace(root, files)).ok).toBe(false);
    expect(await stat(join(root, '.arch')).catch(() => null)).toBeNull();
  });
});

describe('gitDiff', () => {
  it('returns the semantic markdown against the default branch', async () => {
    const dir = await tempRepo(nodeJson('API', 'Cache'));
    await writeFile(join(dir, '.arch', 'evidence.json'), JSON.stringify({ a: { API: [{ path: 'src/missing.ts' }] } }));
    const runner = fakeRunner({
      files: { main: { 'strukt.json': '{"version":1,"name":"Loja","diagrams":[{"slug":"a","title":"A"}],"docs":[],"sketches":[]}\n', 'diagrams/a.strukt.json': nodeJson('API') } },
      responses: [
        { when: (cmd, args) => cmd === 'git' && args[0] === 'rev-parse', result: ok('true\n') },
        { when: (cmd, args) => cmd === 'git' && args[0] === 'branch', result: ok('main\n') },
        { when: (cmd, args) => cmd === 'gh' && args[0] === 'auth', result: ok('ok') },
        { when: (cmd, args) => cmd === 'gh' && args[0] === 'repo', result: ok('x/y\nmain\n') },
        { when: (cmd, args) => cmd === 'git' && args[0] === 'status', result: ok(' M .arch/diagrams/a.strukt.json\0') },
      ],
    });
    const result = await gitDiff(runner, dir);
    expect(result.ok && result.markdown).toContain('- Adicionados: `Cache`');
    expect(result.ok && result.markdown).toContain('### Evidências quebradas');
  });
});

describe('gitDiagramAtRef', () => {
  it('reads one diagram and its layout without touching the worktree', async () => {
    const dir = await tempRepo(nodeJson('API'));
    const calls: { cmd: string; args: readonly string[] }[] = [];
    const runner = fakeRunner({ calls, responses: [
      { when: (_cmd, args) => args[0] === 'show' && String(args[1]).endsWith('.strukt.json'), result: ok(nodeJson('API')) },
      { when: (_cmd, args) => args[0] === 'show' && String(args[1]).endsWith('.layout.json'), result: ok('{"version":1,"nodes":{}}\n') },
    ] });
    expect(await gitDiagramAtRef(runner, dir, 'origin/main', 'a')).toMatchObject({ ok: true, ref: 'origin/main', json: nodeJson('API') });
    expect(calls.map((call) => call.args[0])).toEqual(['show', 'show', 'show', 'show']);
  });

  it('rejects unsafe refs and missing diagrams', async () => {
    const dir = await tempRepo(nodeJson('API'));
    const runner = fakeRunner({ responses: [] });
    expect(await gitDiagramAtRef(runner, dir, '../HEAD', 'a')).toMatchObject({ ok: false });
    expect(await gitDiagramAtRef(runner, dir, 'main', '../a')).toMatchObject({ ok: false });
    expect(await gitDiagramAtRef(runner, dir, 'main', 'a')).toMatchObject({ ok: false, error: expect.stringContaining('não encontrado') });
  });
});

describe('gitHealth', () => {
  it('reports broken code references and unresolved concerns', async () => {
    const dir = await tempRepo(nodeJson('API'));
    await writeFile(join(dir, '.arch', 'evidence.json'), JSON.stringify({ a: { API: [{ path: 'src/missing.ts' }] } }));
    await writeFile(join(dir, '.arch', 'concerns.json'), JSON.stringify([{ id: 'c1', diagram: 'a', element: 'API', message: 'Falta o cache.', status: 'open', createdAt: '2026-09-24T00:00:00Z' }]));
    const result = await gitHealth(dir);
    expect(result).toMatchObject({ ok: true, evidence: [{ diagram: 'a', id: 'API', path: 'src/missing.ts' }], concerns: [{ id: 'c1' }] });
  });
});

describe('gitPublish and gitPrStatus', { timeout: 30_000 }, () => {
  it('publishes from the resolved repository root, and remembers the PR for the panel', async () => {
    const repo = publishRepo({ '.arch/strukt.json': '{"version":1,"name":"Loja","diagrams":[],"docs":[],"sketches":[]}\n' });
    dirs.push(repo.home);
    repo.write('.arch/docs/nota.md', '# Nota\n');
    expect(await gitPublish(repo.runner, { dir: join(repo.dir, '.arch'), title: 'Cache', body: 'x' })).toEqual({ ok: true, url: 'https://github.com/x/y/pull/1', branch: expect.stringContaining('strukt/cache-'), conflict: false });
    expect(await gitStatus(repo.runner, repo.dir, { cache: new Map() })).toMatchObject({ changes: [], pr: { url: 'https://github.com/x/y/pull/1', conflict: false }, publishing: false, repo: { branch: 'main' } });
  });

  it('pulls after the published PR is merged, although the sent files are still uncommitted', async () => {
    const repo = publishRepo({ '.arch/strukt.json': '{"version":1,"name":"Loja","diagrams":[],"docs":[],"sketches":[]}\n' });
    dirs.push(repo.home);
    repo.write('.arch/docs/nota.md', '# Nota\n');
    repo.write('.arch/strukt.json', '{"version":1,"name":"Loja nova","diagrams":[],"docs":[],"sketches":[]}\n');
    const done = await gitPublish(repo.runner, { dir: repo.dir, title: 'Nota' });
    repo.sh(repo.origin, 'update-ref', 'refs/heads/main', done.ok ? done.branch : 'missing');
    repo.write('local.txt', 'mine');
    expect(await updateGitWorktree(repo.runner, repo.dir, 'pull', 'main')).toMatchObject({ ok: false, error: expect.stringContaining('mudanças locais') });
    await rm(join(repo.dir, 'local.txt'));
    expect(await updateGitWorktree(repo.runner, repo.dir, 'pull', 'main')).toEqual({ ok: true });
    expect(repo.git('status', '--porcelain')).toBe('');
    expect(repo.git('log', '-1', '--format=%s')).toBe('docs(arch): Nota');
  });

  const merged = async () => {
    const repo = publishRepo({ '.arch/strukt.json': '{"version":1,"name":"Loja","diagrams":[],"docs":[],"sketches":[]}\n', '.arch/docs/apagar.md': '# A\n', '.arch/docs/antigo.md': '# B\n' });
    dirs.push(repo.home);
    const publishAndMerge = async () => {
      const done = await gitPublish(repo.runner, { dir: repo.dir, title: 'Nota' });
      repo.sh(repo.origin, 'update-ref', 'refs/heads/main', done.ok ? done.branch : 'missing');
    };
    return { repo, publishAndMerge };
  };

  it('pulls after a merged deletion and rename', async () => {
    const { repo, publishAndMerge } = await merged();
    await rm(join(repo.dir, '.arch/docs/apagar.md'));
    repo.git('mv', '.arch/docs/antigo.md', '.arch/docs/novo.md');
    await publishAndMerge();
    expect(await updateGitWorktree(repo.runner, repo.dir, 'pull', 'main')).toEqual({ ok: true });
    expect(repo.git('status', '--porcelain')).toBe('');
    expect(repo.git('ls-files', '.arch/docs')).toBe('.arch/docs/novo.md');
  });

  it('never drops something staged that differs from what is coming', async () => {
    const { repo, publishAndMerge } = await merged();
    repo.write('.arch/docs/apagar.md', 'preparado\n');
    repo.git('add', '.arch/docs/apagar.md');
    repo.write('.arch/docs/apagar.md', 'publicado\n');
    await publishAndMerge();
    expect(await updateGitWorktree(repo.runner, repo.dir, 'pull', 'main')).toMatchObject({ ok: false, error: expect.stringContaining('mudanças locais') });
    expect(repo.git('show', ':.arch/docs/apagar.md')).toBe('preparado');
  });

  /** A merged PR that changed two files; then one is taken back and the other changed again, without a pull. */
  const takenBack = async () => {
    const { repo, publishAndMerge } = await merged();
    repo.write('.arch/docs/apagar.md', 'publicado\n');
    repo.write('.arch/docs/antigo.md', 'publicado\n');
    await publishAndMerge();
    repo.git('checkout', '--', '.arch/docs/apagar.md');
    repo.write('.arch/docs/antigo.md', 'mudado de novo\n');
    const read = (file: string) => readFile(join(repo.dir, '.arch/docs', file), 'utf8');
    return { repo, read };
  };
  const status = (repo: ReturnType<typeof publishRepo>) => repo.git('status', '--porcelain').split('\n').map((line) => line.trim()).filter(Boolean).sort();
  const pull = (runner: CommandRunner, dir: string) => updateGitWorktree(runner, dir, 'pull', 'main');

  it('pulls with a file taken back and another changed again since the merged PR, keeping the change', async () => {
    const { repo, read } = await takenBack();
    repo.write('.arch/docs/solto.md', 'meu\n');
    expect(await pull(repo.runner, repo.dir)).toEqual({ ok: true });
    // Equal to HEAD is not a change of the person: it takes what comes.
    expect([await read('apagar.md'), await read('antigo.md'), await read('solto.md')]).toEqual(['publicado\n', 'mudado de novo\n', 'meu\n']);
    expect(repo.git('log', '-1', '--format=%s')).toBe('docs(arch): Nota');
    expect(status(repo)).toEqual(['?? .arch/docs/solto.md', 'M .arch/docs/antigo.md']);
  });

  /** The same PR published several times (one commit on top of the other), then merged, then changed again. */
  const publishedTimes = async (times: number) => {
    const { repo } = await merged();
    let branch = '';
    for (let n = 1; n <= times; n++) {
      repo.write('.arch/docs/apagar.md', `v${n}\n`);
      // Only in the first publication, so later commits of the PR do not touch it.
      if (n === 1) repo.write('.arch/docs/antigo.md', 'publicado\n');
      const done = await gitPublish(repo.runner, { dir: repo.dir, title: 'Nota' });
      expect(done).toMatchObject({ ok: true, ...(branch ? { branch } : {}) });
      branch = done.ok ? done.branch : '';
    }
    repo.sh(repo.origin, 'update-ref', 'refs/heads/main', branch);
    repo.prs[0]!.state = 'MERGED';
    repo.write('.arch/docs/apagar.md', 'novo\n');
    const read = (file: string) => readFile(join(repo.dir, '.arch/docs', file), 'utf8');
    return { repo, read };
  };

  for (const times of [2, 3]) {
    it(`pulls after a PR of ${times} publications, keeping the newer edit and a file taken back`, async () => {
      const { repo, read } = await publishedTimes(times);
      repo.git('checkout', '--', '.arch/docs/antigo.md');
      expect(await pull(repo.runner, repo.dir)).toEqual({ ok: true });
      expect([await read('apagar.md'), await read('antigo.md')]).toEqual(['novo\n', 'publicado\n']);
      expect(status(repo)).toEqual(['M .arch/docs/apagar.md']);
    });
  }

  it('still refuses after several publications when someone else changed the file', async () => {
    const { repo, read } = await publishedTimes(2);
    const other = join(repo.home, 'colega');
    repo.sh(repo.home, 'clone', '-q', repo.origin, other);
    await writeFile(join(other, '.arch/docs/apagar.md'), 'colega\n');
    repo.sh(other, '-c', 'user.name=Colega', '-c', 'user.email=colega@example.test', 'commit', '-qam', 'colega');
    repo.sh(other, 'push', '-q', 'origin', 'main');
    expect(await pull(repo.runner, repo.dir)).toMatchObject({ ok: false, error: expect.stringContaining('mudanças locais') });
    expect(await read('apagar.md')).toBe('novo\n');
  });

  it('pulls a merged change that only made a file executable', async () => {
    const { repo, publishAndMerge } = await merged();
    await chmod(join(repo.dir, '.arch/docs/apagar.md'), 0o755);
    await publishAndMerge();
    expect(await pull(repo.runner, repo.dir)).toEqual({ ok: true });
    expect(status(repo)).toEqual([]);
  });

  it('never turns a revert a colleague made into a change of the person', async () => {
    const { repo, publishAndMerge } = await merged();
    repo.write('.arch/docs/apagar.md', 'v1\n');
    await publishAndMerge();
    expect(await pull(repo.runner, repo.dir)).toEqual({ ok: true });
    const other = join(repo.home, 'colega');
    repo.sh(repo.home, 'clone', '-q', repo.origin, other);
    const colleague = async (text: string) => {
      await writeFile(join(other, '.arch/docs/apagar.md'), text);
      repo.sh(other, '-c', 'user.name=Colega', '-c', 'user.email=colega@example.test', 'commit', '-qam', text.trim());
      repo.sh(other, 'push', '-q', 'origin', 'main');
    };
    await colleague('v2\n');
    expect(await pull(repo.runner, repo.dir)).toEqual({ ok: true });
    await colleague('v1\n');
    repo.write('.arch/docs/rascunho.md', 'x\n');
    expect(await pull(repo.runner, repo.dir)).toEqual({ ok: true });
    expect(await readFile(join(repo.dir, '.arch/docs/apagar.md'), 'utf8')).toBe('v1\n');
    expect(status(repo)).toEqual(['?? .arch/docs/rascunho.md']);
  });

  it('leaves everything as it was when the pull fails halfway', async () => {
    const { repo, publishAndMerge } = await merged();
    repo.write('.arch/docs/apagar.md', 'publicado\n');
    repo.write('.arch/docs/antigo.md', 'publicado\n');
    await publishAndMerge();
    const before = status(repo);
    let told = 0;
    const runner: CommandRunner = async (command, args, options) => (args[0] === 'update-index' && ++told === 2 ? { code: 1, stdout: '', stderr: 'disco cheio' } : repo.runner(command, args, options));
    expect(await pull(runner, repo.dir)).toMatchObject({ ok: false });
    expect(status(repo)).toEqual(before);
    expect(await readFile(join(repo.dir, '.arch/docs/apagar.md'), 'utf8')).toBe('publicado\n');
  });

  it('loses nothing when the process dies in the middle of a pull, and the next one finishes it', async () => {
    const { repo, read } = await takenBack();
    let dying!: () => void;
    const died = new Promise<void>((resolve) => { dying = resolve; });
    const runner: CommandRunner = (command, args, options) => (args.includes('merge') ? (dying(), new Promise(() => {})) : repo.runner(command, args, options));
    void pull(runner, repo.dir);
    await died;
    expect(await read('antigo.md')).toBe('mudado de novo\n');
    expect(await pull(repo.runner, repo.dir)).toEqual({ ok: true });
    expect([await read('apagar.md'), await read('antigo.md')]).toEqual(['publicado\n', 'mudado de novo\n']);
  });

  it('compares a file under the attributes of its own path', async () => {
    const { repo, publishAndMerge } = await merged();
    repo.write('.gitattributes', '.arch/** text eol=lf\n');
    repo.git('add', '.gitattributes');
    repo.git('commit', '-qm', 'atributos');
    repo.git('push', '-q', 'origin', 'main');
    repo.write('.arch/docs/apagar.md', 'publicado\r\n');
    await publishAndMerge();
    expect(await pull(repo.runner, repo.dir)).toEqual({ ok: true });
    expect(repo.git('status', '--porcelain')).toBe('');
  });

  it('refuses, touching nothing, when both sides changed the same file', async () => {
    const { repo, publishAndMerge } = await merged();
    repo.write('.arch/docs/apagar.md', 'publicado\n');
    await publishAndMerge();
    repo.sh(repo.origin, 'update-ref', 'refs/heads/main', repo.sh(repo.origin, '-c', 'user.name=Colega', '-c', 'user.email=colega@example.test', 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'nada'));
    repo.write('.arch/docs/apagar.md', 'outra coisa\n');
    repo.git('add', '.arch/docs/apagar.md');
    repo.write('.arch/docs/apagar.md', 'mais uma\n');
    const before = status(repo);
    expect(await pull(repo.runner, repo.dir)).toMatchObject({ ok: false, error: expect.stringContaining('mudanças locais') });
    expect(status(repo)).toEqual(before);
  });

  it('reports the PR status', async () => {
    const dir = await tempRepo(nodeJson('API'));
    const runner = fakeRunner({
      responses: [
        { when: (cmd, args) => cmd === 'gh' && args[0] === 'pr', result: ok(JSON.stringify({ url: 'https://github.com/x/y/pull/3', state: 'OPEN', isDraft: false, reviewDecision: null, mergeable: 'MERGEABLE' })) },
      ],
    });
    const result = await gitPrStatus(runner, dir, '3');
    expect(result.ok && result.text).toContain('review: pendente');
  });
});
