// The server's log against a real server: what gets a line, what never does, and that nothing marked leaks into it.
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { COLLAB_UPDATE, collaborationPacket } from '@strukt/workspace/collaboration';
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
const options = { deploymentMode: 'cloud' as const, publicUrl: origin, databasePath: join(directory, 'remote.sqlite'), encryptionKey: '7'.repeat(64),
  // The only outbound calls here are the AI provider's: it is down, with an error that quotes user data.
  fetch: (async () => { throw new TypeError(MARK); }) as unknown as typeof fetch };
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

  // A diagram repair says how many and of which kind, never the ids.
  const manifest = JSON.parse((await remote.hosted.store.adapter(workspace).read('strukt.json'))!);
  const items = remote.hosted.store.adapter(workspace);
  await items.write('strukt.json', JSON.stringify({ ...manifest, diagrams: [{ slug: 'plan', title: MARK }], docs: [{ slug: 'note', title: MARK }] }));
  await items.write('diagrams/plan.strukt.json', JSON.stringify({ version: 1, nodes: [{ id: MARK }] }));
  await items.write('docs/note.md', 'text');
  const edit = async (kind: 'doc' | 'diagram', slug: string, change: (doc: Y.Doc) => void) => {
    const doc = new Y.Doc();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/collaboration?repo=${encodeURIComponent(workspace)}&kind=${kind}&slug=${slug}`, { headers: { ...headers, origin } });
    await new Promise<void>((done) => socket.on('message', (data: Buffer) => { if (data[0] === COLLAB_UPDATE) { Y.applyUpdate(doc, data.subarray(1)); done(); } }));
    const before = Y.encodeStateVector(doc);
    change(doc);
    socket.send(collaborationPacket(COLLAB_UPDATE, Y.encodeStateAsUpdate(doc, before)));
    return socket;
  };
  const until = async (event: string) => {
    for (let i = 0; i < 160 && !entries().some((entry) => entry.event === event); i++) await wait(50);
    const found = entries().filter((entry) => entry.event === event);
    assert.ok(found.length, `no ${event} line`);
    return found;
  };
  const repaired = await edit('diagram', 'plan', (doc) => doc.getMap('element-order').set(`${MARK}-ghost`, 9));
  assert.partialDeepStrictEqual((await until('collaboration_repair'))[0], { repairs: 1, kinds: ['order'] });
  repaired.close(1000);
  await wait(3_000);

  // A live edit that cannot be saved: when it is written to the files, and when it cannot even be stored.
  const db = new Database(options.databasePath);
  const writing = await edit('doc', 'note', (doc) => doc.getText('text').insert(0, MARK));
  await wait(300);
  db.exec('ALTER TABLE hosted_files RENAME TO hosted_files_gone');
  const projection = await until('collaboration_save_failed');
  await wait(100);
  assert.equal(entries().filter((entry) => entry.event === 'collaboration_save_failed').length, 1, 'one failure, one line');
  assert.partialDeepStrictEqual(projection[0], { during: 'projection', errorType: 'SQLiteError' });
  db.exec('ALTER TABLE hosted_files_gone RENAME TO hosted_files');
  writing.close(1000);
  await wait(300);
  const tables = (db.query("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'collab%'").all() as { name: string }[]).map((row) => row.name);
  const storing = await edit('doc', 'note', () => {});
  await wait(300);
  for (const name of tables) db.exec(`ALTER TABLE ${name} RENAME TO gone_${name}`);
  const refused = new Y.Doc(); refused.getText('text').insert(0, MARK);
  storing.send(collaborationPacket(COLLAB_UPDATE, Y.encodeStateAsUpdate(refused)));
  for (let i = 0; i < 100 && !entries().some((entry) => entry.during === 'edit'); i++) await wait(50);
  assert.partialDeepStrictEqual(entries().find((entry) => entry.during === 'edit'), { event: 'collaboration_save_failed', errorType: 'SQLiteError' });
  for (const name of tables) db.exec(`ALTER TABLE gone_${name} RENAME TO ${name}`);
  storing.close();
  await wait(3_500);

  // Faults of the request are answered 4xx and leave no line, an upload cut short included.
  const quiet = lines.length;
  assert.equal((await call('/api/x', '{}', { 'content-type': `application/json; charset=${MARK}` })).status, 415);
  assert.equal((await call('/api/x', '{}', { 'content-encoding': MARK })).status, 415);
  assert.equal((await call('/api/x', `{${MARK}`)).status, 400);
  await new Promise<void>((done) => {
    const cut = request(`${origin}/api/x`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '50' } });
    cut.on('error', () => {}); cut.write('{"a":'); setTimeout(() => { cut.destroy(); setTimeout(done, 100); }, 100);
  });
  assert.deepEqual(lines.slice(quiet), []);

  // Every other place that answers 5xx hands its error over. Login, the AI settings, the repository routes, pages.
  const broken = async (tables: string[], run: () => Promise<Response>, status: number) => {
    for (const name of tables) db.exec(`ALTER TABLE ${name} RENAME TO gone_${name}`);
    const before = lines.length, response = await run();
    for (const name of tables) db.exec(`ALTER TABLE gone_${name} RENAME TO ${name}`);
    await wait(50);
    assert.equal(response.status, status);
    const entry = entries().slice(before).find((item) => item.status === status)!;
    assert.match(String(entry?.errorOrigin), /^(apps|packages)\//, JSON.stringify(entry));
    return entry.errorOrigin as string;
  };
  assert.match(await broken(['accounts'], () => call('/api/auth/login', { email: `${MARK}@example.test`, password: `${MARK}-password` }, { origin }), 500), /./);
  await broken([], () => call('/api/settings/openrouter-models'), 502);
  await broken([], () => call('/api/repositories/github/authorize', {}, { 'x-strukt-csrf': csrf, origin }), 503);
  await broken(['records'], () => call('/mcp/consent?state=x'), 500);
  const healthy = remote.auth.healthy;
  remote.auth.healthy = () => { throw new Error(MARK); };
  await broken([], () => call('/ready'), 503);
  remote.auth.healthy = healthy;

  // A failure inside the server: the storage table is gone. Repeated, it stops writing.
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
  assert.partialDeepStrictEqual(JSON.parse(written[120]!), { event: 'log_dropped', lines: 380, failures: 0 });

  // Lines anyone can provoke, however varied, never take the place of a failure of the server.
  written.length = 0;
  for (let i = 0; i < 500; i++) log(`noise-${i}`, {});
  log('500 SQLiteError', { status: 500 }, true);
  assert.equal(written.filter((line) => line.includes('"status":500')).length, 1);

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
