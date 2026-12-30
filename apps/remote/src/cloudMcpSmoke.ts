import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRemoteApp } from './app';

// Joinlet Cloud without GitHub: someone signed in to Joinlet authorizes a local agent on one of their workspaces.
const remote = createRemoteApp({ deploymentMode: 'cloud', publicUrl: 'http://127.0.0.1', encryptionKey: '5'.repeat(64), databasePath: ':memory:' });
const server = remote.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const request = (path: string, init?: RequestInit) => fetch(base + path, { redirect: 'manual', ...init });
// The authorization ends on a page that moves on to the agent's callback by itself (a proxy CSP blocks form redirects).
const agentRedirect = async (response: Response) => { const page = await response.text(); assert.match(page, /Agente autorizado/); return new URL(/http-equiv="refresh" content="0;url=([^"]+)"/.exec(page)![1]!.replaceAll('&amp;', '&')); };
const changed: string[] = [];
remote.hosted.onChanged((workspace, path) => changed.push(`${workspace} ${path}`));

try {
  const owner = remote.auth.accounts.register('mcp-owner@example.test', 'synthetic')!;
  const session = remote.auth.createWebSession(owner.id);
  const cookie = `joinlet_session=${session.token}`;
  const workspace = remote.hosted.store.workspaceFor(owner.id);
  const stranger = remote.auth.accounts.register('mcp-stranger@example.test', 'synthetic')!;
  const foreign = remote.hosted.store.workspaceFor(stranger.id);

  const registration = await request('/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://localhost:43210/callback'], client_name: 'Synthetic agent', token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) });
  const client = await registration.json() as { client_id: string };
  const verifier = 'cloud-mcp-verifier-'.repeat(4);
  const query = new URLSearchParams({ client_id: client.client_id, redirect_uri: 'http://localhost:43210/callback', response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), scope: 'strukt', resource: remote.auth.resource, state: 'agent-state' });

  // Without GitHub sign-in configured, only a signed-in browser can authorize.
  assert.equal(new URL((await request(`/authorize?${query}`)).headers.get('location')!).searchParams.get('error'), 'invalid_request');
  const authorize = await request(`/authorize?${query}`, { headers: { cookie } });
  assert.equal(authorize.status, 302);
  const consent = new URL(authorize.headers.get('location')!);
  assert.equal(consent.pathname, '/mcp/consent');
  const state = consent.searchParams.get('state')!;
  const page = await (await request(`/mcp/consent?state=${encodeURIComponent(state)}`, { headers: { cookie } })).text();
  assert.match(page, /Synthetic agent/);
  assert.match(page, new RegExp(`value="${workspace}"`));
  assert.doesNotMatch(page, new RegExp(foreign));
  assert.doesNotMatch(page, /github/i, 'no GitHub option when GitHub sign-in is off');
  assert.match(await (await request(`/mcp/consent?state=${encodeURIComponent(state)}`)).text(), /Entrar no Joinlet/);

  const choose = (fields: Record<string, string>, headers: Record<string, string> = {}) => request('/mcp/consent', { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields) });
  assert.equal((await choose({ state, csrf: 'wrong', workspace })).status, 403);
  assert.equal((await choose({ state, csrf: session.csrf, workspace }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await choose({ state, csrf: session.csrf, workspace: foreign })).status, 400);
  const chosen = await choose({ state, csrf: session.csrf, workspace });
  assert.equal(chosen.status, 200);
  const callback = await agentRedirect(chosen);
  assert.equal(callback.searchParams.get('state'), 'agent-state');
  assert.equal((await choose({ state, csrf: session.csrf, workspace })).status, 400, 'a consent is used once');

  const token = await request('/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'authorization_code', client_id: client.client_id, code: callback.searchParams.get('code'), redirect_uri: 'http://localhost:43210/callback', code_verifier: verifier }) });
  assert.equal(token.status, 200, await token.clone().text());
  const { access_token: access } = await token.json() as { access_token: string };
  await assert.rejects(() => remote.auth.githubToken(access), 'a Cloud token never reaches GitHub');

  const agent = new Client({ name: 'synthetic-agent', version: '1.0.0' });
  await agent.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
  const written = await agent.callTool({ name: 'write_doc', arguments: { title: 'Notas do agente', markdown: '# Pelo agente\n' } });
  assert.notEqual(written.isError, true, JSON.stringify(written));
  await agent.close();
  const doc = (await remote.hosted.store.adapter(workspace).list()).find(path => path.startsWith('docs/'));
  assert(doc, 'the document landed in the Cloud workspace');
  assert.equal(await remote.hosted.store.adapter(workspace).read(doc), '# Pelo agente\n');
  assert(changed.includes(`${workspace} ${doc}`), 'open browsers are told about the agent write');

  // A failure behind /mcp answers 502 and leaves a line that says where.
  const lines: string[] = [], print = console.log;
  console.log = (line: string) => { lines.push(line); };
  remote.auth.database.exec('ALTER TABLE hosted_files RENAME TO hosted_files_gone');
  assert.equal((await request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' })).status, 502);
  remote.auth.database.exec('ALTER TABLE hosted_files_gone RENAME TO hosted_files');
  await new Promise((done) => setTimeout(done, 100));
  console.log = print;
  assert.match(String(lines.map((line) => JSON.parse(line)).find((entry) => entry.status === 502)?.errorOrigin), /^apps\/remote\//);

  // Signing out everywhere ends the agent's access too.
  remote.auth.accounts.clearSessions();
  assert.equal((await request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' })).status, 401);
} finally {
  remote.drain(); server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve())); remote.auth.close();
}

console.log('Joinlet Cloud MCP smoke passed');
