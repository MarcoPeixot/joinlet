// The real `joinlet open` with the built editor (`bun run build` first).
import { test, expect, type Page } from '@playwright/test';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = new URL('../../cli/src/main.ts', import.meta.url).pathname;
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

test('text that clashed with the disk is still there after F5', async ({ page }) => {
  const dir = await project('clash', { 'package.json': '{"name":"loja-api"}', 'src/server.ts': 'export const api = true;\n' });
  const server = await open(dir);
  await visit(page, server.url);
  const sidebar = page.getByRole('navigation', { name: 'Workspace' });
  await sidebar.getByRole('button', { name: /^(Visão geral|Overview) —/ }).click();
  await expect(page.locator('.react-flow__node').first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(8000);
  const manifest = JSON.parse(await readFile(join(dir, '.arch/strukt.json'), 'utf8'));
  manifest.docs = [...manifest.docs ?? [], { slug: 'choque', title: 'Choque' }];
  await mkdir(join(dir, '.arch/docs'), { recursive: true });
  const file = join(dir, '.arch/docs/choque.md');
  await writeFile(file, 'linha');
  await writeFile(join(dir, '.arch/strukt.json'), JSON.stringify(manifest, null, 2) + '\n');
  await page.reload();
  await sidebar.getByRole('button', { name: 'Choque', exact: true }).click({ timeout: 30_000 });
  await page.getByLabel('Editor do documento').locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await writeFile(file, 'linha de outro');
  await page.keyboard.type(' digitada na aba');
  await page.waitForTimeout(4000);
  page.on('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Texto não aceito' })).toHaveValue('linha digitada na aba', { timeout: 30_000 });
  expect(await readFile(file, 'utf8')).toBe('linha de outro');
  await server.stop();
});
