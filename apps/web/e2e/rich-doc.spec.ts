import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { axeFindings } from './support/axe';

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
const markdown = [
  '# Pagamentos', '', 'Serviço que **autoriza** e captura cobranças.', '',
  '## Componentes', '', '- **API**: recebe pedidos', '- **Fila**: desacopla a captura', '- **Worker**: processa os eventos', '',
  '## Fluxo', '', '1. Receber o pedido', '2. Validar o saldo', '3. Capturar', '',
  '> **Risco:** ponto único de falha no banco.', '',
  '| Serviço | Tecnologia |', '|---|---|', '| API | Go |', '| Banco | Postgres |', '',
].join('\n');
const view = {
  blocks: [
    { type: 'hero', title: 'Pagamentos', markdown: 'Serviço que **autoriza** e captura cobranças.', tags: ['Go', 'Postgres'] },
    { type: 'stats', items: [{ label: 'Componentes', value: '3' }, { label: 'Passos do fluxo', value: '3', hint: 'do pedido à captura' }] },
    { type: 'callout', tone: 'danger', title: 'Risco', markdown: 'Ponto único de falha no banco.' },
  ],
};

async function openVisual(page: Page) {
  await page.goto('/app/');
  await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  await sidebar(page).getByRole('button', { name: 'Novo documento' }).click();
  await page.getByRole('textbox', { name: 'Nome do documento' }).fill('Pagamentos');
  await page.keyboard.press('Enter');
  await page.getByLabel('Editor do documento').locator('.cm-content').click();
  // One insertion over the starter title, not typing: the editor continues lists and quotes on Enter.
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(markdown);
  await page.getByRole('button', { name: 'Visual', exact: true }).click();
  return page.getByRole('region', { name: 'Visão visual do documento' });
}

test('a document opens as a visual form: hero, cards, steps, callout and table', async ({ page }, testInfo) => {
  const rich = await openVisual(page);
  await expect(rich.getByRole('heading', { level: 1, name: 'Pagamentos' })).toBeVisible();
  await expect(rich.getByText('Visão básica')).toBeVisible();
  await expect(rich.locator('.sk-rich-cards > li')).toHaveCount(3);
  await expect(rich.locator('.sk-rich-cards > li').first()).toContainText('recebe pedidos');
  await expect(rich.locator('.sk-rich-steps > li')).toHaveCount(3);
  await expect(rich.locator('.sk-rich-callout[data-tone="warning"]')).toContainText('ponto único de falha');
  await expect(rich.locator('.sk-rich-table tbody tr')).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath('basic.png') });
  // The hero is the page's h1: sections start at h2, so heading order holds (WCAG, axe).
  await expect(rich.getByRole('heading', { level: 2, name: 'Componentes' })).toBeVisible();
  expect(await axeFindings(page)).toEqual([]);

  // The editor stays mounted behind it: switching back shows the same text, untouched.
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await expect(rich).toHaveCount(0);
  await expect(page.getByLabel('Editor do documento')).toContainText('Serviço que');
});

test('"Gerar com IA" replaces the basic form with the AI layout and remembers it for the same text', async ({ page }, testInfo) => {
  let calls = 0;
  await page.route('**/api/ai/richdoc', (route) => {
    calls++;
    expect(route.request().postDataJSON()).toMatchObject({ title: 'Pagamentos', markdown: expect.stringContaining('# Pagamentos'), diagrams: expect.any(Array) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ doc: view, model: 'claude-sonnet-5' }) });
  });
  const rich = await openVisual(page);
  await rich.getByRole('button', { name: 'Gerar com IA' }).click();
  await expect(rich.getByText('Visão gerada por IA')).toBeVisible();
  await expect(rich.locator('.sk-rich-stats')).toContainText('do pedido à captura');
  await expect(rich.locator('.sk-rich-callout[data-tone="danger"]')).toContainText('Risco');
  await expect(rich.locator('.sk-rich-tags li')).toHaveText(['Go', 'Postgres']);
  await page.screenshot({ path: testInfo.outputPath('ai.png') });

  // Same text, new visit: the layout comes from this browser, not from another request.
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await page.getByRole('button', { name: 'Visual', exact: true }).click();
  await expect(rich.getByText('Visão gerada por IA')).toBeVisible();
  expect(calls).toBe(1);

  // Different text: that layout no longer applies, so the basic form is back.
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await page.getByLabel('Editor do documento').locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('\n\nMais um parágrafo.');
  await page.getByRole('button', { name: 'Visual', exact: true }).click();
  await expect(rich.getByText('Visão básica')).toBeVisible();
  await expect(rich.getByText('Mais um parágrafo.')).toBeVisible();
});

test('without an AI key the basic form stays and the reason is shown', async ({ page }) => {
  await page.route('**/api/ai/richdoc', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'IA indisponível: configure um provider em Configurações › IA (ou defina ANTHROPIC_API_KEY / OPENROUTER_API_KEY / OPENCODE_API_KEY no servidor).' }) }));
  const rich = await openVisual(page);
  await rich.getByRole('button', { name: 'Gerar com IA' }).click();
  await expect(rich.getByRole('status')).toContainText('IA indisponível');
  await expect(rich.getByText('Visão básica')).toBeVisible();
  await expect(rich.locator('.sk-rich-steps > li')).toHaveCount(3);
});

test('the AI cannot inject markup: its Markdown goes through the same sanitizer', async ({ page }) => {
  const hostile = { blocks: [{ type: 'text', markdown: 'oi <img src=x onerror="window.pwned=1"> [x](javascript:alert(1)) **ok**' }, { type: 'diagram', slug: 'nao-existe' }] };
  await page.route('**/api/ai/richdoc', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ doc: hostile }) }));
  const rich = await openVisual(page);
  await rich.getByRole('button', { name: 'Gerar com IA' }).click();
  await expect(rich.locator('strong', { hasText: 'ok' })).toBeVisible();
  await expect(rich.locator('img, a[href^="javascript"]')).toHaveCount(0);
  await expect(rich.getByText('Diagrama indisponível')).toBeVisible();
  expect(await page.evaluate(() => (window as { pwned?: number }).pwned)).toBeUndefined();
});
