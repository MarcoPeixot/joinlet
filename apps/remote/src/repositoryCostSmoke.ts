// An upload costs no more than its size, however many writes are waiting for the computer.
// `bun apps/remote/src/repositoryCostSmoke.ts`
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeBatch } from '@strukt/workspace/repository-transaction';
import { createRemoteApp } from './app';

const config = await mkdtemp(join(tmpdir(), 'joinlet-cost-'));
const remote = createRemoteApp({ publicUrl: 'http://127.0.0.1', databasePath: join(config, 'remote.sqlite'), encryptionKey: '4'.repeat(64) });
const owner = remote.auth.accounts.register('cost@example.test', 'synthetic')!, session = remote.auth.createWebSession(owner.id), workspace = remote.hosted.store.workspaceFor(owner.id);
const server = remote.app.listen(0, '127.0.0.1');
await new Promise<void>((done) => server.once('listening', done));
// Seeding the queues holds the process for seconds: an idle connection must not be closed under the next request.
server.keepAliveTimeout = 600_000;
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const post = async <T>(path: string, body: unknown, headers: Record<string, string>) => {
  const response = await fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.ok(response.ok, `${path} ${response.status}`);
  return (await response.json()) as T;
};
try {
  const { code } = await post<{ code: string }>('/api/connectors/pairing', {}, { cookie: `joinlet_session=${session.token}`, 'x-strukt-csrf': session.csrf });
  const { token } = await post<{ token: string }>('/api/repository-connector/claim', { code }, {});
  const files = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`docs/d${i}.md`, `# ${i}\n${'text\n'.repeat(4000)}`]));
  const upload = async () => {
    const started = performance.now();
    await post('/api/repository-connector/update', { status: { phase: 'ready' }, files }, { authorization: `Bearer ${token}` });
    return performance.now() - started;
  };
  await upload();
  const storage = remote.hosted.store.adapter(workspace);
  await writeBatch(storage, Object.entries(files).map(([path, text]) => ({ path, text: text + 'cloud\n', expected: text })));
  // The first queues 600 writes, the second finds them all waiting. Seconds each when every file read them all.
  for (const took of [await upload(), await upload()]) assert.ok(took < 4000, `upload took ${Math.round(took)} ms`);
  // From here the computer is a stand-in: it polls, writes to `disk` only what it expected to find, and confirms.
  const auth = { authorization: `Bearer ${token}` }, database = remote.auth.database, { id } = database.query('SELECT id FROM repository_connections').get() as { id: string };
  type Command = { id: string; type: string; changes: { path: string; text: string | null; expected: string | null }[] };
  const disk = new Map<string, string>();
  const send = (changed: Record<string, string | null>, ack?: string) => post('/api/repository-connector/update', { status: { phase: 'ready' }, files: changed, ack }, auth);
  const poll = async () => {
    const { commands } = await post<{ commands: Command[] }>('/api/repository-connector/poll', {}, auth);
    // What is saved in the same millisecond as a poll counts as taken by it.
    await new Promise((done) => setTimeout(done, 3));
    return commands.filter((command) => command.type === 'apply');
  };
  const write = (command: Command) => {
    const { path, text, expected } = command.changes[0]!;
    if ((disk.get(path) ?? null) === text) return path;
    assert.equal(disk.get(path) ?? null, expected, `the computer does not hold what is expected of ${path}`);
    if (text === null) disk.delete(path); else disk.set(path, text);
    return path;
  };
  const confirm = (command: Command, path = write(command)) => send({ [path]: disk.get(path) ?? null }, command.id);
  const drain = async () => { for (let commands = await poll(); commands.length; commands = await poll()) for (const command of commands) await confirm(command); };
  const waiting = (path?: string) => path ? remote.repositories.queue.writesFor(id, path).length : remote.repositories.queue.writes(id).length;
  const save = async (path: string, text: string | null) => {
    if (text === null) await storage.remove(path); else await storage.write(path, text);
    remote.hosted.notify(workspace, path);
    await new Promise((done) => setImmediate(done));
  };
  const conflicts = () => database.query('SELECT path FROM repository_conflicts').all();
  /** Both sides hold the same, nothing waits and nobody is asked. */
  const settled = async (...paths: string[]) => {
    for (const path of paths) assert.equal(disk.get(path) ?? null, await storage.read(path), path);
    assert.deepEqual(conflicts(), []);
    assert.equal(waiting(), 0);
  };
  const connect = () => send(Object.fromEntries(disk));
  /** A fresh start: folder, Joinlet and queue hold only these. */
  const start = async (seed: Record<string, string>) => {
    database.query('DELETE FROM repository_commands').run(); database.query('DELETE FROM repository_conflicts').run(); database.query('DELETE FROM repository_baseline').run();
    database.query('DELETE FROM hosted_files').run(); disk.clear();
    for (const [path, text] of Object.entries(seed)) disk.set(path, text);
    await connect();
    await drain();
  };
  const measured = async (run: () => Promise<unknown>) => {
    Bun.gc(true);
    const before = process.memoryUsage().rss, started = performance.now();
    let peak = before;
    const watch = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 5);
    await run();
    clearInterval(watch);
    return { ms: performance.now() - started, mb: (Math.max(peak, process.memoryUsage().rss) - before) / 1e6 };
  };

  // The computer off and a large document saved 600 times: one write waits.
  await start({ 'docs/big.md': 'first\n' });
  const big = 'x'.repeat(900_000);
  for (let n = 0; n < 600; n++) await save('docs/big.md', `${n}\n${big}`);
  assert.equal(waiting(), 1);
  const back = await measured(async () => { await connect(); await drain(); });
  console.log(`600 saves: back in ${Math.round(back.ms)} ms, ${Math.round(back.mb)} MB more`);
  assert.ok(back.ms < 4000 && back.mb < 200);
  await settled('docs/big.md');

  // Fetched, saved five more times before the confirmation: the echo is known and one write goes from it to the last.
  await start({ 'docs/a.md': 'a0\n' });
  await save('docs/a.md', 'a1\n');
  const [c1] = await poll();
  for (let n = 2; n <= 6; n++) await save('docs/a.md', `a${n}\n`);
  assert.equal(waiting(), 2);
  await confirm(c1!);
  const [next] = await poll();
  assert.deepEqual([next!.changes[0]!.expected, next!.changes[0]!.text], ['a1\n', 'a6\n']);
  await drain(); await settled('docs/a.md');

  // Written, the confirmation lost, saved again and fetched again.
  await save('docs/a.md', 'b1\n');
  write((await poll())[0]!);
  await save('docs/a.md', 'b2\n');
  await drain(); await settled('docs/a.md');

  // A computer that fetches and cannot write: never more than three, and it ends with the last text.
  for (let n = 0; n < 50; n++) { await save('docs/a.md', `c${n}\n`); await poll(); assert.ok(waiting('docs/a.md') <= 3); }
  await drain(); await settled('docs/a.md');

  // Removed and created again while off.
  await save('docs/a.md', null);
  await save('docs/a.md', 'again\n');
  assert.equal(waiting(), 1);
  await connect(); await drain(); await settled('docs/a.md');

  // Queues piled up by the old rule: every save queued, and past the hundredth all expect the hundredth text.
  for (const changedFirst of [false, true]) {
    const paths = ['docs/a.md', 'docs/b.md', 'docs/c.md'];
    await start(Object.fromEntries(paths.map((path) => [path, 'v0\n'])));
    for (const path of paths) {
      for (let n = 1; n <= 391 / 3 + 1; n++) remote.repositories.queue.command(id, { type: 'apply', changes: [{ path, text: `v${n}\n`, expected: `v${Math.min(n - 1, 100)}\n` }] });
      await storage.write(path, 'v131\n');
    }
    if (changedFirst) {
      for (const path of paths) await save(path, 'v132\n');
      for (const path of paths) assert.equal(waiting(path), 1);
      // The oldest replaced one's `expected`, which is what the computer holds.
      for (const command of await poll()) assert.equal(command.changes[0]!.expected, 'v0\n');
    }
    await connect(); await drain(); await settled(...paths);
    for (const path of paths) assert.equal(disk.get(path), changedFirst ? 'v132\n' : 'v131\n');
  }

  // Held back by the size of one poll: what did not go is still replaced, not taken as fetched.
  const paths = Array.from({ length: 12 }, (_, n) => `docs/p${n}.md`);
  await start(Object.fromEntries(paths.map((path) => [path, 'v0\n'])));
  for (const path of paths) await save(path, `1${'y'.repeat(900_000)}`);
  const taken = await poll();
  assert.ok(taken.length > 0 && taken.length < 12);
  for (const path of paths) await save(path, 'v2\n');
  assert.deepEqual([waiting(paths[0]), waiting(paths[11])], [2, 1]);
  for (const command of taken) await confirm(command);
  await drain(); await settled(...paths);

  // Writes for files long gone, never confirmed, are not read back into memory by an upload.
  await start({ 'docs/a.md': 'a\n' });
  const half = 'z'.repeat(1_000_000);
  for (let n = 0; n < 300; n++) remote.repositories.queue.command(id, { type: 'apply', changes: [{ path: `docs/gone${n}.md`, text: half, expected: half }] });
  const upload300 = await measured(connect);
  console.log(`300 writes of 2 MB waiting: upload in ${Math.round(upload300.ms)} ms, ${Math.round(upload300.mb)} MB more`);
  assert.ok(upload300.mb < 200);
  console.log('Joinlet upload cost smoke passed.');
} finally {
  remote.drain(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); remote.auth.close();
  await rm(config, { recursive: true, force: true });
}
process.exit(0);
