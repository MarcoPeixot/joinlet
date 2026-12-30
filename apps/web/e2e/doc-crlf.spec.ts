import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { portugueseContext, startCollabHost } from './support/collabHost';
import { readFile as readStored } from './storage';

// A file with \r\n (Windows, a ZIP, an agent): it opens, typing lands where the person is, and no line is added.
const crlf = (title: string, end: string) => `# ${title}\r\n\r\num\r\n\r\nmeio do texto\r\n\r\ndois\r\n\r\n${end}\r\n`;
const expected = (title: string, middle: string, end: string) => `# ${title}\n\num\n\n${middle}\n\ndois\n\n${end}\n`;

async function write(page: Page, path: string, text: string) {
  await expect.poll(() => page.evaluate(async ([path, text]) => {
    const session = await (await fetch('/api/remote/session')).json();
    const { text: current } = await (await fetch(`/api/remote/workspace?path=${encodeURIComponent(path!)}&repo=${encodeURIComponent(session.repo)}`)).json();
    return (await fetch('/api/remote/workspace', { method: 'POST', headers: { 'content-type': 'application/json', 'x-strukt-csrf': session.csrf }, body: JSON.stringify({ repo: session.repo, path, text, expected: current }) })).status;
  }, [path, text])).toBe(200);
}
const stored = (page: Page, path: string) => page.evaluate(async (path) => {
  const session = await (await fetch('/api/remote/session')).json();
  return (await (await fetch(`/api/remote/workspace?path=${encodeURIComponent(path)}&repo=${encodeURIComponent(session.repo)}`)).json()).text as string;
}, path);

/** Type in the middle line, let an agent write \r\n from outside, type again, reload. */
async function scenario(page: Page, path: string, open: () => Promise<void>) {
  const editor = page.getByLabel('Editor do documento').locator('.cm-content');
  const lines = editor.locator('.cm-line');
  await open();
  await expect(lines).toHaveCount(10);
  await editor.locator('.cm-line', { hasText: 'meio do texto' }).click();
  await page.keyboard.press('Home');
  for (let i = 0; i < 'meio'.length; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.type(' digitado');
  await expect.poll(() => stored(page, path)).toContain('meio digitado do texto');
  expect(await stored(page, path)).toBe(expected('Título', 'meio digitado do texto', 'fim'));
  await write(page, path, crlf('Título novo', 'fim novo').replace('meio do texto', 'meio digitado do texto'));
  await expect(editor.locator('.cm-line', { hasText: 'fim novo' })).toBeVisible();
  await page.keyboard.type(' aqui');
  await expect(lines).toHaveCount(10);
  await expect.poll(() => stored(page, path)).toBe(expected('Título novo', 'meio digitado aqui do texto', 'fim novo'));
  await page.reload();
  await open();
  await expect(editor.locator('.cm-line', { hasText: 'meio digitado aqui do texto' })).toBeVisible();
  await expect(lines).toHaveCount(10);
  expect(await stored(page, path)).toBe(expected('Título novo', 'meio digitado aqui do texto', 'fim novo'));
}

test('a \\r\\n document in a local session', async ({ browser }) => {
  const host = await startCollabHost({ name: 'Linhas', docs: { notas: { title: 'Notas', text: crlf('Título', 'fim') } } });
  try {
    const context = await portugueseContext(browser);
    const page = await context.newPage();
    await page.goto(host.invite);
    await scenario(page, 'docs/notas.md', async () => { await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Notas' }).click(); });
    expect(await readFile(join(host.root, '.arch/docs/notas.md'), 'utf8')).not.toContain('\r');
    await context.close();
  } finally { await host.dispose(); }
});

test('a \\r\\n document in the Cloud', async ({ browser }) => {
  const root = await mkdtemp(join(tmpdir(), 'joinlet-cloud-crlf-'));
  const port = await new Promise<number>((done) => { const s = createServer().listen(Number(process.env.JOINLET_CLOUD_PORT ?? 0), '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
  const origin = `http://127.0.0.1:${port}`;
  const backend = spawn('bun', ['apps/web/e2e/fixtures/cloudAgentBackend.ts'], { cwd: new URL('../../..', import.meta.url).pathname, env: { ...process.env, TEST_ORIGIN: origin, TEST_DATABASE: join(root, 'remote.sqlite') }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const seeded = await new Promise<{ tokenA: string }>((done) => backend.stdout!.once('data', (chunk) => done(JSON.parse(String(chunk).split('\n')[0]!))));
    const context = await portugueseContext(browser);
    await context.addCookies([{ name: 'joinlet_session', value: seeded.tokenA, url: origin }]);
    const page = await context.newPage();
    await page.goto(`${origin}/app/?lang=pt-BR`);
    const nav = page.getByRole('navigation', { name: 'Workspace' });
    await expect(nav).toBeVisible({ timeout: 20_000 });
    const manifest = JSON.parse(await stored(page, 'strukt.json'));
    manifest.docs = [...manifest.docs ?? [], { slug: 'notas', title: 'Notas' }];
    await write(page, 'docs/notas.md', crlf('Título', 'fim'));
    await write(page, 'strukt.json', JSON.stringify(manifest));
    await page.reload();
    await scenario(page, 'docs/notas.md', async () => { await nav.getByRole('button', { name: 'Notas', exact: true }).click(); });
    await context.close();
  } finally {
    backend.kill('SIGTERM');
    await rm(root, { recursive: true, force: true });
  }
});

test('a \\r\\n document outside a live session opens and keeps its line endings', async ({ page }) => {
  await page.goto('/app/');
  const nav = page.getByRole('navigation', { name: 'Workspace' });
  await nav.getByRole('button', { name: 'Novo documento' }).click();
  await page.getByRole('textbox', { name: 'Nome do documento' }).fill('Notas');
  await page.keyboard.press('Enter');
  await expect.poll(() => readStored(page, 'docs/notas.md')).toContain('Notas');
  // The same text a folder or a ZIP made on Windows would hold.
  await page.evaluate((text) => new Promise<void>((done, reject) => {
    const open = indexedDB.open('strukt');
    open.onsuccess = () => {
      const tx = open.result.transaction(['files', 'meta'], 'readwrite');
      const catalog = tx.objectStore('meta').get('catalog');
      catalog.onsuccess = () => {
        const entry = catalog.result.entries.find((item: { id: string }) => item.id === catalog.result.activeId);
        tx.objectStore('files').put(text, entry.location.namespace ? [entry.location.namespace, 'docs/notas.md'] : 'docs/notas.md');
      };
      tx.oncomplete = () => { open.result.close(); done(); };
      tx.onerror = () => reject(tx.error);
    };
  }), crlf('Título', 'fim'));
  await page.reload();
  const editor = page.getByLabel('Editor do documento').locator('.cm-content');
  await nav.getByRole('button', { name: 'Notas', exact: true }).click();
  await expect(editor.locator('.cm-line')).toHaveCount(10);
  await editor.locator('.cm-line', { hasText: 'meio do texto' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' digitado');
  await expect.poll(() => readStored(page, 'docs/notas.md')).toBe(crlf('Título', 'fim').replace('meio do texto', 'meio do texto digitado'));
  await expect(editor.locator('.cm-line')).toHaveCount(10);
});
