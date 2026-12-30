import assert from 'node:assert/strict';
import { createRemoteApp } from './app';
import { createFakeGithub } from './fakeGithub';

const github = createFakeGithub();
let clock = Date.now();
const remote = createRemoteApp({ publicUrl: 'http://127.0.0.1', encryptionKey: '1'.repeat(64), databasePath: ':memory:', fetch: github.fetch, now: () => clock, githubClientId: 'synthetic-client', githubClientSecret: 'synthetic-secret' });
const account = remote.auth.accounts.register('publishing@example.test', 'synthetic')!, session = remote.auth.createWebSession(account.id);
const workspace = remote.hosted.store.createWorkspace(account.id, 'Minha loja');
const server = remote.app.listen(0, '127.0.0.1');
await new Promise<void>((done) => server.once('listening', done));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const headers = { cookie: `joinlet_session=${session.token}`, 'x-strukt-csrf': session.csrf, 'x-joinlet-workspace': workspace, 'content-type': 'application/json' };
const request = (path: string, body?: unknown) => fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
const { queue } = remote.repositories;
const storage = remote.hosted.store.adapter(workspace);
const callback = async (query: string) => {
  const { url } = await (await request('/api/repositories/github/authorize', {})).json() as { url: string };
  const response = await fetch(`${base}/github/callback?${query}&state=${new URL(url).searchParams.get('state')}`, { headers, redirect: 'manual' });
  assert.equal(response.status, 302, await response.clone().text());
  return new URL(response.headers.get('location')!, base).searchParams.get('github');
};

try {
  // Coming back from GitHub says how it went, cancelled included.
  assert.equal(await callback('error=access_denied'), 'denied');
  assert.equal(await callback('code=synthetic'), 'connected');

  const connected = await (await request('/api/repositories/github', { repo: 'org/repo', branch: 'main', locale: 'pt-BR' })).json() as { id: string };
  const view = async () => (await (await request(`/api/repositories/${connected.id}`)).json()) as { phase: string; problem?: string; conflicts: string[]; error?: string; pendingWrites: number; pending: string[]; pullRequest?: { url: string; state: string }; persistedRevision: string | null };
  const run = async () => { assert.equal(await remote.repositories.runNext(), true, 'there was a job to run'); return view(); };
  const manifest = async () => JSON.parse((await storage.read('strukt.json'))!) as { name: string };
  const workBranch = () => JSON.parse(queue.get(connected.id)!.data).workBranch as string;
  const published = () => (JSON.parse(github.text(workBranch(), '.arch/strukt.json')!) as { name: string }).name;
  const rename = async (name: string) => { await storage.write('strukt.json', JSON.stringify({ ...await manifest(), name }, null, 2) + '\n'); remote.repositories.changed(workspace, 'strukt.json'); };
  /** A minute or more goes by and the worker looks again. */
  const later = async () => { clock += 6 * 60_000; await remote.repositories.checkAll(); };

  let state = await run();
  assert.equal(state.problem, undefined, state.error);
  assert.equal((await manifest()).name, 'Minha loja', 'connecting keeps the workspace name');
  assert.equal(state.pullRequest?.state, 'open');
  assert.match(github.pulls[0]!.title, /Cria a arquitetura/);
  assert.match(github.pulls[0]!.body, /Arquitetura —[\s\S]*Adicionados:[\s\S]*<!-- strukt:remote -->/);

  await rename('Loja 2');
  await run();
  assert.equal(published(), 'Loja 2');
  assert.equal(github.pulls.length, 1);

  // Every way of not being able to write: the right reason, the edit kept, and it publishes by itself afterwards.
  const cases = [
    ['archived', () => { github.repo.archived = true; }, () => { github.repo.archived = false; }],
    ['permission', () => { github.repo.permissions.push = false; }, () => { github.repo.permissions.push = true; }],
    ['permission', () => github.fail('forbidden'), () => github.fail(null)],
    ['protected', () => github.fail('protected'), () => github.fail(null)],
    ['not_found', () => github.fail('gone'), () => github.fail(null)],
    ['unavailable', () => github.fail('500'), () => github.fail(null)],
    ['unavailable', () => github.fail('502'), () => github.fail(null)],
    ['unavailable', () => github.fail('ratelimit'), () => github.fail(null)],
    ['unavailable', () => github.fail('down'), () => github.fail(null)],
    ['unavailable', () => github.fail('timeout'), () => github.fail(null)],
    ['unavailable', () => github.fail('cut'), () => github.fail(null)],
    ['authorization', () => github.fail('401'), () => github.fail(null)],
  ] as const;
  for (const [index, [problem, broken, fixed]] of cases.entries()) {
    const name = `Edição ${index}`;
    broken();
    await rename(name);
    state = await run();
    assert.equal(state.problem, problem, `${name}: ${state.error}`);
    assert.equal(state.phase, 'error');
    assert.ok(state.pendingWrites > 0, 'publication stays pending');
    assert.equal((await manifest()).name, name, 'the edit stays in the cloud');
    fixed();
    await later();
    state = await run();
    assert.equal(state.problem, undefined, `${name}: ${state.error}`);
    assert.equal(state.error, undefined);
    assert.equal(published(), name);
    assert.equal(github.pulls.length, 1, 'the same pull request');
  }

  // The write reached GitHub but its answer did not: the next run is not a conflict with itself.
  github.fail('lost-answer');
  await rename('Resposta perdida');
  state = await run();
  assert.equal(state.problem, 'unavailable');
  await rename('Depois da resposta perdida');
  state = await run();
  assert.equal(state.problem, undefined, state.error);
  assert.equal(published(), 'Depois da resposta perdida');

  // Renamed repository: publication follows it, and says so.
  github.repo.full_name = 'org/renamed';
  github.pulls[0]!.head.repo.full_name = 'org/renamed';
  await rename('Repositório renomeado');
  state = await run();
  assert.equal(state.problem, undefined, state.error);
  assert.ok(state.pending.some((line) => line.includes('renamed on GitHub to org/renamed')));
  assert.equal(published(), 'Repositório renomeado');

  // Merged: it shows, and the next edit opens another pull request.
  github.finish(1, 'merge');
  await remote.repositories.checkAll();
  assert.equal((await view()).pullRequest?.state, 'merged');
  state = await run();
  assert.equal(state.problem, undefined, state.error);
  await rename('Depois de juntar');
  state = await run();
  assert.equal(github.pulls.length, 2);
  assert.deepEqual(state.pullRequest, { url: github.pulls[1]!.html_url, state: 'open', branch: workBranch() });

  // A commit whose pull request could not be opened is reused, not duplicated.
  github.finish(2, 'merge');
  await later(); await run();
  github.fail('refuse-pull');
  await rename('PR recusado');
  assert.equal((await run()).problem, 'other');
  const branches = github.refs.size;
  await later(); await run();
  assert.equal(github.refs.size, branches, 'no new branch on every retry');
  github.fail(null);
  await later();
  state = await run();
  assert.equal(state.problem, undefined, state.error);
  assert.equal(github.pulls.length, 3);
  assert.equal(published(), 'PR recusado');

  // A real conflict is called one, keeps both versions, and goes away once it is solved.
  const theirs = JSON.stringify({ ...await manifest(), name: 'Mudado no GitHub' }, null, 2) + '\n';
  github.push(workBranch(), { '.arch/strukt.json': theirs });
  await rename('Mudado no editor');
  state = await run();
  assert.equal(state.problem, undefined, state.error);
  assert.equal(state.phase, 'conflict');
  assert.deepEqual(state.conflicts, ['strukt.json']);
  assert.equal(published(), 'Mudado no GitHub');
  assert.equal((await manifest()).name, 'Mudado no editor');
  const seen = await (await request(`/api/repositories/${connected.id}/conflicts?path=strukt.json`)).json() as { version: string };
  assert.equal((await request(`/api/repositories/${connected.id}/conflicts`, { path: 'strukt.json', choice: 'cloud', version: seen.version })).status, 200);
  state = await run();
  assert.deepEqual(state.conflicts, []);
  assert.equal(published(), 'Mudado no editor');
  console.log('Joinlet GitHub publishing smoke passed: causes, retries, renames, merges and real conflicts.');
} finally {
  remote.drain();
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
  remote.auth.close();
}
