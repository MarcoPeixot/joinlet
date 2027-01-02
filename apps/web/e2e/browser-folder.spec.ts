// A real folder on a real disk, with Chrome's own write permission: with and without an account.
import { itemAction } from './sidebarMenu';
import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// Its tests do not depend on each other: CI may split this file between parts (see ci.yml).
test.describe.configure({ mode: 'parallel' });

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
  const cdp = await page.context().newCDPSession(page);
  // On a CI machine the simulated drop has once never arrived, and waiting for it took the whole test: drop again.
  await expect(async () => {
    await page.evaluate(() => { const w = window as unknown as { __arm?: boolean; __picked?: unknown }; w.__arm = true; w.__picked = undefined; });
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, x: 700, y: 450, data: { items: [], files: [folder], dragOperationsMask: 1 } });
    await page.waitForFunction(() => (window as unknown as { __picked?: unknown }).__picked, undefined, { timeout: 2000 });
  }).toPass({ timeout: 15_000 });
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
  await expect(page.locator('.strukt-label-input')).toBeFocused(); // the field mounts a moment after the click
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

test('the link of a post opens in the browser’s own workspace: the folder is not touched and stays the last project', async () => {
  const b = await inFolder('post-link');
  await addNode(b.page, 'Só na pasta');
  await expect.poll(() => disk(b.dir, 'diagrams/exemplo.strukt.json')).toContain('Só na pasta');
  await expect(b.page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
  const list = disk(b.dir, 'strukt.json');
  const visit = await b.context.newPage();
  await visit.goto(`${origin}/app/?post=como-funciona-o-github`);
  await expect(node(visit, 'Servidores Git')).toBeVisible({ timeout: 20_000 });
  await visit.waitForTimeout(1500); // longer than a save takes to leave
  expect(disk(b.dir, 'strukt.json')).toBe(list);
  expect(disk(b.dir, 'diagrams/como-funciona-o-github.strukt.json')).toBeNull();
  await visit.getByRole('button', { name: 'Menu do workspace' }).click();
  await expect(visit.getByRole('menuitemcheckbox', { checked: true })).toContainText('Neste navegador');
  await visit.keyboard.press('Escape');
  // F5 where the folder was open, and the app opened again where the link was.
  await b.page.reload();
  await visit.goto(`${origin}/app/?lang=pt-BR`);
  for (const page of [b.page, visit]) {
    await reopen(page, b.dir);
    await expect(node(page, 'Só na pasta')).toBeVisible({ timeout: 20_000 });
    await expect(sidebar(page)).toContainText('post-link/.arch');
  }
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
  await b.page.waitForTimeout(2000); // the browser remembers the folder just after showing it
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

test('losing the internet at each file of the analysis says so, and it carries on when it is back', async () => {
  const { context, page, pick } = await signedIn('offline');
  test.setTimeout(90_000);
  await choose(page, shop('offline'));
  const offline = page.getByText(/Sem conexão com a internet/).first();
  // One file at a time, each the first time it is asked for: cutting at any moment, it depended on the machine which one was lost.
  const lost = new Set<string>();
  await context.route(/\/assets\//, async (route) => {
    const url = route.request().url();
    if (lost.has(url)) return route.continue();
    lost.add(url);
    await context.setOffline(true);
    await route.abort('internetdisconnected');
    await expect(offline).toBeVisible();
    await context.setOffline(false);
  });
  // What the page itself loads after the analysis is another matter.
  await page.route('**/api/remote/workspace', async (route) => { await context.unroute(/\/assets\//); await route.continue(); });
  await pick.click();
  await expect(overview(page)).toBeVisible({ timeout: 60_000 });
  expect([...lost].some((url) => url.includes('analyzeFolder'))).toBe(true);
});

const editor = (page: Page) => page.getByLabel('Editor do documento').locator('.cm-content');
/** A folder workspace with `count` documents, the first one open in the editor. */
async function withDocs(name: string, count: number) {
  const b = await inFolder(name);
  await b.page.waitForTimeout(8000); // the first saves finish: what is written below is a separate change
  const manifest = JSON.parse(disk(b.dir, 'strukt.json')!);
  mkdirSync(join(b.dir, '.arch/docs'), { recursive: true });
  manifest.docs = Array.from({ length: count }, (_, i) => ({ slug: `doc-${i}`, title: `Documento ${i}` }));
  for (let i = 0; i < count; i++) writeFileSync(join(b.dir, `.arch/docs/doc-${i}.md`), `# Documento ${i}\n\nlinha do disco 0\n\nmeio\n\nfim\n`);
  writeFileSync(join(b.dir, '.arch/strukt.json'), JSON.stringify(manifest, null, 2) + '\n');
  await b.page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await sidebar(b.page).getByRole('button', { name: 'Documento 0', exact: true }).click({ timeout: 30_000 });
  await editor(b.page).click();
  await b.page.keyboard.press('ControlOrMeta+End');
  return b;
}
/**
 * What is written on disk from here on is met by the app's own save. In a tab on screen the watcher looks at the folder
 * every few seconds: between the change on disk and the typing, it would put one over the other, with nothing to ask.
 */
async function unwatched(page: Page) {
  await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }));
  await page.waitForTimeout(500); // a look already under way ends
}
const changeOnDisk = (dir: string, path: string, from: string | RegExp, to: string) =>
  writeFileSync(join(dir, '.arch', path), disk(dir, path)!.replace(from, to));

for (const count of [30, 600]) test(`typing without a pause while the disk changes, with ${count} documents`, async () => {
  test.setTimeout(180_000);
  const b = await withDocs(`typing-${count}`, count);
  const typed: string[] = [];
  for (let round = 1; round <= 6; round++) {
    // Something to save on some rounds (merge on write), nothing on others (the watcher reloads).
    if (round % 2 === 0) await b.page.waitForTimeout(1500);
    changeOnDisk(b.dir, 'docs/doc-0.md', /linha do disco \d+/, `linha do disco ${round}`);
    await b.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    for (let i = 0; i < 6; i++) {
      typed.push(`t${round}-${i};`);
      await b.page.keyboard.type(typed.at(-1)!, { delay: 40 });
    }
  }
  await expect.poll(() => disk(b.dir, 'docs/doc-0.md'), { timeout: 20_000 }).toContain(typed.join(''));
  await expect.poll(() => disk(b.dir, 'docs/doc-0.md')).toContain('linha do disco 6');
  await expect(editor(b.page)).toContainText(typed.join(''));
  await expect(editor(b.page)).toContainText('linha do disco 6', { timeout: 40_000 });
  await expect(editor(b.page)).toBeFocused();
});

test('deleting a node the disk just connected keeps both versions, and the other one can be brought back', async () => {
  test.setTimeout(90_000);
  const b = await inFolder('kafka');
  await b.page.waitForTimeout(8000);
  const path = 'diagrams/exemplo.strukt.json';
  const model = JSON.parse(disk(b.dir, path)!);
  (model.connections ??= []).push({ from: 'API Gateway', to: 'Kafka', label: 'do agente' });
  await unwatched(b.page);
  writeFileSync(join(b.dir, '.arch', path), JSON.stringify(model, null, 2) + '\n');
  await node(b.page, 'Kafka').click();
  await b.page.keyboard.press('Delete');
  await expect(b.page.getByText(/guardada em \.arch\/\.joinlet-disco/)).toBeVisible({ timeout: 20_000 });
  expect(disk(b.dir, path)).not.toContain('do agente');
  await b.page.getByRole('button', { name: 'Voltar para a outra versão' }).click();
  await expect.poll(() => disk(b.dir, path)).toContain('do agente');
  await expect(node(b.page, 'Kafka')).toBeVisible();
});

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args]).toString();

test('git checkout with the tab open shows the other branch and keeps saving, and copies stay out of Git', async () => {
  test.setTimeout(90_000);
  const b = await withDocs('checkout', 2);
  git(b.dir, 'init', '-q', '-b', 'main');
  git(b.dir, 'add', '-A'); git(b.dir, 'commit', '-qm', 'base');
  git(b.dir, 'checkout', '-qb', 'outra');
  changeOnDisk(b.dir, 'docs/doc-0.md', 'linha do disco 0', 'linha da outra branch');
  // Only the document: the open tab rewrites .arch/context after the first commit, and carrying that to this branch blocks the switch back.
  git(b.dir, 'commit', '-qm', 'outra', '--', '.arch/docs/doc-0.md');
  git(b.dir, 'checkout', '-q', 'main');
  await b.page.waitForTimeout(8000);
  git(b.dir, 'checkout', '-q', 'outra');
  await b.page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(editor(b.page)).toContainText('linha da outra branch', { timeout: 20_000 });
  await editor(b.page).click();
  await b.page.keyboard.press('ControlOrMeta+End');
  await b.page.keyboard.type('depois do checkout.');
  await expect.poll(() => disk(b.dir, 'docs/doc-0.md')).toContain('depois do checkout.');
  expect(disk(b.dir, 'docs/doc-0.md')).toContain('linha da outra branch');
  mkdirSync(join(b.dir, '.arch/.joinlet-disco'), { recursive: true });
  writeFileSync(join(b.dir, '.arch/.joinlet-disco/.gitignore'), '*\n');
  writeFileSync(join(b.dir, '.arch/.joinlet-disco/x.bak'), 'x');
  git(b.dir, 'add', '-A', '.arch');
  expect(git(b.dir, 'status', '--porcelain')).not.toContain('joinlet-disco');
});

test('permission denied after F5 is explained, and allowing it later loses nothing', async () => {
  test.setTimeout(90_000);
  const b = await withDocs('denied', 1);
  await b.page.keyboard.type('antes do F5.');
  await b.page.reload();
  const again = b.page.getByRole('button', { name: 'Reabrir pasta' });
  await expect(again.or(sidebar(b.page)).first()).toBeVisible({ timeout: 20_000 });
  await b.context.close();
  const blocked = await profile('denied', 2);
  await blocked.page.goto(`${origin}/app/?lang=pt-BR`);
  await expect(blocked.page.getByRole('button', { name: 'Reabrir pasta' })).toBeVisible({ timeout: 20_000 });
  await choose(blocked.page, b.dir);
  await blocked.page.getByRole('button', { name: 'Reabrir pasta' }).click();
  await expect(blocked.page.getByText(/Sem permissão para a pasta/).first()).toBeVisible();
  await blocked.context.close();
  const allowed = await profile('denied');
  await allowed.page.goto(`${origin}/app/?lang=pt-BR`);
  await reopen(allowed.page, b.dir);
  await expect.poll(() => disk(b.dir, 'docs/doc-0.md')).toContain('antes do F5.');
});

test('the local engine running on the same folder and the tab do not undo each other', async () => {
  test.setTimeout(90_000);
  const dir = shop('motor');
  git(dir, 'init', '-q');
  const b = await profile('motor');
  await openApp(b.page);
  await expect(node(b.page, 'Kafka')).toBeVisible();
  await choose(b.page, dir);
  await menu(b.page, /Abrir pasta/);
  await expect.poll(() => disk(dir, 'strukt.json') ?? '').toContain('repository');
  const home = join(root, 'motor-home');
  const motor = spawn('bun', [new URL('../../cli/src/main.ts', import.meta.url).pathname, 'open', '--dir', dir], { env: { PATH: process.env.PATH!, HOME: home, STRUKT_CONFIG_DIR: join(home, 'config'), JOINLET_BROWSER: 'none' }, stdio: 'ignore' });
  try {
    await expect.poll(() => disk(dir, 'repository-state.json'), { timeout: 30_000 }).not.toBeNull();
    await addNode(b.page, 'Feito na aba');
    writeFileSync(join(dir, 'src/cache.ts'), "import { createClient } from 'redis';\nexport const cache = createClient();\n");
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'loja-api', dependencies: { express: '^5', pg: '^8', redis: '^4' } }));
    await expect.poll(() => disk(dir, 'diagrams/repository.strukt.json'), { timeout: 30_000 }).toMatch(/redis/i);
    await expect.poll(() => disk(dir, 'diagrams/repository.strukt.json'), { timeout: 30_000 }).toContain('Feito na aba');
    await b.page.waitForTimeout(10_000);
    expect(disk(dir, 'diagrams/repository.strukt.json')).toContain('Feito na aba');
    expect(disk(dir, 'diagrams/repository.strukt.json')).toMatch(/redis/i);
    await expect(node(b.page, 'Feito na aba')).toBeVisible();
  } finally { motor.kill('SIGKILL'); }
});

test('a document deleted on disk while being typed is kept where the notice says, also after F5, until dismissed', async () => {
  test.setTimeout(90_000);
  const b = await withDocs('deleted', 2);
  await b.page.keyboard.type('antes.');
  await expect.poll(() => disk(b.dir, 'docs/doc-0.md')).toContain('antes.');
  // Only the file: the list still has it, so it comes back.
  rmSync(join(b.dir, '.arch/docs/doc-0.md'));
  await b.page.keyboard.type(' de volta.');
  await expect.poll(() => disk(b.dir, 'docs/doc-0.md'), { timeout: 20_000 }).toContain('de volta.');
  await b.page.waitForTimeout(2000);
  const listed = disk(b.dir, 'strukt.json')!;
  const without = JSON.parse(listed);
  without.docs = without.docs.filter((d: { slug: string }) => d.slug !== 'doc-0');
  await unwatched(b.page);
  writeFileSync(join(b.dir, '.arch/strukt.json'), JSON.stringify(without, null, 2) + '\n');
  rmSync(join(b.dir, '.arch/docs/doc-0.md'));
  await b.page.keyboard.type(' depois de apagado.');
  const notice = b.page.getByText(/guardada em \.arch\/\.joinlet-disco\/docs\/doc-0\.md/);
  await expect(notice).toBeVisible({ timeout: 20_000 });
  expect(disk(b.dir, 'docs/doc-0.md')).toBeNull();
  await expect(b.page.getByRole('button', { name: 'Voltar para a outra versão' })).toHaveCount(0);
  await b.page.reload();
  await reopen(b.page, b.dir);
  await expect(notice).toBeVisible({ timeout: 20_000 });
  const copy = (await notice.innerText()).match(/\.joinlet-disco\/\S+?\.bak/)![0];
  expect(disk(b.dir, copy)).toContain('depois de apagado.');
  await expect(sidebar(b.page).getByRole('button', { name: 'Documento 0', exact: true })).toHaveCount(0);
  await expect(b.page.getByRole('button', { name: 'Voltar para a outra versão' })).toHaveCount(0);
  await b.page.getByRole('button', { name: 'Fechar', exact: true }).click();
  await b.page.reload();
  await reopen(b.page, b.dir);
  await expect(sidebar(b.page)).toBeVisible();
  await b.page.waitForTimeout(3000);
  await expect(notice).toHaveCount(0);
});

test('deleting and undoing a document keeps the way back to its other version', async () => {
  test.setTimeout(90_000);
  const b = await withDocs('undo-kept', 2);
  await unwatched(b.page);
  changeOnDisk(b.dir, 'docs/doc-0.md', 'fim', 'final do disco');
  await b.page.keyboard.press('ControlOrMeta+ArrowUp');
  await b.page.keyboard.press('ControlOrMeta+End');
  await b.page.keyboard.press('ArrowUp');
  await b.page.keyboard.type('s da tela');
  const back = b.page.getByRole('button', { name: 'Voltar para a outra versão' });
  await expect(back).toBeVisible({ timeout: 20_000 });
  await itemAction(b.page, 'Documento 0', 'Excluir');
  await expect(back).toHaveCount(0);
  await expect.poll(() => disk(b.dir, 'strukt.json')).not.toContain('doc-0');
  await b.page.getByRole('button', { name: /^Desfazer/ }).last().click();
  await expect(back).toBeVisible({ timeout: 10_000 });
});
