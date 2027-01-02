// A new item takes the keys at once: nothing typed between asking for it and seeing it is lost or lands elsewhere.
import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { axeFindings } from './support/axe';

const side = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
const editor = (page: Page, title: string) => page.getByRole('region', { name: `Documento: ${title}`, exact: true }).locator('.cm-content');
const lines = async (page: Page, title: string) => (await editor(page, title).locator('.cm-line').allInnerTexts()).map((line) => line.trim());
const focused = (page: Page) => page.evaluate(() => `${document.activeElement?.className} ${document.activeElement?.getAttribute('aria-label') ?? ''}`);
const nodes = (page: Page) => page.locator('.react-flow__node');

async function name(page: Page, kind: 'documento' | 'diagrama' | 'sketch', title: string) {
  await side(page).getByRole('button', { name: `Novo ${kind}`, exact: true }).click();
  await page.getByRole('textbox', { name: `Nome do ${kind}`, exact: true }).fill(title);
  await page.keyboard.press('Enter');
}
/** The editor's code arrives late: that long, the new document is not on screen yet. */
const slowEditor = (page: Page, ms: number) => page.route(/DocumentEditor|DocView/, async (route) => { await new Promise((done) => setTimeout(done, ms)); await route.continue(); });

test.beforeEach(async ({ page }, info) => {
  if (info.titlePath.includes('in the cloud')) return;
  await page.goto('/app/');
  await expect(nodes(page).first()).toBeVisible();
});

for (const ms of [0, 400, 3000]) test(`typing right after Enter goes into the new document, editor ${ms} ms late`, async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText(' colado'));
  if (ms) await slowEditor(page, ms);
  const before = await nodes(page).count();
  await name(page, 'documento', 'Notas');
  await page.keyboard.type('Ação não é pão. n i p');
  await page.keyboard.press('Enter');
  const ime = await context.newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
  await ime.send('Input.insertText', { text: 'é' });
  await page.keyboard.press('ControlOrMeta+v');
  await expect(editor(page, 'Notas')).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type(' e depois');
  await expect.poll(() => lines(page, 'Notas')).toEqual(['Notas', '', 'Ação não é pão. n i p', 'é colado e depois']);
  await page.getByRole('tab', { name: /Exemplo/ }).click();
  await expect(nodes(page)).toHaveCount(before);
});

test('what was typed never lands in the document that was open', async ({ page }) => {
  await name(page, 'documento', 'Primeiro');
  await page.keyboard.type('um');
  await expect.poll(() => lines(page, 'Primeiro')).toEqual(['Primeiro', '', 'um']);
  await name(page, 'documento', 'Segundo');
  await page.keyboard.type('dois');
  await expect.poll(() => lines(page, 'Segundo')).toEqual(['Segundo', '', 'dois']);
  await side(page).getByRole('button', { name: 'Primeiro', exact: true }).click();
  await expect.poll(() => lines(page, 'Primeiro')).toEqual(['Primeiro', '', 'um']);
});

test('a document created beside another, from a menu, takes the cursor', async ({ page }) => {
  await name(page, 'documento', 'Primeiro');
  await expect(editor(page, 'Primeiro')).toBeFocused();
  await page.getByRole('button', { name: 'Dividir documentos', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Criar documento ao lado' }).press('Enter');
  // The closing menu holds the keys for a few milliseconds: faster than a person, not than the test.
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.keyboard.type('ao lado');
  await expect(editor(page, 'Sem título')).toBeFocused();
  await expect.poll(() => lines(page, 'Sem título')).toContain('ao lado');
  expect((await lines(page, 'Primeiro')).join()).not.toContain('ao lado');
});

test('a name being typed elsewhere keeps the focus when the new document opens', async ({ page }) => {
  await slowEditor(page, 1500);
  await name(page, 'documento', 'Aaa');
  await side(page).getByRole('button', { name: 'Nova pasta de documentos' }).click();
  const folder = page.getByRole('textbox', { name: 'Nome da pasta' });
  await folder.pressSequentially('Pasta de reunioes', { delay: 250 });
  await expect(editor(page, 'Aaa')).toBeVisible();
  await expect(folder).toBeFocused();
  await expect(folder).toHaveValue('Pasta de reunioes');
  expect((await lines(page, 'Aaa')).join()).not.toContain('es');
});

test('the search opened before the new document keeps what is typed', async ({ page }) => {
  await slowEditor(page, 1500);
  await name(page, 'documento', 'Aaa');
  await page.keyboard.type('antes');
  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('combobox', { name: 'Buscar comandos' });
  await expect(search).toBeFocused();
  // The palette hides the page from roles, so the editor behind it is found by its class.
  await expect(page.locator('.cm-content')).toContainText('antes', { timeout: 15_000 });
  await page.keyboard.type('exemplo');
  await expect(search).toHaveValue('exemplo');
  await expect(page.locator('.cm-content')).not.toContainText('exemplo');
});

test('a new diagram takes the focus and its shortcuts work', async ({ page }) => {
  await nodes(page).first().click();
  await name(page, 'diagrama', 'Novo quadro');
  await expect(page.locator('.react-flow').first()).toBeFocused();
  expect(await axeFindings(page)).toEqual([]);
  await page.keyboard.press('n');
  await page.keyboard.type('Só este');
  await page.keyboard.press('Enter');
  await expect(nodes(page)).toHaveCount(1);
});

test('a new sketch takes the focus', async ({ page }) => {
  await name(page, 'sketch', 'Rascunho');
  await expect(page.locator('.excalidraw').first()).toBeFocused({ timeout: 20_000 });
});

test('a diagram from a template takes the focus', async ({ page }) => {
  await page.getByRole('button', { name: 'Modelos de diagramas', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Explorar modelos', exact: true }).click();
  const gallery = page.getByRole('dialog', { name: 'Modelos de diagramas' });
  await gallery.getByRole('button', { name: 'AWS', exact: true }).click();
  await gallery.getByRole('button', { name: 'Ver modelo Aplicação serverless na AWS', exact: true }).click();
  await gallery.getByRole('button', { name: 'Usar modelo', exact: true }).click();
  await expect(gallery).toHaveCount(0);
  // The dialog hands the focus back as it closes; the board has to win that.
  await page.waitForTimeout(500);
  await expect(page.locator('.react-flow').first()).toBeFocused();
});

test('slow typing across the whole wait keeps its order', async ({ page }) => {
  await slowEditor(page, 1500);
  await name(page, 'documento', 'Devagar');
  const text = 'uma frase inteira digitada enquanto o editor chega, sem pausa';
  await page.keyboard.type(text, { delay: 50 });
  await expect.poll(() => lines(page, 'Devagar'), { timeout: 15_000 }).toEqual(['Devagar', '', text]);
});

test('a document that does not open hands back what was typed', async ({ page }) => {
  test.setTimeout(60_000);
  await page.route(/DocumentEditor|DocView/, (route) => route.abort());
  await name(page, 'documento', 'Sem editor');
  await page.keyboard.type('não posso perder isto');
  const card = page.getByRole('alertdialog', { name: 'Texto digitado' });
  await expect(card.getByRole('textbox', { name: 'Texto digitado' })).toHaveValue('não posso perder isto', { timeout: 30_000 });
  expect(await axeFindings(page)).toEqual([]);
  await card.getByRole('button', { name: 'Fechar' }).click();
  await expect(card).toHaveCount(0);
});

test.describe('in the cloud', () => {
  // The real hosted server: creating waits for the host there, with the previous item still on screen.
  let server: ChildProcess;
  let origin: string;
  test.beforeAll(async () => {
    server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], {
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1' },
    });
    let errors = '';
    server.stderr!.on('data', (chunk) => { errors += chunk; });
    origin = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(errors || 'Hosted fixture did not start.')), 15_000);
      server.stdout!.once('data', (chunk) => { clearTimeout(timer); resolve(String(chunk).trim()); });
      server.once('exit', (code) => { clearTimeout(timer); reject(Error(`Fixture exited ${code}: ${errors}`)); });
    });
  });
  test.afterAll(async () => {
    if (server && server.exitCode === null && !server.killed) { server.kill('SIGTERM'); await new Promise((done) => server.once('exit', done)); }
  });

  async function signUp(page: Page, address: string) {
    const password = randomUUID();
    await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': address });
    await page.goto(`${origin}/app/?lang=pt-BR`);
    await page.getByRole('button', { name: 'Criar uma conta' }).click();
    await page.getByLabel('E-mail', { exact: true }).fill(`${randomUUID()}@example.test`);
    await page.getByLabel('Senha', { exact: true }).fill(password);
    await page.getByLabel('Confirmar senha', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Criar conta', exact: true }).click();
  }
  const slowHost = (page: Page) => page.route('**/api/remote/**', async (route) => { await new Promise((done) => setTimeout(done, 3000)); await route.continue(); });

  test('a host 3 seconds away loses nothing and writes nothing into the previous document', async ({ page }) => {
    test.setTimeout(120_000);
    await signUp(page, '10.9.9.9');
    await name(page, 'documento', 'Antigo');
    await page.keyboard.type('fica aqui');
    await expect.poll(() => lines(page, 'Antigo'), { timeout: 20_000 }).toEqual(['Antigo', '', 'fica aqui']);
    await slowHost(page);
    await name(page, 'documento', 'Novo');
    await page.keyboard.type('primeira linha');
    await page.keyboard.press('Enter');
    await page.keyboard.type('segunda ação');
    await expect.poll(() => lines(page, 'Novo'), { timeout: 60_000 }).toEqual(['Novo', '', 'primeira linha', 'segunda ação']);
    await expect(editor(page, 'Novo')).toBeFocused();
    await side(page).getByRole('button', { name: 'Antigo', exact: true }).click();
    await expect.poll(() => lines(page, 'Antigo'), { timeout: 20_000 }).toEqual(['Antigo', '', 'fica aqui']);
  });

  test('a new diagram ignores what was typed while the host was creating it', async ({ page }) => {
    test.setTimeout(120_000);
    await signUp(page, '10.9.9.8');
    await name(page, 'diagrama', 'Antes');
    await expect(page.locator('.react-flow').first()).toBeFocused({ timeout: 20_000 });
    // The shared room of a just-created diagram takes a moment to accept edits.
    await page.waitForTimeout(3000);
    await page.keyboard.press('n');
    await page.keyboard.press('Enter');
    await expect(nodes(page)).toHaveCount(1);
    await nodes(page).first().click();
    await slowHost(page);
    await name(page, 'diagrama', 'Vazio');
    await page.keyboard.type('nip');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await expect(page.getByRole('tab', { name: /Vazio/ })).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.react-flow').first()).toBeFocused();
    await expect(nodes(page)).toHaveCount(0);
    await side(page).getByRole('button', { name: 'Antes', exact: true }).click();
    await expect(nodes(page)).toHaveCount(1, { timeout: 20_000 });
  });
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  test('the keyboard does not open by itself', async ({ page }) => {
    await page.getByRole('button', { name: /barra lateral|menu/i }).first().click();
    await expect(side(page)).toHaveCSS('width', '260px'); // a button pressed while the drawer slides in moves from under the click
    await name(page, 'documento', 'No celular');
    await expect(editor(page, 'No celular')).toBeVisible();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
  });
});
