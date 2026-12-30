import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { collaborationRoomName } from '@strukt/workspace/collaboration';
import { createSqliteCollaborationPersistence } from '@strukt/workspace/collaboration-sqlite';
import { tokenHash } from './accounts';
import { createRemoteApp } from './app';
import { createRemoteCollaboration } from './collaboration';
import { privateValues } from './secrets';

// A synthetic GitHub: the OAuth `code` is the access token, which names the person.
const people: Record<string, { id: number; login: string; repo: string }> = {
  'token-a': { id: 4242, login: 'octo-a', repo: 'org/repo-a' }, 'token-b': { id: 5151, login: 'octo-b', repo: 'org/repo-b' },
};
const github = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.hostname === 'github.com') return Response.json({ access_token: JSON.parse(String(init?.body)).code, refresh_token: 'synthetic-refresh', expires_in: 3600 });
  const person = people[String((init?.headers as Record<string, string>).authorization).replace('Bearer ', '')];
  if (!person) return Response.json({}, { status: 401 });
  if (url.pathname === '/user') return Response.json({ id: person.id, login: person.login });
  if (url.pathname === '/user/repos') return Response.json([{ full_name: person.repo, permissions: { push: true } }]);
  return Response.json({}, { status: 404 });
}) as typeof fetch;

// A timer or a socket handler that trips over the deleted workspace must not go unnoticed.
const crashes: unknown[] = [];
process.on('uncaughtException', error => { crashes.push(error); });
process.on('unhandledRejection', error => { crashes.push(error); });

const dir = await mkdtemp(join(tmpdir(), 'joinlet-deletion-'));
let time = Date.now();
const password = 'test-only-delete-1!';
const options = { publicUrl: 'https://app.joinlet.test', siteUrl: 'https://joinlet.test', deploymentMode: 'cloud' as const, encryptionKey: 'c'.repeat(64),
  databasePath: join(dir, 'remote.sqlite'), now: () => time, githubClientId: 'synthetic', githubClientSecret: 'synthetic', fetch: github };
const remote = createRemoteApp(options);
const collaboration = createRemoteCollaboration(options, remote.auth, remote.hosted);
const server = remote.app.listen(0, '127.0.0.1');
server.on('upgrade', (request, socket, head) => void collaboration.upgrade(request, socket, head));
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const db = remote.auth.database, store = remote.hosted.store, auth = remote.auth;
const values = privateValues(options.encryptionKey);
const sockets: WebSocket[] = [];
const request = (path: string, body?: unknown, cookie?: string, csrf?: string, origin = options.publicUrl) => fetch(base + path, {
  redirect: 'manual', method: body === undefined ? 'GET' : 'POST', headers: {
    host: new URL(options.publicUrl).host, ...(body !== undefined ? { origin, 'content-type': 'application/json' } : {}),
    ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-strukt-csrf': csrf } : {}),
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const signIn = async (email: string) => {
  const response = await request('/api/auth/login', { email, password });
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie().find(c => c.startsWith('joinlet_session='))!.split(';')[0]!;
  const me = await (await request('/api/auth/me', undefined, cookie)).json() as { csrf: string };
  return { cookie, token: cookie.slice('joinlet_session='.length), csrf: me.csrf };
};
const connect = async (cookie: string, workspace: string) => {
  const socket = new WebSocket(base.replace('http:', 'ws:') + `/api/collaboration?repo=${encodeURIComponent(workspace)}&kind=doc&slug=notes`, { headers: { host: new URL(options.publicUrl).host, cookie, origin: options.publicUrl } });
  sockets.push(socket); await once(socket, 'open'); return socket;
};
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
const withinSeconds = (socket: WebSocket) => Promise.race([once(socket, 'close'), sleep(4000).then(() => { throw Error('A revoked socket stayed connected.'); })]);

const hash = await Bun.password.hash(password, { algorithm: 'argon2id', memoryCost: 65536, timeCost: 2 });
const addAccount = (id: number, email: string) => db.query('INSERT INTO accounts(id,name,email,password_hash,created_at) VALUES (?,?,?,?,?)').run(id, email.split('@')[0], email, hash, time);
// Distinctive ids: a number is searched for as a whole word, so nothing else can be mistaken for the account.
const A = 424242, B = 515151;
addAccount(A, 'a@example.test'); addAccount(B, 'b@example.test');

/** Gives an account something in every table that can hold its data; returns what to look for afterwards. */
async function populate(id: number, tag: 'a' | 'b') {
  const needles: string[] = [`${tag}@example.test`, `secret-notes-${tag}`], person = people[`token-${tag}`]!;
  const session = await signIn(`${tag}@example.test`);
  needles.push(tokenHash(session.token));
  // Workspaces, files, versions, an invitation with a guest, AI settings.
  const first = store.workspaceFor(id), second = store.createWorkspace(id, 'Second');
  for (const workspace of [first, second]) { await store.adapter(workspace).write('docs/notes.md', `secret-notes-${tag}`); await store.adapter(workspace).write('versions/a/1.json', '{}'); await store.adapter(workspace).write('.joinlet-trash/x/docs/notes.md', `secret-notes-${tag}`); }
  needles.push(first, second);
  store.createInvite(store.access({ userId: id, csrf: 'x' }, first), { name: `guest-${tag}`, role: 'edit', ttl: '24h' });
  const invite = store.invites(first, options.publicUrl)[0]!;
  const guest = store.join(invite.url.split('/').pop()!);
  needles.push(invite.id, tokenHash(guest));
  store.saveSettings(id, JSON.stringify({ provider: 'openai', keys: { openai: `sk-test-${tag}` } }));
  // A synthetic GitHub link, then an agent's authorization made with that GitHub identity (no web session) and one for a Cloud workspace.
  const flow = auth.startWebLogin(session.token);
  const linked = await auth.finishWebLogin(`token-${tag}`, new URL(flow.url).searchParams.get('state')!, flow.verifier, session.token);
  needles.push(linked.githubSession!);
  const client = auth.provider.clientsStore.registerClient!({ client_id: `client-${tag}`, redirect_uris: ['http://127.0.0.1/callback'] } as never) as never;
  const authorize = (state: string) => {
    db.query("INSERT INTO records(kind,id,value,expires) VALUES ('flow',?,?,?)").run(tokenHash(state), JSON.stringify({ clientId: `client-${tag}`, redirectUri: 'http://127.0.0.1/callback', codeChallenge: 'x', resource: auth.resource, scopes: ['strukt'] }), time + 600_000);
    return state;
  };
  const exchange = (redirect: string) => auth.provider.exchangeAuthorizationCode(client, new URL(redirect).searchParams.get('code')!, undefined, 'http://127.0.0.1/callback');
  const pending = authorize(`github-flow-${tag}`);
  await auth.githubCallback(`token-${tag}`, pending);
  const selected = auth.selectRepo(pending, person.repo);
  needles.push(auth.browserGrant(selected.browserToken)!.githubSession);
  const githubGrant = await exchange(selected.redirect);
  authorize(`unfinished-flow-${tag}`); await auth.githubCallback(`token-${tag}`, `unfinished-flow-${tag}`); // a GitHub authorization nobody completed
  needles.push(tokenHash(`unfinished-flow-${tag}`));
  const cloud = await exchange(auth.selectCloudWorkspace(authorize(`cloud-flow-${tag}`), session.token, first, store.owner));
  // The repository connection and everything hanging from it.
  const connection = `connection-${tag}`;
  remote.repositories.queue.put({ id: connection, owner: id, workspace: second, kind: 'github', data: JSON.stringify({ repo: person.repo, branch: 'main' }), status: '{}', updated: time, version: 0 });
  remote.repositories.queue.enqueue(connection); remote.repositories.queue.command(connection, { type: 'sync' });
  needles.push(connection, second);
  db.query('INSERT INTO repository_baseline(connection,path,text) VALUES (?,?,?)').run(connection, `baseline-${tag}.json`, '{}');
  db.query('INSERT INTO repository_conflicts(connection,path,folder) VALUES (?,?,?)').run(connection, `conflict-${tag}.json`, '{}');
  db.query('INSERT INTO repository_discarded(connection,path,kept,lost,created) VALUES (?,?,?,?,?)').run(connection, `discarded-${tag}.json`, '{}', '{}', 1);
  db.query('INSERT INTO repository_listed(connection,manifest) VALUES (?,?)').run(connection, '{}');
  db.query('INSERT INTO repository_replies(id,connection,value,created) VALUES (?,?,?,?)').run(`reply-${tag}`, connection, values.seal('{}', `repository-reply:${connection}`), time);
  db.query('INSERT INTO repository_credentials(owner,value,version) VALUES (?,?,?)').run(id, values.seal('{"token":"synthetic"}', `repository-github:${id}`), 0);
  db.query('INSERT INTO repository_oauth(state,owner,session,expires,workspace) VALUES (?,?,?,?,?)').run(`oauth-${tag}`, id, tokenHash(session.token), time + 600_000, first);
  db.query('INSERT INTO repository_pairing(code,owner,workspace,expires,version) VALUES (?,?,?,?,?)').run(`pairing-${tag}`, id, first, time + 600_000, 0);
  db.query('INSERT INTO repository_archives(workspace,files) VALUES (?,?)').run(second, '{}');
  db.query('INSERT INTO hosted_imports(owner,draft,workspace) VALUES (?,?,?)').run(id, `draft-${tag}`, second);
  db.query('INSERT INTO repository_analysis_cache(key,value,created) VALUES (?,?,?)').run(`cache-${tag}`, values.seal('{"files":[]}', `repository-analysis:${id}`), time);
  needles.push(`reply-${tag}`, `oauth-${tag}`, `pairing-${tag}`, `cache-${tag}`);
  // Live editing: a room per socket, plus a stored room with a pending update.
  const owner = await connect(session.cookie, first), guestSocket = await connect(`joinlet_guest=${guest}`, first);
  const extra = collaborationRoomName(first, 'doc:extra'), document = new Y.Doc(), persistence = createSqliteCollaborationPersistence(db);
  document.getText('text').insert(0, `secret-notes-${tag}`);
  await persistence.replace(extra, Y.encodeStateAsUpdate(document), {}); await persistence.append(extra, Y.encodeStateAsUpdate(document));
  return { id, tag, session, needles, owner, guestSocket, guest, tokens: { github: githubGrant.access_token, cloud: cloud.access_token }, workspaces: [first, second] };
}

// Every row of every table, as text; a blob is read as text too, so a document's words can be found inside it.
const dump = () => (db.query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[])
  .flatMap(({ name }) => (db.query(`SELECT * FROM "${name}"`).all() as object[]).map(row => `${name} ${JSON.stringify(row, (_key, value) => value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : value)}`));
const refers = (row: string, account: { id: number; needles: string[] }) => new RegExp(`(?<![0-9A-Za-z])${account.id}(?![0-9A-Za-z])`).test(row) || account.needles.some(needle => row.includes(needle));
const tableOf = (row: string) => row.split(' ', 1)[0]!;

let failure: unknown;
try {
  const a = await populate(A, 'a'), b = await populate(B, 'b');
  const c = auth.accounts.github(777, 'octo-c'); // GitHub only: no password
  await sleep(800); // rooms finish opening and projecting before the snapshot
  const before = dump();
  // Every table must hold something of the account, or be a table that belongs to no account.
  const shared = new Set(['account_migrations', 'repository_webhooks']);
  db.query('INSERT INTO repository_webhooks(id,created) VALUES (?,?)').run('delivery-1', time);
  const tables = new Set(before.map(tableOf));
  for (const table of tables) if (!shared.has(table)) assert(before.some(row => tableOf(row) === table && refers(row, a)), `the scenario leaves ${table} without a row of the account: populate it, and delete it in accountDeletion.ts`);
  const beforeSweep = dump();

  const aCookie = a.session.cookie;
  // Refusals leave everything as it was.
  assert.equal((await request('/api/auth/delete-account', { password }, aCookie)).status, 401, 'no CSRF token');
  assert.equal((await request('/api/auth/delete-account', { password }, aCookie, a.session.csrf, 'https://attacker.test')).status, 403, 'another origin');
  assert.equal((await request('/api/auth/delete-account', { password: 'wrong-password-1!' }, aCookie, a.session.csrf)).status, 401, 'wrong password');
  assert.equal((await request('/api/auth/delete-account', {}, aCookie, a.session.csrf)).status, 401, 'no password');
  assert.equal((await request('/api/auth/delete-account', { password }, b.session.cookie, a.session.csrf)).status, 401, "another account's token");
  assert.deepEqual(dump().sort(), beforeSweep.sort(), 'a refused request changes nothing');
  assert.equal((await request('/api/remote/session', undefined, aCookie)).status, 200);

  // The real thing.
  const closing = [withinSeconds(a.owner), withinSeconds(a.guestSocket)];
  const deleted = await request('/api/auth/delete-account', { password }, aCookie, a.session.csrf);
  assert.equal(deleted.status, 200);
  assert(deleted.headers.getSetCookie().some(cookie => /^joinlet_session=;/.test(cookie)), 'the session cookie is cleared');
  await Promise.all(closing);
  assert.equal((await request('/api/remote/session', undefined, aCookie)).status, 401, 'the session ended');
  assert.equal((await request('/api/auth/login', { email: 'a@example.test', password })).status, 401, 'the account no longer exists');
  assert.equal((await request('/api/remote/session', undefined, `joinlet_guest=${a.guest}`)).status, 401, "the guest's access ended with the workspace");
  await assert.rejects(auth.provider.verifyAccessToken(a.tokens.github)); await assert.rejects(auth.provider.verifyAccessToken(a.tokens.cloud));
  await sleep(1500); // the live-editing server's timers run with the workspace gone; none may throw
  assert.deepEqual(crashes, [], 'nothing threw while the workspace was gone');

  // The other account is exactly as it was, and nothing of the deleted one is left in any table.
  const after = dump();
  const audit = after.filter(row => row.includes('account.deleted'));
  assert.equal(audit.length, 1, 'the deletion is logged once');
  assert(!refers(audit[0]!, a) && !refers(audit[0]!, b), 'the log keeps the fact only');
  assert.deepEqual(after.filter(row => !row.includes('account.deleted')).sort(), beforeSweep.filter(row => !refers(row, a)).sort());
  assert.equal(a.owner.readyState, WebSocket.CLOSED);
  assert.equal(b.owner.readyState, WebSocket.OPEN); assert.equal(b.guestSocket.readyState, WebSocket.OPEN);
  const bSession = await signIn('b@example.test');
  assert.equal((await request('/api/remote/workspaces', undefined, bSession.cookie)).status, 200);
  assert.equal((await request('/api/remote/session', undefined, `joinlet_guest=${b.guest}`)).status, 200);
  await auth.provider.verifyAccessToken(b.tokens.github); await auth.provider.verifyAccessToken(b.tokens.cloud);
  assert.equal(store.workspaceFor(B), b.workspaces[0], 'the other account keeps its workspaces');

  // A GitHub-only account proves itself with a recent sign-in.
  const stale = auth.createWebSession(c.id);
  time += 11 * 60_000;
  const staleRequest = await request('/api/auth/delete-account', {}, `joinlet_session=${stale.token}`, stale.csrf);
  assert.equal(staleRequest.status, 401); assert.deepEqual(await staleRequest.json(), { error: 'recent_sign_in_required' });
  assert(auth.accounts.get(c.id));
  const fresh = auth.createWebSession(c.id);
  assert.equal((await request('/api/auth/delete-account', {}, `joinlet_session=${fresh.token}`, fresh.csrf)).status, 200);
  assert.equal(auth.accounts.get(c.id), null);

  // Shutting down releases the deleted workspace's rooms without error and without writing it back.
  await collaboration.shutdown();
  assert(!dump().some(row => refers(row, a)), 'nothing of the deleted account came back');
  assert.deepEqual(crashes, []);

  // The address and the GitHub identity are free again, and start empty.
  assert.equal((await request('/api/auth/register', { email: 'a@example.test', password })).status, 200);
  await signIn('a@example.test');
  const reborn = auth.accounts.byEmail('a@example.test')!;
  assert.notEqual(reborn.id, A);
  assert.equal(store.listWorkspaces(reborn.id).length, 1);
  assert.notEqual(auth.accounts.github(4242, 'octo-a').id, A);
  console.log('Joinlet account deletion smoke passed: every table swept, the other account intact, sessions, sockets and agents ended.');
} catch (error) { failure = error; } finally {
  for (const socket of sockets) socket.terminate();
  await collaboration.shutdown().catch(() => {}); // stops the live-editing timers before the database closes
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  remote.drain(); remote.auth.close(); await rm(dir, { recursive: true, force: true });
}
if (failure) { console.error(failure); process.exit(1); }
process.exit(0);
