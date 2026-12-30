import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// The agent is the real MCP SDK client (discovery, dynamic registration, PKCE), as Claude Code uses it.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// The agent authorization pages follow the browser's language.
test.use({ locale: 'pt-BR' });

let root: string, origin: string, seeded: { tokenA: string; loja: string; tokenB: string }, backend: ReturnType<typeof spawn>;
const checkout = new URL('../../..', import.meta.url).pathname;

test.beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'joinlet-cloud-agent-'));
  const port = await new Promise<number>(done => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
  origin = `http://127.0.0.1:${port}`;
  backend = spawn('bun', ['apps/web/e2e/fixtures/cloudAgentBackend.ts'], { cwd: checkout, env: { ...process.env, TEST_ORIGIN: origin, TEST_DATABASE: join(root, 'remote.sqlite') }, stdio: ['ignore', 'pipe', 'pipe'] });
  backend.stderr!.on('data', chunk => process.stderr.write(chunk));
  seeded = await new Promise((done, reject) => {
    let text = ''; const timer = setTimeout(() => reject(Error('Cloud backend did not start')), 20_000);
    backend.stdout!.on('data', chunk => { text += String(chunk); if (text.includes('\n')) { clearTimeout(timer); done(JSON.parse(text.trim().split('\n')[0]!)); } });
    backend.once('exit', () => reject(Error('Cloud backend exited')));
  });
});
test.afterAll(async () => {
  if (backend.exitCode === null) { backend.kill('SIGTERM'); await new Promise(done => backend.once('exit', done)); }
  await rm(root, { recursive: true, force: true });
});

test('a GitHub-repository session lists its Cloud workspaces and switches to one from the menu', async ({ page, context }) => {
  test.setTimeout(60_000);
  await context.addCookies([{ name: 'joinlet_session', value: seeded.tokenB, url: origin }]);
  await page.goto(origin + '/app/?lang=pt-BR');
  const nav = page.getByRole('navigation', { name: 'Workspace' });
  await expect(nav).toContainText('apontech', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Menu do workspace' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: /org\/repo/ })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('menuitemcheckbox', { name: /Outro projeto/ })).toBeVisible();
  await page.getByRole('menuitemcheckbox', { name: /Projeto Cloud/ }).click();
  await expect(nav).toContainText('Projeto Cloud', { timeout: 20_000 });
  expect(new URL(page.url()).searchParams.get('workspace')).toMatch(/^cloud:/);
  // Back on Cloud: the regular project list is there again, with both workspaces.
  await page.getByRole('button', { name: 'Menu do workspace' }).click();
  await expect(page.getByRole('menuitem', { name: 'Meus projetos', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitemcheckbox', { name: /Outro projeto/ })).toBeVisible();
});

test('the chat connects a local agent over OAuth and its edits show live on the open canvas', async ({ page, context }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(20_000);
  await context.addCookies([{ name: 'joinlet_session', value: seeded.tokenA, url: origin }]);
  await page.goto(origin + '/app/?lang=pt-BR');
  const nav = page.getByRole('navigation', { name: 'Workspace' });
  await expect(nav).toContainText('loja');

  await page.getByRole('button', { name: 'Chat com a IA' }).click();
  await page.getByRole('button', { name: 'Usar com seu agente' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Usar com seu agente' });
  await expect(dialog).toContainText(`claude mcp add --scope user --transport http joinlet ${origin}/mcp && claude mcp login joinlet`);
  await expect(dialog.getByRole('link', { name: 'Instalar no Cursor' })).toHaveAttribute('href', /^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=joinlet&config=/);
  await page.keyboard.press('Escape');

  // The agent's OAuth: register, then the browser where the person is signed in picks the workspace and the
  // agent's own loopback server receives the code, as Claude Code does.
  let callback: URL | undefined;
  const receiver = createHttpServer((req, res) => { callback = new URL(req.url!, 'http://localhost'); res.end('ok'); }).listen(0);
  await new Promise(done => receiver.once('listening', done));
  const CALLBACK = `http://localhost:${(receiver.address() as { port: number }).port}/callback`;
  let authorizationUrl: URL | undefined, verifier = '', tokens: unknown, client: unknown;
  const provider = {
    redirectUrl: CALLBACK,
    clientMetadata: { client_name: 'Claude Code (e2e)', redirect_uris: [CALLBACK], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
    clientInformation: () => client as never, saveClientInformation: (info: unknown) => { client = info; },
    tokens: () => tokens as never, saveTokens: (value: unknown) => { tokens = value; },
    redirectToAuthorization: (url: URL) => { authorizationUrl = url; },
    saveCodeVerifier: (value: string) => { verifier = value; }, codeVerifier: () => verifier,
  };
  const mcpUrl = new URL(origin + '/mcp');
  const first = new StreamableHTTPClientTransport(mcpUrl, { authProvider: provider });
  await expect(new Client({ name: 'e2e-agent', version: '1.0.0' }).connect(first)).rejects.toThrow(/Unauthorized/i);
  expect(authorizationUrl).toBeTruthy();

  const consent = await context.newPage();
  await consent.goto(authorizationUrl!.href);
  await expect(consent.getByRole('heading', { name: 'Autorizar agente no Joinlet' })).toBeVisible();
  await expect(consent.getByText('Claude Code (e2e)')).toBeVisible();
  await consent.getByLabel('Workspace').selectOption({ label: 'loja' });
  await consent.getByRole('button', { name: 'Autorizar' }).click();
  await expect.poll(() => callback?.searchParams.get('code')).toBeTruthy();
  await consent.close();
  await first.finishAuth(callback!.searchParams.get('code')!);

  const agent = new Client({ name: 'e2e-agent', version: '1.0.0' });
  await agent.connect(new StreamableHTTPClientTransport(mcpUrl, { authProvider: provider }));
  const created = await agent.callTool({ name: 'create_diagram', arguments: { title: 'Agente', ops: [{ op: 'add_node', id: 'API' }], summary: 'Diagrama criado pelo agente.' } });
  expect(created.isError, JSON.stringify(created)).not.toBe(true);
  const slug = /Diagrama "([^"]+)" criado/.exec((created.content as { text: string }[])[0]!.text)![1]!;

  // Live, without reloading: the new diagram shows in the sidebar, and an edit shows on the open canvas.
  const diagramRow = nav.getByRole('button', { name: /^Agente/ }).first();
  await expect(diagramRow).toBeVisible({ timeout: 30_000 });
  await diagramRow.click();
  const canvas = page.locator('.react-flow');
  await expect(canvas.getByText('API', { exact: true })).toBeVisible();
  const edited = await agent.callTool({ name: 'apply_ops', arguments: { diagram: slug, ops: [{ op: 'add_node', id: 'Redis' }], summary: 'Adiciona cache.' } });
  expect(edited.isError, JSON.stringify(edited)).not.toBe(true);
  await expect(canvas.getByText('Redis', { exact: true })).toBeVisible({ timeout: 30_000 });
  await agent.close();
  receiver.close();
});

/** What an agent does before opening the browser: registers itself and builds the authorization address. */
async function authorization(name: string) {
  const redirect = 'http://localhost:41699/callback', verifier = 'e2e-agent-verifier-'.repeat(3);
  const client = await (await fetch(`${origin}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: name, redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) })).json() as { client_id: string };
  const url = `${origin}/authorize?${new URLSearchParams({ client_id: client.client_id, redirect_uri: redirect, response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), scope: 'strukt', resource: `${origin}/mcp`, state: 'e2e' })}`;
  const token = async (code: string) => await (await fetch(`${origin}/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'authorization_code', client_id: client.client_id, code, redirect_uri: redirect, code_verifier: verifier }) })).json() as { access_token: string; scope: string };
  return { url, redirect, token };
}

// The account is born in the browser's language, whatever this machine's is.
test.describe('in Portuguese', () => {
  test.use({ locale: 'pt-BR' });
  test('a signed-out person creates an account on the way, gives read-only access and disconnects it in Settings', async ({ page }) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(20_000);
    const agent = await authorization('Agente só leitura');
    // The agent's own loopback address: the browser only has to reach it.
    let callback: URL | undefined;
    await page.route(`${agent.redirect}*`, route => { callback = new URL(route.request().url()); return route.fulfill({ body: 'ok' }); });

    await page.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
    await page.goto(agent.url);
    await page.getByRole('link', { name: 'Entrar no Joinlet' }).click();
    await expect(page.getByRole('heading', { name: 'Entre para autorizar o agente' })).toBeVisible();
    await page.getByRole('button', { name: 'Criar uma conta' }).click();
    await page.getByLabel('E-mail', { exact: true }).fill('new-person@example.test');
    await page.getByLabel('Senha', { exact: true }).fill('synthetic!pass');
    await page.getByLabel('Confirmar senha', { exact: true }).fill('synthetic!pass');
    await page.getByRole('button', { name: 'Criar conta', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Autorizar agente no Joinlet' })).toBeVisible();
    await page.getByLabel('Somente leitura').check();
    await page.getByRole('button', { name: 'Autorizar' }).click();
    await expect.poll(() => callback?.searchParams.get('code')).toBeTruthy();
    const tokens = await agent.token(callback!.searchParams.get('code')!);
    expect(tokens.scope).toBe('strukt:read');
    const call = () => fetch(`${origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
    const tools = await (await call()).text();
    expect(tools).toContain('list_diagrams');
    expect(tools).not.toContain('"write_doc"');

    await page.goto(`${origin}/app/?lang=pt-BR`);
    await page.getByRole('button', { name: 'Configurações (⌘,)' }).click();
    const row = page.getByRole('region', { name: 'Agentes conectados' }).getByRole('listitem', { name: 'Agente só leitura' });
    await expect(row).toContainText('Meu workspace · Somente leitura');
    await expect(row).toContainText('Último uso em');
    await row.getByRole('button', { name: 'Desconectar' }).click();
    await expect(page.getByText('Nenhum agente tem acesso à sua conta.')).toBeVisible();
    expect((await call()).status).toBe(401);
  });
});

test('refusing tells the agent right away', async ({ page }) => {
  const agent = await authorization('Agente recusado');
  let callback: URL | undefined;
  await page.route(`${agent.redirect}*`, route => { callback = new URL(route.request().url()); return route.fulfill({ body: 'ok' }); });
  await page.goto(agent.url);
  await page.getByRole('button', { name: 'Recusar' }).click();
  await expect.poll(() => callback?.searchParams.get('error')).toBe('access_denied');
  expect(callback!.searchParams.get('state')).toBe('e2e');
});
