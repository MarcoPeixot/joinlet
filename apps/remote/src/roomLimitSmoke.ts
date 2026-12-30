import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { COLLAB_CLOSE_BUSY, COLLAB_UPDATE } from '@strukt/workspace/collaboration';
import { createRemoteApp } from './app';
import { ACCOUNT_SOCKETS, createRemoteCollaboration } from './collaboration';

// A team keeps one connection per item each person visited: only an absurd number is turned away.
assert.ok(ACCOUNT_SOCKETS >= 500);

const dir = await mkdtemp(join(tmpdir(), 'joinlet-rooms-'));
const options = { publicUrl: 'https://app.joinlet.test', siteUrl: 'https://joinlet.test', deploymentMode: 'cloud' as const, encryptionKey: 'c'.repeat(64),
  databasePath: join(dir, 'remote.sqlite'), githubClientId: 'synthetic', githubClientSecret: 'synthetic' };
const remote = createRemoteApp(options);
const collaboration = createRemoteCollaboration(options, remote.auth, remote.hosted);
const server = remote.app.listen(0, '127.0.0.1');
server.on('upgrade', (request, socket, head) => void collaboration.upgrade(request, socket, head));
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`, host = new URL(options.publicUrl).host;

const email = 'rooms@example.test', password = 'test-only-rooms-1!';
remote.auth.database.query('INSERT INTO accounts(id,name,email,password_hash,created_at) VALUES (?,?,?,?,?)')
  .run(424242, 'rooms', email, await Bun.password.hash(password, { algorithm: 'argon2id', memoryCost: 65536, timeCost: 2 }), Date.now());
const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { host, origin: options.publicUrl, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().find(c => c.startsWith('joinlet_session='))!.split(';')[0]!;
const workspace = remote.hosted.store.workspaceFor(424242);
// Spread over many items, as a team's tabs are.
const DOCS = 100;
for (let i = 0; i < DOCS; i++) await remote.hosted.store.adapter(workspace).write(`docs/notes-${i}.md`, 'notes');

const sockets: WebSocket[] = [];
/** Resolves with the room's state, or with the code the connection was closed with. */
const connect = () => new Promise<'joined' | number>((done, fail) => {
  const socket = new WebSocket(`${base.replace('http:', 'ws:')}/api/collaboration?repo=${encodeURIComponent(workspace)}&kind=doc&slug=notes-${sockets.length % DOCS}`, { headers: { host, cookie, origin: options.publicUrl } });
  sockets.push(socket);
  socket.on('message', (data: Buffer) => { if (data[0] === COLLAB_UPDATE) done('joined'); });
  socket.once('close', done);
  socket.once('error', fail);
});
const joined: ('joined' | number)[] = [];
while (joined.length < ACCOUNT_SOCKETS) joined.push(...await Promise.all(Array.from({ length: 50 }, connect)));
assert.ok(joined.every(result => result === 'joined'));
assert.equal(await connect(), COLLAB_CLOSE_BUSY);
assert.ok(sockets.slice(0, ACCOUNT_SOCKETS).every(socket => socket.readyState === WebSocket.OPEN));

for (const socket of sockets) socket.terminate();
await collaboration.shutdown();
server.close();
await rm(dir, { recursive: true, force: true });
console.log('Joinlet room limit smoke passed');
process.exit(0);
