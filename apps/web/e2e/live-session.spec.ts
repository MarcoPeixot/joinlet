import { expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// What the screen shows and says after a reload, without a live connection and when the session is over.
let root: string, origin: string, port: number, backend: ChildProcess | null = null;
let seed: { token: string; workspace: string; outsider: string };
const checkout = new URL('../../..', import.meta.url).pathname;

async function start(): Promise<void> {
  const child = spawn('bun', ['apps/web/e2e/fixtures/restartableBackend.ts'], { cwd: checkout, env: { ...process.env, TEST_ORIGIN: origin, TEST_DATABASE: join(root, 'remote.sqlite') }, stdio: ['ignore', 'pipe', 'pipe'] });
  backend = child;
  child.stderr!.on('data', (chunk) => process.stderr.write(chunk));
  seed = await new Promise((done, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(Error('Backend did not start')), 20_000);
    child.stdout!.on('data', (chunk) => { text += String(chunk); if (text.includes('\n')) { clearTimeout(timer); done(JSON.parse(text.split('\n')[0]!)); } });
    child.once('exit', () => reject(Error('Backend exited')));
  });
}
async function stop(): Promise<void> {
  const child = backend;
  backend = null;
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((done) => child.once('exit', done));
}

test.beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'joinlet-live-'));
  port = await new Promise<number>((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
  origin = `http://127.0.0.1:${port}`;
  await start();
});
test.afterEach(async () => { await stop(); await rm(root, { recursive: true, force: true }); });

async function signedIn(context: BrowserContext): Promise<Page> {
  await context.addCookies([{ name: 'joinlet_session', value: seed.token, url: origin }]);
  await context.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
  return context.newPage();
}
const item = (page: Page, name: string) => page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name, exact: true });
const editor = (page: Page) => page.getByLabel('Editor do documento').locator('.cm-content');
/** What the server holds, asked outside the app. */
async function saved(page: Page, path: string): Promise<string> {
  const response = await page.context().request.get(`${origin}/api/remote/workspace`, { params: { repo: seed.workspace, path } });
  return ((await response.json()) as { text: string }).text;
}
async function openDoc(page: Page): Promise<void> {
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await item(page, 'Plano').click();
  await expect(editor(page)).toContainText('base');
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ControlOrMeta+ArrowDown');
}

/** Runs SQL on the service's own database (to make its writes fail for real). */
const sql = (statement: string) => execFileSync('bun', ['-e', 'const { Database } = require("bun:sqlite"); const db = new Database(process.argv[1]); db.run("PRAGMA busy_timeout = 5000"); db.run(process.argv[2]);', join(root, 'remote.sqlite'), statement]);
/** A network that lets the pages load but never the live connection. */
async function liveBlocked(page: Page): Promise<{ allow(): void }> {
  let blocked = true;
  await page.routeWebSocket(/\/api\/collaboration/, (socket) => { if (blocked) void socket.close(); else socket.connectToServer(); });
  return { allow: () => { blocked = false; } };
}
const banner = (page: Page) => page.getByRole('status').filter({ hasText: 'Sem conexão ao vivo' });

test('a reload without a live connection shows what was just typed, read-only, and can try again', async ({ browser }) => {
  test.setTimeout(60_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await page.keyboard.type('VERSAO-DOIS');
  await page.waitForTimeout(300); // sent, not yet written to the file
  const net = await liveBlocked(page);
  await page.reload();
  await expect(editor(page)).toContainText('VERSAO-DOIS', { timeout: 6_000 });
  await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
  await expect(banner(page)).toBeVisible({ timeout: 6_000 });
  net.allow();
  await banner(page).getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(editor(page)).toHaveAttribute('contenteditable', 'true', { timeout: 10_000 });
  await expect(banner(page)).toHaveCount(0);
  await context.close();
});

test('a diagram without a live connection is shown with a notice, and no AI proposal panel', async ({ browser }) => {
  test.setTimeout(60_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await liveBlocked(page);
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await item(page, 'Mapa').click();
  await page.locator('.react-flow__node[data-id="API"]').click();
  await expect(banner(page)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Proposta da IA')).toHaveCount(0);
  await context.close();
});

test('a reload comes back to the same place in the document and the same node selected', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await page.keyboard.insertText(Array.from({ length: 200 }, (_, i) => `\n\nparagrafo ${i}`).join(''));
  const scroller = page.getByLabel('Editor do documento').locator('.cm-scroller');
  await scroller.evaluate((element) => { element.scrollTop = 2500; });
  await page.waitForTimeout(1_000);
  const before = await scroller.evaluate((element) => element.scrollTop);
  await page.reload();
  await expect(editor(page)).toContainText('paragrafo', { timeout: 20_000 });
  await expect.poll(async () => Math.abs(await scroller.evaluate((element) => element.scrollTop) - before), { timeout: 10_000 }).toBeLessThan(200);

  await item(page, 'Mapa').click();
  await page.locator('.react-flow__node[data-id="API"]').click();
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.react-flow__node.selected[data-id="API"]')).toHaveCount(1, { timeout: 20_000 });
  await context.close();
});

test('a session that ends says so, and signing in again brings back the item with the typed text', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await stop();
  await page.keyboard.type('digitado sem sessao');
  await context.clearCookies();
  await start();
  const ended = page.getByRole('alertdialog', { name: 'Acesso encerrado' });
  await expect(ended).toContainText('Sua sessão terminou', { timeout: 45_000 });
  await expect(ended.getByRole('textbox')).toHaveValue(/digitado sem sessao/);
  await ended.getByRole('button', { name: 'Entrar de novo' }).click();
  await expect(page.getByRole('button', { name: 'Continuar com GitHub' })).toBeVisible();
  await context.addCookies([{ name: 'joinlet_session', value: seed.token, url: origin }]);
  await page.reload();
  await expect(editor(page)).toContainText('digitado sem sessao', { timeout: 20_000 });
  await expect.poll(() => saved(page, 'docs/plano.md'), { timeout: 20_000 }).toContain('digitado sem sessao');
  await context.close();
});

test('a guest whose invite is revoked keeps the typed text to copy, also after a reload', async ({ browser }) => {
  test.setTimeout(90_000);
  const owner = await browser.newContext(), host = await signedIn(owner);
  await openDoc(host);
  const share = async (path: string, body: object) => {
    const session = await (await owner.request.get(`${origin}/api/remote/session`)).json() as { csrf: string };
    const response = await owner.request.post(`${origin}${path}`, { headers: { origin, 'x-strukt-csrf': session.csrf }, data: body });
    expect(response.ok(), await response.text()).toBeTruthy();
    return await response.json() as { invites: { id: string; url: string }[] };
  };
  const invite = (await share('/api/share/invites', { name: 'Convidado', role: 'edit', ttl: '24h' })).invites[0]!;
  const context = await browser.newContext();
  await context.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
  const page = await context.newPage();
  await page.goto(invite.url);
  await item(page, 'Plano').click();
  await expect(editor(page)).toContainText('base', { timeout: 20_000 });
  await page.routeWebSocket(/\/api\/collaboration/, (socket) => { const server = socket.connectToServer(); socket.onMessage(() => {}); server.onMessage((message) => socket.send(message)); });
  await page.reload();
  await editor(page).click();
  await page.keyboard.type('do convidado ');
  await share('/api/share/invites/revoke', { id: invite.id });
  const ended = page.getByRole('alertdialog', { name: 'Acesso encerrado' });
  await expect(ended).toContainText('convite foi revogado', { timeout: 45_000 });
  await expect(ended.getByRole('textbox')).toHaveValue(/do convidado/);
  await page.reload();
  await expect(page.getByRole('textbox', { name: /que não foi enviado/ })).toHaveValue(/do convidado/, { timeout: 20_000 });
  await context.close();
  await owner.close();
});

test('a link this account cannot open says so in the screen language and offers a way out', async ({ browser }) => {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'joinlet_session', value: seed.outsider, url: origin }]);
  await context.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
  const page = await context.newPage();
  await page.goto(`${origin}/app/?lang=pt-BR&workspace=${encodeURIComponent(seed.workspace)}`);
  await expect(page.getByRole('alert')).toContainText('não tem acesso a este workspace');
  await expect(page.getByRole('button', { name: 'Entrar com outra conta' })).toBeVisible();
  await page.getByRole('button', { name: 'Ir para o meu workspace' }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible({ timeout: 20_000 });
  await context.close();
});

test('a file the server cannot write is never called saved', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  sql("CREATE TRIGGER full BEFORE INSERT ON hosted_files WHEN NEW.path = 'docs/plano.md' BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END");
  await page.keyboard.type('sem espaco');
  await expect(page.getByRole('status').filter({ hasText: 'Não salvo no arquivo' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('status').filter({ hasText: 'workspace pode estar cheio' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Não salvo no arquivo' })).toBeVisible({ timeout: 20_000 });
  sql('DROP TRIGGER full');
  await expect.poll(() => saved(page, 'docs/plano.md'), { timeout: 45_000 }).toContain('sem espaco');
  await expect(page.getByRole('status').filter({ hasText: 'Não salvo no arquivo' })).toHaveCount(0, { timeout: 20_000 });
  await context.close();
});

test('a tab left open across a publish offers to reload', async ({ browser }) => {
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await page.route(`${origin}/app/**`, async (route) => {
    if (route.request().resourceType() !== 'fetch') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace(/(\/assets\/[\w.-]+)\.js/g, '$1-novo.js') });
  });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('status').filter({ hasText: 'versão nova' })).toBeVisible();
  await context.close();
});

const recovery = (page: Page) => page.getByRole('alertdialog', { name: 'Texto não aceito' });
/** Cuts the live connection while the pages keep loading and saving over HTTP. */
async function cutLive(page: Page): Promise<{ cut(): Promise<void>; allow(): void }> {
  let down = false;
  const open: import('@playwright/test').WebSocketRoute[] = [];
  await page.routeWebSocket(/\/api\/collaboration/, (socket) => {
    if (down) return void socket.close();
    const server = socket.connectToServer();
    open.push(socket);
    socket.onMessage((message) => { if (!down) server.send(message); });
    server.onMessage((message) => { if (!down) socket.send(message); });
  });
  return { async cut() { down = true; for (const socket of open) await socket.close(); }, allow: () => { down = false; } };
}
const fillStorage = (page: Page) => page.evaluate(() => {
  for (let size = 1 << 22, i = 0; size > 16;) {
    try { localStorage.setItem(`junk${i++}`, 'j'.repeat(size)); } catch { size >>= 1; }
  }
});

for (const full of [false, true]) test(`a document somebody else deleted while this tab was offline gives the text back${full ? ', even with the browser storage full' : ''}`, async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  const net = await cutLive(page);
  const elsewhere = await browser.newContext(), other = await signedIn(elsewhere);
  await openDoc(page);
  await openDoc(other);
  await net.cut();
  await page.keyboard.type('NAO PODE SUMIR ');
  if (full) await fillStorage(page);
  await item(other, 'Plano').click({ button: 'right' });
  await other.getByRole('menuitem', { name: /Excluir/ }).click();
  await expect(recovery(page).getByRole('textbox')).toHaveValue(/NAO PODE SUMIR/, { timeout: 45_000 });
  await expect(recovery(page)).toContainText('"Plano"');
  if (full) {
    await expect(recovery(page)).toContainText('armazenamento do navegador está cheio');
    let asked = false;
    page.once('dialog', (dialog) => { asked = dialog.type() === 'beforeunload'; void dialog.accept(); });
    await page.reload();
    expect(asked).toBe(true);
  } else {
    await page.reload();
    await expect(recovery(page).getByRole('textbox')).toHaveValue(/NAO PODE SUMIR/, { timeout: 20_000 });
  }
  await elsewhere.close();
  await context.close();
});

test('a room recreated while the tab was open never gets the old text twice', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await stop();
  await page.keyboard.type('SO OFFLINE ');
  sql('DELETE FROM collaboration_rooms');
  sql('DELETE FROM collaboration_updates');
  await start();
  await expect(recovery(page).getByRole('textbox')).toHaveValue(/SO OFFLINE/, { timeout: 45_000 });
  await page.waitForTimeout(6_000);
  expect((await saved(page, 'docs/plano.md')).split('base').length - 1).toBe(1);
  await context.close();
});

test('the 1 MB limit of a Cloud file is said before it is passed', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  // Just under the limit, written before anyone opens it.
  sql("UPDATE hosted_files SET text = 'base' || char(10) || hex(zeroblob(499000)) WHERE path = 'docs/plano.md'");
  await openDoc(page);
  await expect(page.getByText('perto do limite de 1 MB')).toBeVisible({ timeout: 20_000 });
  await page.keyboard.insertText('b'.repeat(5_000));
  await expect(page.getByText('chegou ao limite de 1 MB')).toBeVisible();
  await page.waitForTimeout(5_000);
  expect(await saved(page, 'docs/plano.md')).not.toContain('bbbb');
  await context.close();
});
