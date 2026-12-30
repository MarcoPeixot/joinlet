import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { COLLAB_CLOSE_BUSY, COLLAB_UPDATE } from '@strukt/workspace/collaboration';
import { createRemoteApp } from './app';
import { ACCOUNT_SOCKETS, GUEST_SOCKETS, OWNER_SOCKETS, createRemoteCollaboration } from './collaboration';

// A team keeps one connection per item each person visited: only an absurd number is turned away.
assert.ok(ACCOUNT_SOCKETS >= 500);

const dir = await mkdtemp(join(tmpdir(), 'joinlet-rooms-'));
const options = { publicUrl: 'https://app.joinlet.test', siteUrl: 'https://joinlet.test', deploymentMode: 'cloud' as const, encryptionKey: 'c'.repeat(64),
  databasePath: join(dir, 'remote.sqlite'), githubClientId: 'synthetic', githubClientSecret: 'synthetic',
  // The administrator plan has no participant limit, so the connection limits are what is left to stop guests.
  adminGithubIds: new Set([424242]) };
const remote = createRemoteApp(options);
const collaboration = createRemoteCollaboration(options, remote.auth, remote.hosted);
const server = remote.app.listen(0, '127.0.0.1');
server.on('upgrade', (request, socket, head) => void collaboration.upgrade(request, socket, head));
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`, host = new URL(options.publicUrl).host;

const email = 'rooms@example.test', password = 'test-only-rooms-1!';
remote.auth.database.query('INSERT INTO accounts(id,name,email,password_hash,created_at,github_id) VALUES (?,?,?,?,?,424242)')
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
const connect = (as = cookie) => new Promise<'joined' | number>((done, fail) => {
  const socket = new WebSocket(`${base.replace('http:', 'ws:')}/api/collaboration?repo=${encodeURIComponent(workspace)}&kind=doc&slug=notes-${sockets.length % DOCS}`, { headers: { host, cookie: as, origin: options.publicUrl } });
  sockets.push(socket);
  socket.on('message', (data: Buffer) => { if (data[0] === COLLAB_UPDATE) done('joined'); });
  socket.once('close', done);
  socket.once('error', fail);
});
const fill = async (count: number, as?: string) => {
  const results: ('joined' | number)[] = [];
  while (results.length < count) results.push(...await Promise.all(Array.from({ length: Math.min(50, count - results.length) }, () => connect(as))));
  return results;
};
// View-only guests of one link: each has its own limit, and all of them together leave the owner's part.
const store = remote.hosted.store;
store.createInvite(store.access({ userId: 424242, csrf: 'x' }, workspace), { name: 'guest', role: 'view', ttl: '24h' });
const invite = store.invites(workspace, options.publicUrl)[0]!.url.split('/').pop()!;
const guest = () => `joinlet_guest=${store.join(invite)}`;
const first = guest();
assert.ok((await fill(GUEST_SOCKETS, first)).every(result => result === 'joined'));
assert.equal(await connect(first), COLLAB_CLOSE_BUSY);
for (let i = 1; i < (ACCOUNT_SOCKETS - OWNER_SOCKETS) / GUEST_SOCKETS; i++) assert.ok((await fill(GUEST_SOCKETS, guest())).every(result => result === 'joined'));
assert.equal(await connect(guest()), COLLAB_CLOSE_BUSY);
assert.ok((await fill(OWNER_SOCKETS)).every(result => result === 'joined'));
assert.equal(await connect(), COLLAB_CLOSE_BUSY);

for (const socket of sockets) socket.terminate();
await collaboration.shutdown();
server.close();
await rm(dir, { recursive: true, force: true });
console.log('Joinlet room limit smoke passed');
process.exit(0);
