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

/** The workspace as the owner's browser reads it. */
async function files(page: Page) {
  const session = await (await page.request.get(`${origin}/api/remote/session`)).json() as { repo: string; csrf: string };
  const url = (extra = '') => `${origin}/api/remote/workspace?repo=${encodeURIComponent(session.repo)}${extra}`;
  const list = async () => (await (await page.request.get(url())).json() as { files: string[] }).files;
  const read = async (path: string) => (await (await page.request.get(url(`&path=${encodeURIComponent(path)}`))).json() as { text: string | null }).text;
  const trash = async () => (await (await page.request.get(url('&trash=1'))).json() as { files: string[] }).files;
  return { ...session, url, list, read, trash };
}

test('deleting a document someone is typing in loses nothing that was typed, 20 rounds', async ({ page }) => {
  test.setTimeout(600_000);
  await page.routeWebSocket(/\/api\/collaboration/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => setTimeout(() => server.send(message), 200));
    // "Deleted" (6) comes late, so the list drops the item first: the order in which the typed text used to vanish.
    server.onMessage((message) => setTimeout(() => ws.send(message), typeof message !== 'string' && message[0] === 6 ? 10_000 : 200));
  });
  await signUp(page);
  const call = await agent(page);
  const cloud = await files(page);
  for (let round = 1; round <= 20; round++) {
    await call('write_doc', { title: `Ata ${round}`, markdown: '# Ata\n\ninicio \n' });
    await page.reload();
    await row(page, `Ata ${round}`).click();
    const editor = page.locator('.cm-content');
    await expect(editor).toContainText('inicio');
    await editor.getByText('inicio').click();
    await page.keyboard.press('End');
    await page.evaluate(() => {
      const seen = window as unknown as { typed: string };
      seen.typed = '';
      new MutationObserver(() => {
        const line = [...document.querySelectorAll('.cm-line')].find((item) => item.textContent?.startsWith('inicio'))?.textContent;
        if (line && line.length > seen.typed.length) seen.typed = line;
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    let deleted = false;
    const typing = (async () => {
      for (let i = 1; i < 400; i++) {
        await page.keyboard.type(`w${i} `, { delay: 5 });
        if (deleted && i % 5 === 0 && !await editor.filter({ hasText: 'inicio' }).count()) return;
      }
    })();
    await page.waitForTimeout(150 + Math.random() * 2500);
    const removed = await call('delete_item', { kind: 'doc', slug: `ata-${round}` });
    deleted = true;
    expect(removed.error, removed.text).toBe(false);
    await typing;
    await page.waitForTimeout(500);
    const typed = (await page.evaluate(() => (window as unknown as { typed: string }).typed)).trimEnd();
    const trashed = (await cloud.trash()).filter((path) => path.endsWith(`docs/ata-${round}.md`));
    const kept = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('joinlet:refused:')).map(([, value]) => value).join('\n'));
    const inTrash = await cloud.read(trashed[0]!) ?? '';
    expect(inTrash.includes(typed) || kept.includes(typed), `round ${round}: typed ${typed.slice(-60)} | trash ${inTrash.slice(-60)} | box ${kept.slice(-60)}`).toBe(true);
    await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('joinlet:refused:')) localStorage.removeItem(key); });
  }
});

test('the trash is the owner\'s: it shows at once, no guest reads it, and it can be emptied', async ({ page, browser }) => {
  await signUp(page);
  const call = await agent(page);
  await call('write_doc', { title: 'Segredo', markdown: 'senha=SENTINELA123\n' });
  await call('write_doc', { title: 'Outro', markdown: '# Outro\n' });
  await page.reload();
  await row(page, 'Outro').click();
  // The deleted document is not the one open.
  expect((await call('delete_item', { kind: 'doc', slug: 'segredo' })).error).toBe(false);
  await expect(nav(page).getByRole('button', { name: 'Restaurar Segredo', exact: true })).toBeVisible({ timeout: 12_000 });
  const owner = await files(page);
  const copy = (await owner.trash()).find((path) => path.endsWith('segredo.md'))!;
  for (const role of ['view', 'comment', 'edit']) {
    const made = await page.request.post(`${origin}/api/share/invites`, { headers: { 'x-strukt-csrf': owner.csrf, origin }, data: { repo: owner.repo, name: role, role, ttl: '1h' } });
    const { invites } = await made.json() as { invites: { role: string; url: string }[] };
    const context = await browser.newContext(), guest = await context.newPage();
    await guest.goto(invites.find((invite) => invite.role === role)!.url);
    await expect(nav(guest)).toBeVisible();
    const seen = await files(guest);
    expect((await seen.list()).filter((path) => path.includes('trash'))).toEqual([]);
    expect(await seen.trash()).toEqual([]);
    expect(await seen.read(copy)).toBeNull();
    const all = await (await guest.request.get(seen.url('&all=1'))).text();
    expect(all).not.toContain('SENTINELA123');
    expect(all).not.toContain('.joinlet-trash');
    const write = await guest.request.post(`${origin}/api/remote/workspace`, { headers: { 'x-strukt-csrf': seen.csrf, origin }, data: { repo: owner.repo, path: copy, remove: true, expected: 'senha=SENTINELA123\n' } });
    expect(write.status()).toBe(403);
    await context.close();
  }
  await expect(page.getByText(/Somem sozinhos depois de 30 dias\./)).toBeVisible();
  await nav(page).getByRole('button', { name: 'Esvaziar', exact: true }).click();
  await page.getByRole('button', { name: 'Apagar de vez' }).click();
  await expect(nav(page).getByRole('button', { name: /Restaurar/ })).toHaveCount(0);
  await expect.poll(async () => (await owner.trash()).filter((path) => !path.endsWith('.gitignore'))).toEqual([]);
});

test('restoring does not stop someone typing in another document', async ({ page }) => {
  await signUp(page);
  const call = await agent(page);
  await call('write_doc', { title: 'Velho', markdown: '# Velho\n' });
  await call('write_doc', { title: 'Atual', markdown: '# Atual\n' });
  await call('delete_item', { kind: 'doc', slug: 'velho' });
  await page.reload();
  await row(page, 'Atual').click();
  const editor = page.locator('.cm-content');
  await editor.getByText('Atual').click();
  await page.keyboard.press('End');
  await nav(page).getByRole('button', { name: 'Restaurar Velho', exact: true }).click();
  await expect(row(page, 'Velho')).toBeVisible();
  await editor.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' depois');
  await expect.poll(async () => (await call('get_doc', { slug: 'atual' })).text, { timeout: 20_000 }).toContain('depois');
});

/** A cloud workspace with about 2 KB left, and `Cheia` open with text that no longer fits in it. */
async function fullWorkspace(page: Page) {
  await signUp(page);
  const call = await agent(page);
  expect((await call('write_doc', { title: 'Cheia', markdown: '# Cheia\n\ninicio \n' })).error).toBe(false);
  const cloud = await files(page);
  const post = async (path: string, bytes: number) => (await page.request.post(`${origin}/api/remote/workspace`, {
    headers: { 'x-strukt-csrf': cloud.csrf, origin }, data: { repo: cloud.repo, path, text: 'x'.repeat(bytes), expected: null },
  })).status();
  for (let i = 0; i < 26; i++) expect(await post(`docs/peso-${i}.md`, 999_000)).toBe(200);
  // What is left after that is a little under 241 KB: fill it in halving steps.
  for (let bytes = 128_000, i = 0; bytes >= 1_000; bytes = Math.floor(bytes / 2), i++) await post(`docs/resto-${i}.md`, bytes);
  await page.reload();
  await row(page, 'Cheia').click();
  const editor = page.locator('.cm-content');
  await editor.getByText('inicio').click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(`${'nao cabe '.repeat(600)}FIM`);
  await expect(page.getByRole('status').filter({ hasText: 'O workspace está cheio' })).toBeVisible({ timeout: 20_000 });
  expect(await cloud.read('docs/cheia.md')).not.toContain('FIM');
  const free = async () => {
    const response = await page.request.post(`${origin}/api/remote/workspace`, { headers: { 'x-strukt-csrf': cloud.csrf, origin }, data: { repo: cloud.repo, path: 'docs/peso-0.md', remove: true, expected: 'x'.repeat(999_000) } });
    expect(response.status()).toBe(200);
  };
  return { call, cloud, editor, free };
}

test('full workspace: what an agent deletes keeps the text that never fit, and comes back once there is room', async ({ page }) => {
  const { call, cloud, editor, free } = await fullWorkspace(page);
  const removed = await call('delete_item', { kind: 'doc', slug: 'cheia' });
  expect(removed.error, removed.text).toBe(false);
  const copy = (await cloud.trash()).find((path) => path.endsWith('docs/cheia.md'))!;
  const count = async (path: string) => (await cloud.read(path) ?? '').split('FIM').length - 1;
  expect(await count(copy)).toBe(1);
  const restore = nav(page).getByRole('button', { name: 'Restaurar Cheia', exact: true });
  await restore.click();
  await expect(page.getByText('Não foi possível restaurar. Tente de novo.')).toBeVisible();
  expect(await cloud.read(copy)).toContain('FIM');
  await free();
  await restore.click();
  await expect.poll(() => count('docs/cheia.md')).toBe(1);
  await row(page, 'Cheia').click();
  await expect(editor).toContainText('FIM');
  expect((await editor.innerText()).split('FIM')).toHaveLength(2);
});

test('full workspace: deleting on screen and undoing keeps the text that never fit', async ({ page }) => {
  const { cloud, editor, free } = await fullWorkspace(page);
  await row(page, 'Cheia').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Excluir' }).click();
  const confirm = page.getByRole('dialog').getByRole('button', { name: 'Excluir' });
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await expect(row(page, 'Cheia')).toHaveCount(0);
  await page.getByRole('button', { name: 'Desfazer' }).click();
  await expect(row(page, 'Cheia')).toBeVisible();
  await free();
  await row(page, 'Cheia').click();
  await expect(editor).toContainText('FIM');
  await page.reload();
  await row(page, 'Cheia').click();
  await expect(editor).toContainText('FIM');
  expect(await cloud.read('docs/cheia.md')).toContain('FIM');
});

test('a browser whose clock is a month ahead deletes nothing from the cloud trash', async ({ page }) => {
  await signUp(page);
  const call = await agent(page);
  await call('write_doc', { title: 'Ata', markdown: '# Ata\n' });
  expect((await call('delete_item', { kind: 'doc', slug: 'ata' })).error).toBe(false);
  const cloud = await files(page);
  const before = await cloud.trash();
  expect(before.some((path) => path.endsWith('docs/ata.md'))).toBe(true);
  await page.clock.setFixedTime(Date.now() + 31 * 86_400_000);
  const listed = page.waitForResponse((response) => response.url().includes('trash=1'));
  await page.reload();
  await listed;
  // Time for the deletions the screen must not ask for.
  await page.waitForTimeout(2000);
  expect(await cloud.trash()).toEqual(before);
});

test('a new item does not take the name of one in the trash', async ({ page }) => {
  await signUp(page);
  const call = await agent(page);
  await call('write_doc', { title: 'Ata', markdown: '# Ata\n\nantiga\n' });
  expect((await call('delete_item', { kind: 'doc', slug: 'ata' })).error).toBe(false);
  await page.reload();
  await nav(page).getByRole('button', { name: 'Novo documento', exact: true }).click();
  await page.getByRole('textbox', { name: 'Nome do documento' }).fill('Ata');
  await page.keyboard.press('Enter');
  await expect(row(page, 'Ata')).toBeVisible();
  const cloud = await files(page);
  await expect.poll(async () => (await cloud.list()).filter((path) => path.startsWith('docs/ata'))).toEqual(['docs/ata-2.md']);
  await nav(page).getByRole('button', { name: 'Restaurar Ata', exact: true }).click();
  await expect.poll(() => cloud.read('docs/ata.md')).toContain('antiga');
});

const thread = (text: string, anchor: Record<string, unknown>) => `${JSON.stringify({ version: 1, threads: [{ id: 't1', anchor, by: 'u:ana', created: 1, messages: [{ id: 'c1', owner: 'u:ana', author: { name: 'Ana', color: '#336699' }, at: 1, text }] }] })}\n`;
const create = async (page: Page, button: string, field: string, title: string) => {
  await nav(page).getByRole('button', { name: button, exact: true }).click();
  await page.getByRole('textbox', { name: field }).fill(title);
  await page.keyboard.press('Enter');
};

test('a guest who creates an item under a deleted name leaves its comments alone', async ({ page, browser }) => {
  await signUp(page);
  const call = await agent(page);
  await call('write_doc', { title: 'Ata', markdown: '# Ata\n\nantiga\n' });
  await call('create_diagram', { title: 'Rede', ops: [{ op: 'add_node', id: 'Sensor' }] });
  const owner = await files(page);
  const headers = { 'x-strukt-csrf': owner.csrf, origin };
  for (const [path, anchor] of [['comments/doc-ata.json', { type: 'text', quote: 'antiga', prefix: '', suffix: '', from: 7 }], ['comments/diagram-rede.json', { type: 'point', x: 10, y: 10 }]] as const) {
    const written = await page.request.post(`${origin}/api/remote/workspace`, { headers, data: { repo: owner.repo, path, text: thread(path, anchor), expected: null } });
    expect(written.status(), await written.text()).toBe(200);
  }
  const doc = await owner.read('comments/doc-ata.json'), diagram = await owner.read('comments/diagram-rede.json');
  expect((await call('delete_item', { kind: 'doc', slug: 'ata' })).error).toBe(false);
  expect((await call('delete_item', { kind: 'diagram', slug: 'rede' })).error).toBe(false);
  const made = await page.request.post(`${origin}/api/share/invites`, { headers, data: { repo: owner.repo, name: 'edit', role: 'edit', ttl: '1h' } });
  const { invites } = await made.json() as { invites: { role: string; url: string }[] };
  const context = await browser.newContext(), guest = await context.newPage();
  await guest.goto(invites.find((invite) => invite.role === 'edit')!.url);
  await expect(nav(guest)).toBeVisible();
  await guest.goto(`${origin}/app/?lang=pt-BR`);
  await create(guest, 'Novo documento', 'Nome do documento', 'Ata');
  await expect(row(guest, 'Ata')).toBeVisible();
  await create(guest, 'Novo diagrama', 'Nome do diagrama', 'Rede');
  await expect(row(guest, 'Rede')).toBeVisible();
  await expect.poll(owner.list).toEqual(expect.arrayContaining(['docs/ata-2.md', 'diagrams/rede-2.strukt.json']));
  expect(await owner.read('comments/doc-ata.json')).toBe(doc);
  expect(await owner.read('comments/diagram-rede.json')).toBe(diagram);
  await context.close();
});

test('a guest asks the chat for an item under a deleted name and gets another file', async ({ page, browser }) => {
  await signUp(page);
  const call = await agent(page);
  await call('write_doc', { title: 'Ata', markdown: '# Ata\n\nantiga\n' });
  expect((await call('delete_item', { kind: 'doc', slug: 'ata' })).error).toBe(false);
  const owner = await files(page);
  const made = await page.request.post(`${origin}/api/share/invites`, { headers: { 'x-strukt-csrf': owner.csrf, origin }, data: { repo: owner.repo, name: 'edit', role: 'edit', ttl: '1h' } });
  const { invites } = await made.json() as { invites: { role: string; url: string }[] };
  const context = await browser.newContext(), guest = await context.newPage();
  const edit = { kind: 'create_workspace_items', summary: 'Documento criado.', items: [{ kind: 'doc', title: 'Ata', markdown: '# Ata\n\nnova\n' }] };
  await guest.route('**/api/ai/chat', (route) => route.fulfill({ contentType: 'application/x-ndjson', body: `${JSON.stringify({ edit })}\n${JSON.stringify({ done: true })}\n` }));
  await guest.goto(invites.find((invite) => invite.role === 'edit')!.url);
  await expect(nav(guest)).toBeVisible();
  await guest.goto(`${origin}/app/?lang=pt-BR`);
  await guest.getByRole('button', { name: 'Chat com a IA', exact: true }).click();
  const chat = guest.getByRole('complementary', { name: 'Chat com a IA', exact: true });
  await chat.getByRole('textbox', { name: 'Mensagem para a IA' }).fill('crie o doc Ata');
  await chat.getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(chat.getByText(edit.summary, { exact: true })).toBeVisible();
  await expect.poll(owner.list).toContain('docs/ata-2.md');
  expect(await owner.list()).not.toContain('docs/ata.md');
  await context.close();
});

test('an agent can delete a sketch', async ({ page }) => {
  await signUp(page);
  const call = await agent(page);
  await create(page, 'Novo sketch', 'Nome do sketch', 'Rascunho');
  const cloud = await files(page);
  await expect.poll(cloud.list).toContain('sketches/rascunho.excalidraw');
  const result = await call('delete_item', { kind: 'sketch', slug: 'rascunho' });
  expect(result.error, result.text).toBe(false);
  expect(await cloud.list()).not.toContain('sketches/rascunho.excalidraw');
});

test('a sketch as large as a file can be goes to the trash, comes back and leaves it for good', async ({ page }) => {
  await signUp(page);
  const call = await agent(page);
  const cloud = await files(page), path = 'sketches/foto.excalidraw';
  // The request that moves it holds all of its text, and quotes take twice their size there: 2 MB for this one.
  const sketch = (quotes: string) => JSON.stringify({ type: 'excalidraw', version: 2, source: quotes, elements: [], appState: {}, files: {} });
  const text = sketch('"'.repeat((1_000_000 - sketch('').length) / 2));
  const before = (await cloud.read('strukt.json'))!, list = JSON.parse(before);
  list.sketches.push({ slug: 'foto', title: 'Foto' });
  const put = await page.request.post(`${origin}/api/remote/workspace`, { headers: { 'x-strukt-csrf': cloud.csrf, origin }, data: { repo: cloud.repo, changes: [{ path: 'strukt.json', text: JSON.stringify(list), expected: before }, { path, text, expected: null }] } });
  expect(put.status()).toBe(200);
  const remove = async () => { expect((await call('delete_item', { kind: 'sketch', slug: 'foto' })).error).toBe(false); await page.reload(); };
  await remove();
  await nav(page).getByRole('button', { name: 'Restaurar Foto', exact: true }).click();
  await expect(row(page, 'Foto')).toBeVisible();
  expect(await cloud.read(path) === text).toBe(true);
  await remove();
  await nav(page).getByRole('button', { name: 'Esvaziar', exact: true }).click();
  await page.getByRole('button', { name: 'Apagar de vez' }).click();
  await expect.poll(async () => (await cloud.trash()).filter((file) => file.endsWith('foto.excalidraw'))).toEqual([]);
});

test('two tabs restoring the same item bring it back once', async ({ page, context }) => {
  await signUp(page);
  const call = await agent(page);
  for (const title of ['Ata', 'Plano']) {
    await call('write_doc', { title, markdown: `# ${title}\n` });
    expect((await call('delete_item', { kind: 'doc', slug: title.toLowerCase() })).error).toBe(false);
  }
  await page.reload();
  const other = await context.newPage();
  await other.goto(`${origin}/app/?lang=pt-BR`);
  // The second tab does not hear of the first one's restore: its button stays.
  await other.route('**/api/remote/revision*', () => {});
  const cloud = await files(page);
  const restore = (tab: Page, title: string) => nav(tab).getByRole('button', { name: `Restaurar ${title}`, exact: true });
  await expect(restore(other, 'Plano')).toBeVisible();
  for (const title of ['Ata', 'Plano']) {
    await expect(restore(other, title)).toBeVisible();
    // Its write is held until the first tab is done: both decided on the same trash.
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let waiting = () => {};
    const asked = new Promise<void>((resolve) => { waiting = resolve; });
    await other.route('**/api/remote/workspace', async (route) => {
      if (route.request().method() === 'POST' && route.request().postDataJSON().changes) { waiting(); await held; }
      await route.continue();
    });
    await restore(other, title).click();
    await asked;
    await restore(page, title).click();
    await expect.poll(async () => (await cloud.trash()).filter((path) => path.endsWith(`${title.toLowerCase()}.md`))).toEqual([]);
    release();
    await expect(other.getByText('Este item já voltou ou foi apagado de vez.').last()).toBeVisible();
    await expect(row(other, title)).toBeVisible();
    await other.unroute('**/api/remote/workspace');
    expect((await cloud.list()).filter((path) => path.startsWith(`docs/${title.toLowerCase()}`))).toEqual([`docs/${title.toLowerCase()}.md`]);
    expect(await cloud.read(`docs/${title.toLowerCase()}.md`)).toBe(`# ${title}\n`);
  }
});
