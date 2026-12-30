import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from './storage';

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
const editor = (page: Page) => page.locator('.cm-content:visible').first();
const palette = (page: Page) => page.getByRole('dialog', { name: 'Comandos' });
async function create(page: Page, kind: 'diagrama' | 'documento' | 'sketch', name: string) {
  await sidebar(page).getByRole('button', { name: `Novo ${kind}`, exact: true }).click();
  const box = page.getByRole('textbox', { name: `Nome do ${kind}`, exact: true });
  await box.fill(name); await box.press('Enter');
  await expect(sidebar(page).getByRole('button', { name, exact: true })).toBeVisible();
}
async function doc(page: Page, name: string, text: string) {
  await create(page, 'documento', name);
  await expect(editor(page)).toBeVisible();
  await editor(page).fill(text);
  await expect.poll(() => readFile(page, `docs/${name.toLowerCase()}.md`)).toBe(text);
}
/** Each way of asking for the search opens it; Escape closes it again. */
async function opens(page: Page, where: string) {
  for (const way of ['Meta+k', 'Control+k', 'button'] as const) {
    // On a Mac, Ctrl+K inside a text is the system's own "delete to the end of the line".
    if (way === 'Control+k' && process.platform === 'darwin' && await page.evaluate(() => (document.activeElement as HTMLElement)?.isContentEditable)) continue;
    if (way === 'button') await page.getByRole('button', { name: 'Comandos (⌘K)', exact: true }).first().click();
    else await page.keyboard.press(way);
    await expect(palette(page), `${where}: ${way}`).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(palette(page)).toBeHidden();
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto('/app/');
  await expect(page.getByRole('tablist', { name: 'Abas abertas' })).toBeVisible();
});

test('the search opens over a document being written, the Overview, a sketch and a diagram', async ({ page }) => {
  await doc(page, 'Notas', 'texto');
  await editor(page).click();
  await opens(page, 'document');
  await expect(editor(page)).toHaveText('texto');
  await sidebar(page).getByRole('button', { name: 'Overview', exact: true }).click();
  await opens(page, 'overview');
  await create(page, 'sketch', 'Rascunho');
  await expect(page.locator('.excalidraw')).toBeVisible();
  await page.locator('.excalidraw canvas').last().click({ position: { x: 300, y: 300 } });
  await opens(page, 'sketch');
  // With a shape selected, ⌘K stays Excalidraw's "add link"; the button still opens the search.
  // Focus has to be back inside Excalidraw for its tool keys.
  await page.locator('.excalidraw canvas').last().click({ position: { x: 40, y: 200 } });
  await page.keyboard.press('r');
  const box = (await page.locator('.excalidraw canvas').last().boundingBox())!;
  // To the right of the tool's properties panel, which covers the left of the canvas.
  await page.mouse.move(box.x + 600, box.y + 300); await page.mouse.down(); await page.mouse.move(box.x + 700, box.y + 380, { steps: 5 }); await page.mouse.up();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  await expect(page.locator('.excalidraw-hyperlinkContainer')).toBeVisible();
  await expect(palette(page)).toBeHidden();
  await page.keyboard.press('Escape');
  await create(page, 'diagrama', 'Mapa');
  await expect(page.locator('.react-flow')).toBeVisible();
  await opens(page, 'diagram');
  // Away from a diagram, nothing that would edit the one left behind is offered.
  await sidebar(page).getByRole('button', { name: 'Notas', exact: true }).click();
  await page.keyboard.press('Meta+k');
  await page.getByRole('combobox', { name: 'Buscar comandos' }).fill('adicionar');
  await expect(palette(page).getByRole('option', { name: 'Adicionar nó' })).toHaveCount(0);
});

test('finds words inside a document, without accents, and takes the person to them', async ({ page }) => {
  const filler = Array.from({ length: 120 }, (_, i) => `Linha ${i} sem nada.`).join('\n\n');
  await doc(page, 'Longo', `${filler}\n\nA configuração do cofre é única.\n\n${filler}`);
  await doc(page, 'Outro', 'nada aqui');
  await page.keyboard.press('Meta+k');
  await page.getByRole('combobox', { name: 'Buscar comandos' }).fill('CONFIGURACAO DO COFRE');
  const hit = palette(page).getByRole('option', { name: /Longo/ });
  await expect(hit).toContainText('A configuração do cofre é única');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('configuração do cofre');
  await expect(page.locator('.cm-line:visible', { hasText: 'A configuração do cofre' })).toBeInViewport();
});

test('doc: and diagram: links open in the visual view, by click and by keyboard, and nothing dangerous becomes a link', async ({ page }) => {
  await doc(page, 'Destino', 'cheguei');
  await create(page, 'diagrama', 'Mapa');
  await doc(page, 'Origem', '[ir](doc:destino) e [mapa](diagram:mapa) e [sumiu](doc:nao-existe) e [mau](javascript:alert(1)) e [dado](data:text/html,x)');
  const visual = async () => {
    await sidebar(page).getByRole('button', { name: 'Origem', exact: true }).click();
    await page.getByRole('button', { name: 'Visual', exact: true }).filter({ visible: true }).click();
    return page.getByRole('region', { name: 'Visão visual do documento' }).filter({ visible: true });
  };
  let view = await visual();
  await expect(view.getByRole('link', { name: 'mau' })).toHaveCount(0);
  await expect(view.getByRole('link', { name: 'dado' })).toHaveCount(0);
  await view.getByRole('link', { name: 'sumiu' }).click();
  await expect(page.getByText('Documento não encontrado no workspace.')).toBeVisible();
  await view.getByRole('link', { name: 'ir' }).click();
  await expect(editor(page)).toContainText('cheguei');
  view = await visual();
  await view.getByRole('link', { name: 'mapa' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.react-flow')).toBeVisible();
  expect(new URL(page.url()).hash).not.toContain('#open/');
});

test('260 KB pasted: typing within 3 s, the text saved as pasted, and undo', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await doc(page, 'Grande', 'inicio');
  const paragraph = 'Um parágrafo com **negrito**, um [link](https://example.test) e uma lista.\n\n- item um\n- item dois\n\n## Seção\n\n';
  const text = paragraph.repeat(Math.ceil(266_000 / paragraph.length)).slice(0, 266_000);
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+a');
  const started = Date.now();
  await page.keyboard.press('ControlOrMeta+v');
  await page.keyboard.type('x');
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0))));
  expect(Date.now() - started).toBeLessThan(3_000);
  await expect.poll(() => readFile(page, 'docs/grande.md')).toBe(`${text}x`);
  // The typed letter may or may not be grouped with the paste: undo until the paste is gone, at most twice.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => readFile(page, 'docs/grande.md')).not.toBe(`${text}x`);
  if (await readFile(page, 'docs/grande.md') === text) await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => readFile(page, 'docs/grande.md')).toBe('inicio');
});
