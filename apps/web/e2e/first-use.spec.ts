import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { itemAction } from './sidebarMenu';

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
  // A phone keeps the sidebar closed, so the workspace's own frame is what says the account is in.
  await expect(page.getByRole('button', { name: 'Criar conta', exact: true })).toHaveCount(0);
  await expect(page.locator('#canvas')).toBeVisible();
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

  test('"not now" keeps the draft and can be undone from the menu; an untouched example is never offered', async ({ page }) => {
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
    await expect(offer).toContainText('Depois');
    await expect(offer).toContainText('Mexido pela última vez em');
    await offer.getByRole('button', { name: 'Agora não' }).click();
    await page.reload();
    await expect(nav(page)).toBeVisible();
    await expect(offer).toHaveCount(0);
    await page.getByRole('button', { name: 'Menu do workspace' }).click();
    await page.getByRole('menuitem', { name: 'Trazer o que fiz sem conta' }).click();
    await offer.getByRole('button', { name: 'Trazer para a minha conta' }).click();
    await expect(nav(page).getByRole('button', { name: 'Depois', exact: true })).toBeVisible();
    // Told apart from the account's own workspace of the same name.
    await expect(page.getByRole('button', { name: 'Menu do workspace' })).toContainText('Meu workspace (deste navegador)');
  });

  test('the offer covers nothing: the undo of a deletion stays within reach while it is open', async ({ page }) => {
    await page.setViewportSize({ width: 1512, height: 749 });
    await page.goto(origin + '/app/');
    await newItem(page, 'documento', 'Rascunho');
    await expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
    await page.getByRole('button', { name: 'Entrar na conta' }).click();
    await signUp(page);
    const offer = page.getByRole('complementary', { name: 'Trazer o que você fez sem conta' });
    await expect(offer).toBeVisible();
    await newItem(page, 'documento', 'Apagado');
    await itemAction(page, 'Apagado', 'Excluir');
    // Not even a corner of the notice is under the offer.
    const toast = page.getByRole('alert').filter({ hasText: 'Desfazer' });
    await expect.poll(async () => {
      const a = (await offer.boundingBox())!, b = (await toast.boundingBox())!;
      return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    }).toBe(false);
    await page.getByRole('button', { name: 'Desfazer', exact: true }).click({ timeout: 5000 });
    await expect(nav(page).getByRole('button', { name: 'Apagado', exact: true })).toBeVisible();
    await expect(offer).toBeVisible();
  });

  test('a draft one account copied is not offered to the next, until changed again without an account', async ({ browser }) => {
    const context = await browser.newContext({ locale: 'pt-BR' }), page = await context.newPage();
    const offer = page.getByRole('complementary', { name: 'Trazer o que você fez sem conta' });
    await page.goto(origin + '/app/');
    await newItem(page, 'documento', 'Da primeira pessoa');
    await expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
    await page.getByRole('button', { name: 'Entrar na conta' }).click();
    await signUp(page);
    await offer.getByRole('button', { name: 'Trazer para a minha conta' }).click();
    await expect(nav(page).getByRole('button', { name: 'Da primeira pessoa', exact: true })).toBeVisible();
    // Another person, same browser.
    await context.clearCookies();
    await page.goto(origin + '/app/?account=login');
    await signUp(page);
    await expect(nav(page)).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(offer).toHaveCount(0);
    await context.clearCookies();
    await page.goto(origin + '/app/?account=local');
    await newItem(page, 'documento', 'Mexido de novo');
    await expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
    await page.goto(origin + '/app/?account=login');
    await signUp(page);
    await expect(offer).toContainText('Mexido de novo');
    await context.close();
  });

  test('a file too large stays behind, by name, and the rest is brought', async ({ page }) => {
    await page.goto(origin + '/app/');
    await newItem(page, 'documento', 'Cabe');
    await newItem(page, 'documento', 'Enorme');
    await page.locator('.cm-content:visible').last().click();
    await page.keyboard.insertText('x'.repeat(1_100_000));
    await expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
    await page.getByRole('button', { name: 'Entrar na conta' }).click();
    await signUp(page);
    const offer = page.getByRole('complementary', { name: 'Trazer o que você fez sem conta' });
    await expect(offer).toContainText('por ter mais de 1 MB: Enorme');
    await offer.getByRole('button', { name: 'Trazer para a minha conta' }).click();
    await expect(nav(page).getByRole('button', { name: 'Cabe', exact: true })).toBeVisible();
    await expect(nav(page).getByRole('button', { name: 'Enorme', exact: true })).toHaveCount(0);
  });

  test('with two pieces of work in the browser, both are shown and either can be brought', async ({ page }) => {
    await page.goto(origin + '/app/');
    await newItem(page, 'documento', 'Do primeiro');
    await expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
    await page.waitForTimeout(1000);
    // Today the plan allows one workspace per browser; a second one is what older data can still hold.
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((done) => { const open = indexedDB.open('strukt'); open.onsuccess = () => done(open.result); });
      const tx = db.transaction(['files', 'meta'], 'readwrite'), files = tx.objectStore('files'), meta = tx.objectStore('meta');
      const all = <T,>(request: IDBRequest<T>) => new Promise<T>((done) => { request.onsuccess = () => done(request.result); });
      const keys = await all(files.getAllKeys());
      const texts = await Promise.all(keys.map((key) => all(files.get(key) as IDBRequest<string>)));
      keys.forEach((key, i) => files.put(texts[i]!.replaceAll('Do primeiro', 'Do segundo').replaceAll('Meu workspace', 'Segundo trabalho'), ['segundo', key as string]));
      const catalog = await all(meta.get('catalog'));
      catalog.entries.push({ id: 'segundo', name: 'Segundo trabalho', location: { kind: 'browser', namespace: 'segundo' }, createdAt: 1, lastOpenedAt: 1 });
      meta.put(catalog, 'catalog');
      await new Promise((done) => { tx.oncomplete = done; });
      db.close();
    });
    await page.getByRole('button', { name: 'Entrar na conta' }).click();
    await signUp(page);
    const offer = page.getByRole('complementary', { name: 'Trazer o que você fez sem conta' });
    await expect(offer).toContainText('Há 2 trabalhos neste navegador');
    await offer.getByRole('radio', { name: /Segundo trabalho/ }).check();
    await expect(offer.getByRole('listitem').filter({ hasText: 'Do segundo' })).toBeVisible();
    await offer.getByRole('button', { name: 'Trazer para a minha conta' }).click();
    await expect(nav(page).getByRole('button', { name: 'Do segundo', exact: true })).toBeVisible();
    await expect(nav(page).getByRole('button', { name: 'Do primeiro', exact: true })).toHaveCount(0);
  });

  test('what stays behind is said by name, even if made in another tab after the card opened', async ({ page, context }) => {
    await page.goto(origin + '/app/');
    await newItem(page, 'documento', 'Cabe');
    await expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
    await page.getByRole('button', { name: 'Entrar na conta' }).click();
    await signUp(page);
    const offer = page.getByRole('complementary', { name: 'Trazer o que você fez sem conta' });
    await expect(offer).toContainText('Cabe');
    const other = await context.newPage();
    await other.goto(origin + '/app/?account=local');
    await newItem(other, 'documento', 'Tarde demais');
    // The previous document's editor stays up for a moment: click only once the new one has taken its place.
    await expect(other.getByRole('tab', { selected: true })).toContainText('Tarde demais');
    await expect(other.locator('.cm-content:visible')).toHaveCount(1);
    await other.locator('.cm-content:visible').click();
    await other.keyboard.insertText('x'.repeat(1_100_000));
    await expect(other.getByRole('status', { name: /^Salvo/ })).toBeVisible();
    await other.waitForTimeout(1500);
    await offer.getByRole('button', { name: 'Trazer para a minha conta' }).click();
    await expect(offer).toContainText('por ter mais de 1 MB: Tarde demais');
    await offer.getByRole('button', { name: 'Trazer para a minha conta' }).click();
    await expect(nav(page).getByRole('button', { name: 'Cabe', exact: true })).toBeVisible();
    await expect(nav(page).getByRole('button', { name: 'Tarde demais', exact: true })).toHaveCount(0);
  });

  test('the untouched example of a visit in English is not offered', async ({ page }) => {
    await page.goto(origin + '/app/?lang=en');
    await expect(page.locator('.react-flow__node').first()).toBeVisible();
    await page.waitForTimeout(1500);
    await page.goto(origin + '/app/?account=login');
    await signUp(page);
    await expect(nav(page)).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.getByRole('complementary', { name: 'Trazer o que você fez sem conta' })).toHaveCount(0);
  });

  test('the example of the front page, only opened, is not offered; changed, it is', async ({ page }) => {
    await page.goto(origin + '/app/?example=orders&lang=pt-BR');
    await expect(page.locator('.react-flow__node').first()).toBeVisible();
    await expect(page).not.toHaveURL(/example=/);
    await page.waitForTimeout(1500);
    await page.goto(origin + '/app/?account=login');
    await signUp(page);
    await expect(nav(page)).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.getByRole('complementary', { name: 'Trazer o que você fez sem conta' })).toHaveCount(0);
  });

  test('a link sets the language for the visit; the chosen one is kept', async ({ page }) => {
    await page.goto(origin + '/app/?lang=en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.goto(origin + '/app/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
    await page.getByRole('combobox', { name: /Idioma|Language/ }).selectOption('en');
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

  test.beforeEach(({ page }) => page.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR')));

  /** Its buttons move while the drawer slides in: pressed on one and let go on the next, a click is lost. */
  const openDrawer = async (page: Page) => {
    await page.getByRole('button', { name: /barra lateral/ }).first().tap();
    await expect(nav(page)).toHaveCSS('width', '260px');
  };

  // 420 px of height is a phone with the keyboard or the browser bars up.
  for (const height of [780, 420]) test(`the first-visit note covers no button, ${height}px tall`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(origin + '/app/');
    await expect(page.getByRole('status', { name: 'Primeiro acesso' })).toBeVisible();
    const tools = page.getByRole('toolbar', { name: 'Ferramentas do diagrama' }).getByRole('button');
    expect(await tools.count()).toBeGreaterThan(5);
    // All of them before any tap: the first one dismisses the note.
    // The start-up toast sits over it while it is being read (about 5 s).
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('button, a[href], select, input:not([type="file"])')]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        if (r.width <= 1 || getComputedStyle(e).visibility === 'hidden') return false;
        // Centre and corners, inset past rounded borders: a note over an edge of a button counts too.
        return [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]].some(([x, y]) => !e.contains(document.elementFromPoint(r.x + r.width * x!, r.y + r.height * y!)));
      })
      .map((e) => e.getAttribute('aria-label') || e.textContent?.trim())), { timeout: 10_000 }).toEqual([]);
  });

  test('in the account, the sidebar button covers no tab and the offer covers no control', async ({ page }) => {
    await page.goto(origin + '/app/');
    await openDrawer(page);
    await newItem(page, 'documento', 'Um documento com nome bem comprido');
    await page.waitForTimeout(1000);
    await openDrawer(page);
    await nav(page).getByRole('button', { name: /Entrar/ }).first().tap();
    await signUp(page);
    const offer = page.getByRole('complementary', { name: 'Trazer o que você fez sem conta' });
    await expect(offer).toBeVisible();
    const covered = (selector: string) => page.locator(selector).evaluateAll((list) => list.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && !e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }).map((e) => e.getAttribute('aria-label') ?? e.textContent));
    expect(await covered('.react-flow__controls button, .sk-overview-tools button:enabled')).toEqual([]);
    await offer.getByRole('button', { name: 'Agora não' }).tap();
    await expect(offer).toHaveCount(0);
  });

  // No account needed: the button and the tabs are the same with or without one.
  test('on the Overview, the button that reopens the sidebar covers no tab', async ({ page }) => {
    await page.goto(origin + '/app/');
    await openDrawer(page);
    await nav(page).getByRole('button', { name: 'Overview', exact: true }).tap();
    const reopen = page.locator('.sk-sidebar-reopen button'), tab = page.getByRole('tab').first();
    await expect(reopen).toBeVisible();
    await expect(tab).toBeVisible();
    await expect.poll(async () => {
      const button = (await reopen.boundingBox())!, box = (await tab.boundingBox())!;
      return button.x + button.width <= box.x || button.y + button.height <= box.y;
    }).toBe(true);
  });

  test('shows the diagram after a reload, with every button on screen', async ({ page }) => {
    await page.goto(origin + '/app/');
    await openDrawer(page);
    await newItem(page, 'diagrama', 'Toque');
    const scrim = page.getByRole('button', { name: 'Fechar barra lateral' });
    await expect(scrim).toHaveCount(0);
    await page.getByRole('button', { name: 'Adicionar nó (N)' }).tap();
    await expect(page.locator('.strukt-label-input')).toBeFocused(); // the field mounts a moment after the click
    await page.keyboard.type('Dedo');
    await page.keyboard.press('Enter');
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Dedo' })).toBeVisible();
    expect(await offScreen(page)).toEqual([]);
    // Open the drawer and leave it open: a reload must still show the diagram.
    await openDrawer(page);
    await expect(scrim).toBeVisible();
    await expect(page.getByRole('status', { name: /^Salvo/ }).first()).toBeAttached();
    await page.waitForTimeout(1500);
    await page.reload();
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Dedo' })).toBeVisible();
    await expect(scrim).toHaveCount(0);
    expect(await offScreen(page)).toEqual([]);
  });
});

test('a ZIP exported without an account is imported in the Cloud, whole or not at all', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto(origin + '/app/?lang=pt-BR');
  await newItem(page, 'documento', 'Levado no zip');
  await page.locator('.cm-content:visible').click();
  await page.keyboard.type('texto do zip');
  await expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
  await page.getByRole('button', { name: 'Menu do workspace' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Exportar .zip' }).click();
  const zip = await (await download).path();
  await page.getByRole('button', { name: 'Entrar na conta' }).click();
  await signUp(page);
  await page.getByRole('button', { name: 'Agora não' }).click();
  // What the account already has: a document and a diagram this tab never read, so the import must cope with both.
  const files = async () => {
    const session = await (await page.request.get(origin + '/api/remote/session')).json() as { repo: string };
    return (await (await page.request.get(`${origin}/api/remote/workspace?repo=${encodeURIComponent(session.repo)}&all=1`)).json()) as { files: string[]; contents: Record<string, string> };
  };
  await newItem(page, 'documento', 'Da conta');
  await expect.poll(async () => (await files()).contents['strukt.json']).toContain('Da conta');
  // Same file name as one in the ZIP, open while the ZIP comes in: its live room must not write it back.
  await newItem(page, 'documento', 'Levado no zip');
  await expect(page.getByRole('tab', { selected: true })).toContainText('Levado no zip');
  await expect(page.locator('.cm-content:visible')).toHaveCount(1);
  await page.locator('.cm-content:visible').click();
  await page.keyboard.type('texto da conta');
  await expect.poll(async () => (await files()).contents['docs/levado-no-zip.md']).toContain('texto da conta');
  await page.reload();
  await nav(page).getByRole('button', { name: 'Levado no zip', exact: true }).click();
  await expect(page.locator('.cm-content:visible')).toContainText('texto da conta');
  // Something from outside writes the open document before the import: the ZIP's text must still come in only once.
  const session = await (await page.request.get(origin + '/api/remote/session')).json() as { repo: string; csrf: string };
  const written = await page.request.post(origin + '/api/remote/workspace', { headers: { 'x-strukt-csrf': session.csrf }, data: { repo: session.repo, path: 'docs/levado-no-zip.md', text: 'mexido por fora', expected: (await files()).contents['docs/levado-no-zip.md'] } });
  expect(written.ok()).toBe(true);
  await expect(page.locator('.cm-content:visible')).toContainText('mexido por fora');
  const before = await files();
  page.on('dialog', (dialog) => void dialog.accept());
  // The connection fails on the write: the open workspace stays as it was.
  await page.route('**/api/remote/workspace', (route) => (route.request().method() === 'POST' && route.request().postData()?.includes('"changes"') ? route.abort() : route.continue()));
  await page.locator('input[type="file"][accept*="zip"]').setInputFiles(zip);
  await expect(page.getByText(/Sem conexão com o servidor/).first()).toBeVisible();
  expect((await files()).files).toEqual(before.files);
  await expect(nav(page).getByRole('button', { name: 'Da conta', exact: true })).toBeVisible();
  await page.unroute('**/api/remote/workspace');
  await page.locator('input[type="file"][accept*="zip"]').setInputFiles(zip);
  await expect(nav(page).getByRole('button', { name: 'Levado no zip', exact: true })).toBeVisible();
  await expect(nav(page).getByRole('button', { name: 'Da conta', exact: true })).toHaveCount(0);
  await page.reload();
  await nav(page).getByRole('button', { name: 'Levado no zip', exact: true }).click();
  await expect(page.locator('.cm-content:visible')).toContainText('texto do zip');
  await page.waitForTimeout(2000);
  const after = (await files()).contents['docs/levado-no-zip.md'];
  expect(after!.trim()).toBe('# Levado no zip\n\ntexto do zip');
  // Someone else has the document open and goes on typing: the next import still brings the text once.
  await page.reload();
  await nav(page).getByRole('button', { name: 'Levado no zip', exact: true }).click();
  const other = await page.context().newPage();
  await other.goto(origin + '/app/?lang=pt-BR');
  await nav(other).getByRole('button', { name: 'Levado no zip', exact: true }).click();
  await other.locator('.cm-content:visible').click();
  await other.keyboard.press('ControlOrMeta+End');
  await other.keyboard.type(' de outra pessoa');
  await expect.poll(async () => (await files()).contents['docs/levado-no-zip.md']).toContain('de outra pessoa');
  await expect(page.locator('.cm-content:visible')).toContainText('de outra pessoa');
  await page.locator('input[type="file"][accept*="zip"]').setInputFiles(zip);
  await expect(page.locator('.cm-content:visible')).not.toContainText('de outra pessoa');
  await other.keyboard.type(' e mais');
  await expect.poll(async () => (await files()).contents['docs/levado-no-zip.md']).toContain('e mais');
  await page.waitForTimeout(2000);
  expect((await files()).contents['docs/levado-no-zip.md']!.split('texto do zip')).toHaveLength(2);
  await expect(page.locator('.cm-content:visible')).toContainText('e mais');
  await other.close();
});
