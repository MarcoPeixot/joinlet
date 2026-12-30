import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const checkout = new URL('../../..', import.meta.url).pathname;
let root: string, origin: string, token: string, backend: ChildProcess;

async function startServer(): Promise<string> {
  backend = spawn('bun', ['apps/web/e2e/fixtures/contextLimitBackend.ts'], { cwd: checkout, env: { ...process.env, TEST_ORIGIN: origin, TEST_DATABASE: join(root, 'remote.sqlite'), ...(token ? { TEST_TOKEN: token } : {}) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((done, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(Error('Cloud backend did not start')), 30_000);
    backend.stdout!.on('data', (chunk) => {
      text += String(chunk);
      const line = text.split('\n').find((each) => each.startsWith('{"token"'));
      if (line) { clearTimeout(timer); done((JSON.parse(line) as { token: string }).token); }
    });
    backend.once('exit', () => reject(Error('Cloud backend exited')));
  });
}

async function stopServer(): Promise<void> {
  if (!backend || backend.exitCode !== null) return;
  await new Promise<void>((done) => {
    const timer = setTimeout(() => backend.kill('SIGKILL'), 5_000);
    backend.once('exit', () => { clearTimeout(timer); done(); });
    backend.kill('SIGTERM');
  });
}

test.beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'joinlet-context-limit-'));
  const port = await new Promise<number>((done) => { const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address() as { port: number }; server.close(() => done(port)); }); });
  origin = `http://127.0.0.1:${port}`;
  token = await startServer();
});
test.afterAll(async () => { await stopServer(); await rm(root, { recursive: true, force: true }); });

const editor = (page: Page) => page.locator('.cm-content:visible').last();
async function openNote(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Nota', exact: true }).click();
  await expect(editor(page)).toContainText('inicio');
}
const saved = (page: Page, path: string) => page.evaluate(async (path) => {
  const { repo } = await (await fetch('/api/remote/session')).json() as { repo: string };
  return ((await (await fetch(`/api/remote/workspace?repo=${encodeURIComponent(repo)}&path=${path}`)).json()) as { text: string | null }).text ?? '';
}, path);

const PIECES = ['primeiro-trecho', 'segundo-trecho', 'terceiro-trecho'];
/** Each piece exactly once, in the file and on screen. */
async function expectOnce(page: Page): Promise<void> {
  const count = (text: string) => PIECES.map((piece) => text.split(piece).length - 1);
  await expect.poll(async () => count(await saved(page, 'docs/nota.md')), { timeout: 20_000 }).toEqual([1, 1, 1]);
  await expect.poll(async () => count(await editor(page).innerText())).toEqual([1, 1, 1]);
}

test('a context that does not fit does not multiply what is typed, nor say the save failed', async ({ page, context }) => {
  test.setTimeout(120_000);
  await context.addCookies([{ name: 'joinlet_session', value: token, url: origin }]);
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await openNote(page);
  for (const piece of PIECES) {
    await editor(page).focus();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(`${piece} `);
    // Past the projection (2.5 s), so each piece is saved on its own.
    await page.waitForTimeout(5_000);
  }
  await expectOnce(page);
  // The premise: the context really does not fit.
  expect(await saved(page, 'context/ARCHITECTURE.md')).not.toContain('n299');
  await expect(page.getByText(/Falha na colaboração|Erro na colaboração/)).toHaveCount(0);

  await page.reload();
  await openNote(page);
  await expectOnce(page);

  await stopServer();
  await startServer();
  await page.reload();
  await openNote(page);
  await page.waitForTimeout(5_000);
  await expectOnce(page);
});
