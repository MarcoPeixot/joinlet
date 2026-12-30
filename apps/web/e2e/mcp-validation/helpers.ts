import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';

export { expect };
export const ORIGIN = 'http://127.0.0.1:41300';
export const ROOT = new URL('../../../..', import.meta.url).pathname;
export const DB = join(ROOT, 'e2e-data/remote.sqlite');
export const EVIDENCE = join(ROOT, 'e2e-resultado/evidencia');
mkdirSync(EVIDENCE, { recursive: true });

/** Test id of the running test ("H01 …" -> "H01"), used to name the evidence files. */
export const tid = () => base.info().title.split(' ')[0]!;
export const log = (...parts: unknown[]) => appendFileSync(join(EVIDENCE, `${tid()}.log`), parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ') + '\n');
/** How the test reports itself in testes.json. */
export function meta(fluxo: string, passos: string, conferencia: string) {
  base.info().annotations.push({ type: 'fluxo', description: fluxo }, { type: 'passos', description: passos }, { type: 'conferencia', description: conferencia });
}
export const note = (text: string) => { base.info().annotations.push({ type: 'observacao', description: text }); log('OBS', text); };

export const test = base.extend<{ shot: void }>({
  shot: [async ({}, use, info) => {
    await use();
    if (info.status !== info.expectedStatus) log('FALHA', (info.error?.message ?? '').replace(/\u001b\[[0-9;]*m/g, ''));
  }, { auto: true }],
});

let ipSeq = Math.floor(Math.random() * 60000);
/** A distinct client address per actor: the service trusts one proxy hop, and its rate limits are per address. */
export const newIp = () => { ipSeq++; return `10.${randomBytes(1)[0]}.${(ipSeq >> 8) & 255}.${ipSeq & 255}`; };

export type Account = { email: string; password: string; token: string; csrf: string; ws: string; userId: number };

async function http(path: string, init: RequestInit & { ip?: string } = {}) {
  const { ip = newIp(), headers, ...rest } = init;
  return fetch(ORIGIN + path, { redirect: 'manual', ...rest, headers: { 'x-forwarded-for': ip, origin: ORIGIN, ...(headers as Record<string, string>) } });
}
export { http };

export async function createAccount(): Promise<Account> {
  const email = `mcp-${randomUUID().slice(0, 12)}@example.test`, password = 'T!' + randomBytes(12).toString('base64url');
  const json = { 'content-type': 'application/json' };
  const reg = await http('/api/auth/register', { method: 'POST', headers: json, body: JSON.stringify({ email, password }) });
  if (!reg.ok) throw new Error(`register ${reg.status}`);
  return login(email, password);
}
export async function login(email: string, password: string): Promise<Account> {
  const res = await http('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!res.ok) throw new Error(`login ${res.status} ${await res.text()}`);
  const token = /joinlet_session=([^;]+)/.exec(res.headers.get('set-cookie')!)![1]!;
  const cookie = `joinlet_session=${token}`;
  const me = await (await http('/api/auth/me', { headers: { cookie } })).json() as { csrf: string };
  const session = await (await http('/api/remote/session', { headers: { cookie } })).json() as { repo: string };
  const userId = sql(db => (db.prepare('SELECT owner FROM hosted_workspaces WHERE id=?').get(session.repo) as { owner: number }).owner);
  return { email, password, token, csrf: me.csrf, ws: session.repo, userId };
}

/** A call the browser would make, with the person's session. */
export async function api(account: Account, path: string, body?: unknown) {
  const res = await http(path, { method: body ? 'POST' : 'GET', headers: { cookie: `joinlet_session=${account.token}`, 'x-strukt-csrf': account.csrf, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let data: any; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
export async function createWorkspace(account: Account, name: string): Promise<string> {
  const { status, data } = await api(account, '/api/remote/workspaces', { name });
  if (status !== 201) throw new Error(`workspace ${status} ${JSON.stringify(data)}`);
  return data.id;
}

/** Second path: the service's own database, read without going through the service. */
export function sql<T>(run: (db: DatabaseSync) => T, write = false): T {
  const db = new DatabaseSync(DB, { readOnly: !write, timeout: 5000 });
  try { return run(db); } finally { db.close(); }
}
export const files = (ws: string): Record<string, string> => sql(db => Object.fromEntries((db.prepare('SELECT path,text FROM hosted_files WHERE workspace=?').all(ws) as { path: string; text: string }[]).map(r => [r.path, r.text])));
export const manifest = (ws: string) => JSON.parse(files(ws)['strukt.json']!) as { name: string; diagrams: { slug: string; title: string; folder?: string }[]; docs: { slug: string; title: string; folder?: string }[]; folders?: Record<string, string[]> };
/** Items listed by the workspace whose file is gone. */
export function missing(ws: string): string[] {
  const all = files(ws), m = manifest(ws);
  return [...m.diagrams.map(d => `diagrams/${d.slug}.strukt.json`), ...m.docs.map(d => `docs/${d.slug}.md`)].filter(p => !(p in all));
}

export type Tokens = { access_token: string; refresh_token: string; client_id: string };
const CALLBACK = 'http://localhost:41399/callback';

/** OAuth exactly as an agent does it (registration, PKCE, consent by the signed-in browser, token). */
export async function authorize(account: Account, ws = account.ws): Promise<Tokens> {
  const ip = newIp(), json = { 'content-type': 'application/json' };
  const { client_id } = await (await http('/register', { ip, method: 'POST', headers: json, body: JSON.stringify({ redirect_uris: [CALLBACK], client_name: 'Agente E2E', token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) })).json() as { client_id: string };
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({ client_id, redirect_uri: CALLBACK, response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), scope: 'strukt', resource: `${ORIGIN}/mcp` });
  const cookie = `joinlet_session=${account.token}`;
  const start = await http(`/authorize?${query}`, { ip, headers: { cookie } });
  const state = new URL(start.headers.get('location')!, ORIGIN).searchParams.get('state')!;
  const chosen = await http('/mcp/consent', { ip, method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ state, csrf: account.csrf, workspace: ws }) });
  const page = await chosen.text();
  const url = /url=([^"]+)"/.exec(page)?.[1];
  if (!url) throw new Error(`consent ${chosen.status} ${page.slice(-300)}`);
  const code = new URL(url.replaceAll('&amp;', '&')).searchParams.get('code')!;
  const token = await http('/token', { ip, method: 'POST', headers: json, body: JSON.stringify({ grant_type: 'authorization_code', client_id, code, redirect_uri: CALLBACK, code_verifier: verifier }) });
  return { ...await token.json() as { access_token: string; refresh_token: string }, client_id };
}
export const refresh = (t: Tokens) => http('/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'refresh_token', client_id: t.client_id, refresh_token: t.refresh_token }) });
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export type Reply = { text: string; error: boolean; ms: number };
export type Agent = { client: Client; tokens: Tokens; call: (name: string, args?: Record<string, unknown>) => Promise<Reply>; ok: (name: string, args?: Record<string, unknown>) => Promise<Reply>; close: () => Promise<void> };

/** A real MCP client (the official SDK) connected to the running service. */
export async function connect(tokens: Tokens): Promise<Agent> {
  const client = new Client({ name: 'e2e', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } } }));
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Reply> => {
    const at = Date.now();
    let reply: Reply;
    try {
      const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content?: { text?: string }[] };
      reply = { text: (r.content ?? []).map(c => c.text ?? '').join('\n'), error: !!r.isError, ms: Date.now() - at };
    } catch (error) { reply = { text: (error as Error).message, error: true, ms: Date.now() - at }; }
    log(`${name} ${reply.error ? 'ERRO' : 'ok'} ${reply.ms}ms args=${JSON.stringify(args).slice(0, 400)} -> ${reply.text.slice(0, 700)}`);
    return reply;
  };
  return { client, tokens, call, ok: async (name, args) => { const r = await call(name, args); expect(r.error, `${name}: ${r.text}`).toBe(false); return r; }, close: () => client.close() };
}
/** A fresh account with an agent on its workspace. */
export async function setup() {
  const account = await createAccount();
  const tokens = await authorize(account);
  return { account, ws: account.ws, agent: await connect(tokens) };
}

export async function signedIn(context: BrowserContext, account: Account) {
  await context.addCookies([{ name: 'joinlet_session', value: account.token, url: ORIGIN }]);
  await context.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
}
export async function openApp(page: Page, account: Account, hash = '') {
  await signedIn(page.context(), account);
  page.setDefaultTimeout(20_000);
  await page.goto(`${ORIGIN}/app/?lang=pt-BR${hash}`);
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
}
export const shot = (page: Page, name = '') => page.screenshot({ path: join(EVIDENCE, `${tid()}${name}.png`) });
