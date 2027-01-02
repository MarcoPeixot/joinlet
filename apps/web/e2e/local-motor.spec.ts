// The real `joinlet open` with the built editor (`bun run build` first).
import { test, expect, type Page } from '@playwright/test';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = new URL('../../cli/src/main.ts', import.meta.url).pathname;
const mcp = new URL('../../mcp/src/main.ts', import.meta.url).pathname;
let root: string;
const motors = new Set<ChildProcess>();
test.beforeAll(async () => { root = await mkdtemp(join(tmpdir(), 'joinlet-motor-')); });
test.afterAll(async () => { for (const motor of motors) motor.kill('SIGKILL'); await rm(root, { recursive: true, force: true }); });

async function project(name: string, files: Record<string, string>) {
  const dir = join(root, name);
  await mkdir(join(dir, 'src'), { recursive: true });
  for (const [path, text] of Object.entries(files)) await writeFile(join(dir, path), text);
  execFileSync('git', ['init', '-q', dir]);
  return dir;
}
async function open(dir: string) {
  const child = spawn('bun', [cli, 'open', '--dir', dir], { env: { PATH: process.env.PATH!, HOME: join(root, 'home'), STRUKT_CONFIG_DIR: join(root, 'config'), JOINLET_BROWSER: 'none', LANG: 'pt_BR.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
  motors.add(child);
  let output = '';
  const url = await new Promise<string>((done, reject) => {
    const timer = setTimeout(() => reject(Error(`joinlet open did not start: ${output}`)), 30_000);
    for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (chunk) => { output += String(chunk); const found = output.match(/Joinlet editor: (\S+)/); if (found) { clearTimeout(timer); done(found[1]!); } });
  });
  const stop = async () => { if (child.exitCode !== null) return; const exited = new Promise((done) => child.once('exit', done)); child.kill('SIGTERM'); await exited; };
  return { url: new URL(url), stop };
}
const visit = async (page: Page, url: URL) => { url.searchParams.set('lang', 'pt-BR'); await page.goto(url.href); };

test('keeps the address across a restart, saves again and announces no change nobody made', async ({ page }) => {
  const dir = await project('shop', { 'package.json': '{"name":"loja-api"}', 'src/server.ts': 'export const api = true;\n' });
  const first = await open(dir);
  await visit(page, first.url);
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: /^(Visão geral|Overview) —/ }).click();
  await expect(page.locator('.react-flow__node').first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(8000);
  await expect(page.getByText(/mudou no disco/)).toHaveCount(0);
  await first.stop();
  await page.getByRole('button', { name: 'Adicionar nó (N)' }).click();
  await expect(page.locator('.strukt-label-input')).toBeFocused(); // the field mounts a moment after the click
  await page.keyboard.type('Feito com o motor parado');
  await page.keyboard.press('Enter');
  await expect(page.getByText('O Joinlet neste computador parou', { exact: false })).toBeVisible({ timeout: 20_000 });
  const again = await open(dir);
  expect(again.url.port).toBe(first.url.port);
  await expect.poll(async () => readFile(join(dir, '.arch/diagrams/repository.strukt.json'), 'utf8'), { timeout: 30_000 }).toContain('Feito com o motor parado');
  await again.stop();
});

test('says that the folder changed while something of the person is not applied yet', async ({ page }) => {
  const dir = await project('banner', { 'package.json': '{"name":"loja-api"}', 'src/server.ts': 'export const api = true;\n' });
  const server = await open(dir);
  await visit(page, server.url);
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: /^(Visão geral|Overview) —/ }).click();
  await expect(page.locator('.react-flow__node').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Mostrar/ocultar código' }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.type('x');
  // A tab left open across a publish: whatever it did not load yet is gone.
  await page.route('**/assets/*.js', (route) => route.fulfill({ status: 404, body: '' }));
  const file = join(dir, '.arch/board.json');
  await writeFile(file, (await readFile(file, 'utf8')) + '\n');
  await expect(page.getByText(/mudou no disco/)).toBeVisible({ timeout: 10_000 });
  await server.stop();
});

test('says that an empty folder has no code to read', async ({ page }) => {
  const server = await open(await project('empty', {}));
  await visit(page, server.url);
  await expect(page.getByText('Pasta sem código para ler', { exact: false })).toBeVisible({ timeout: 30_000 });
  await server.stop();
});

test('keeps what two windows of the same folder add, without either being reloaded by hand', async ({ page, context }) => {
  const dir = await project('windows', { 'package.json': '{"name":"loja-api"}', 'src/server.ts': 'export const api = true;\n' });
  const server = await open(dir);
  const other = await context.newPage();
  for (const window of [page, other]) {
    await visit(window, server.url);
    await window.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: /^(Visão geral|Overview) —/ }).click();
    await expect(window.locator('.react-flow__node').first()).toBeVisible({ timeout: 20_000 });
  }
  const saved = () => readFile(join(dir, '.arch/diagrams/repository.strukt.json'), 'utf8');
  // Long enough that nothing the second window does while opening can fetch what the first one adds.
  await other.waitForTimeout(8000);
  for (const [window, name] of [[page, 'Da janela um'], [other, 'Da janela dois']] as const) {
    await window.bringToFront();
    await window.getByRole('button', { name: 'Adicionar nó (N)' }).click();
    await expect(window.locator('.strukt-label-input')).toBeFocused(); // the field mounts a moment after the click
    await window.keyboard.type(name);
    await window.keyboard.press('Enter');
    await expect.poll(saved, { timeout: 20_000 }).toContain(name);
  }
  expect(await saved()).toContain('Da janela um');
  await server.stop();
});

/** A folder with one document, `linha`, open in the editor with the cursor at its end; `agent` writes it through MCP. */
async function clash(page: Page, name: string) {
  const dir = await project(name, { 'package.json': '{"name":"loja-api"}', 'src/server.ts': 'export const api = true;\n' });
  const server = await open(dir);
  await visit(page, server.url);
  const sidebar = page.getByRole('navigation', { name: 'Workspace' });
  await sidebar.getByRole('button', { name: /^(Visão geral|Overview) —/ }).click();
  await expect(page.locator('.react-flow__node').first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(8000);
  const client = new Client({ name: 'agente', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: 'bun', args: [mcp, '--dir', dir] }));
  const call = async (tool: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name: tool, arguments: args }) as { isError?: boolean; content: { text: string }[] };
    expect(result.isError ?? false, result.content[0]?.text).toBe(false);
    return result.content.map((part) => part.text).join('\n');
  };
  await call('write_doc', { title: 'Choque', markdown: 'linha' });
  await page.reload();
  await sidebar.getByRole('button', { name: 'Choque', exact: true }).click({ timeout: 30_000 });
  const editor = page.getByLabel('Editor do documento').locator('.cm-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  const agent = async () => {
    const revision = /revision\W+([\w-]+)/.exec(await call('get_doc', { slug: 'choque' }))![1];
    await call('write_doc', { slug: 'choque', markdown: 'texto do agente', revision });
  };
  const file = join(dir, '.arch/docs/choque.md');
  const kept = async () => {
    const folder = join(dir, '.arch/.joinlet-disco/docs');
    const names = await readdir(folder).catch(() => [] as string[]);
    return Promise.all(names.sort().map((copy) => readFile(join(folder, copy), 'utf8')));
  };
  return { dir, server, sidebar, editor, agent, file: () => readFile(file, 'utf8'), kept, close: () => client.close() };
}
const notice = (page: Page) => page.getByText('A versão que não ficou está guardada em .arch/.joinlet-disco/', { exact: false });

test('text typed over what an agent wrote is saved, the other version is kept, and either tab answers', async ({ page, context }) => {
  const it = await clash(page, 'answer');
  const other = await context.newPage();
  await visit(other, it.server.url);
  await other.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Choque', exact: true }).click({ timeout: 30_000 });
  await page.bringToFront();
  await it.editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await it.agent();
  await page.keyboard.type('s digitada na aba');
  await expect.poll(it.file, { timeout: 20_000 }).toBe('linhas digitada na aba');
  expect(await it.kept()).toEqual(['texto do agente']);
  await expect(notice(page)).toBeVisible();
  await expect(page.getByText('Não salvo')).toHaveCount(0);
  expect(execFileSync('git', ['-C', it.dir, 'status', '--porcelain', '--untracked-files=all']).toString()).not.toContain('joinlet-disco');
  await expect(notice(other)).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(notice(page)).toBeVisible({ timeout: 30_000 });
  // One way, and back.
  await page.getByRole('button', { name: 'Voltar para a outra versão' }).click();
  await expect.poll(it.file, { timeout: 20_000 }).toBe('texto do agente');
  await expect(it.editor).toHaveText('texto do agente', { timeout: 20_000 });
  expect(await it.kept()).toEqual(['linhas digitada na aba']);
  await page.getByRole('button', { name: 'Voltar para a outra versão' }).click();
  await expect.poll(it.file, { timeout: 20_000 }).toBe('linhas digitada na aba');
  await expect(it.editor).toHaveText('linhas digitada na aba', { timeout: 20_000 });
  await expect(other.getByLabel('Editor do documento').locator('.cm-content')).toHaveText('linhas digitada na aba', { timeout: 30_000 });
  // Answered in one tab, gone from both, also after a reload.
  await page.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(notice(other)).toHaveCount(0);
  await page.reload();
  await expect(it.editor).toHaveText('linhas digitada na aba', { timeout: 30_000 });
  await expect(notice(page)).toHaveCount(0);
  await it.close();
  await it.server.stop();
});

test('what was typed while the engine was away is written when it returns, over what the agent wrote meanwhile', async ({ page }) => {
  const it = await clash(page, 'retry');
  await it.server.stop();
  await page.keyboard.type('s digitada na aba');
  await expect(page.getByText('Não salvo')).toBeVisible({ timeout: 20_000 });
  await it.agent();
  const again = await open(it.dir);
  await page.getByRole('button', { name: 'Tentar de novo' }).click().catch(() => {}); // the tab may have retried by itself
  await expect.poll(it.file, { timeout: 30_000 }).toBe('linhas digitada na aba');
  expect(await it.kept()).toEqual(['texto do agente']);
  await expect(notice(page)).toBeVisible();
  await expect(page.getByText('Não salvo')).toHaveCount(0);
  await it.close();
  await again.stop();
});

test('what a closed tab left unwritten is written on the next open, and the question is asked', async ({ page }) => {
  const it = await clash(page, 'closed');
  await it.server.stop();
  await page.keyboard.type('s digitada na aba');
  await expect(page.getByText('Não salvo')).toBeVisible({ timeout: 20_000 });
  await it.agent();
  await page.goto('about:blank');
  const again = await open(it.dir);
  await visit(page, again.url);
  await expect.poll(it.file, { timeout: 30_000 }).toBe('linhas digitada na aba');
  expect(await it.kept()).toEqual(['texto do agente']);
  await it.sidebar.getByRole('button', { name: 'Choque', exact: true }).click({ timeout: 30_000 });
  await expect(it.editor).toHaveText('linhas digitada na aba');
  await expect(notice(page)).toBeVisible();
  await it.close();
  await again.stop();
});

test('a sketch changed outside with the same versions is redrawn, and an echo leaves the stroke being drawn alone', async ({ page }) => {
  test.setTimeout(90_000);
  const dir = await project('sketch', { 'package.json': '{"name":"loja-api"}', 'src/server.ts': 'export const api = true;\n' });
  const server = await open(dir);
  await visit(page, server.url);
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Novo sketch' }).click();
  await page.getByRole('textbox', { name: /sketch/i }).fill('Fora');
  await page.keyboard.press('Enter');
  await expect(page.locator('.excalidraw .App-menu_top')).toBeVisible({ timeout: 20_000 });
  const file = join(dir, '.arch/sketches/fora.excalidraw');
  const scene = async () => JSON.parse(await readFile(file, 'utf8').catch(() => '{"elements":[]}')) as { elements: { x: number; version: number }[] };
  const count = async () => (await scene()).elements.length;
  const start = async (x: number) => {
    // Picked on the toolbar, not with the `r` key: the key is lost while the canvas does not have the keyboard yet.
    const rectangle = page.locator('.excalidraw [data-testid="toolbar-rectangle"]');
    await rectangle.click({ force: true });
    await expect(rectangle).toBeChecked();
    await page.mouse.move(x, 300);
    await page.mouse.down();
    await page.mouse.move(x + 60, 360, { steps: 5 });
  };
  await start(500);
  await page.mouse.up();
  await expect.poll(count, { timeout: 20_000 }).toBe(1);
  await page.waitForTimeout(8000);
  const moved = await scene();
  moved.elements[0]!.x += 111;
  const x = moved.elements[0]!.x;
  await writeFile(file, JSON.stringify(moved));
  await page.waitForTimeout(8000);
  await start(650);
  await page.mouse.up();
  await expect.poll(count, { timeout: 20_000 }).toBe(2);
  expect((await scene()).elements[0]!.x).toBe(x);
  await page.waitForTimeout(8000);
  await start(800);
  // The same sketch, other field order and layout.
  await writeFile(file, JSON.stringify(await scene(), (_, value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value)));
  await page.waitForTimeout(8000);
  await page.mouse.move(900, 420, { steps: 5 });
  await page.mouse.up();
  await expect.poll(count, { timeout: 20_000 }).toBe(3);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(count, { timeout: 20_000 }).toBe(2);
  await server.stop();
});
