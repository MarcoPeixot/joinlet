import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { READ_ONLY_TOOLS } from '../../mcp/src/server';
import { createRemoteApp } from './app';

// Who an agent is, what it may do and how its access ends, including the ways someone would try to get more.
let ahead = 0;
const remote = createRemoteApp({ deploymentMode: 'cloud', publicUrl: 'http://127.0.0.1', encryptionKey: '5'.repeat(64), databasePath: ':memory:', now: () => Date.now() + ahead });
const server = remote.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const request = (path: string, init?: RequestInit) => fetch(base + path, { redirect: 'manual', ...init });
const form = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) => request(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields) });
const json = (path: string, body: unknown, headers: Record<string, string> = {}) => request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const callbackOf = async (response: Response) => new URL(/http-equiv="refresh" content="0;url=([^"]+)"/.exec(await response.text())![1]!.replaceAll('&amp;', '&'));
const CALLBACK = 'http://localhost:43210/callback';
const verifier = 'agent-access-verifier-'.repeat(3);

const person = (email: string) => {
  const account = remote.auth.accounts.register(email, 'synthetic')!;
  const session = remote.auth.createWebSession(account.id);
  return { id: account.id, csrf: session.csrf, cookie: `joinlet_session=${session.token}`, workspace: remote.hosted.store.workspaceFor(account.id) };
};
const register = async (name: string) => (await (await json('/register', { redirect_uris: [CALLBACK], client_name: name, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] })).json() as { client_id: string }).client_id;
const begin = async (client: string) => {
  const query = new URLSearchParams({ client_id: client, redirect_uri: CALLBACK, response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), scope: 'strukt', resource: remote.auth.resource, state: 'agent-state' });
  const response = await request(`/authorize?${query}`);
  const consent = new URL(response.headers.get('location')!);
  assert.equal(consent.pathname, '/mcp/consent', 'signed in or not, the person lands on a Joinlet page');
  return consent.searchParams.get('state')!;
};
type Tokens = { access_token: string; refresh_token: string; scope: string };
const connect = async (who: ReturnType<typeof person>, client: string, access?: 'read' | 'write') => {
  const state = await begin(client);
  const chosen = await form('/mcp/consent', { state, csrf: who.csrf, workspace: who.workspace, ...(access ? { access } : {}) }, { cookie: who.cookie });
  assert.equal(chosen.status, 200);
  const code = (await callbackOf(chosen)).searchParams.get('code')!;
  const token = await json('/token', { grant_type: 'authorization_code', client_id: client, code, redirect_uri: CALLBACK, code_verifier: verifier });
  assert.equal(token.status, 200, await token.clone().text());
  return await token.json() as Tokens;
};
const renew = (client: string, refresh: string, extra: Record<string, string> = {}) => json('/token', { grant_type: 'refresh_token', client_id: client, refresh_token: refresh, ...extra });
const reaches = async (access: string) => (await json('/mcp', {}, { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream' })).status !== 401;
const mcp = async (access: string) => {
  const agent = new Client({ name: 'synthetic-agent', version: '1.0.0' });
  await agent.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
  return agent;
};
const refused = async (agent: Client, name: string, args: Record<string, unknown>) => {
  const result = await agent.callTool({ name, arguments: args }).catch(() => ({ isError: true }));
  assert.equal(result.isError, true, `${name} must be refused`);
};
const agentsOf = async (who: ReturnType<typeof person>) => (await (await request('/api/agents', { headers: { cookie: who.cookie } })).json() as { agents: { id: string; name: string; target: string; readOnly: boolean; authorizedAt: number | null; usedAt: number | null }[] }).agents;
const disconnect = (who: ReturnType<typeof person>, id: string, headers: Record<string, string> = {}) => json('/api/agents/disconnect', { id }, { cookie: who.cookie, 'x-strukt-csrf': who.csrf, ...headers });
const files = async (workspace: string) => {
  const storage = remote.hosted.store.adapter(workspace);
  return JSON.stringify(await Promise.all((await storage.list()).sort().map(async path => [path, await storage.read(path)])));
};

try {
  const owner = person('owner@example.test'), other = person('other@example.test');
  const writer = await register('Writer agent'), reader = await register('Reader agent');

  // Signed out: the page offers sign-in that returns to this same request, and refusing.
  const pending = await begin(writer);
  const signedOut = await (await request(`/mcp/consent?state=${pending}`)).text();
  assert.match(signedOut, new RegExp(`/app/\\?account=login&amp;agent=${pending}`));
  assert.match(signedOut, /Recusar/);
  const english = await (await request(`/mcp/consent?state=${pending}`, { headers: { 'accept-language': 'en-US,en;q=0.9' } })).text();
  assert.match(english, /Sign in to Joinlet/);
  assert.match(english, /Deny/);

  // An account whose first workspace is made by this page gets it in the browser's language.
  const fresh = remote.auth.accounts.register('fresh@example.test', 'synthetic')!;
  const freshPage = await (await request(`/mcp/consent?state=${pending}`, { headers: { cookie: `joinlet_session=${remote.auth.createWebSession(fresh.id).token}`, 'accept-language': 'pt-BR,pt;q=0.9' } })).text();
  assert.match(freshPage, /Meu workspace/);

  // Tampered requests authorize nothing.
  assert.equal((await form('/mcp/consent', { state: pending, csrf: other.csrf, workspace: owner.workspace }, { cookie: owner.cookie })).status, 403, 'another session token');
  assert.equal((await form('/mcp/consent', { state: pending, csrf: other.csrf, workspace: owner.workspace }, { cookie: other.cookie })).status, 400, 'another account, this workspace');
  assert.equal((await form('/mcp/consent', { state: pending, csrf: owner.csrf, workspace: owner.workspace, access: 'admin' }, { cookie: owner.cookie })).status, 403);
  assert.equal((await form('/mcp/consent', { state: 'x'.repeat(43), csrf: owner.csrf, workspace: owner.workspace }, { cookie: owner.cookie })).status, 400);
  assert.equal((await form('/mcp/consent/deny', { state: pending }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await form('/mcp/consent/deny', { state: pending }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await form('/mcp/consent/deny', { state: 'x'.repeat(43) })).status, 400);

  // Refusing reaches the agent at its own callback and ends the request.
  const denial = await callbackOf(await form('/mcp/consent/deny', { state: pending }));
  assert.equal(denial.origin + denial.pathname, CALLBACK);
  assert.equal(denial.searchParams.get('error'), 'access_denied');
  assert.equal(denial.searchParams.get('state'), 'agent-state');
  assert.equal(denial.searchParams.get('code'), null);
  assert.equal((await form('/mcp/consent', { state: pending, csrf: owner.csrf, workspace: owner.workspace }, { cookie: owner.cookie })).status, 400);

  // A code cannot be taken to another return address or by another client.
  const swapped = await begin(writer);
  const code = (await callbackOf(await form('/mcp/consent', { state: swapped, csrf: owner.csrf, workspace: owner.workspace }, { cookie: owner.cookie }))).searchParams.get('code')!;
  const exchange = { grant_type: 'authorization_code', client_id: writer, code, redirect_uri: CALLBACK, code_verifier: verifier };
  assert.equal((await json('/token', { ...exchange, redirect_uri: 'http://localhost:9999/callback' })).status, 400);
  assert.equal((await json('/token', { ...exchange, client_id: reader })).status, 400);

  // Read and write stays the default; read only sees and calls only what reads.
  const full = await connect(owner, writer);
  assert.equal(full.scope, 'strukt');
  const writing = await mcp(full.access_token);
  const everything = (await writing.listTools()).tools.map(tool => tool.name);
  await writing.callTool({ name: 'write_doc', arguments: { title: 'Base', markdown: '# Base\n' } });
  await writing.callTool({ name: 'create_diagram', arguments: { title: 'Mapa', ops: [{ op: 'add_node', id: 'API' }], summary: 'base' } });

  const only = await connect(owner, reader, 'read');
  assert.equal(only.scope, 'strukt:read');
  const before = await files(owner.workspace);
  const reading = await mcp(only.access_token);
  const offered = (await reading.listTools()).tools;
  assert.deepEqual(offered.filter(tool => !READ_ONLY_TOOLS.has(tool.name)), []);
  assert(offered.some(tool => tool.name === 'get_doc') && offered.length > 10);
  const hidden = everything.filter(name => !offered.some(tool => tool.name === name));
  for (const name of ['write_doc', 'create_diagram', 'apply_ops', 'save_version', 'add_evidence', 'generate_context', 'organize_workspace', 'edit_doc', 'delete_item']) assert(hidden.includes(name), name);
  for (const name of hidden) await refused(reading, name, { title: 'x', markdown: 'x', diagram: 'mapa', ops: [{ op: 'add_node', id: 'Y' }], summary: 'x', message: 'x' });
  assert.equal((await reading.callTool({ name: 'get_diagram', arguments: { diagram: 'mapa' } })).isError ?? false, false);
  assert.equal(await files(owner.workspace), before, 'nothing changed');
  assert.equal((await renew(reader, only.refresh_token, { scope: 'strukt' })).status, 400, 'renewing cannot widen it');
  const renewedOnly = await (await renew(reader, only.refresh_token)).json() as Tokens;
  assert.equal(renewedOnly.scope, 'strukt:read');
  assert.equal((await (await mcp(renewedOnly.access_token)).listTools()).tools.length, offered.length);

  // Two windows renewing together stay connected with the same pair; the grace is short and narrow.
  const [first, second] = await Promise.all([renew(writer, full.refresh_token), renew(writer, full.refresh_token)]);
  assert.deepEqual([first.status, second.status], [200, 200]);
  const pair = await first.json() as Tokens, same = await second.json() as Tokens;
  assert.deepEqual([same.access_token, same.refresh_token], [pair.access_token, pair.refresh_token]);
  assert.equal((await renew(reader, full.refresh_token)).status, 400, 'another client');
  ahead += 11_000;
  assert.equal((await renew(writer, full.refresh_token)).status, 400, 'after the grace');
  const next = await (await renew(writer, pair.refresh_token)).json() as Tokens;
  const newest = await (await renew(writer, next.refresh_token)).json() as Tokens;
  assert.equal((await renew(writer, pair.refresh_token)).status, 400, 'its successor was already renewed');
  assert.equal((await json('/revoke', { token: newest.refresh_token, client_id: writer })).status, 200);
  assert.equal((await renew(writer, next.refresh_token)).status, 400, 'its successor was revoked');

  // The account sees its agents; nobody else does, or can end them.
  const listed = await agentsOf(owner);
  assert.deepEqual(listed.map(agent => [agent.name, agent.target, agent.readOnly]).sort(), [['Reader agent', 'My workspace', true], ['Writer agent', 'My workspace', false]]);
  assert(listed.every(agent => agent.authorizedAt && agent.usedAt));
  assert.deepEqual(await agentsOf(other), []);
  assert.equal((await request('/api/agents')).status, 401);
  const target = listed.find(agent => agent.name === 'Reader agent')!.id;
  assert.equal((await disconnect(other, target)).status, 404);
  assert.equal((await disconnect(owner, target, { 'x-strukt-csrf': other.csrf })).status, 401);
  assert.equal((await disconnect(owner, target, { origin: 'https://evil.test' })).status, 401);
  assert.equal(await reaches(renewedOnly.access_token), true);

  // Disconnecting cuts access at once, including a renewal still inside its grace.
  const again = await (await renew(reader, renewedOnly.refresh_token)).json() as Tokens;
  assert.equal((await disconnect(owner, target)).status, 200);
  assert.equal(await reaches(again.access_token), false);
  assert.equal(await reaches(renewedOnly.access_token), false);
  assert.equal((await renew(reader, again.refresh_token)).status, 400);
  assert.equal((await renew(reader, renewedOnly.refresh_token)).status, 400);
  assert.deepEqual((await agentsOf(owner)).map(agent => agent.name), ['Writer agent']);

  // Authorizing the same agent again replaces what it held: read only cannot leave a writing token behind.
  const wide = await connect(owner, reader);
  const narrow = await connect(owner, reader, 'read');
  assert.equal(await reaches(wide.access_token), false);
  assert.equal(await reaches(narrow.access_token), true);

  // Access given before this record existed keeps working, is listed without a date and can be disconnected.
  remote.auth.database.query("DELETE FROM records WHERE kind='agent'").run();
  assert.equal(await reaches(narrow.access_token), true);
  remote.auth.database.query("DELETE FROM records WHERE kind='agent'").run();
  const old = (await agentsOf(owner)).find(agent => agent.name === 'Reader agent')!;
  assert.equal(old.authorizedAt, null);
  assert.equal((await disconnect(owner, old.id)).status, 200);
  assert.equal(await reaches(narrow.access_token), false);

  // What is kept about an agent goes away once its access has expired, and only then.
  const agentRows = () => (remote.auth.database.query("SELECT count(*) AS n FROM records WHERE kind='agent'").get() as { n: number }).n;
  await connect(owner, reader);
  remote.auth.forgetEndedAgents();
  assert.ok((await agentsOf(owner)).find(agent => agent.name === 'Reader agent')!.authorizedAt);
  assert.ok(agentRows() > 0);
  remote.auth.database.query("UPDATE records SET expires=1 WHERE kind IN ('access','refresh')").run();
  remote.auth.forgetEndedAgents();
  assert.equal(agentRows(), 0);

  // Deleting the account leaves none of this behind.
  const last = await connect(owner, writer);
  await renew(writer, last.refresh_token);
  remote.auth.database.transaction(() => { remote.auth.forgetAccountRecords(owner.id); })();
  assert.equal((remote.auth.database.query("SELECT count(*) AS n FROM records WHERE kind IN ('access','refresh','rotated','agent','code')").get() as { n: number }).n, 0);
} finally {
  remote.drain(); server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve())); remote.auth.close();
}

console.log('Joinlet agent access smoke passed');
