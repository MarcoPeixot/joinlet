import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { startCollabHost } from './support/collabHost';
import type { CollabHost } from './support/collabHost';

let host: CollabHost;
test.beforeEach(async () => {
  host = await startCollabHost({ name: 'Documentos', docs: { um: { title: 'Um', text: 'Primeiro' }, dois: { title: 'Dois', text: 'Segundo' } } });
});
test.afterEach(async () => { await host?.dispose(); });
/** `reader`: a read-only link opens each document as its visual form, so the text mode is chosen in every pane. */
async function split(page: Page, url: string, reader = false) {
  await page.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Um', exact: true }).click();
  if (reader) await page.getByRole('button', { name: 'Texto', exact: true }).click();
  await expect(page.locator('.cm-content:visible')).toContainText('Primeiro');
  await page.getByRole('button', { name: 'Dividir documentos', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Dois', exact: true }).click();
  if (reader) await page.locator('.sk-doc-pane').last().getByRole('button', { name: 'Texto', exact: true }).click();
  await expect(page.locator('.cm-content:visible')).toHaveCount(2);
  await expect(page.locator('.sk-doc-pane:visible').last().locator('.cm-content')).toContainText('Segundo');
}
test('both split documents synchronize through their rooms, including edits in the inactive pane', async ({ browser }) => {
  test.setTimeout(60_000);
  const a = await browser.newContext(); const b = await browser.newContext();
  try {
    const first = await a.newPage(); const second = await b.newPage();
    await Promise.all([split(first, host.invite), split(second, host.invite)]);
    const editor = (page: Page, title: string) => page.getByRole('region', { name: `Documento: ${title}`, exact: true }).locator('.cm-content');
    await editor(first, 'Um').fill('Primeiro editado em A');
    await expect(editor(second, 'Um')).toHaveText('Primeiro editado em A');
    await editor(second, 'Dois').fill('Segundo editado em B');
    await expect(editor(first, 'Dois')).toHaveText('Segundo editado em B');
    await expect.poll(() => readFile(join(host.root, '.arch/docs/um.md'), 'utf8')).toBe('Primeiro editado em A');
    await expect.poll(() => readFile(join(host.root, '.arch/docs/dois.md'), 'utf8')).toBe('Segundo editado em B');
    await editor(first, 'Dois').click();
    await first.locator('[data-editor-group][data-focused=true]').getByRole('button', { name: 'Ações do grupo' }).click();
    await first.getByRole('menuitem', { name: 'Unir todos os grupos' }).click();
    await expect(first.locator('.cm-content:visible')).toHaveCount(1);
    await editor(second, 'Dois').fill('Segundo continua compartilhado');
    await expect(first.locator('.cm-content:visible')).toHaveText('Segundo continua compartilhado');
  } finally { await a.close(); await b.close(); }
});
test('a view-only guest can compare and export two documents without gaining editing actions', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage(); await split(page, host.viewInvite, true);
    for (const editor of await page.locator('.cm-content:visible').all()) {
      await expect(editor).toHaveAttribute('contenteditable', 'true'); // Selectable for reading; CodeMirror state is read-only.
      await editor.click(); await page.keyboard.type(' proibido');
    }
    await expect(page.locator('.cm-content:visible').first()).toHaveText('Primeiro');
    await expect(page.locator('.cm-content:visible').last()).toHaveText('Segundo');
    await expect(page.getByRole('button', { name: 'Mostrar formatação', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Exportar PDF', exact: true })).toHaveCount(2);
  } finally { await context.close(); }
});
test('a read-only guest reads the visual form, and cannot ask the AI to lay it out', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
    await page.goto(host.viewInvite);
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Um', exact: true }).click();
    const rich = page.getByRole('region', { name: 'Visão visual do documento' });
    await expect(rich).toContainText('Primeiro');
    await expect(rich.getByText('Visão básica')).toBeVisible();
    await expect(rich.getByRole('button', { name: 'Gerar com IA' })).toHaveCount(0);
    await expect(page.locator('.cm-content:visible')).toHaveCount(0);
  } finally { await context.close(); }
});
