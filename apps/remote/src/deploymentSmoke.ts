import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { createRemoteApp } from './app';
import { backupDatabase } from './backup';

const dir = await mkdtemp(join(tmpdir(), 'joinlet-deploy-smoke-'));
let pullCreated = false, branchCreated = false;
const mockGithub = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const path = url.pathname;
  if (url.hostname === 'github.com' && path === '/login/oauth/access_token') return Response.json({ access_token: 'github-test-only', expires_in: 3600 });
  if (path === '/user') return Response.json({ id: 42, login: 'test-user' });
  if (path === '/user/repos') return Response.json(['org/project', 'Org/alternate', 'org/unclaimed'].map(full_name => ({ full_name, permissions: { push: true } })));
  if (/^\/repos\/org\/(project|alternate|unclaimed)$/.test(path)) return Response.json({ default_branch: 'main', permissions: { push: true } });
  if (path.endsWith('/pulls')) {
    if (init?.method === 'POST') { pullCreated = true; return Response.json({ html_url: 'https://github.com/org/project/pull/1' }); }
    return Response.json(pullCreated ? [{ html_url: 'https://github.com/org/project/pull/1', body: '<!-- strukt:remote -->', head: { ref: 'strukt/shared', repo: { full_name: 'org/project' } } }] : []);
  }
  if (path.includes('/git/ref/heads/')) return path.endsWith('/main') || branchCreated ? Response.json({ object: { sha: 'abcdef123456' } }) : Response.json({}, { status: 404 });
  if (path.endsWith('/git/refs') && init?.method === 'POST') { branchCreated = true; return Response.json({}); }
  if (init?.method === 'POST' || init?.method === 'PATCH') return Response.json({ sha: 'abcdef123457' });
  if (path.includes('/git/commits/')) return Response.json({ tree: { sha: 'tree' } });
  if (path.includes('/git/trees/')) return Response.json({ tree: [] });
  throw new Error(`Unexpected test request: ${path}`);
}) as typeof fetch;
const remote = createRemoteApp({ deploymentMode: 'cloud', publicUrl: 'http://localhost:8788', githubClientId: 'test-client', githubClientSecret: 'test-secret', encryptionKey: 'a'.repeat(64), databasePath: join(dir, 'remote.sqlite'), fetch: mockGithub, trustProxyHops: 0 });
const server = remote.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
assert(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}`;
const request = (path: string, init?: RequestInit) => fetch(`${base}${path}`, { redirect: 'manual', ...init });
// The authorization ends on a page that moves on to the agent's callback by itself (a proxy CSP blocks form redirects).
const agentRedirect = async (response: Response) => { const page = await response.text(); assert.match(page, /Agente autorizado/); return new URL(/http-equiv="refresh" content="0;url=([^"]+)"/.exec(page)![1]!.replaceAll('&amp;', '&')); };
const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
try {
  for (const path of ['/health', '/ready', '/', '/app/', '/docs/en/deployment/']) assert.equal((await request(path)).status, 200, path);
  assert.match(await (await request('/app/')).text(), /strukt-mode.*remote/);
  assert.equal((await request('/api/remote/session')).status, 401);
  assert.equal((await request('/mcp', json({}))).status, 401);
  assert.equal((await request('/.env')).status, 404);
  assert.equal((await request('/api/settings')).status, 401); // Hosted AI requires a verified personal session.
  const malformed = await request('/api/remote/workspace', { ...json({}), body: '{broken' });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: 'Invalid JSON body.' });
  assert.equal((await request('/api/remote/workspace', json({ text: 'x'.repeat(1_100_000) }))).status, 413);
  const registration = await request('/register', json({ redirect_uris: ['http://localhost:43210/callback'], client_name: 'Joinlet smoke', token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }));
  assert.equal(registration.status, 201);
  const client = await registration.json() as { client_id: string };
  const verifier = 'test-only-verifier-'.repeat(4);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const query = new URLSearchParams({ client_id: client.client_id, redirect_uri: 'http://localhost:43210/callback', response_type: 'code', code_challenge_method: 'S256', code_challenge: challenge, scope: 'strukt', resource: remote.auth.resource });
  // A read-only agent on a repository without a workspace yet writes nothing: no setup, branch or pull request.
  const readState = new URL((await request(`/authorize?${query}`)).headers.get('location')!).searchParams.get('state')!;
  assert.equal((await request(`/github/callback?code=test&state=${readState}`)).status, 200);
  const readCode = (await agentRedirect(await request('/github/select', json({ state: readState, repo: 'org/project', access: 'read' })))).searchParams.get('code')!;
  const readTokens = await (await request('/token', json({ grant_type: 'authorization_code', client_id: client.client_id, code: readCode, redirect_uri: 'http://localhost:43210/callback', code_verifier: verifier }))).json();
  assert.equal(readTokens.scope, 'strukt:read');
  const rpc = (method: string, params: unknown) => request('/mcp', { ...json({ jsonrpc: '2.0', id: 1, method, params }), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${readTokens.access_token}` } });
  const tools = await rpc('tools/list', {});
  assert.equal(tools.status, 200);
  assert.doesNotMatch(await tools.text(), /"name":"(write_doc|apply_ops|create_diagram|request_repository_sync)"/);
  assert.match(await (await rpc('tools/call', { name: 'write_doc', arguments: { title: 'x', markdown: 'x' } })).text(), /not found/);
  for (const name of ['list_diagrams', 'get_architecture', 'get_overview']) {
    const answer = await (await rpc('tools/call', { name, arguments: {} })).text();
    assert.match(answer, /ainda não tem arquitetura.*has no architecture in Joinlet yet/, name);
  }
  assert.equal(branchCreated || pullCreated, false);

  const authorize = await request(`/authorize?${query}`);
  assert.equal(authorize.status, 302);
  const state = new URL(authorize.headers.get('location')!).searchParams.get('state')!;
  assert.equal((await request(`/github/callback?code=test&state=${state}`)).status, 200);
  const selected = await request('/github/select', json({ state, repo: 'org/project' }));
  assert.equal(selected.status, 200);
  const session = selected.headers.getSetCookie().find(value => value.startsWith('strukt_session='))!.split(';')[0]!;
  assert.match(selected.headers.get('set-cookie')!, /HttpOnly/);
  const code = (await agentRedirect(selected)).searchParams.get('code')!;
  const tokenBody = { grant_type: 'authorization_code', client_id: client.client_id, code, redirect_uri: 'http://localhost:43210/callback' };
  assert.equal((await request('/token', json({ ...tokenBody, code_verifier: 'wrong' }))).status, 400);
  const token = await request('/token', json({ ...tokenBody, code_verifier: verifier }));
  assert.equal(token.status, 200);
  const tokens = await token.json() as { access_token: string; refresh_token: string };
  assert.equal((await request('/token', json({ ...tokenBody, code_verifier: verifier }))).status, 400);
  const sessionResponse = await request('/api/remote/session', { headers: { cookie: session } });
  assert.equal(sessionResponse.status, 200);
  const sessionBody = await sessionResponse.json() as { repo: string; csrf: string };
  assert.equal(sessionBody.repo, 'org/project');
  assert.equal(sessionResponse.headers.get('cache-control'), 'no-store');
  const refreshBody = { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token };
  const renewed = await (await request('/token', json(refreshBody))).json();
  // A second window renewing at the same moment gets the same pair; once that pair moves on, the old token is dead.
  assert.equal((await (await request('/token', json(refreshBody))).json()).refresh_token, renewed.refresh_token);
  assert.equal((await request('/token', json({ ...refreshBody, refresh_token: renewed.refresh_token }))).status, 200);
  assert.equal((await request('/token', json(refreshBody))).status, 400);
  const forbidden = await request('/api/remote/disconnect', { ...json({}), headers: { 'content-type': 'application/json', cookie: session } });
  assert.equal(forbidden.status, 401);
  const logout = await request('/api/remote/disconnect', { ...json({}), headers: { 'content-type': 'application/json', cookie: session, 'x-strukt-csrf': sessionBody.csrf } });
  assert.equal(logout.status, 200);
  assert.equal((await request('/api/remote/session', { headers: { cookie: session } })).status, 401);
  await assert.rejects(() => remote.auth.provider.verifyAccessToken(tokens.access_token));
  // Signing in with GitHub from the agent's page returns to that authorization, and only to it.
  for (const [agent, destination] of [['b'.repeat(43), `/mcp/consent?state=${'b'.repeat(43)}`], ['https%3A%2F%2Fevil.test', '/app/']] as const) {
    const start = await request(`/auth/login?agent=${agent}`);
    const oauthState = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const oauthCookie = start.headers.getSetCookie().find(value => value.startsWith('joinlet_oauth='))!.split(';')[0]!;
    assert.equal((await request(`/github/callback?state=${oauthState}&code=test`, { headers: { cookie: oauthCookie } })).headers.get('location'), destination);
  }
  // An existing repository owner signs in from the website without starting a new MCP authorization.
  const webLogin = await request('/auth/login');
  const webState = new URL(webLogin.headers.get('location')!).searchParams.get('state')!;
  const flowCookie = webLogin.headers.getSetCookie().find(value => value.startsWith('joinlet_oauth='))!.split(';')[0]!;
  const webCallback = await request(`/github/callback?state=${webState}&code=test`, {headers:{cookie:flowCookie}});
  assert.equal(webCallback.status, 302);
  const webAccountCookie = webCallback.headers.getSetCookie().find(value => value.startsWith('joinlet_session='))!.split(';')[0]!;
  const webSession = await request('/api/remote/session', {headers:{cookie:webAccountCookie}});
  assert.equal(webSession.status, 200);
  const web = await webSession.json() as { repo: string; csrf: string };
  assert.equal(web.repo, 'org/project');
  const webHeaders = { cookie: webAccountCookie };
  const selectWeb = (current: string, repo: string, csrf = web.csrf) => request('/api/github/select', {
    ...json({ current, repo }),
    headers: { ...webHeaders, 'content-type': 'application/json', 'x-strukt-csrf': csrf },
  });
  const list = await request('/api/github/repositories', { headers: webHeaders });
  assert.deepEqual((await list.json()).repos, ['org/alternate', 'org/project', 'org/unclaimed']);
  assert.equal((await selectWeb(web.repo, 'org/alternate', 'wrong')).status, 403);
  assert.equal((await selectWeb(web.repo, 'org/unknown')).status, 403);
  assert.equal((await selectWeb(web.repo, 'org/unclaimed')).status, 200);
  remote.auth.beta.claim(44, 'org/alternate');
  assert.equal((await selectWeb('org/unclaimed', 'org/alternate')).status, 200);
  assert.equal((await selectWeb(web.repo, 'org/project')).status, 409);
  assert.equal((await request('/api/remote/workspace?repo=org%2Fproject', { headers: webHeaders })).status, 409);
  assert.equal((await request('/api/github/review?repo=org%2Fproject', { headers: webHeaders })).status, 403);
  assert.equal((await (await request('/api/remote/session', { headers: webHeaders })).json()).repo, 'org/alternate');
  // Connect GitHub from a Cloud account without changing its sign-in identity.
  remote.auth.accounts.register('cloud@example.invalid', 'test-only-hash');
  const cloudAccount = remote.auth.accounts.byEmail('cloud@example.invalid')!;
  const cloudLogin = remote.auth.createWebSession(cloudAccount.id);
  const cloudCookie = `joinlet_session=${cloudLogin.token}`;
  const cloudHeaders = { cookie: cloudCookie };
  const cloudSession = await (await request('/api/remote/session', { headers: cloudHeaders })).json();
  const integration = (path: string, body: unknown) => request(`/api/github/${path}`, {
    ...json(body), headers: { ...cloudHeaders, 'content-type': 'application/json', 'x-strukt-csrf': cloudLogin.csrf },
  });
  const connect = await integration('authorize', {});
  assert.equal(connect.status, 200);
  const connectState = new URL((await connect.json()).url).searchParams.get('state');
  const connectCookie = connect.headers.getSetCookie().find(value => value.startsWith('joinlet_oauth='))!.split(';')[0];
  assert.equal((await request(`/github/callback?state=${connectState}&code=test`, { headers: { cookie: connectCookie! } })).status, 400);
  assert.equal((await request(`/github/callback?state=${connectState}&code=test`, { headers: { cookie: `${connectCookie}; ${cloudCookie}` } })).status, 302);
  assert.equal(remote.auth.webSession(cloudLogin.token)?.userId, cloudAccount.id);
  assert.equal((await integration('select', { current: null, repo: 'org/project' })).status, 200);
  assert.equal((await (await request('/api/remote/session', { headers: cloudHeaders })).json()).repo, 'org/project');
  assert.equal((await integration('select', { current: 'org/project', repo: null })).status, 200);
  assert.equal((await (await request('/api/remote/session', { headers: cloudHeaders })).json()).repo, cloudSession.repo);
  // Snapshot includes committed WAL data and restores independently of the running database.
  remote.auth.beta.claim(43, 'org/backup');
  const snapshot = join(dir, 'backup.sqlite');
  await backupDatabase(join(dir, 'remote.sqlite'), snapshot);
  await assert.rejects(() => backupDatabase(join(dir, 'remote.sqlite'), snapshot));
  const restored = new Database(snapshot, { readonly: true });
  assert.equal((restored.query('SELECT owner FROM beta_workspaces WHERE repo = ?').get('org/backup') as { owner: string }).owner, '43');
  restored.close();
  assert((await readFile(snapshot)).length > 0);
  // GitHub mode, signed in: a write above 1 MB is read after the body arrives, still inside the request.
  const login = remote.auth.startWebLogin(), githubWeb = await remote.auth.finishWebLogin('code', new URL(login.url).searchParams.get('state')!, login.verifier);
  assert.ok(remote.auth.selectWebRepo(githubWeb.token, githubWeb.githubSession!, githubWeb.repo ?? null, 'org/project'));
  const large = await request('/api/remote/workspace', { method: 'POST', headers: { cookie: `joinlet_session=${githubWeb.token}`, 'x-strukt-csrf': githubWeb.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ repo: 'org/project', writes: [{ path: 'docs/a.md', text: 'a'.repeat(700_000) }, { path: 'docs/b.md', text: 'b'.repeat(700_000) }] }) });
  assert.equal(large.status, 200, await large.clone().text());
  remote.drain();
  assert.equal((await request('/ready')).status, 503);
  assert.equal((await request('/health')).status, 200);
  assert.equal((await request('/api/remote/session')).status, 503);
  console.log('Joinlet remote smoke: HTTP, OAuth/PKCE, token replay, CSRF, revocation, backup/restore and readiness passed (GitHub simulated).');
} finally {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  remote.auth.close();
  await rm(dir, { recursive: true, force: true });
}
