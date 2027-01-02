// The link in the comment of a LinkedIn post: `?post=<name>` opens the diagram made for it, ready to edit, without an account.
import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { itemAction } from './sidebarMenu';
import { listFiles, readFile } from './storage';

// Its tests do not depend on each other: CI may split this file between parts (see ci.yml).
test.describe.configure({ mode: 'parallel' });

const NAME = 'como-funciona-o-github', TITLE = 'Como funciona o github';
const MISSING = 'O diagrama deste link não existe ou está com defeito.';

let server: ChildProcess, origin: string, data: string;
test.beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), 'joinlet-post-link-'));
  mkdirSync(join(data, 'posts'));
  server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], { env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1', JOINLET_BROWSER_OPTIONAL_LOGIN: '1', JOINLET_BROWSER_DATA: data }, stdio: ['ignore', 'pipe', 'inherit'] });
  origin = await new Promise<string>((done, reject) => {
    const timer = setTimeout(() => reject(Error('Hosted backend did not start')), 15_000);
    server.stdout!.once('data', (chunk) => { clearTimeout(timer); done(String(chunk).trim()); });
    server.once('exit', () => reject(Error('Backend exited')));
  });
});
test.afterAll(async () => { server?.kill('SIGTERM'); if (server?.exitCode === null) await new Promise((done) => server.once('exit', done)); });

test.use({ locale: 'pt-BR', storageState: { cookies: [], origins: [] } });

/** What the owner does for a new post: copies a file beside the server's database. */
const publish = (name: string, text: string) => writeFileSync(join(data, 'posts', `${name}.json`), text);
const link = (name: string) => `${origin}/app/?post=${encodeURIComponent(name)}`;
const nav = (page: Page) => page.getByRole('navigation', { name: 'Workspace', exact: true });
const nodes = (page: Page) => page.locator('#canvas .react-flow__node');
const node = (page: Page, text: string) => nodes(page).filter({ hasText: text });
const saved = (page: Page) => expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
const addNode = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Adicionar nó (N)' }).click();
  await expect(page.locator('.strukt-label-input')).toBeFocused(); // the field mounts a moment after the click
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(node(page, name)).toBeVisible();
};
const signUp = async (page: Page) => {
  const password = 'fixture-' + randomUUID();
  await page.goto(`${origin}/app/?account=login`);
  await page.getByRole('button', { name: 'Criar uma conta' }).click();
  await page.getByLabel('E-mail', { exact: true }).fill(`${randomUUID()}@example.test`);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByLabel('Confirmar senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Criar conta', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Criar conta', exact: true })).toHaveCount(0);
  await expect(page.locator('#canvas')).toBeVisible(); // a phone keeps the sidebar closed
};
type Files = Record<string, string>;
/** Every file this browser keeps, and every file the account's workspace has on the server. */
const inBrowser = async (page: Page): Promise<Files> => Object.fromEntries(await Promise.all((await listFiles(page)).map(async (path) => [path, (await readFile(page, path))!])));
const inAccount = async (page: Page): Promise<Files> => {
  const { repo } = await (await page.request.get(`${origin}/api/remote/session`)).json() as { repo: string };
  return (await (await page.request.get(`${origin}/api/remote/workspace?repo=${encodeURIComponent(repo)}&all=1`)).json() as { contents: Files }).contents;
};
const diagrams = (files: Files) => (JSON.parse(files['strukt.json']!) as { diagrams: { slug: string; title: string }[] }).diagrams;
/** The post's diagram came in and nothing else moved: the other files are the same bytes, the two lists only grew. */
function expectOnlyAdded(before: Files, after: Files) {
  const lists = ['strukt.json', 'board.json'];
  // `context/` is the summary for agents, which the app rewrites by itself from the rest.
  for (const [path, text] of Object.entries(before)) if (!lists.includes(path) && !path.startsWith('context/')) expect(after[path], path).toBe(text);
  expect(JSON.parse(after['strukt.json']!)).toEqual({ ...JSON.parse(before['strukt.json']!), diagrams: [...diagrams(before), { slug: NAME, title: TITLE }] });
  const [was, is] = [before, after].map((files) => JSON.parse(files['board.json']!) as { cards: unknown[] });
  expect(is).toEqual({ ...was, cards: [...was!.cards, expect.anything()] });
}

/** What is off the canvas, or has something over its centre or a corner. */
const hidden = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector('#canvas')!.getBoundingClientRect();
  const inside = (r: DOMRect) => r.left >= canvas.left && r.top >= canvas.top && r.right <= canvas.right && r.bottom <= canvas.bottom && r.right <= innerWidth && r.bottom <= innerHeight;
  const all = (selector: string) => [...document.querySelectorAll(`#canvas ${selector}`)];
  return [
    ...all('.react-flow__node').filter((e) => {
      const r = e.getBoundingClientRect();
      return !inside(r) || [[0.5, 0.5], [0.06, 0.1], [0.94, 0.1], [0.06, 0.9], [0.94, 0.9]].some(([x, y]) => !e.contains(document.elementFromPoint(r.x + r.width * x!, r.y + r.height * y!)));
    }).map((e) => e.textContent),
    ...all('.react-flow__edge-path').filter((e) => !inside(e.getBoundingClientRect())).map((e) => e.parentElement!.getAttribute('data-id')),
  ];
});
const expectWhole = async (page: Page) => {
  await expect(nodes(page)).toHaveCount(8);
  await expect.poll(() => hidden(page), { timeout: 2500 }).toEqual([]); // less than a notice stays up
  await page.waitForTimeout(2000); // whatever comes up by itself after the start
  expect(await hidden(page)).toEqual([]);
};

test('without an account, it opens as a copy to edit, and the same link goes back to that copy', async ({ page }) => {
  await page.goto(link(NAME));
  await expect(nodes(page)).toHaveCount(8);
  await expect(node(page, 'Servidores Git')).toBeVisible();
  await expect(page.locator('#canvas .react-flow__edge')).toHaveCount(8);
  await expect(page).toHaveURL(`${origin}/app/`); // a reload is not another visit through the link
  await addNode(page, 'Meu passo');
  await itemAction(page, TITLE, 'Renomear');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('O meu GitHub');
  await page.keyboard.press('Enter');
  await saved(page);
  await nav(page).getByRole('button', { name: 'Exemplo', exact: true }).click();
  await expect(node(page, 'Meu passo')).toHaveCount(0);

  await page.goto(link(NAME));
  await expect(node(page, 'Meu passo')).toBeVisible();
  await expect(nodes(page)).toHaveCount(9);
  expect(diagrams(await inBrowser(page)).map((item) => item.title)).toEqual(['Exemplo', 'O meu GitHub']);
});

test('the work already in this browser stays exactly as it was', async ({ page }) => {
  await page.goto(`${origin}/app/`);
  await addNode(page, 'Meu trabalho');
  await nav(page).getByRole('button', { name: 'Novo documento', exact: true }).click();
  await page.getByRole('textbox', { name: 'Nome do documento' }).fill('Minhas notas');
  await page.keyboard.press('Enter');
  await page.locator('.cm-content').click();
  await page.keyboard.type('escrito antes do link');
  await saved(page);
  await expect.poll(() => readFile(page, 'docs/minhas-notas.md')).toContain('escrito antes do link');
  const before = await inBrowser(page);

  await page.goto(link(NAME));
  await expect(nodes(page)).toHaveCount(8);
  await saved(page);
  await expect.poll(async () => diagrams(await inBrowser(page))).toHaveLength(2);
  expectOnlyAdded(before, await inBrowser(page));
  await nav(page).getByRole('button', { name: 'Exemplo', exact: true }).click();
  await expect(node(page, 'Meu trabalho')).toBeVisible();
});

test('in an account, nothing enters the workspace until the person says yes', async ({ page }) => {
  await signUp(page);
  const ask = page.getByRole('dialog', { name: 'Adicionar o diagrama do post?' });
  const before = await inAccount(page);
  await page.goto(link(NAME));
  await expect(ask).toContainText(`“${TITLE}” entra em “Meu workspace” como um diagrama novo.`);
  await page.waitForTimeout(1500); // longer than a save takes to leave
  expect(await inAccount(page)).toEqual(before);
  await ask.getByRole('button', { name: 'Agora não' }).click();
  await expect(ask).toHaveCount(0);
  await expect(page).not.toHaveURL(/post=/);
  await page.goto(link('nao-existe'));
  await expect(page.getByText(MISSING)).toBeVisible();
  await expect(ask).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(await inAccount(page)).toEqual(before);

  await page.goto(link(NAME));
  await ask.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await expect(nodes(page)).toHaveCount(8);
  await saved(page);
  await expect.poll(async () => diagrams(await inAccount(page))).toHaveLength(diagrams(before).length + 1);
  expectOnlyAdded(before, await inAccount(page));
  // Already there: the link opens it, with nothing to ask.
  await page.goto(link(NAME));
  await expect(nodes(page)).toHaveCount(8);
  await expect(ask).toHaveCount(0);
  expectOnlyAdded(before, await inAccount(page));
});

test('someone who signs in later is offered the copy only if they changed it', async ({ page }) => {
  const offer = page.getByRole('complementary', { name: 'Trazer o que você fez sem conta' });
  await page.goto(link(NAME));
  await expect(nodes(page)).toHaveCount(8);
  await page.waitForTimeout(1500);
  await signUp(page);
  await page.waitForTimeout(1500);
  await expect(offer).toHaveCount(0);
  await page.goto(`${origin}/app/?account=local&post=${NAME}`);
  await addNode(page, 'Meu passo');
  await saved(page);
  await page.goto(`${origin}/app/?account=login`);
  await expect(offer).toContainText(TITLE);
});

test('a guest of someone else’s workspace gets it in their own browser', async ({ page, browser }) => {
  await signUp(page);
  const { repo, csrf } = await (await page.request.get(`${origin}/api/remote/session`)).json() as { repo: string; csrf: string };
  const shared = await (await page.request.post(`${origin}/api/share/invites`, { headers: { 'x-strukt-csrf': csrf, origin }, data: { repo, name: 'Time', role: 'edit', ttl: '1h' } })).json() as { invites: { url: string }[] };
  const context = await browser.newContext({ locale: 'pt-BR' }), guest = await context.newPage();
  await guest.goto(shared.invites[0]!.url);
  await expect(nav(guest)).toBeVisible();
  const before = await inAccount(page);
  await guest.goto(link(NAME));
  await expect(nodes(guest)).toHaveCount(8);
  await expect(guest.getByRole('button', { name: 'Entrar na conta' })).toBeVisible();
  await guest.waitForTimeout(1500);
  expect(await inAccount(page)).toEqual(before);
  await context.close();
});

for (const [lang, notice, example] of [['pt-BR', MISSING, 'Exemplo'], ['en', 'The diagram in this link does not exist or is damaged.', 'Example']] as const)
  test(`a link to no diagram, or to a damaged one, opens the app as usual and says so (${lang})`, async ({ page }) => {
    publish('cortado', '{"version":1,"nodes":[{"id":"Fila"');
    publish('recusado', JSON.stringify({ version: 1, nodes: [{ id: 'Fila', onclick: 'alert(1)' }] }));
    for (const name of ['nao-existe', 'cortado', 'recusado', 'Nome_Invalido']) {
      await page.goto(`${link(name)}&lang=${lang}`);
      await expect(page.getByText(notice), name).toBeVisible();
      await nodes(page).first().click();
      await expect(nodes(page).first()).toHaveClass(/selected/);
      await expect(page).toHaveURL(`${origin}/app/?lang=${lang}`);
    }
    expect(diagrams(await inBrowser(page)).map((item) => item.title)).toEqual([example]);
  });

test('the diagram of a new post is on the air as soon as its file reaches the running server', async ({ page }) => {
  await page.goto(link('fila-de-pedidos'));
  await expect(page.getByText(MISSING)).toBeVisible();
  publish('fila-de-pedidos', JSON.stringify({ version: 1, nodes: [{ id: 'Fila' }, { id: 'Worker' }], connections: [{ from: 'Fila', to: 'Worker' }] }));
  await page.goto(link('fila-de-pedidos'));
  await expect(node(page, 'Worker')).toBeVisible();
  await expect(nodes(page)).toHaveCount(2);
});

test('the diagram only comes from our own address, under a plain name', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => { const url = new URL(request.url()); if (url.protocol.startsWith('http') && (url.origin !== origin || url.pathname.startsWith('/posts'))) asked.push(request.url()); });
  for (const name of ['https://evil.test/x', '//evil.test/x', '../api/remote/session', 'Com-Maiuscula', 'com_sublinhado', 'ação', 'com espaço', 'a'.repeat(51)]) {
    await page.goto(link(name));
    await expect(page.getByText(MISSING), name).toBeVisible();
  }
  expect(asked).toEqual([]);
  // An answer that sends the browser somewhere else is not followed.
  mkdirSync(join(data, 'posts', 'desvio.json'));
  await page.goto(link('desvio'));
  await expect(page.getByText('Não foi possível baixar o diagrama deste link. Abra o link de novo.')).toBeVisible();
  await page.goto(link(NAME));
  await expect(nodes(page)).toHaveCount(8);
  expect(asked).toEqual([`${origin}/posts/desvio.json`, `${origin}/posts/${NAME}.json`]);
});

// 664 is the same phone with the browser's bars up.
for (const height of [780, 664]) test.describe(`a phone of 390 by ${height}`, () => {
  test.use({ viewport: { width: 390, height }, hasTouch: true, isMobile: true });

  test('shows the whole diagram as it opens, with nothing over it', async ({ page }) => {
    // As in production, where a first visit is asked about metrics: the card covers a third of the screen.
    await page.route('**/app/?post=*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace('<head>', '<head><meta name="joinlet-analytics" content="/telemetry"><meta name="joinlet-analytics-source" content="editor">') });
    });
    await page.route('**/telemetry/**', (route) => route.fulfill({ json: { version: 2, consent: null } }));
    // A slow network, and a tap while it loads.
    let arrive = () => {};
    const slow = new Promise<void>((done) => { arrive = done; });
    await page.route('**/posts/*.json', async (route) => { await slow; await route.continue(); });
    await page.goto(link(NAME));
    await expect(page.getByText('Abrindo workspace…')).toBeVisible();
    await page.touchscreen.tap(195, 400);
    arrive();
    await expectWhole(page);
    // The question and the first-visit notice come with the first touch.
    const question = page.getByRole('button', { name: 'Permitir métricas' });
    await expect(question).toHaveCount(0);
    await node(page, 'Servidores Git').tap();
    await expect(question).toBeVisible();
    await expect(page.getByText('Este workspace fica salvo apenas neste navegador.')).toBeVisible();
  });

  test('shows it whole in an account too, added now or already there', async ({ page }) => {
    await signUp(page);
    await page.goto(link(NAME));
    await page.getByRole('dialog', { name: 'Adicionar o diagrama do post?' }).getByRole('button', { name: 'Adicionar', exact: true }).tap();
    await expectWhole(page);
    await page.goto(link(NAME));
    await expectWhole(page);
  });
});
