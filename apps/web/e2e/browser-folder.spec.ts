// A real folder on a real disk, with Chrome's own write permission: with and without an account.
import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'joinlet-browser-folder-'));
let server: ChildProcess, origin: string;
const open: BrowserContext[] = [];
test.beforeAll(async () => {
  server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], { env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1', JOINLET_BROWSER_OPTIONAL_LOGIN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  origin = await new Promise<string>((done, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(Error('Hosted backend did not start')), 15000);
    server.stdout!.on('data', (chunk) => { output += String(chunk); if (output.includes('\n')) { clearTimeout(timer); done(output.trim().split('\n')[0]!); } });
  });
});
test.afterEach(async () => { for (const context of open.splice(0)) await context.close().catch(() => {}); });
test.afterAll(async () => {
  server?.kill('SIGTERM');
  if (server?.exitCode === null) await new Promise((done) => server.once('exit', done));
  rmSync(root, { recursive: true, force: true });
});

/** A browser with its own profile on disk. `folders`: 1 allows writing, 2 blocks it, 0 leaves Chrome asking. */
async function profile(name: string, folders: 0 | 1 | 2 = 1) {
  const dir = join(root, 'profiles', name);
  mkdirSync(join(dir, 'Default'), { recursive: true });
  const preferences = join(dir, 'Default', 'Preferences');
  if (folders) writeFileSync(preferences, JSON.stringify({ profile: { default_content_setting_values: { file_system_write_guard: folders } } }));
  else rmSync(preferences, { force: true });
  const context = await chromium.launchPersistentContext(dir, { channel: 'chromium', viewport: { width: 1440, height: 900 }, locale: 'pt-BR' });
  // The one substitution: the native folder dialog cannot be driven, so showDirectoryPicker returns the handle
  // Chrome itself creates when the same folder is dropped on the page.
  await context.addInitScript(() => {
    const w = window as unknown as { __arm?: boolean; __picked?: unknown; showDirectoryPicker?: unknown };
    for (const type of ['dragenter', 'dragover', 'drop']) window.addEventListener(type, (event) => {
      if (!w.__arm) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (type === 'drop') void (event as DragEvent).dataTransfer!.items[0]!.getAsFileSystemHandle().then((handle: unknown) => { w.__picked = handle; w.__arm = false; });
    }, true);
    if (w.showDirectoryPicker) w.showDirectoryPicker = async () => { if (!w.__picked) throw new DOMException('canceled', 'AbortError'); return w.__picked; };
  });
  open.push(context);
  const page = context.pages()[0] ?? await context.newPage();
  page.on('dialog', (dialog) => void dialog.accept());
  return { context, page };
}
async function choose(page: Page, folder: string) {
  await page.evaluate(() => { const w = window as unknown as { __arm?: boolean; __picked?: unknown }; w.__arm = true; w.__picked = undefined; });
  const cdp = await page.context().newCDPSession(page);
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, x: 700, y: 450, data: { items: [], files: [folder], dragOperationsMask: 1 } });
  await page.waitForFunction(() => (window as unknown as { __picked?: unknown }).__picked);
  await cdp.detach();
}

const fresh = (name: string, files: Record<string, string> = {}) => {
  const dir = join(root, 'projects', name);
  mkdirSync(dir, { recursive: true });
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); }
  return dir;
};
const shop = (name: string) => fresh(name, {
  'package.json': JSON.stringify({ name: 'loja-api', dependencies: { express: '^5', pg: '^8' } }),
  'src/server.ts': "import express from 'express';\nimport { db } from './db';\nexport const app = express();\n",
  'src/db.ts': "import { Pool } from 'pg';\nexport const db = new Pool();\n",
});
const disk = (dir: string, path: string) => existsSync(join(dir, '.arch', path)) ? readFileSync(join(dir, '.arch', path), 'utf8') : null;
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
const node = (page: Page, name: string) => page.locator('.react-flow__node').filter({ has: page.getByText(name, { exact: true }) });
async function openApp(page: Page) {
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await expect(sidebar(page)).toBeVisible({ timeout: 20_000 });
}
async function menu(page: Page, item: RegExp) {
  await page.getByRole('button', { name: 'Menu do workspace' }).click();
  await page.getByRole('menuitem', { name: item }).click();
}
async function addNode(page: Page, name: string) {
  await page.getByRole('button', { name: 'Adicionar nó (N)' }).click();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(node(page, name)).toBeVisible();
}
/**
 * After a reload the browser may want one click before it hands the folder back. Its permission prompt cannot be
 * answered from a test, so the folder is dropped on the page first, which is how the grant is given here.
 */
async function reopen(page: Page, folder: string) {
  const again = page.getByRole('button', { name: 'Reabrir pasta' });
  await expect(again.or(sidebar(page)).first()).toBeVisible({ timeout: 20_000 });
  if (await again.isVisible()) { await choose(page, folder); await again.click(); }
  await expect(sidebar(page)).toBeVisible({ timeout: 20_000 });
}
/** A browser without account whose workspace lives in a fresh folder. */
async function inFolder(name: string) {
  const browser = await profile(name);
  await openApp(browser.page);
  await expect(node(browser.page, 'Kafka')).toBeVisible();
  const dir = fresh(name);
  await choose(browser.page, dir);
  await menu(browser.page, /Abrir pasta/);
  await expect.poll(() => disk(dir, 'strukt.json')).not.toBeNull();
  await expect(sidebar(browser.page)).toContainText(`${name}/.arch`);
  return { ...browser, dir };
}

test('writing blocked in the browser says how to allow it, and writes nothing', async () => {
  const { page } = await profile('blocked', 2);
  await openApp(page);
  const dir = fresh('blocked');
  await choose(page, dir);
  await menu(page, /Abrir pasta/);
  await expect(page.getByText(/Sem permissão para a pasta\. Clique no ícone/)).toBeVisible();
  expect(existsSync(join(dir, '.arch'))).toBeFalsy();
});

test('reload, second tab and reopening the same folder keep the folder open', async () => {
  const b = await inFolder('stays');
  await addNode(b.page, 'Só na pasta');
  await expect.poll(() => disk(b.dir, 'diagrams/exemplo.strukt.json')).toContain('Só na pasta');
  await b.page.reload();
  await reopen(b.page, b.dir);
  await expect(node(b.page, 'Só na pasta')).toBeVisible({ timeout: 20_000 });
  const other = await b.context.newPage();
  await other.goto(`${origin}/app/?lang=pt-BR`);
  await reopen(other, b.dir);
  await choose(other, b.dir);
  await menu(other, /Abrir pasta/);
  await expect(sidebar(other)).toContainText('stays/.arch');
  await expect(node(other, 'Só na pasta')).toBeVisible();
});

test('after closing the browser, one button asks for the folder again', async () => {
  const b = await inFolder('restart');
  await addNode(b.page, 'Antes de fechar');
  await expect.poll(() => disk(b.dir, 'diagrams/exemplo.strukt.json')).toContain('Antes de fechar');
  await b.context.close();
  const again = await profile('restart', 0);
  await again.page.goto(`${origin}/app/?lang=pt-BR`);
  await expect(again.page.getByRole('button', { name: 'Reabrir pasta' }).or(node(again.page, 'Antes de fechar')).first()).toBeVisible();
  expect(disk(b.dir, 'diagrams/exemplo.strukt.json')).toContain('Antes de fechar');
});

test('writing revoked after the folder was opened is explained', async () => {
  test.setTimeout(60_000);
  const b = await inFolder('revoked');
  await b.context.close();
  const again = await profile('revoked', 2);
  await again.page.goto(`${origin}/app/?lang=pt-BR`);
  await expect(again.page.getByRole('button', { name: 'Reabrir pasta' })).toBeVisible({ timeout: 20_000 });
  await choose(again.page, b.dir);
  await again.page.getByRole('button', { name: 'Reabrir pasta' }).click();
  await expect(again.page.getByText(/Sem permissão para a pasta\. Clique no ícone/).first()).toBeVisible();
});

test('a change on disk and a change on screen both survive', async () => {
  const b = await inFolder('both');
  await b.page.waitForTimeout(8000); // the first saves finish: the change below is a separate one
  const path = join(b.dir, '.arch/diagrams/exemplo.strukt.json');
  const model = JSON.parse(readFileSync(path, 'utf8'));
  model.nodes.push({ id: 'Lado do disco' });
  writeFileSync(path, JSON.stringify(model, null, 2) + '\n');
  await addNode(b.page, 'Lado da tela');
  await expect.poll(() => disk(b.dir, 'diagrams/exemplo.strukt.json')).toContain('Lado da tela');
  expect(disk(b.dir, 'diagrams/exemplo.strukt.json')).toContain('Lado do disco');
  await expect(node(b.page, 'Lado do disco')).toBeVisible();
});

test('a reload right after typing never loses the sentence', async () => {
  test.setTimeout(150_000);
  const lost: number[] = [];
  for (const delay of [0, 100, 300, 500, 800]) {
    const b = await inFolder(`f5-${delay}`);
    await sidebar(b.page).getByRole('button', { name: 'Novo documento' }).click();
    await b.page.getByRole('textbox', { name: 'Nome do documento' }).fill('Notas');
    await b.page.keyboard.press('Enter');
    await b.page.getByLabel('Editor do documento').locator('.cm-content').click();
    await b.page.keyboard.press('ControlOrMeta+End');
    await b.page.keyboard.type('início.');
    await expect.poll(() => disk(b.dir, 'docs/notas.md')).toContain('início.');
    await b.page.keyboard.type(` frase${delay}.`);
    await b.page.waitForTimeout(delay);
    await b.page.reload();
    await reopen(b.page, b.dir);
    await expect.poll(() => disk(b.dir, 'docs/notas.md'), { timeout: 5000 }).toContain(`frase${delay}.`).catch(() => lost.push(delay));
    await b.context.close();
  }
  expect(lost).toEqual([]);
});

test('a code project without .arch shows its architecture and writes only after a yes', async () => {
  const { page } = await profile('project');
  await openApp(page);
  await expect(node(page, 'Kafka')).toBeVisible();
  const dir = shop('project');
  page.removeAllListeners('dialog');
  let question = '';
  page.once('dialog', (dialog) => { question = dialog.message(); void dialog.dismiss(); });
  await choose(page, dir);
  await menu(page, /Abrir pasta/);
  await expect.poll(() => question).toContain('Criar');
  await expect(node(page, 'Kafka')).toBeVisible();
  expect(existsSync(join(dir, '.arch'))).toBeFalsy();
  page.once('dialog', (dialog) => void dialog.accept());
  await choose(page, dir);
  await menu(page, /Abrir pasta/);
  await expect.poll(() => disk(dir, 'strukt.json') ?? '').toContain('repository');
});

async function signedIn(name: string) {
  const { context, page } = await profile(name);
  const data = { email: `${randomUUID()}@example.test`, password: `fixture-${randomUUID()}` };
  for (const step of ['register', 'login']) expect((await context.request.post(`${origin}/api/auth/${step}`, { headers: { origin }, data })).ok()).toBeTruthy();
  await openApp(page);
  await menu(page, /Conectar computador ou repositório/);
  return { context, page, pick: page.getByRole('button', { name: 'Escolher pasta do projeto' }) };
}
const overview = (page: Page) => sidebar(page).getByRole('button', { name: /Visão geral|Overview —/ });

test('a project folder the system does not let anyone read is reported as permission', async () => {
  const { page, pick } = await signedIn('unreadable');
  const dir = shop('unreadable');
  await choose(page, dir);
  chmodSync(dir, 0o000);
  try {
    await pick.click();
    await expect(page.getByRole('alert')).toContainText(/permiss/i, { timeout: 30_000 });
  } finally { chmodSync(dir, 0o755); }
});

test('one unreadable subfolder is listed and the rest is analyzed', async () => {
  const { page, pick } = await signedIn('subfolder');
  const dir = shop('subfolder');
  fresh('subfolder/privado', { 'x.ts': 'export const a = 1;\n' });
  await choose(page, dir);
  chmodSync(join(dir, 'privado'), 0o000);
  try {
    await pick.click();
    await expect(overview(page)).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText(/Não foi possível ler: privado/)).toBeVisible();
  } finally { chmodSync(join(dir, 'privado'), 0o755); }
});

test('losing the internet during the analysis says so and carries on when it is back', async () => {
  const { context, page, pick } = await signedIn('offline');
  test.setTimeout(90_000);
  await choose(page, shop('offline'));
  await pick.click();
  await context.setOffline(true);
  await expect(page.getByText(/Sem conexão com a internet/).first()).toBeVisible({ timeout: 40_000 });
  await context.setOffline(false);
  await expect(overview(page)).toBeVisible({ timeout: 40_000 });
});
