import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { axeFindings } from './support/axe';

const CATALOG = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';
const ui = (surfaceId: string, components: unknown[], dataModel?: unknown) => '```a2ui\n' + JSON.stringify([{ version: '1.0', createSurface: { surfaceId, catalogId: CATALOG, components, ...(dataModel ? { dataModel } : {}) } }]) + '\n```';
const answer = (text: string) => ({ contentType: 'application/x-ndjson', body: `${JSON.stringify({ t: text })}\n${JSON.stringify({ done: true })}\n` });
const text = (id: string, value: string) => ({ id, component: 'Text', text: value });
const button = (id: string, label: string, event: unknown) => [text(`${id}t`, label), { id, component: 'Button', variant: 'primary', child: `${id}t`, action: { event } }];

const choose = ui('s1', [
  { id: 'root', component: 'Column', children: ['q', 'row'] },
  text('q', 'Qual banco usar para os pedidos?'),
  { id: 'row', component: 'Row', children: ['pg', 'mongo'] },
  ...button('pg', 'Postgres', { name: 'escolher_banco', userMessage: 'Quero Postgres', context: { banco: 'postgres' } }),
  ...button('mongo', 'MongoDB', { name: 'escolher_banco', userMessage: 'Quero MongoDB', context: { banco: 'mongodb' } }),
]);

async function openChat(page: Page) {
  await page.goto('/app/');
  await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  await page.getByRole('button', { name: 'Chat com a IA' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat com a IA' });
  await expect(panel).toBeVisible();
  return panel;
}
const ask = async (page: Page, panel: ReturnType<Page['getByRole']>, question: string) => {
  await panel.getByRole('textbox', { name: 'Mensagem para a IA' }).fill(question);
  await page.keyboard.press('Enter');
};

test('an answer can carry an interface; a click on it is the next message and the old interface stops being a control', async ({ page }, testInfo) => {
  const bodies: { messages: { role: string; content: string }[] }[] = [];
  await page.route('**/api/ai/chat', (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill(answer(bodies.length === 1 ? `Escolha um banco:\n\n${choose}\n\nDepois eu detalho.` : 'Boa escolha: **Postgres** atende bem.'));
  });
  const panel = await openChat(page);
  await ask(page, panel, 'Qual banco?');

  const surface = panel.locator('.sk-a2ui');
  await expect(surface.getByText('Qual banco usar para os pedidos?')).toBeVisible();
  await expect(panel.locator('[data-role="assistant"]')).toContainText('Escolha um banco:');
  await expect(panel.locator('[data-role="assistant"]')).toContainText('Depois eu detalho.');
  await expect(surface.getByRole('button')).toHaveText(['Postgres', 'MongoDB']);
  await page.screenshot({ path: testInfo.outputPath('choose.png') });

  await surface.getByRole('button', { name: 'Postgres' }).click();
  await expect(panel.locator('[data-role="user"]').last()).toContainText('Quero Postgres');
  await expect(panel.locator('[data-role="assistant"]').last()).toContainText('Boa escolha');
  expect(bodies[1]!.messages.at(-1)).toEqual({ role: 'user', content: 'Quero Postgres\n\n[ação: escolher_banco] {"banco":"postgres"}' });

  // The first interface was an offer for that turn: it stays on screen but cannot be clicked again.
  await expect(panel.locator('.sk-a2ui[inert]')).toHaveCount(1);
  await expect(panel.locator('.sk-a2ui[inert]').getByText('Qual banco usar para os pedidos?')).toBeVisible();
});

test('a form: what the person typed travels in the action context', async ({ page }, testInfo) => {
  const form = ui('s2', [
    { id: 'root', component: 'Card', child: 'col' },
    { id: 'col', component: 'Column', children: ['nome', 'tipo', 'go'] },
    { id: 'nome', component: 'TextField', label: 'Nome do serviço', value: { '@path': '/form/nome' } },
    { id: 'tipo', component: 'ChoicePicker', label: 'Tipo', variant: 'mutuallyExclusive', options: [{ label: 'API', value: 'api' }, { label: 'Worker', value: 'worker' }], value: { '@path': '/form/tipo' } },
    ...button('go', 'Criar', { name: 'criar_servico', userMessage: 'Criar o serviço', context: { nome: { '@path': '/form/nome' }, tipo: { '@path': '/form/tipo' } } }),
  ], { form: { nome: '', tipo: ['api'] } });
  let last = '';
  await page.route('**/api/ai/chat', (route) => {
    last = route.request().postDataJSON().messages.at(-1).content;
    return route.fulfill(answer(last.includes('[ação:') ? 'Criado.' : `Preencha:\n\n${form}`));
  });
  const panel = await openChat(page);
  await ask(page, panel, 'Quero criar um serviço');
  await panel.getByLabel('Nome do serviço').fill('pagamentos');
  await page.screenshot({ path: testInfo.outputPath('form.png') });
  await panel.getByRole('button', { name: 'Criar' }).click();
  await expect(panel.locator('[data-role="assistant"]').last()).toHaveText('Criado.');
  expect(last).toMatch(/^Criar o serviço\n\n\[ação: criar_servico\] \{.*"nome":"pagamentos"/);
});

test('an interface that asks for more than the catalog allows is refused, and nothing it names is fetched', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => { if (request.url().includes('evil.example')) requested.push(request.url()); });
  const hostile = [
    ui('h1', [{ id: 'root', component: 'Column', children: ['img'] }, { id: 'img', component: 'Image', url: 'https://evil.example/pixel.png' }]),
    ui('h2', [{ id: 'root', component: 'Column', children: ['b'] }, text('bt', 'Abrir'), { id: 'b', component: 'Button', child: 'bt', action: { functionCall: { '@call': 'openUrl', args: { url: 'https://evil.example/x' } } } }]),
    ui('h3', [{ id: 'root', component: 'Text', text: 'oi <img src="https://evil.example/t.png" onerror="window.pwned=1"> [x](javascript:alert(1)) **ok**' }]),
  ].join('\n\n');
  await page.route('**/api/ai/chat', (route) => route.fulfill(answer(hostile)));
  const panel = await openChat(page);
  await ask(page, panel, 'oi');
  await expect(panel.getByText('Não consegui montar esta interface.')).toHaveCount(2);
  const sanitized = panel.locator('.sk-a2ui').first();
  await expect(sanitized.locator('strong', { hasText: 'ok' })).toBeVisible();
  await expect(panel.locator('img, a[href^="javascript"]')).toHaveCount(0);
  await expect(sanitized.getByRole('button')).toHaveCount(0);
  expect(await page.evaluate(() => (window as { pwned?: number }).pwned)).toBeUndefined();
  expect(requested).toEqual([]);
});

test('an interface that never closed is not drawn half-way', async ({ page }) => {
  await page.route('**/api/ai/chat', (route) => route.fulfill(answer('Veja:\n\n```a2ui\n[{"version":"1.0","createSurface":{"surfaceId":"x"')));
  const panel = await openChat(page);
  await ask(page, panel, 'oi');
  await expect(panel.getByText('Interface incompleta.')).toBeVisible();
  await expect(panel.locator('.sk-a2ui')).toHaveCount(0);
});

test('an interface with every kind of input passes axe (24px targets, labels)', async ({ page }) => {
  const everything = ui('s3', [
    { id: 'root', component: 'Card', child: 'col' },
    { id: 'col', component: 'Column', children: ['title', 'tabs', 'nome', 'pick', 'chips', 'ok', 'slider', 'when', 'row'] },
    text('title', 'Novo serviço'),
    { id: 'tabs', component: 'Tabs', tabs: [{ title: 'Geral', child: 'tg' }, { title: 'Avançado', child: 'ta' }] },
    text('tg', 'Dados gerais'),
    text('ta', 'Opções avançadas'),
    { id: 'nome', component: 'TextField', label: 'Nome do serviço', value: { '@path': '/n' } },
    { id: 'pick', component: 'ChoicePicker', label: 'Tipo', variant: 'mutuallyExclusive', options: [{ label: 'API', value: 'api' }, { label: 'Worker', value: 'w' }], value: { '@path': '/t' } },
    { id: 'chips', component: 'ChoicePicker', label: 'Camadas', variant: 'multipleSelection', displayStyle: 'checkbox', options: [{ label: 'Cache', value: 'c' }, { label: 'Fila', value: 'f' }], value: { '@path': '/l' } },
    { id: 'ok', component: 'CheckBox', label: 'Expor publicamente', value: { '@path': '/p' } },
    { id: 'slider', component: 'Slider', label: 'Réplicas', min: 1, max: 10, value: { '@path': '/r' } },
    { id: 'when', component: 'DateTimeInput', label: 'Entrega', enableDate: true, value: { '@path': '/d' } },
    { id: 'row', component: 'Row', children: ['a', 'b'] },
    ...button('a', 'Criar', { name: 'criar', userMessage: 'Criar', context: {} }),
    ...button('b', 'Cancelar', { name: 'cancelar', userMessage: 'Cancelar', context: {} }),
  ], { n: '', t: ['api'], l: [], p: false, r: 2, d: '' });
  await page.route('**/api/ai/chat', (route) => route.fulfill(answer(`Aqui:\n\n${everything}`)));
  const panel = await openChat(page);
  await ask(page, panel, 'oi');
  await expect(panel.getByRole('button', { name: 'Criar' })).toBeVisible();
  expect(await axeFindings(page)).toEqual([]);
});

test('copying or saving an answer leaves the interface out', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('**/api/ai/chat', (route) => route.fulfill(answer(`Escolha:\n\n${choose}\n\nDepois eu detalho.`)));
  const panel = await openChat(page);
  await ask(page, panel, 'Qual banco?');
  await expect(panel.locator('.sk-a2ui')).toBeVisible();
  await panel.getByRole('button', { name: 'Copiar resposta' }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe('Escolha:\n\nDepois eu detalho.');
  await panel.getByRole('button', { name: 'Salvar resposta como documento' }).click();
  const editor = page.getByLabel('Editor do documento').locator('.cm-content');
  await expect(editor).toContainText('Depois eu detalho.');
  await expect(editor).not.toContainText('createSurface');
  await expect(editor).not.toContainText('a2ui');
});

test('an answer that is only an interface has nothing to save as a document', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('**/api/ai/chat', (route) => route.fulfill(answer(choose)));
  const panel = await openChat(page);
  await ask(page, panel, 'Qual banco?');
  await expect(panel.locator('.sk-a2ui')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Salvar resposta como documento' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Copiar resposta' })).toBeVisible();
});
