import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRemoteApp } from './app';
import { createFakeGithub } from './fakeGithub';

const DOC = (title: string, body = 'Texto.') => `# ${title}\n\n${body}\n`;
const manifestText = (name: string, docs: string[]) => JSON.stringify({ version: 1, name, diagrams: [], docs: docs.map((slug) => ({ slug, title: slug })), sketches: [] }, null, 2) + '\n';
let clock = Date.now();
const folders: string[] = [], closers: (() => Promise<void>)[] = [];

/** One cloud workspace connected to a fake repository that may already have an architecture. */
async function connect(repositoryFiles?: Record<string, string>, cloudFiles: Record<string, string> = {}) {
  const github = createFakeGithub({ 'package.json': '{"name":"api"}', 'src/api.ts': 'export const api=true;\n', ...repositoryFiles });
  const folder = await mkdtemp(join(tmpdir(), 'joinlet-sync-smoke-'));
  folders.push(folder);
  const options = { publicUrl: 'http://127.0.0.1', encryptionKey: '1'.repeat(64), databasePath: join(folder, 'remote.sqlite'), fetch: github.fetch, now: () => clock, githubClientId: 'synthetic-client', githubClientSecret: 'synthetic-secret' };
  const start = async () => {
    const remote = createRemoteApp(options);
    const server = remote.app.listen(0, '127.0.0.1');
    await new Promise<void>((done) => server.once('listening', done));
    let open = true;
    const close = async () => {
      if (!open) return;
      open = false;
      remote.drain();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      remote.auth.close();
    };
    closers.push(close);
    return { remote, close, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  };
  let app = await start();
  const account = app.remote.auth.accounts.register('sync@example.test', 'synthetic')!, session = app.remote.auth.createWebSession(account.id);
  const workspace = app.remote.hosted.store.createWorkspace(account.id, 'Minha loja');
  const headers = { cookie: `joinlet_session=${session.token}`, 'x-strukt-csrf': session.csrf, 'x-joinlet-workspace': workspace, 'content-type': 'application/json' };
  const request = (path: string, body?: unknown) => fetch(app.base + path, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const { url } = await (await request('/api/repositories/github/authorize', {})).json() as { url: string };
  await fetch(`${app.base}/github/callback?code=synthetic&state=${new URL(url).searchParams.get('state')}`, { headers, redirect: 'manual' });
  const storage = () => app.remote.hosted.store.adapter(workspace);
  /** What a person does in the editor. */
  const edit = async (path: string, text: string | null) => {
    if (text === null) await storage().remove(path);
    else await storage().write(path, text);
    app.remote.repositories.changed(workspace, path);
  };
  for (const [path, text] of Object.entries(cloudFiles)) await storage().write(path, text);
  const { id } = await (await request('/api/repositories/github', { repo: 'org/repo', branch: 'main', locale: 'pt-BR' })).json() as { id: string };
  const view = async () => (await (await request(`/api/repositories/${id}`)).json()) as { phase: string; problem?: string; error?: string; conflicts: string[] };
  const run = async () => { assert.equal(await app.remote.repositories.runNext(), true, 'there was a job to run'); return view(); };
  const work = () => JSON.parse(app.remote.repositories.queue.get(id)!.data).workBranch as string;
  return {
    github, edit, run, view, work, id, request,
    cloud: (path: string) => storage().read(path),
    published: (path: string) => github.text(work(), `.arch/${path}`),
    remote: () => app.remote,
    async restart() { await app.close(); app = await start(); },
    async publish() { const at = Error().stack!.split("\n")[2]; const state = await run().catch((error) => { console.log("CALLED FROM", at); throw error; }); assert.equal(state.problem, undefined, state.error); return state; },
    async later() { clock += 5 * 3_600_000; await app.remote.repositories.checkAll(); },
  };
}

try {
  // Connecting to a repository that already has an architecture keeps its name, and nothing only in the cloud is lost.
  {
    const repo = await connect({ '.arch/strukt.json': manifestText('Time API', ['time']), '.arch/docs/time.md': DOC('Do time') }, { 'docs/rascunho.md': DOC('Só na nuvem') });
    await repo.publish();
    assert.equal(JSON.parse((await repo.cloud('strukt.json'))!).name, 'Time API');
    assert.equal(JSON.parse(repo.published('strukt.json')!).name, 'Time API');
    assert.equal(await repo.cloud('docs/rascunho.md'), DOC('Só na nuvem'));
    assert.equal(repo.published('docs/rascunho.md'), DOC('Só na nuvem'));
    assert.equal(await repo.cloud('docs/time.md'), DOC('Do time'));
  }

  // A failed publication, tried again, never writes the old version over what a colleague did.
  for (const failure of ['protected', '500', 'lost-answer'] as const) {
    const repo = await connect({}, { 'docs/notas.md': DOC('Notas'), 'docs/outro.md': DOC('Outro') });
    await repo.publish();
    repo.github.push(repo.work(), { '.arch/docs/notas.md': DOC('Notas', 'Do colega.') });
    await repo.edit('docs/outro.md', DOC('Outro', 'Meu.'));
    repo.github.fail(failure);
    await repo.run();
    repo.github.fail(null);
    await repo.edit('docs/outro.md', DOC('Outro', 'Meu, de novo.'));
    await repo.publish();
    for (const side of [repo.cloud, repo.published]) {
      assert.equal(await side('docs/notas.md'), DOC('Notas', 'Do colega.'), `${failure}: colleague`);
      assert.equal(await side('docs/outro.md'), DOC('Outro', 'Meu, de novo.'), `${failure}: mine`);
    }
    assert.deepEqual((await repo.view()).conflicts, []);
  }

  // Closed without merging: only what the cloud changed goes out again; what the base branch changed comes in.
  {
    const repo = await connect({}, { 'docs/notas.md': DOC('Notas'), 'docs/velho.md': DOC('Velho') });
    await repo.publish();
    repo.github.finish(1, 'merge');
    await repo.later(); await repo.publish();
    await repo.edit('docs/novo.md', DOC('Novo'));
    await repo.edit('docs/velho.md', null);
    await repo.publish();
    repo.github.finish(2, 'close');
    repo.github.push('main', { '.arch/docs/notas.md': DOC('Notas', 'Mudado na main.') });
    await repo.later(); await repo.publish();
    for (const side of [repo.cloud, repo.published]) {
      assert.equal(await side('docs/notas.md'), DOC('Notas', 'Mudado na main.'));
      assert.equal(await side('docs/novo.md'), DOC('Novo'));
      assert.equal(await side('docs/velho.md'), null);
    }
  }

  // Merged while the publication was writing: the edit is published again, not replaced by the base branch.
  {
    const repo = await connect({}, { 'docs/notas.md': DOC('Notas') });
    await repo.publish();
    await repo.edit('docs/notas.md', DOC('Notas', 'Durante a junção.'));
    repo.github.before(/^PATCH .*\/git\/refs\//, () => repo.github.finish(1, 'merge'));
    await repo.run();
    await repo.publish();
    assert.equal(await repo.cloud('docs/notas.md'), DOC('Notas', 'Durante a junção.'));
    assert.equal(repo.published('docs/notas.md'), DOC('Notas', 'Durante a junção.'));
    assert.equal(repo.github.pulls.length, 2);
  }

  // Both sides changed: different places are joined, the same place waits for the person and the rest still goes out.
  {
    const repo = await connect({}, { 'docs/notas.md': DOC('Notas', 'um\n\n\n\nfim'), 'docs/outro.md': DOC('Outro') });
    await repo.publish();
    repo.github.push(repo.work(), { '.arch/docs/notas.md': DOC('Notas', 'um\n\n\n\nfim do colega'), '.arch/docs/outro.md': DOC('Outro', 'Do colega.') });
    await repo.edit('docs/notas.md', DOC('Notas', 'um meu\n\n\n\nfim'));
    await repo.edit('docs/outro.md', DOC('Outro', 'Meu.'));
    assert.deepEqual((await repo.publish()).conflicts, ['docs/outro.md']);
    assert.equal(repo.published('docs/notas.md'), DOC('Notas', 'um meu\n\n\n\nfim do colega'));
    assert.equal(await repo.cloud('docs/outro.md'), DOC('Outro', 'Meu.'));
    assert.equal(repo.published('docs/outro.md'), DOC('Outro', 'Do colega.'));
  }

  // Editing while the publication runs is normal use: no warning, and the newest text goes out.
  {
    const repo = await connect({}, { 'docs/notas.md': DOC('Notas') });
    await repo.publish();
    await repo.edit('docs/notas.md', DOC('Notas', '0'));
    for (let typed = 1; typed <= 4; typed++) {
      repo.github.before(/^GET .*\/git\/commits\//, () => void repo.edit('docs/notas.md', DOC('Notas', String(typed))));
      const state = await repo.run();
      assert.equal(state.problem, undefined, state.error);
      assert.equal(state.error, undefined);
    }
    await repo.publish();
    assert.equal(repo.published('docs/notas.md'), DOC('Notas', '4'));
  }

  // What will not solve itself is checked with one or two calls, less and less often; an edit publishes at once.
  {
    const repo = await connect({}, { 'docs/notas.md': DOC('Notas') });
    await repo.publish();
    repo.github.fail('protected');
    await repo.edit('docs/notas.md', DOC('Notas', 'preso'));
    assert.equal((await repo.run()).problem, 'protected');
    const gaps: number[] = [];
    for (let check = 0; check < 3; check++) {
      repo.github.calls();
      await repo.later();
      const made = repo.github.calls();
      assert.ok(made.length <= 2, made.join('\n'));
      const data = JSON.parse(repo.remote().repositories.queue.get(repo.id)!.data);
      gaps.push(data.retryAt - clock);
    }
    assert.ok(gaps[0]! < gaps[1]! && gaps[1]! < gaps[2]! && gaps[2]! <= 4 * 3_600_000, gaps.join());
    repo.github.fail(null);
    await repo.edit('docs/notas.md', DOC('Notas', 'solto'));
    await repo.publish();
    assert.equal(repo.published('docs/notas.md'), DOC('Notas', 'solto'));
  }

  // Classic branch protection is not listed with the rules: one refusal, no writes while it stands, then by itself.
  {
    const repo = await connect({}, { 'docs/notas.md': DOC('Notas') });
    await repo.publish();
    repo.github.fail('protected-classic');
    await repo.edit('docs/notas.md', DOC('Notas', 'preso'));
    assert.equal((await repo.run()).problem, 'protected');
    repo.github.calls();
    for (let check = 0; check < 12; check++) await repo.later();
    const made = repo.github.calls();
    assert.ok(made.length <= 24 && made.every((call) => call.startsWith('GET ')), made.join('\n'));
    repo.github.fail(null);
    await repo.later(); await repo.publish();
    assert.equal(repo.published('docs/notas.md'), DOC('Notas', 'preso'));
  }

  // The agent token is revoked, or the repository disconnected, while a publication writes: neither comes back.
  for (const gone of ['token', 'connection'] as const) {
    const repo = await connect({}, { 'docs/notas.md': DOC('Notas') });
    await repo.publish();
    assert.equal((await repo.request(`/api/repositories/${repo.id}/mcp`, {})).status, 200);
    const owner = repo.remote().repositories.queue.get(repo.id)!.owner;
    let fired = false;
    repo.github.before(/\/git\/trees$/, () => {
      fired = true;
      if (gone === 'token') assert.ok(repo.remote().repositories.revokeAgentToken(owner, `repository:${repo.id}`));
      else repo.remote().repositories.queue.remove(repo.id);
    });
    await repo.edit('docs/notas.md', DOC('Notas', gone));
    await repo.run().catch((error) => { if (gone === 'token') throw error; });
    assert.ok(fired);
    const left = repo.remote().repositories.queue.get(repo.id);
    if (gone === 'token') assert.equal(JSON.parse(left!.data).mcp, undefined);
    else assert.equal(left, null);
  }

  // The server restarts with a publication still waiting.
  {
    const repo = await connect({}, { 'docs/notas.md': DOC('Notas') });
    await repo.publish();
    await repo.edit('docs/notas.md', DOC('Notas', 'antes de reiniciar'));
    await repo.restart();
    await repo.publish();
    assert.equal(repo.published('docs/notas.md'), DOC('Notas', 'antes de reiniciar'));
  }

  // The work branch is deleted with its pull request open, between two publications and in the middle of one.
  for (const middle of [false, true]) {
    const repo = await connect({}, { 'docs/notas.md': DOC('Notas'), 'docs/outro.md': DOC('Outro') });
    await repo.publish();
    const branch = repo.work();
    const remove = () => { repo.github.finish(1, 'close'); repo.github.refs.delete(branch); };
    await repo.edit('docs/outro.md', DOC('Outro', 'depois'));
    if (middle) { repo.github.before(/^PATCH .*\/git\/refs\//, remove); repo.github.fail(null); await repo.run(); }
    else remove();
    await repo.publish();
    for (const side of [repo.cloud, repo.published]) {
      assert.equal(await side('docs/notas.md'), DOC('Notas'), `middle=${middle}`);
      assert.equal(await side('docs/outro.md'), DOC('Outro', 'depois'), `middle=${middle}`);
    }
  }

  console.log('Joinlet GitHub synchronization smoke passed: common version, retries, closed and merged pull requests, restart and deleted branch.');
} finally {
  for (const close of closers) await close();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
}
