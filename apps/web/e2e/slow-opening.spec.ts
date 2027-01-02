import { expect, test, type Page, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';

// The built app, as people get it: what the opening waits for are files with names of their own.
let server: ChildProcess, origin: string;
test.beforeAll(async () => {
  server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], {
    env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1', JOINLET_BROWSER_OPTIONAL_LOGIN: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  origin = await new Promise<string>((done, reject) => {
    const late = setTimeout(() => reject(Error('The server did not start')), 15_000);
    server.stdout!.once('data', (line) => { clearTimeout(late); done(String(line).trim().split('\n')[0]!); });
    server.once('exit', () => reject(Error('The server stopped')));
  });
});
test.afterAll(async () => { server?.kill('SIGTERM'); if (server?.exitCode === null) await new Promise((done) => server.once('exit', done)); });

const opening = (page: Page) => page.getByText('Abrindo workspace…');
const slow = (page: Page) => page.getByText(/^Está demorando mais que o normal\./);
const reload = (page: Page) => page.getByRole('button', { name: 'Recarregar', exact: true });
const editor = (page: Page) => page.locator('#canvas .react-flow__node').first();

/** What is asked for under this address gets no answer until the returned function is called. */
async function holds(page: Page, address: string): Promise<() => Promise<void>> {
  const waiting: Route[] = [];
  let open = false;
  await page.route(address, (route) => { if (open) return route.continue(); waiting.push(route); });
  return async () => { open = true; await Promise.all(waiting.splice(0).map((route) => route.continue())); };
}

/** The browser's storage opens, and its answer only reaches the app when the returned function is called. */
async function holdsStorage(page: Page): Promise<() => Promise<void>> {
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open, waiting: (() => void)[] = [];
    let answering = false;
    IDBFactory.prototype.open = function (...asked) {
      const request = open.apply(this, asked);
      request.addEventListener('success', (event) => {
        if (answering) return;
        event.stopImmediatePropagation();
        waiting.push(() => request.dispatchEvent(new Event('success')));
      });
      return request;
    };
    Object.assign(window, { answers: () => { answering = true; for (const answer of waiting) answer(); } });
  });
  return () => page.evaluate(() => (window as unknown as { answers: () => void }).answers());
}

const PARTS: [string, (page: Page) => Promise<() => Promise<void>>][] = [
  ['the app itself', (page) => holds(page, '**/assets/app-*.js')],
  ['its styles', (page) => holds(page, '**/assets/app-*.css')],
  ['who is signed in', (page) => holds(page, '**/api/remote/session*')],
  ['the code of the list of projects', (page) => holds(page, '**/assets/catalogStorage-*.js')],
  ['the code that opens a project', (page) => holds(page, '**/assets/projects-*.js')],
  ['the code of connected repositories', (page) => holds(page, '**/assets/repositoryEvents-*.js')],
  ["the browser's storage", holdsStorage],
];
for (const [part, hold] of PARTS) test(`an opening still waiting for ${part} after 10 seconds says so, and ends when it arrives`, async ({ page }) => {
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await expect(editor(page)).toBeVisible(); // Someone with a project here.
  const arrives = await hold(page);
  await page.clock.install();
  await page.reload({ waitUntil: 'commit' });
  await expect(opening(page)).toBeVisible();
  await page.clock.fastForward(3000);
  await page.waitForTimeout(300);
  await expect(slow(page)).toBeHidden({ timeout: 1 });
  await page.clock.fastForward(7000);
  await expect(slow(page)).toBeVisible();
  await expect(reload(page)).toBeVisible();
  await arrives();
  await expect(editor(page)).toBeVisible();
  await expect(slow(page)).toHaveCount(0);
});

test('the 10 seconds are of the whole opening, whatever it waits for on the way', async ({ page }) => {
  const app = await holds(page, '**/assets/app-*.js');
  const project = await holds(page, '**/assets/catalogStorage-*.js');
  await page.clock.install();
  await page.goto(`${origin}/app/?lang=pt-BR`, { waitUntil: 'commit' });
  await expect(opening(page)).toBeVisible();
  await page.clock.fastForward(4000);
  await app();
  await expect(page.locator('#boot')).toHaveCount(0); // From here on it is the app that counts.
  await expect(slow(page)).toBeHidden({ timeout: 1 });
  await page.clock.fastForward(6000);
  await expect(slow(page)).toBeVisible({ timeout: 2000 }); // Counted from the app's arrival, it would take longer.
  await project();
  await expect(editor(page)).toBeVisible();
});

test('an app that arrives after the 10 seconds goes on from what the page was saying', async ({ page }) => {
  await page.addInitScript(() => {
    const seen = window as unknown as { silent: number };
    seen.silent = 0;
    new MutationObserver(() => { if (!document.getElementById('boot') && !document.body.textContent!.includes('Está demorando')) seen.silent++; }).observe(document, { childList: true, subtree: true });
  });
  const app = await holds(page, '**/assets/app-*.js');
  await holds(page, '**/assets/catalogStorage-*.js');
  await page.clock.install();
  await page.goto(`${origin}/app/?lang=pt-BR`, { waitUntil: 'commit' });
  await page.clock.fastForward(10_000);
  await expect(reload(page)).toBeVisible();
  const before = await page.evaluate(() => (window as unknown as { silent: number }).silent);
  await app();
  await expect(page.locator('#boot')).toHaveCount(0);
  await expect(reload(page)).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { silent: number }).silent)).toBe(before);
});

test('the sign-in form is part of the opening too', async ({ page }) => {
  const arrives = await holds(page, '**/assets/AuthForm-*.js');
  await page.clock.install();
  await page.goto(`${origin}/app/?lang=pt-BR&account=login`);
  await expect(opening(page)).toBeVisible();
  await page.clock.fastForward(10_000);
  await expect(reload(page)).toBeVisible();
  await arrives();
  await expect(page.getByLabel('Senha', { exact: true })).toBeVisible();
  await expect(slow(page)).toHaveCount(0);
});

test('"Recarregar" opens the app that had got stuck, and it speaks the language of the browser', async ({ browser }) => {
  for (const [locale, words, button] of [['pt-PT', 'Está demorando mais que o normal. ', 'Recarregar'], ['fr', 'This is taking longer than usual. ', 'Reload']] as const) {
    const context = await browser.newContext({ locale }), page = await context.newPage();
    await page.route('**/assets/app-*.js', () => {}, { times: 1 });
    await page.clock.install();
    await page.goto(`${origin}/app/`, { waitUntil: 'commit' });
    await expect(page.locator('#boot')).toBeVisible();
    await page.clock.fastForward(10_000);
    await expect(page.getByText(words)).toBeVisible();
    await page.getByRole('button', { name: button, exact: true }).click();
    await expect(editor(page)).toBeVisible();
    await context.close();
  }
});

test('"Tentar de novo" shows that it is trying, and says so when that takes long too', async ({ page }) => {
  await page.route('**/api/remote/session*', (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto(`${origin}/app/?lang=pt-BR`);
  const again = page.getByRole('button', { name: 'Tentar de novo', exact: true });
  await expect(again).toBeVisible();
  const answers = await holds(page, '**/api/remote/session*');
  await page.clock.install();
  await page.clock.fastForward(60_000); // The person took a minute to click: the wait starts with the click.
  await again.click();
  await expect(opening(page)).toBeVisible();
  await expect(again).toHaveCount(0);
  await page.clock.fastForward(3000);
  await page.waitForTimeout(300);
  await expect(slow(page)).toBeHidden({ timeout: 1 });
  await page.clock.fastForward(7000);
  await expect(reload(page)).toBeVisible();
  await answers();
  await expect(editor(page)).toBeVisible();
});

test('a failure is on screen even when the code of the animations never arrives', async ({ page }) => {
  await page.route('**/assets/motionFeatures-*.js', () => {});
  await page.route('**/api/remote/session*', (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto(`${origin}/app/?lang=pt-BR`);
  const card = page.getByRole('alert').filter({ hasText: 'O servidor remoto do Joinlet está indisponível.' });
  await expect(card).toHaveCSS('opacity', '1');
});
