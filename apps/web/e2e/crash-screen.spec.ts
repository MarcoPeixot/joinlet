import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { unzipFiles } from '@strukt/workspace/zip';

/** Breaks a component of the app while `when` holds; it is written with what the component's own file has in scope. */
async function breaks(page: Page, file: string, component: string, when: string) {
  await page.route(`**/src/${file}*`, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const body = source.replace(new RegExp(`function ${component}\\([^)]*\\) \\{\\n`), (start) => `${start}if (${when}) throw new Error('quebrado de propósito');\n`);
    expect(body).not.toBe(source);
    await route.fulfill({ response, body });
  });
}
const stopped = (page: Page) => page.getByRole('alert').filter({ hasText: 'O Joinlet parou' });
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
const reload = (page: Page) => page.getByRole('button', { name: 'Recarregar', exact: true });

async function writeDoc(page: Page, text: string) {
  await sidebar(page).getByRole('button', { name: 'Novo documento', exact: true }).click();
  await page.getByRole('textbox', { name: 'Nome do documento' }).fill('Contrato');
  await page.keyboard.press('Enter');
  const editor = page.getByLabel('Editor do documento').locator('.cm-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(text);
}

test('an error no panel contains says so, hands over the work and comes back to the same place', async ({ page }) => {
  await breaks(page, 'app/TopBar.tsx', 'TopBar', 'globalThis.broken');
  await page.goto('/app/');
  await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  await writeDoc(page, '# Escrito antes do erro');
  // Any redraw of the bar now fails, with what was typed a moment ago still on its way to storage.
  await page.evaluate(() => { Object.assign(globalThis, { broken: true }); });
  await page.getByRole('button', { name: 'Chat com a IA' }).click();
  await expect(stopped(page)).toContainText('Recarregue para continuar de onde estava.');
  await expect(page.getByRole('button', { name: 'Meus projetos' })).toHaveCount(0);

  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Baixar meu trabalho (.zip)' }).click();
  const files = unzipFiles(readFileSync(await (await downloading).path()));
  expect(files['docs/contrato.md']).toBe('# Escrito antes do erro');
  expect(files['diagrams/exemplo.strukt.json']).toContain('Kafka');

  await reload(page).click();
  await expect(page.getByLabel('Editor do documento').locator('.cm-content')).toHaveText('# Escrito antes do erro');
  await expect(stopped(page)).toHaveCount(0);
});

test('an error that comes back with what was open lets the person in without it', async ({ page }) => {
  await breaks(page, 'app/TopBar.tsx', 'TopBar', `useWorkspace((s) => s.view.kind === 'diagram' && s.diagram === 'exemplo') && localStorage.getItem('broken')`);
  await page.goto('/app/');
  await writeDoc(page, '# O resto do trabalho');
  await page.getByRole('tab', { name: 'Exemplo' }).click();
  await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  await page.evaluate(() => localStorage.setItem('broken', 'yes'));
  await page.reload();
  await expect(stopped(page)).toContainText('Recarregue para continuar de onde estava.');
  await reload(page).click();
  await expect(stopped(page)).toContainText('O Joinlet parou de novo.');
  await reload(page).click();
  // In, with nothing open: the tabs that were can still be reopened, one at a time.
  await expect(page.locator('.sk-editor-empty')).toBeVisible();
  await expect(sidebar(page)).toContainText('Exemplo');
  await page.getByRole('button', { name: /Reabrir aba fechada/ }).click();
  await expect(page.getByLabel('Editor do documento').locator('.cm-content')).toHaveText('# O resto do trabalho');
  await page.reload();
  await expect(page.getByLabel('Editor do documento').locator('.cm-content')).toHaveText('# O resto do trabalho');
});

test('a project that always breaks does not keep the person out of the others', async ({ page }) => {
  await breaks(page, 'app/Sidebar.tsx', 'Sidebar', `useWorkspace((s) => s.data?.manifest.name) === 'Quebrado'`);
  await page.goto('/app/');
  await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  await page.evaluate(async () => {
    const { createBrowserWorkspace } = await import('/src/workspace/boot.ts');
    await createBrowserWorkspace('Quebrado');
  });
  await expect(stopped(page)).toBeVisible();
  await page.reload();
  await expect(stopped(page)).toContainText('O Joinlet parou de novo.');
  await page.getByRole('button', { name: 'Meus projetos', exact: true }).click();
  await page.getByRole('button', { name: 'Abrir workspace Meu workspace', exact: true }).click();
  await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  await expect(sidebar(page)).toContainText('Meu workspace');
  await page.reload();
  await expect(sidebar(page)).toContainText('Meu workspace');
});

test('a diagram that always breaks stays inside its tab', async ({ page }) => {
  await breaks(page, 'editor/DiagramEditor.tsx', 'DiagramEditor', `slug === 'exemplo'`);
  await page.goto('/app/');
  await expect(page.getByRole('tabpanel').getByRole('alert')).toContainText('Algo deu errado neste painel.');
  await writeDoc(page, '# Ao lado do diagrama');
  await expect(stopped(page)).toHaveCount(0);
});

test('an error in the notices themselves still leaves the way out on screen', async ({ page }) => {
  await breaks(page, 'ui/Toast.tsx', 'Toast', 'useUi((s) => s.toast) !== null');
  await page.goto('/app/');
  await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  await page.evaluate(async () => { (await import('/src/ui/uiStore.ts')).showToast('Um aviso qualquer'); });
  await expect(stopped(page)).toBeVisible();
  await expect(reload(page)).toBeVisible();
});
