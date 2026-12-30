// The server's log against a real server: what gets a line, what never does, and that nothing marked leaks into it.
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createRemoteApp } from './app';
import { createRemoteCollaboration } from './collaboration';
import { createLog, errorInfo } from './requestLog';

const MARK = 'SENTINEL', IP = '203.0.113.77';
const lines: string[] = [];
const print = console.log;
console.log = console.warn = console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
const entries = () => lines.map((line) => JSON.parse(line) as Record<string, any>);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const directory = await mkdtemp(join(tmpdir(), 'joinlet-log-'));
const port = 41000 + Math.floor(Math.random() * 90), origin = `http://127.0.0.1:${port}`;
const options = { deploymentMode: 'cloud' as const, publicUrl: origin, databasePath: join(directory, 'remote.sqlite'), encryptionKey: '7'.repeat(64) };
const remote = createRemoteApp(options), collaboration = createRemoteCollaboration(options, remote.auth, remote.hosted);
const server = remote.app.listen(port, '127.0.0.1');
server.on('upgrade', (req, socket, head) => void collaboration.upgrade(req, socket, head));

try {
  const account = remote.auth.accounts.register(`${MARK}@example.test`, `${MARK}-password`)!;
  const session = remote.auth.createWebSession(account.id), workspace = remote.hosted.store.workspaceFor(account.id);
  const headers = { cookie: `joinlet_session=${session.token}; other=${MARK}`, 'x-forwarded-for': IP, 'user-agent': MARK };
  const call = (path: string, body?: unknown, extra: Record<string, string> = {}) => fetch(`${origin}${path}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const { csrf } = await (await call('/api/remote/session')).json() as { csrf: string };
  const save = (expected: string | null) => call('/api/remote/workspace', { repo: workspace, path: `docs/${MARK}.md`, text: `${MARK} text`, expected }, { 'x-strukt-csrf': csrf });

  // Health checks and ordinary requests (a 401 and a 404 included) leave no line.
  for (const path of ['/health', '/api/remote/session', `/api/remote/workspace?repo=${workspace}&all=1`, `/nowhere/${MARK}`]) await call(path);
  assert.equal((await save(null)).status, 200);
  assert.deepEqual(lines, []);

  // A save that lost the race.
  const conflict = await save(`${MARK} stale`);
  assert.equal(conflict.status, 409);
  await wait(50);
  assert.partialDeepStrictEqual(entries().at(-1), { event: 'request', method: 'POST', route: '/api/remote/workspace', status: 409, requestId: conflict.headers.get('x-request-id') });

  // A slow request: the body arrives late.
  await new Promise<void>((done, fail) => {
    const slow = request(`${origin}/join/${MARK}?invite=${MARK}`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '2' } }, (res) => { res.resume(); res.on('end', done); });
    slow.on('error', fail); slow.flushHeaders(); setTimeout(() => slow.end('{}'), 1_200);
  });
  await wait(50);
  assert.partialDeepStrictEqual(entries().at(-1), { route: '/join/:id', method: 'POST' });
  assert.ok(entries().at(-1)!.durationMs > 1_000);

  // The live connection ended with an error: a text frame, then a message over the size limit.
  const open = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/collaboration?repo=${encodeURIComponent(workspace)}&kind=doc&slug=${MARK}`, { headers: { ...headers, origin } });
    socket.on('error', () => {});
    await new Promise((done) => socket.once('message', done));
    return socket;
  };
  for (const payload of [`${MARK} text frame`, Buffer.alloc(1_100_000, MARK)]) {
    const before = lines.length, socket = await open();
    socket.send(payload);
    for (let i = 0; i < 100 && lines.length === before; i++) await wait(50);
    assert.equal(entries().at(-1)!.event, 'live_connection_closed');
    assert.ok(![1000, 1001, 1005].includes(entries().at(-1)!.code));
    assert.equal(typeof entries().at(-1)!.durationMs, 'number');
  }
  const before = lines.length;
  (await open()).close(1000);
  await wait(300);
  assert.equal(lines.length, before, 'an ordinary ending leaves no line');

  // A failure inside the server: the storage table is gone. Repeated, it stops writing.
  const db = new Database(options.databasePath);
  db.exec('ALTER TABLE hosted_files RENAME TO hosted_files_gone');
  const earlier = lines.splice(0);
  for (let i = 0; i < 40; i++) assert.equal((await save(null)).status, 500);
  await wait(100);
  assert.equal(lines.length, 10);
  assert.partialDeepStrictEqual(entries()[0], { status: 500, route: '/api/remote/workspace', errorType: 'SQLiteError' });
  assert.match(entries()[0]!.errorOrigin, /^(apps|packages)\/.+\.ts:\d+$/);
  db.exec('ALTER TABLE hosted_files_gone RENAME TO hosted_files');
  db.close();

  // An error whose message quotes content, even shaped like a stack frame, gives only its type and origin.
  assert.doesNotMatch(JSON.stringify(errorInfo(new TypeError(`${MARK}\n    at /apps/${MARK}.ts:1:1`))), new RegExp(MARK));

  // The ceiling per minute, and the count of what was left out.
  const written: string[] = [];
  let now = 0;
  const log = createLog((line) => written.push(line), () => now);
  for (let i = 0; i < 500; i++) log(`kind-${i}`, {});
  assert.equal(written.length, 120);
  now = 60_000; log('next', {});
  assert.partialDeepStrictEqual(JSON.parse(written[120]!), { event: 'log_dropped', lines: 380 });

  // Nothing marked, no address, no session, token or id of the workspace in anything the server printed.
  const everything = [...earlier, ...lines];
  for (const secret of [MARK, IP, '127.0.0.1', session.token, csrf, workspace]) assert.ok(!everything.join('\n').includes(secret), `the log leaked ${secret.slice(0, 8)}`);
  print('Joinlet request log smoke passed');
} catch (error) {
  print(lines.join('\n'));
  throw error;
} finally {
  await collaboration.shutdown();
  server.close(); remote.drain(); remote.auth.close();
  await rm(directory, { recursive: true, force: true });
}
process.exit(0);
