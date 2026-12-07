import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string, origin: string, seeded: { tokenA: string }, backend: ReturnType<typeof spawn>;
const checkout = new URL('../../..', import.meta.url).pathname;

test.beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'joinlet-cloud-invite-'));
  const port = await new Promise<number>(done => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
  origin = `http://127.0.0.1:${port}`;
  backend = spawn('bun', ['apps/web/e2e/fixtures/cloudAgentBackend.ts'], { cwd: checkout, env: { ...process.env, TEST_ORIGIN: origin, TEST_DATABASE: join(root, 'remote.sqlite') }, stdio: ['ignore', 'pipe', 'pipe'] });
  backend.stderr!.on('data', chunk => process.stderr.write(chunk));
  seeded = await new Promise((done, reject) => {
    let text = ''; const timer = setTimeout(() => reject(Error('Cloud backend did not start')), 20_000);
    backend.stdout!.on('data', chunk => { text += String(chunk); if (text.includes('\n')) { clearTimeout(timer); done(JSON.parse(text.trim().split('\n')[0]!)); } });
    backend.once('exit', () => reject(Error('Cloud backend exited')));
  });
});
test.afterAll(async () => {
  if (backend.exitCode === null) { backend.kill('SIGTERM'); await new Promise(done => backend.once('exit', done)); }
  await rm(root, { recursive: true, force: true });
});

test('an invite copied on a diagram lands the guest there, both see each other’s pointer, and presence shows once', async ({ browser }) => {
  test.setTimeout(90_000);
  const ownerContext = await browser.newContext();
  await ownerContext.addCookies([{ name: 'joinlet_session', value: seeded.tokenA, url: origin }]);
  const owner = await ownerContext.newPage();
  await owner.goto(origin + '/app/?lang=pt-BR');
  await owner.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: /^Arquitetura/ }).first().click();
  await expect(owner.locator('.react-flow__node[data-id="API"]')).toBeVisible({ timeout: 20_000 });

  await owner.getByRole('button', { name: 'Compartilhar workspace' }).click();
  const link = await owner.getByRole('textbox', { name: 'Link para participar' }).inputValue();
  expect(link).toMatch(/\/join\/[\w-]{43}#open=diagram\/arquitetura$/);
  await owner.keyboard.press('Escape');

  // A private window: no account, only the link.
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(link);
  await expect(guest.locator('.react-flow__node[data-id="API"]')).toBeVisible({ timeout: 20_000 });
  await expect(guest.getByRole('navigation', { name: 'Workspace' })).toContainText('loja');
  expect(new URL(guest.url()).hash).toBe('');

  const box = (await owner.locator('.react-flow__pane').boundingBox())!;
  for (let i = 0; i < 4; i++) await owner.mouse.move(box.x + 500 + i * 25, box.y + 400 + i * 10);
  await expect(guest.locator('[data-remote-pointer]')).toBeVisible();
  const guestBox = (await guest.locator('.react-flow__pane').boundingBox())!;
  for (let i = 0; i < 4; i++) await guest.mouse.move(guestBox.x + 450 + i * 25, guestBox.y + 350 + i * 10);
  await expect(owner.locator('[data-remote-pointer]')).toBeVisible();

  // One presence indicator in the owner's top bar: the live room's, not also the share button's.
  await expect(owner.getByRole('status').filter({ hasText: /2 pessoas/ })).toHaveCount(1);
  await expect(owner.getByRole('status', { name: /pessoas online/ })).toHaveCount(0);
});
