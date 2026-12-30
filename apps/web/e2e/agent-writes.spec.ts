import { test, expect, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

// What an agent writes in a cloud workspace, against the real hosted server with the person's tab open.
let server: ChildProcess;
let origin: string;
test.beforeAll(async () => {
  server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1' },
  });
  let errors = '';
  server.stderr!.on('data', chunk => { errors += chunk; });
  origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(errors || 'Hosted fixture did not start.')), 15_000);
    server.stdout!.once('data', chunk => { clearTimeout(timer); resolve(String(chunk).trim()); });
    server.once('exit', code => { clearTimeout(timer); reject(Error(`Fixture exited ${code}: ${errors}`)); });
  });
});
test.afterAll(async () => {
  if (server && server.exitCode === null && !server.killed) { server.kill('SIGTERM'); await new Promise(done => server.once('exit', done)); }
});

const nav = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
const row = (page: Page, title: string) => nav(page).getByRole('button', { name: title, exact: true });

async function signUp(page: Page) {
  const password = randomUUID();
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await page.getByRole('button', { name: 'Criar uma conta' }).click();
  await page.getByLabel('E-mail', { exact: true }).fill(`${randomUUID()}@example.test`);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByLabel('Confirmar senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Criar conta', exact: true }).click();
  await expect(nav(page)).toBeVisible();
}

/** OAuth the way an agent does it, consented by the signed-in browser, then the official MCP client. */
async function agent(page: Page) {
  const redirect = 'http://localhost:41299/callback';
  const session = await (await page.request.get(`${origin}/api/remote/session`)).json() as { repo: string };
  const me = await (await page.request.get(`${origin}/api/auth/me`)).json() as { csrf: string };
  const { client_id } = await (await page.request.post(`${origin}/register`, { data: { redirect_uris: [redirect], client_name: 'e2e', token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] } })).json() as { client_id: string };
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({ client_id, redirect_uri: redirect, response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), scope: 'strukt', resource: `${origin}/mcp` });
  const start = await page.request.get(`${origin}/authorize?${query}`, { maxRedirects: 0 });
  const state = new URL(start.headers().location!, origin).searchParams.get('state')!;
  const chosen = await page.request.post(`${origin}/mcp/consent`, { headers: { origin }, form: { state, csrf: me.csrf, workspace: session.repo } });
  const code = new URL(/url=([^"]+)"/.exec(await chosen.text())![1]!.replaceAll('&amp;', '&')).searchParams.get('code')!;
  const { access_token } = await (await page.request.post(`${origin}/token`, { data: { grant_type: 'authorization_code', client_id, code, redirect_uri: redirect, code_verifier: verifier } })).json() as { access_token: string };
  const client = new Client({ name: 'e2e', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: { authorization: `Bearer ${access_token}` } } }));
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { text: string }[] };
    return { error: !!result.isError, text: result.content.map((part) => part.text).join('\n') };
  };
}

const PLAN = '# Plano\n\n## Prazos\n\n- Teste: 01/05\n\n## Equipe\n\nAna.\n\n## Riscos\n\nChuva.\n';

test('text the person is typing and the changes of an agent both stay', async ({ page }) => {
  await signUp(page);
  const call = await agent(page);
  expect((await call('write_doc', { title: 'Plano', markdown: PLAN })).error).toBe(false);
  await row(page, 'Plano').click();
  const editor = page.locator('.cm-content');
  await expect(editor).toContainText('Chuva.');
  const read = (await call('get_doc', { slug: 'plano' })).text;
  const revision = /revision: ([0-9a-f]{12})/.exec(read)![1];
  await editor.getByText('Ana.', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' E Bia.');
  // The agent writes two passages around the person's line, from what it read before they typed.
  const wrote = await call('write_doc', { slug: 'plano', revision, markdown: PLAN.replace('01/05', '15/06').replace('Chuva.', 'Vento.') });
  expect(wrote.error, wrote.text).toBe(false);
  await page.keyboard.type(' E Caio.');
  const expected = PLAN.replace('01/05', '15/06').replace('Chuva.', 'Vento.').replace('Ana.', 'Ana. E Bia. E Caio.');
  await expect.poll(async () => (await call('get_doc', { slug: 'plano' })).text.split('\nrevision:')[0], { timeout: 20_000 }).toBe(expected);
  await page.reload();
  await row(page, 'Plano').click();
  await expect(editor).toContainText('Ana. E Bia. E Caio.');
  await expect(editor).toContainText('Vento.');
});

test('what an agent deletes can be restored from the screen', async ({ page }) => {
  await signUp(page);
  const call = await agent(page);
  await call('write_doc', { title: 'Custos', markdown: '# Custos\n\nSensor: 40.\n' });
  await call('create_diagram', { title: 'Rede', ops: [{ op: 'add_node', id: 'Sensor' }] });
  await page.reload();
  await expect(row(page, 'Custos')).toBeVisible();
  expect((await call('delete_item', { kind: 'doc', slug: 'custos' })).error).toBe(false);
  expect((await call('delete_item', { kind: 'diagram', slug: 'rede' })).error).toBe(false);
  await page.reload();
  await expect(row(page, 'Custos')).toHaveCount(0);
  for (const title of ['Custos', 'Rede']) await nav(page).getByRole('button', { name: `Restaurar ${title}`, exact: true }).click();
  await expect(row(page, 'Custos')).toBeVisible();
  await expect(row(page, 'Rede')).toBeVisible();
  await page.reload();
  expect((await call('get_doc', { slug: 'custos' })).text).toContain('Sensor: 40.');
  expect((await call('get_diagram', { diagram: 'rede' })).text).toContain('Sensor');
  await expect(nav(page).getByRole('button', { name: /Restaurar/ })).toHaveCount(0);
});

test('the source tools are not offered where there is no code to reach', async ({ page }) => {
  await signUp(page);
  const call = await agent(page);
  expect((await call('get_sync_status')).text).toContain('not found');
});
