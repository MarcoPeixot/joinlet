// The link in the comment of a LinkedIn post: `?post=<name>` opens the diagram made for it, ready to edit, without an account.
import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { itemAction } from './sidebarMenu';
import { listFiles, readFile } from './storage';

// Its tests do not depend on each other: CI may split this file between parts (see ci.yml).
test.describe.configure({ mode: 'parallel' });

const NAME = 'como-funciona-o-github', TITLE = 'Como funciona o GitHub';
const MISSING = 'O diagrama deste link não existe ou está com defeito.', NOT_DOWNLOADED = 'Não foi possível baixar o diagrama deste link. Abra o link de novo.';
/** Where the elements of that post go: what the app itself would store for the copy. */
const POSITIONS = readFileSync(new URL(`../public/posts/${NAME}.layout.json`, import.meta.url), 'utf8');

let server: ChildProcess, origin: string, data: string;
const start = async (env: Record<string, string>): Promise<[ChildProcess, string]> => {
  const child = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], { env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  return [child, await new Promise<string>((done, reject) => {
    const timer = setTimeout(() => reject(Error('Hosted backend did not start')), 15_000);
    child.stdout!.once('data', (chunk) => { clearTimeout(timer); done(String(chunk).trim()); });
    child.once('exit', () => reject(Error('Backend exited')));
  })];
};
const stop = async (child: ChildProcess | undefined) => { child?.kill('SIGTERM'); if (child?.exitCode === null) await new Promise((done) => child.once('exit', done)); };
test.beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), 'joinlet-post-link-'));
  mkdirSync(join(data, 'posts'));
  [server, origin] = await start({ JOINLET_BROWSER_OPTIONAL_LOGIN: '1', JOINLET_BROWSER_DATA: data });
});
test.afterAll(() => stop(server));

test.use({ locale: 'pt-BR', storageState: { cookies: [], origins: [] } });

/** What the owner does for a new post: copies a file beside the server's database (`<name>.layout`: its positions). */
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
const signUp = async (page: Page, at = origin) => {
  const password = 'fixture-' + randomUUID();
  await page.goto(`${at}/app/?account=login`);
  await page.getByRole('button', { name: 'Criar uma conta' }).click();
  await page.getByLabel('E-mail', { exact: true }).fill(`${randomUUID()}@example.test`);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByLabel('Confirmar senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Criar conta', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Criar conta', exact: true })).toHaveCount(0);
  await expect(page.locator('#canvas')).toBeVisible(); // a phone keeps the sidebar closed
};
/** The owner's side of an invite: making one, and ending it. */
const invite = async (page: Page, role: 'edit' | 'view', at = origin) => {
  const { repo, csrf } = await (await page.request.get(`${at}/api/remote/session`)).json() as { repo: string; csrf: string };
  const send = async (path: string, data: object) => (await (await page.request.post(`${at}/api/share/${path}`, { headers: { 'x-strukt-csrf': csrf, origin: at }, data: { repo, ...data } })).json()) as { invites: { id: string; url: string }[] };
  const [made] = (await send('invites', { name: 'Time', role, ttl: '1h' })).invites;
  return { url: made!.url, end: () => send('invites/revoke', { id: made!.id }) };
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

/** Every element the canvas ever drew, even for an instant, and every file of the layout engine the page asked for. */
const watch = async (page: Page) => {
  const engine: string[] = [];
  page.on('request', (request) => { if (/elk-(api|worker)/.test(request.url())) engine.push(request.url()); });
  await page.addInitScript(() => {
    const drawn = new Set<string>();
    Object.assign(window, { drawn });
    new MutationObserver(() => document.querySelectorAll('.react-flow__node').forEach((node) => drawn.add(node.getAttribute('data-id')!))).observe(document, { childList: true, subtree: true });
  });
  return { engine, drawn: () => page.evaluate(() => [...(window as unknown as { drawn: Set<string> }).drawn].sort()) };
};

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

for (const back of [false, true]) test(`the diagram comes first, where its file says, and waits for a single answer of the server${back ? ' (for who comes back too)' : ''}`, async ({ page }) => {
  if (back) {
    await page.goto(`${origin}/app/`);
    await nav(page).getByRole('button', { name: 'Novo documento', exact: true }).click();
    await page.getByRole('textbox', { name: 'Nome do documento' }).fill('Minhas notas');
    await page.keyboard.press('Enter');
    await expect.poll(() => readFile(page, 'docs/minhas-notas.md')).not.toBeNull();
    await saved(page);
  }
  const { engine, drawn } = await watch(page);
  let last = false;
  await page.route('**/*', async (route) => {
    if (last) return; // Nothing asked for after the session is ever answered: the diagram does not need it.
    if (route.request().url().endsWith('/api/remote/session')) { await page.waitForTimeout(1000); last = true; }
    await route.continue();
  });
  await page.goto(link(NAME));
  await expect(nodes(page)).toHaveCount(8);
  await expect.poll(() => readFile(page, `diagrams/${NAME}.layout.json`)).toBe(POSITIONS);
  expect(await drawn()).toEqual(Object.keys((JSON.parse(POSITIONS) as { nodes: object }).nodes).sort());
  expect(engine).toEqual([]);
});

test('what its lines and icons are drawn with is asked for while it is on the way, behind what it opens with', async ({ page }) => {
  const LARGE = ['routeWorker', 'lucide', 'simple-subset'];
  const asked: string[] = [];
  const at = (name: string) => asked.findIndex((file) => file.startsWith(name));
  page.on('request', (request) => asked.push(new URL(request.url()).pathname.split('/').pop()!));
  // Nothing opens before the server says whose visit this is: what was asked by then did not wait for a drawing.
  const SESSION = '**/api/remote/session';
  await page.route(SESSION, async (route) => {
    await expect.poll(() => LARGE.filter((name) => at(name) < 0)).toEqual([]);
    await route.continue();
  });
  await page.goto(link(NAME));
  await expect(nodes(page)).toHaveCount(8);
  for (const small of [`${NAME}.json`, `${NAME}.layout.json`, 'PostLink', 'session', 'sora-latin-wght', 'motionFeatures']) {
    expect(at(small), small).toBeGreaterThanOrEqual(0);
    expect(at(small), small).toBeLessThan(Math.min(...LARGE.map(at)));
  }

  // Without a link they come when something is drawn with them, as always.
  let before: string[] | undefined;
  asked.length = 0;
  await page.unroute(SESSION);
  await page.route(SESSION, async (route) => { await page.waitForTimeout(500); before = LARGE.filter((name) => at(name) >= 0); await route.continue(); });
  await page.goto(`${origin}/app/`);
  await expect(nodes(page).first()).toBeVisible();
  expect(before).toEqual([]);
});

test('without positions, or with those of another diagram, the app lays the post out as always', async ({ page }) => {
  const { engine, drawn } = await watch(page);
  const post = JSON.stringify({ version: 1, nodes: [{ id: 'Fila' }, { id: 'Worker' }], connections: [{ from: 'Fila', to: 'Worker' }] });
  publish('sem-posicoes', post);
  publish('posicoes-velhas', post);
  publish('posicoes-velhas.layout', POSITIONS);
  for (const name of ['sem-posicoes', 'posicoes-velhas']) {
    await page.goto(link(name));
    await expect(nodes(page)).toHaveCount(2);
    expect(await drawn()).toEqual(['Fila', 'Worker']);
    const { Fila, Worker } = (JSON.parse((await readFile(page, `diagrams/${name}.layout.json`))!) as { nodes: Record<string, { x: number; y: number }> }).nodes;
    expect([Fila!.x, Fila!.y]).not.toEqual([Worker!.x, Worker!.y]);
    expect(engine.splice(0).length, name).toBeGreaterThan(0);
  }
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

test('a guest of someone else’s workspace gets it in their own browser, also once the invite ended', async ({ page, browser }) => {
  await signUp(page);
  const { url, end } = await invite(page, 'edit');
  const context = await browser.newContext({ locale: 'pt-BR' }), guest = await context.newPage();
  await guest.goto(url);
  await expect(nav(guest)).toBeVisible();
  const before = await inAccount(page);
  await guest.goto(link(NAME));
  await expect(nodes(guest)).toHaveCount(8);
  await expect(guest.getByRole('button', { name: 'Entrar na conta' })).toBeVisible();
  await addNode(guest, 'Meu passo');
  await saved(guest);
  await guest.waitForTimeout(1500);
  expect(await inAccount(page)).toEqual(before);
  await end();
  await guest.goto(`${origin}/app/`);
  await expect(guest.getByText('Este convite foi revogado')).toBeVisible();
  await guest.goto(link(NAME));
  await expect(node(guest, 'Meu passo')).toBeVisible();
  await context.close();
});

test('who can only read a workspace is told so, and is not asked to add to it', async ({ page, browser }) => {
  // An install that asks for an account: nobody has a workspace of this browser to send the guest to.
  const [child, at] = await start({});
  const context = await browser.newContext({ locale: 'pt-BR' }), guest = await context.newPage();
  await signUp(page, at);
  await guest.goto((await invite(page, 'view', at)).url);
  await expect(nav(guest)).toBeVisible();
  await guest.goto(`${at}/app/?post=${NAME}`);
  await expect(guest.getByText('Este workspace está em modo somente leitura.')).toBeVisible();
  await expect(guest.getByRole('dialog')).toHaveCount(0);
  await expect(guest).not.toHaveURL(/post=/);
  await context.close();
  await stop(child);
});

/**
 * Stops a tab on its turn, with the list read and not looked at yet: what the other one writes now, it has not seen.
 * Or `looked`: it found no copy in there, and has not made its own yet.
 */
const stopHalfway = async (page: Page, looked: boolean) => {
  let free = () => {}, arrived = () => {};
  const held = new Promise<void>((done) => { free = done; }), halfway = new Promise<void>((done) => { arrived = done; });
  await page.exposeFunction('stopped', () => { arrived(); return held; });
  await page.addInitScript((looked) => {
    const request = navigator.locks.request.bind(navigator.locks) as (...args: unknown[]) => Promise<unknown>, { get } = IDBObjectStore.prototype, { getItem } = Storage.prototype;
    let turn = false, here = false;
    Object.assign(navigator.locks, { request: (name: string, options: object, run: () => unknown) => request(name, options, () => { turn = name === 'joinlet:post'; return run(); }) });
    Storage.prototype.getItem = function (key) {
      if (turn && looked && key.startsWith('joinlet:post:')) here = true;
      return getItem.call(this, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      const { transaction } = this;
      if (here || (turn && !looked && key === 'strukt.json')) {
        turn = here = false;
        Object.defineProperty(transaction, 'oncomplete', { set: (read: () => void) => transaction.addEventListener('complete', () => void (window as unknown as { stopped(): Promise<void> }).stopped().then(read)) });
      }
      return get.call(this, key);
    };
  }, looked);
  return { free, halfway };
};

// A link that opens a new tab, clicked twice: both visits start before either has made the copy.
for (const stuck of [false, true]) test(`two clicks in a row on a first visit make one copy, with what was edited in both tabs${stuck ? ' (the first one stuck half-way)' : ''}`, async ({ context }) => {
  const one = await context.newPage(), two = await context.newPage();
  const half = stuck ? await stopHalfway(one, true) : null;
  const first = one.goto(link(NAME));
  await (half?.halfway ?? two.waitForTimeout(150));
  await two.goto(link(NAME));
  // It waits for its turn, instead of making its own.
  if (stuck) await expect.poll(async () => await nodes(two).count() === 8 || two.evaluate(async () => (await navigator.locks.query()).pending!.some(({ name }) => name === 'joinlet:post'))).toBe(true);
  half?.free();
  await first;
  for (const page of [one, two]) await expect(nodes(page)).toHaveCount(8);
  await addNode(one, 'Na primeira aba');
  await saved(one);
  await addNode(two, 'Na segunda aba');
  await saved(two);
  await expect(node(one, 'Na segunda aba')).toBeVisible();
  await expect(node(two, 'Na primeira aba')).toBeVisible();
  await one.close();
  await two.close();

  const back = await context.newPage();
  await back.goto(link(NAME));
  await expect(node(back, 'Na primeira aba')).toBeVisible();
  await expect(node(back, 'Na segunda aba')).toBeVisible();
  await expect(nodes(back)).toHaveCount(10);
  const files = await inBrowser(back);
  expect(diagrams(files).map((item) => item.title)).toEqual(['Exemplo', TITLE]);
  expect(Object.keys(files).filter((path) => path.startsWith('diagrams/') && path.endsWith('.strukt.json'))).toHaveLength(2);
});

/** Adds it and waits for it in the stored file: "Salvo" is still on screen from the save before. */
const addStored = async (page: Page, name: string) => {
  await addNode(page, name);
  await expect.poll(() => readFile(page, `diagrams/${NAME}.strukt.json`)).toContain(name);
};
/** These tabs show these nodes of the copy, and so does whoever comes back through the link: still one copy. */
const expectInAll = async (pages: Page[], names: string[]) => {
  const back = await pages[0]!.context().newPage();
  for (const page of pages) for (const name of names) await expect(node(page, name)).toBeVisible();
  for (const page of pages) await saved(page);
  await back.goto(link(NAME));
  for (const name of names) await expect(node(back, name)).toBeVisible();
  await expect(nodes(back)).toHaveCount(8 + names.length);
  expect(diagrams(await inBrowser(back)).filter((item) => item.title === TITLE)).toHaveLength(1);
  await back.close();
};

test('a tab that already had the app open does not take the copy away by creating or renaming something', async ({ context }) => {
  const app = await context.newPage(), copy = await context.newPage();
  await app.goto(`${origin}/app/`);
  await expect(nodes(app).first()).toBeVisible();
  await saved(app);
  await copy.goto(link(NAME));
  await expect(nodes(copy)).toHaveCount(8);
  await addStored(copy, 'Na cópia');
  await nav(app).getByRole('button', { name: 'Novo documento', exact: true }).click();
  await app.getByRole('textbox', { name: 'Nome do documento' }).fill('Depois do link');
  await app.keyboard.press('Enter');
  await saved(app);
  await itemAction(app, 'Exemplo', 'Renomear');
  await app.keyboard.press('ControlOrMeta+a');
  await app.keyboard.type('Outro nome');
  await app.keyboard.press('Enter');
  await saved(app);
  for (const page of [app, copy]) for (const name of [TITLE, 'Depois do link', 'Outro nome']) await expect(nav(page).getByRole('button', { name, exact: true })).toBeVisible();
  await expectInAll([copy], ['Na cópia']); // still on the screen it opened on
});

test('the copy open in two tabs keeps what each of them changes, also after a reload', async ({ context }) => {
  const app = await context.newPage(), copy = await context.newPage();
  await copy.goto(link(NAME));
  await expect(nodes(copy)).toHaveCount(8);
  await saved(copy);
  await app.goto(`${origin}/app/`);
  await nav(app).getByRole('button', { name: TITLE, exact: true }).click();
  await expect(nodes(app)).toHaveCount(8);
  await addStored(copy, 'Pelo link');
  await addStored(app, 'Na outra aba');
  await expectInAll([app, copy], ['Pelo link', 'Na outra aba']);

  await copy.reload(); // from here on it is a tab like any other
  await expect(nodes(copy)).toHaveCount(10);
  await addStored(app, 'De novo na outra');
  await addStored(copy, 'Depois do F5');
  await expectInAll([app, copy], ['Pelo link', 'Na outra aba', 'De novo na outra', 'Depois do F5']);
});

test('what is changed while the link still opens in a second tab stays', async ({ context }) => {
  const one = await context.newPage(), two = await context.newPage();
  await one.goto(link(NAME));
  await expect(nodes(one)).toHaveCount(8);
  await saved(one);
  let free = () => {}, arrived = () => {};
  const held = new Promise<void>((done) => { free = done; }), halfway = new Promise<void>((done) => { arrived = done; });
  // By the time it asks for this file, the second tab has read the workspace.
  await two.route('**/assets/PostLink-*.js', async (route) => { arrived(); await held; await route.continue(); });
  await two.goto(link(NAME), { waitUntil: 'commit' }); // WebKit holds the page's `load` until that file comes
  await halfway;
  await two.waitForTimeout(500);
  await addStored(one, 'Enquanto abria');
  free();
  await expect(node(two, 'Servidores Git')).toBeVisible();
  await addStored(two, 'Assim que abriu');
  await expectInAll([one, two], ['Enquanto abria', 'Assim que abriu']);
});

test('a first tab stuck for longer than the second one waits takes the copy that one made', async ({ context }) => {
  const one = await context.newPage(), two = await context.newPage();
  const { free, halfway } = await stopHalfway(one, false);
  const first = one.goto(link(NAME));
  await halfway;
  await two.goto(link(NAME));
  await expect(nodes(two)).toHaveCount(8, { timeout: 15_000 });
  await addStored(two, 'Sem esperar');
  free();
  await first;
  await expect(node(one, 'Sem esperar')).toBeVisible();
  await addStored(one, 'Quando andou');
  await expectInAll([one, two], ['Sem esperar', 'Quando andou']);
});

test('with the network stopped, the opening screen leaves by itself; what is behind the link cannot be changed', async ({ page }) => {
  let arrive = () => {};
  const slow = new Promise<void>((done) => { arrive = done; });
  await page.route('**/posts/*.json', async (route) => { await slow; await route.continue(); });
  await page.goto(link(NAME));
  await expect(page.getByText('Abrindo workspace…')).toBeVisible();
  // Some seconds later the editor is there, with the example in it.
  await expect(nodes(page).first()).toBeVisible({ timeout: 10_000 });
  const add = (await page.getByRole('button', { name: 'Adicionar nó (N)', includeHidden: true }).boundingBox())!;
  const before = await readFile(page, 'diagrams/exemplo.strukt.json');
  // A version published meanwhile: its notice, with a button, is behind the cover too.
  await page.route('**/app/**', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace(/assets\/app-[\w-]+\.js/, 'assets/app-nova.js') });
  });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText('Há uma versão nova do Joinlet.')).toBeAttached();
  await page.mouse.click(add.x + add.width / 2, add.y + add.height / 2);
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
  await page.keyboard.press('n');
  await page.waitForTimeout(1500); // longer than a save takes to leave
  expect(await readFile(page, 'diagrams/exemplo.strukt.json')).toBe(before);
  arrive();
  await expect(nodes(page)).toHaveCount(8);
  await expect(page.getByText('Abrindo workspace…')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Recarregar', exact: true })).toBeVisible();
});

for (const [part, files] of [['diagram', '**/posts/*.json'], ['code', '**/assets/PostLink-*.js']] as const) test(`a visitor to whom the ${part} of the link never comes is told, and can use the app`, async ({ page }) => {
  test.setTimeout(60_000);
  await page.route(files, () => {});
  await page.goto(link(NAME), { waitUntil: 'commit' });
  await expect(page.getByText(NOT_DOWNLOADED)).toBeVisible({ timeout: 20_000 });
  await nodes(page).first().click();
  await expect(nodes(page).first()).toHaveClass(/selected/);
});

test('a server that never answers as the app opens is said too, and trying again opens the link', async ({ page }) => {
  test.setTimeout(60_000);
  await page.route('**/api/remote/session', () => {}, { times: 1 });
  await page.goto(link(NAME));
  await page.getByRole('button', { name: 'Tentar de novo' }).click({ timeout: 30_000 });
  await expect(nodes(page)).toHaveCount(8);
  await expect(page.getByText(TITLE, { exact: true }).first()).toBeVisible();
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
  await expect(page.getByText(NOT_DOWNLOADED)).toBeVisible();
  await page.goto(link(NAME));
  await expect(nodes(page)).toHaveCount(8);
  expect(asked).toEqual(['desvio', NAME].flatMap((name) => [`${origin}/posts/${name}.json`, `${origin}/posts/${name}.layout.json`]));
});

// 664 is the same phone with the browser's bars up.
for (const height of [780, 664]) test.describe(`a phone of 390 by ${height}`, () => {
  test.use({ viewport: { width: 390, height }, hasTouch: true, isMobile: true });

  // As in production, where a first visit is asked about metrics: the card covers a third of the screen.
  test.beforeEach(async ({ page }) => {
    await page.route('**/app/?post=*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace('<head>', '<head><meta name="joinlet-analytics" content="/telemetry"><meta name="joinlet-analytics-source" content="editor">') });
    });
    await page.route('**/telemetry/**', (route) => route.fulfill({ json: { version: 2, consent: null } }));
  });
  const question = (page: Page) => page.getByRole('button', { name: 'Permitir métricas' });
  const firstVisit = (page: Page) => page.getByText('Este workspace fica salvo apenas neste navegador.');

  test('shows the whole diagram as it opens, with nothing over it', async ({ page }) => {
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
    await expect(question(page)).toHaveCount(0);
    await node(page, 'Servidores Git').tap();
    await expect(question(page)).toBeVisible();
    await expect(firstVisit(page)).toBeVisible();
  });

  test('a link to no diagram says so until there was time to read it, even if the screen is touched', async ({ page }) => {
    await page.goto(link('nao-existe'));
    await expect(page.getByText(MISSING)).toBeVisible();
    await expect(page).not.toHaveURL(/post=/);
    for (let taps = 0; taps < 3; taps++) {
      await page.touchscreen.tap(195, 300);
      await page.waitForTimeout(700);
      const { x, y, width, height } = (await page.getByText(MISSING).boundingBox())!;
      expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.textContent, [x + width / 2, y + height / 2])).toBe(MISSING);
    }
    await expect(page.getByText(MISSING)).toHaveCount(0);
    await expect(question(page)).toBeVisible();
    await expect(firstVisit(page)).toBeVisible();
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
