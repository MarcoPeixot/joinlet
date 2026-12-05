import assert from 'node:assert/strict';
import { createRemoteApp } from './app';

// GitHub is synthetic: the token exchange answers one token and /user the identity of whoever "authorizes".
let identity = { id: 4242, login: 'octo-synthetic' };
const fakeGithub = Object.assign(async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'synthetic-token' });
  if (url === 'https://api.github.com/user') return Response.json(identity);
  return Response.json({ message: 'unexpected ' + url }, { status: 500 });
}, { preconnect: fetch.preconnect });

const remote = createRemoteApp({ publicUrl: 'http://127.0.0.1', encryptionKey: '0'.repeat(64), databasePath: ':memory:', githubClientId: 'synthetic', githubClientSecret: 'synthetic', fetch: fakeGithub });
const { accounts } = remote.auth;
const count = () => (remote.auth.database.query('SELECT count(*) AS n FROM accounts').get() as { n: number }).n;
const server = remote.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

try {
  // Rules: link a free identity, keep it idempotent, never take another account's nor replace a different one.
  const email = accounts.register('link@example.test', 'synthetic')!;
  assert.equal(accounts.linkGithub(email.id, 100, 'first'), 'linked');
  assert.equal(accounts.linkGithub(email.id, 100, 'renamed'), 'already');
  assert.equal(accounts.get(email.id)!.github_login, 'renamed');
  assert.equal(accounts.linkGithub(email.id, 101, 'other'), 'conflict');
  const second = accounts.register('second@example.test', 'synthetic')!;
  assert.equal(accounts.linkGithub(second.id, 100, 'first'), 'taken');
  assert.equal(accounts.get(second.id)!.github_id, null);
  assert.throws(() => accounts.linkGithub(second.id, 0, 'zero'));
  assert.equal(accounts.github(100, 'first').id, email.id, 'sign-in with the linked GitHub opens the email account');

  // Repository authorization from the Cloud panel links the identity of the signed-in account.
  const owner = accounts.register('cloud@example.test', 'synthetic')!;
  const session = remote.auth.createWebSession(owner.id);
  const headers = { cookie: `joinlet_session=${session.token}`, 'x-strukt-csrf': session.csrf, 'content-type': 'application/json' };
  const authorize = async () => {
    const response = await fetch(base + '/api/repositories/github/authorize', { method: 'POST', headers, body: '{}' });
    assert.equal(response.status, 200);
    const state = new URL((await response.json()).url).searchParams.get('state')!;
    const callback = await fetch(`${base}/github/callback?code=synthetic&state=${encodeURIComponent(state)}`, { headers: { cookie: headers.cookie }, redirect: 'manual' });
    assert.equal(callback.status, 302, await callback.text());
  };
  const before = count();
  await authorize();
  assert.equal(accounts.get(owner.id)!.github_id, 4242);
  assert.equal(accounts.github(4242, 'octo-synthetic').id, owner.id, 'no second account for the same person');
  assert.equal(count(), before);
  assert.ok(remote.auth.database.query('SELECT 1 FROM repository_credentials WHERE owner=?').get(owner.id));

  // Another account authorizing the same GitHub keeps its repository access but never takes the identity.
  const other = accounts.register('other@example.test', 'synthetic')!;
  const otherSession = remote.auth.createWebSession(other.id);
  headers.cookie = `joinlet_session=${otherSession.token}`; headers['x-strukt-csrf'] = otherSession.csrf;
  await authorize();
  assert.equal(accounts.get(other.id)!.github_id, null);
  assert.ok(remote.auth.database.query('SELECT 1 FROM repository_credentials WHERE owner=?').get(other.id));
  assert.equal(accounts.github(4242, 'octo-synthetic').id, owner.id);

  // "Authorize GitHub" in a signed-in web session (GitHub panel) links too, without switching accounts.
  identity = { id: 5151, login: 'web-synthetic' };
  const web = accounts.register('web@example.test', 'synthetic')!;
  const webSession = remote.auth.createWebSession(web.id);
  const flow = remote.auth.startWebLogin(webSession.token);
  const state = new URL(flow.url).searchParams.get('state')!;
  const signedIn = await remote.auth.finishWebLogin('synthetic', state, flow.verifier, webSession.token);
  assert.equal(signedIn.userId, web.id);
  assert.equal(accounts.get(web.id)!.github_id, 5151);
  assert.equal(accounts.github(5151, 'web-synthetic').id, web.id);
} finally {
  remote.drain(); server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve())); remote.auth.close();
}

console.log('Joinlet account link smoke passed');
