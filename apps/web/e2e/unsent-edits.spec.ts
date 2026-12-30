import { expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Text typed around a server restart, a reload or a closed tab must reach the server, once.
let root: string, origin: string, port: number, backend: ChildProcess | null = null;
let seed: { token: string; workspace: string };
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
  root = await mkdtemp(join(tmpdir(), 'joinlet-unsent-'));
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
// The save indicator only: a plain 'Salvo' also matches the notice "Workspace salvo no Joinlet Cloud…".
const savedSign = (page: Page) => page.getByRole('status').filter({ hasText: /^Salvo$/ });
const once = (text: string, part: string) => text.split(part).length - 1;

test('typing across a server restart reaches the server, and the screen never claims otherwise', async ({ browser }) => {
  test.setTimeout(60_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await page.keyboard.type('UM ');
  await expect.poll(() => saved(page, 'docs/plano.md'), { timeout: 15_000 }).toContain('UM ');
  await stop();
  await page.keyboard.type('DOIS ');
  await expect(editor(page)).toContainText('UM DOIS');
  await expect(page.getByRole('status').filter({ hasText: 'Sem conexão' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Não enviado' })).toBeVisible();
  await start();
  await page.keyboard.type('TRES');
  await expect.poll(() => saved(page, 'docs/plano.md'), { timeout: 30_000 }).toContain('UM DOIS TRES');
  await expect(page.getByRole('status').filter({ hasText: 'Não enviado' })).toHaveCount(0, { timeout: 30_000 });
  await page.reload();
  await expect(editor(page)).toContainText('UM DOIS TRES');
  expect(once(await saved(page, 'docs/plano.md'), 'DOIS')).toBe(1);
  await context.close();
});

test('a reload right after the last keystroke keeps it', async ({ browser }) => {
  test.setTimeout(60_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await page.keyboard.type('antes do F5');
  await page.reload();
  await expect(editor(page)).toContainText('antes do F5', { timeout: 20_000 });
  await expect.poll(() => saved(page, 'docs/plano.md'), { timeout: 15_000 }).toContain('antes do F5');
  expect(once(await saved(page, 'docs/plano.md'), 'antes do F5')).toBe(1);
  await context.close();
});

test('a tab closed while offline delivers its text later, keeping what another person wrote', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  const elsewhere = await browser.newContext(), other = await signedIn(elsewhere);
  await openDoc(page);
  await openDoc(other);
  await stop();
  await page.keyboard.type('minha parte. ');
  await other.keyboard.type('parte alheia. ');
  await page.close();
  await start();
  await expect.poll(() => saved(other, 'docs/plano.md'), { timeout: 40_000 }).toContain('parte alheia.');
  // Nothing opens the document again: the app delivers what it kept on its own.
  const again = await context.newPage();
  await again.goto(`${origin}/app/?lang=pt-BR`);
  await expect.poll(() => saved(other, 'docs/plano.md'), { timeout: 20_000 }).toContain('minha parte.');
  await expect(editor(other)).toContainText('minha parte.', { timeout: 20_000 });
  const text = await saved(other, 'docs/plano.md');
  expect([once(text, 'minha parte.'), once(text, 'parte alheia.'), once(text, 'base')]).toEqual([1, 1, 1]);
  await elsewhere.close();
  await context.close();
});

test('a node moved while the server is down survives the tab being closed', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await item(page, 'Mapa').click();
  const node = page.locator('.react-flow__node[data-id="API"]');
  await expect(node).toBeVisible({ timeout: 20_000 });
  const api = async (from: Page) => (JSON.parse(await saved(from, 'diagrams/mapa.layout.json')) as { nodes: { API: { x: number; y: number } } }).nodes.API;
  const before = await api(page);
  await page.waitForTimeout(1000); // the initial fit settles
  await stop();
  const box = (await node.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 220, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByRole('status').filter({ hasText: 'Não enviado' })).toBeVisible();
  await page.close();
  await start();
  const again = await context.newPage();
  await again.goto(`${origin}/app/?lang=pt-BR`);
  await expect.poll(() => api(again), { timeout: 30_000 }).not.toEqual(before);
  await context.close();
});

test('a connection that dies without closing is noticed, and the text typed into it is kept', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  // A half-open socket: nothing is delivered either way and nothing is closed.
  let stalled = false;
  await page.routeWebSocket(/\/api\/collaboration/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => { if (!stalled) server.send(message); });
    server.onMessage((message) => { if (!stalled) socket.send(message); });
  });
  await openDoc(page);
  stalled = true;
  await page.keyboard.type('sem rede');
  await expect(page.getByRole('status').filter({ hasText: 'Não enviado' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('status').filter({ hasText: 'Sem conexão' })).toBeVisible();
  let asked = false;
  page.once('dialog', (dialog) => { asked = dialog.type() === 'beforeunload'; void dialog.accept(); });
  stalled = false;
  await page.reload();
  expect(asked).toBe(true);
  await expect(editor(page)).toContainText('sem rede', { timeout: 20_000 });
  await expect.poll(() => saved(page, 'docs/plano.md'), { timeout: 20_000 }).toContain('sem rede');
  await context.close();
});

test('a tab nobody touches notices its dead connection and shows what was written meanwhile', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext(), doc = await signedIn(context), diagram = await context.newPage();
  const elsewhere = await browser.newContext(), writer = await signedIn(elsewhere), drawer = await elsewhere.newPage();
  // Sockets already open stop delivering either way and are never closed; new ones work.
  const open: { dead: boolean }[] = [];
  for (const page of [doc, diagram]) {
    await page.routeWebSocket(/\/api\/collaboration/, (socket) => {
      const server = socket.connectToServer(), line = { dead: false };
      open.push(line);
      socket.onMessage((message) => { if (!line.dead) server.send(message); });
      server.onMessage((message) => { if (!line.dead) socket.send(message); });
    });
  }
  const map = async (page: Page) => {
    await page.goto(`${origin}/app/?lang=pt-BR`);
    await item(page, 'Mapa').click();
    await expect(page.locator('.react-flow__node[data-id="API"]')).toBeVisible({ timeout: 20_000 });
  };
  await openDoc(doc);
  await map(diagram);
  await openDoc(writer);
  await map(drawer);
  for (const line of open) line.dead = true;
  await writer.keyboard.type('escrito por outro');
  // Renamed where it is: a new node could land outside the other screen's view.
  await drawer.locator('.react-flow__node[data-id="API"]').dblclick();
  await drawer.locator('.strukt-label-input').fill('Fila');
  await drawer.keyboard.press('Enter');
  await expect.poll(() => saved(writer, 'diagrams/mapa.strukt.json'), { timeout: 20_000 }).toContain('Fila');
  await expect(editor(doc)).toContainText('escrito por outro', { timeout: 60_000 });
  await expect(diagram.locator('.react-flow__node[data-id="API"]')).toContainText('Fila', { timeout: 60_000 });
  await context.close();
  await elsewhere.close();
});

/** Runs SQL on the service's own database (to make its writes fail for real). */
const sql = (statement: string) => execFileSync('bun', ['-e', 'const { Database } = require("bun:sqlite"); const db = new Database(process.argv[1]); db.run("PRAGMA busy_timeout = 5000"); db.run(process.argv[2]);', join(root, 'remote.sqlite'), statement]);

test('a server that cannot write for a while costs nothing typed offline', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await stop();
  await page.keyboard.type('trabalho offline');
  // Before the server is back: the tab reconnects on its own and could be accepted first.
  sql("CREATE TRIGGER full BEFORE INSERT ON collaboration_updates BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END");
  await start();
  await page.waitForTimeout(8_000);
  await expect(editor(page)).toContainText('trabalho offline');
  await expect(savedSign(page)).toHaveCount(0);
  sql('DROP TRIGGER full');
  await expect.poll(() => saved(page, 'docs/plano.md'), { timeout: 45_000 }).toContain('trabalho offline');
  await context.close();
});

test('what a closed tab left unsent is delivered by the tab still open, before it says "Salvo"', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), a = await signedIn(context), b = await context.newPage();
  await openDoc(a);
  await openDoc(b);
  await stop();
  await a.keyboard.type('da aba A. ');
  await b.keyboard.type('da aba B. ');
  await a.close();
  await start();
  await expect(b.getByRole('status').filter({ hasText: /^Salvo$/ })).toHaveCount(1, { timeout: 45_000 });
  await expect.poll(() => saved(b, 'docs/plano.md'), { timeout: 10_000 }).toContain('da aba B.');
  const text = await saved(b, 'docs/plano.md');
  expect([once(text, 'da aba A.'), once(text, 'da aba B.')]).toEqual([1, 1]);
  await context.close();
});
