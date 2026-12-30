import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// A visitor's first use on the hosted app: no saved preference, work before the account, a phone.
let server: ChildProcess, origin: string;
test.beforeAll(async () => {
  server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], { env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1', JOINLET_BROWSER_OPTIONAL_LOGIN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  origin = await new Promise<string>((done, reject) => {
    const timer = setTimeout(() => reject(Error('Hosted backend did not start')), 15000);
    server.stdout!.once('data', (chunk) => { clearTimeout(timer); done(String(chunk).trim()); });
    server.once('exit', () => reject(Error('Backend exited')));
  });
});
test.afterAll(async () => { server?.kill('SIGTERM'); if (server?.exitCode === null) await new Promise((done) => server.once('exit', done)); });

test.use({ storageState: { cookies: [], origins: [] } });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Workspace', exact: true });
const newItem = async (page: Page, kind: 'documento' | 'diagrama', name: string) => {
  await nav(page).getByRole('button', { name: `Novo ${kind}`, exact: true }).click();
  const box = page.getByRole('textbox', { name: `Nome do ${kind}` });
  await box.fill(name);
  await box.press('Enter');
};
const signUp = async (page: Page) => {
  await page.getByRole('button', { name: 'Criar uma conta' }).click();
  const email = randomUUID() + '@example.test', password = 'fixture-' + randomUUID();
  await page.getByLabel('E-mail', { exact: true }).fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByLabel('Confirmar senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Criar conta', exact: true }).click();
  await expect(page.getByText('Joinlet Cloud', { exact: true }).first()).toBeVisible();
};

test.describe('a browser in Portuguese', () => {
  test.use({ locale: 'pt-BR' });

  test('opens in Portuguese, and the work made without an account is brought to the new one once', async ({ page }) => {
    await page.goto(origin + '/app/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
    await newItem(page, 'documento', 'Rascunho anonimo');
    await page.locator('.cm-content').click();
    await page.keyboard.type('feito sem conta');
    await expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
    await page.getByRole('button', { name: 'Entrar na conta' }).click();
    await signUp(page);
    await expect(page.getByRole('button', { name: 'Menu do workspace' })).toContainText('Meu workspace');
    const offer = page.getByRole('complementary', { name: 'Trazer o que você fez sem conta' });
    const list = async () => (await (await page.request.get(origin + '/api/remote/workspaces')).json()).workspaces as { id: string }[];
    expect(await list()).toHaveLength(1);
    await offer.getByRole('button', { name: 'Trazer para a minha conta' }).click();
    await expect(nav(page).getByRole('button', { name: 'Rascunho anonimo', exact: true })).toBeVisible();
    expect(await list()).toHaveLength(2);
    await page.reload();
    await expect(nav(page)).toBeVisible();
    await expect(offer).toHaveCount(0);
    // The draft is still in this browser.
    await page.goto(origin + '/app/?account=local');
    await expect(nav(page).getByRole('button', { name: 'Rascunho anonimo', exact: true })).toBeVisible();
  });

  test('declining keeps the draft, and an untouched example is never offered', async ({ page }) => {
    await page.goto(origin + '/app/');
    await expect(nav(page)).toBeVisible();
    await page.getByRole('button', { name: 'Entrar na conta' }).click();
    await signUp(page);
    const offer = page.getByRole('complementary', { name: 'Trazer o que você fez sem conta' });
    await expect(offer).toHaveCount(0);
    await page.goto(origin + '/app/?account=local');
    await newItem(page, 'documento', 'Depois');
    await expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
    await page.goto(origin + '/app/?account=login');
    await expect(nav(page).getByRole('button', { name: 'Depois', exact: true })).toHaveCount(0);
    await offer.getByRole('button', { name: 'Agora não' }).click();
    await page.reload();
    await expect(nav(page)).toBeVisible();
    await expect(offer).toHaveCount(0);
    await page.goto(origin + '/app/?account=local');
    await expect(nav(page).getByRole('button', { name: 'Depois', exact: true })).toBeVisible();
  });

  test('the chosen language wins over the browser and is kept', async ({ page }) => {
    await page.goto(origin + '/app/?lang=en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.goto(origin + '/app/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });
});

test.describe('a browser in another language', () => {
  test.use({ locale: 'fr-FR' });
  test('opens in English', async ({ page }) => {
    await page.goto(origin + '/app/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });
});

for (const width of [360, 390]) test.describe(`a ${width}px phone`, () => {
  test.use({ locale: 'pt-BR', viewport: { width, height: 780 }, hasTouch: true, isMobile: true });

  const offScreen = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('button, a[href], input, select')]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && getComputedStyle(e).visibility !== 'hidden' && ((r.right > innerWidth + 1 && r.left < innerWidth + 400) || (r.left < -1 && r.right > -400)); })
    .map((e) => e.getAttribute('aria-label') || e.textContent?.trim() || e.tagName));

  test('shows the diagram after a reload, with every button on screen', async ({ page }) => {
    await page.goto(origin + '/app/');
    const toggle = page.getByRole('button', { name: /barra lateral/ }).first();
    await toggle.tap();
    await newItem(page, 'diagrama', 'Toque');
    const scrim = page.getByRole('button', { name: 'Fechar barra lateral' });
    await expect(scrim).toHaveCount(0);
    await page.getByRole('button', { name: 'Adicionar nó (N)' }).tap();
    await page.keyboard.type('Dedo');
    await page.keyboard.press('Enter');
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Dedo' })).toBeVisible();
    expect(await offScreen(page)).toEqual([]);
    // Open the drawer and leave it open: a reload must still show the diagram.
    await toggle.tap();
    await expect(scrim).toBeVisible();
    await expect(page.getByRole('status', { name: /^Salvo/ }).first()).toBeAttached();
    await page.waitForTimeout(1500);
    await page.reload();
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Dedo' })).toBeVisible();
    await expect(scrim).toHaveCount(0);
    expect(await offScreen(page)).toEqual([]);
  });
});
