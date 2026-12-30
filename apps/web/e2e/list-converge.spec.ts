import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// Its tests do not depend on each other: CI may split this file between parts (see ci.yml).
test.describe.configure({ mode: 'parallel' });

// The one list every tab and agent writes: what was created and not deleted stays in it, and nothing else.
let server: ChildProcess;
let origin: string;
test.beforeAll(async () => {
  server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1' },
  });
  let errors = '';
  server.stderr!.on('data', chunk => { errors += chunk; });
  origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(errors || 'Hosted fixture did not start.')), 15_000);
    server.stdout!.once('data', chunk => { clearTimeout(timer); resolve(String(chunk).trim()); });
    server.once('exit', code => { clearTimeout(timer); reject(Error(`Fixture exited ${code}: ${errors}`)); });
  });
});
test.afterAll(async () => {
  if (server && server.exitCode === null && !server.killed) { server.kill('SIGTERM'); await new Promise(done => server.once('exit', done)); }
});

const nav = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
const row = (page: Page, title: string) => nav(page).getByRole('button', { name: title, exact: true });

async function signUp(page: Page) {
  const password = randomUUID();
  // One address per account: the sign-up limit is per address and this file makes many.
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await page.getByRole('button', { name: 'Criar uma conta' }).click();
  await page.getByLabel('E-mail', { exact: true }).fill(`${randomUUID()}@example.test`);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByLabel('Confirmar senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Criar conta', exact: true }).click();
  await expect(nav(page)).toBeVisible();
}

/** The workspace as the host stores it, and writes made the way another client would make them. */
async function host(page: Page) {
  const session = await (await page.request.get(`${origin}/api/remote/session`)).json() as { repo: string; csrf: string };
  const read = async (path: string) => (await (await page.request.get(`${origin}/api/remote/workspace?repo=${encodeURIComponent(session.repo)}&path=${encodeURIComponent(path)}`)).json()).text as string | null;
  const post = (body: object) => page.request.post(`${origin}/api/remote/workspace`, { headers: { 'x-strukt-csrf': session.csrf, origin }, data: { repo: session.repo, ...body } });
  const manifest = async () => JSON.parse((await read('strukt.json'))!) as { diagrams: { slug: string; title: string }[]; docs: { slug: string; title: string }[] };
  const add = async (slug: string, title: string, text: string | null) => {
    const before = (await read('strukt.json'))!, next = JSON.parse(before);
    next.docs.push({ slug, title });
    const response = await post({ changes: [{ path: 'strukt.json', text: JSON.stringify(next, null, 2) + '\n', expected: before }, ...(text === null ? [] : [{ path: `docs/${slug}.md`, text, expected: null }])] });
    expect(response.status()).toBe(200);
  };
  /** What an agent does: a new item, its file and its manifest entry, in one write. */
  const create = async (kind: 'diagrams' | 'docs' | 'sketches', path: string, slug: string, title: string, text: string) => {
    const before = (await read('strukt.json'))!, next = JSON.parse(before);
    next[kind].push({ slug, title });
    expect((await post({ changes: [{ path: 'strukt.json', text: JSON.stringify(next, null, 2) + '\n', expected: before }, { path, text, expected: null }] })).status()).toBe(200);
  };
  return { read, post, manifest, add, create };
}

const reload = async (page: Page) => { await page.reload(); await expect(nav(page)).toBeVisible(); };
async function createNamed(page: Page, kind: string, title: string) {
  await nav(page).getByRole('button', { name: `Novo ${kind}` }).click();
  await page.getByRole('textbox', { name: `Nome do ${kind}` }).fill(title);
  await page.keyboard.press('Enter');
}

test("another person's item stays listed when two items are created right after it", async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  // The tab is slow to look at the list and to read the new file: the other item is still loading when it saves again.
  await page.route(url => url.searchParams.get('path') === 'docs/deles.md', async route => { await new Promise(done => setTimeout(done, 3000)); await route.fallback().catch(() => {}); });
  await page.route(url => url.pathname === '/api/remote/revision', route => route.abort());
  await cloud.create('docs', 'docs/deles.md', 'deles', 'Deles', '# Deles\n');
  await createNamed(page, 'documento', 'Um');
  await createNamed(page, 'documento', 'Dois');
  await page.waitForTimeout(8000);
  expect((await cloud.manifest()).docs.map(item => item.slug).sort()).toEqual(['deles', 'dois', 'um']);
  await expect(row(page, 'Deles')).toBeVisible();
});

test('an item the tab learnt about and another person deleted does not come back with the next creation', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await cloud.create('docs', 'docs/deles.md', 'deles', 'Deles', '# Deles\n');
  await expect(row(page, 'Deles')).toBeVisible({ timeout: 30_000 });
  // From here the tab does not look at the list again before it creates.
  await page.route(url => url.searchParams.get('path') === 'strukt.json', route => route.request().method() === 'GET' ? route.abort() : route.fallback());
  const list = (await cloud.read('strukt.json'))!;
  const without = JSON.stringify({ ...JSON.parse(list), docs: [] }, null, 2) + '\n';
  expect((await cloud.post({ changes: [{ path: 'strukt.json', text: without, expected: list }, { path: 'docs/deles.md', text: null, expected: '# Deles\n' }] })).status()).toBe(200);
  await createNamed(page, 'documento', 'Meu');
  await page.unroute(url => url.searchParams.get('path') === 'strukt.json');
  await expect(row(page, 'Deles')).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(3000);
  expect((await cloud.manifest()).docs.map(item => item.slug)).toEqual(['meu']);
});

async function itemAction(page: Page, title: string, action: string) {
  await row(page, title).hover();
  await nav(page).getByRole('button', { name: `Ações de ${title}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}
// Kept here, apart from cloud-delete: together with cloud-close they filled one CI part's 15 minutes.
async function lag(page: Page, ms: number) {
  await page.route('**/api/**', async route => { await new Promise(done => setTimeout(done, ms)); await route.fallback().catch(() => {}); });
  await page.routeWebSocket(/\/api\/collaboration/, ws => {
    const server = ws.connectToServer();
    ws.onMessage(message => setTimeout(() => server.send(message), ms));
    server.onMessage(message => setTimeout(() => ws.send(message), ms));
  });
}
const KINDS = {
  documento: { button: 'Novo documento', field: /documento/i },
  diagrama: { button: 'Novo diagrama', field: /diagrama/i },
  sketch: { button: 'Novo sketch', field: /sketch/i },
} as const;
const broken = (page: Page) => page.getByText(/Este item foi excluído|Falha na colaboração/);

for (const [kind, ms, pause] of [['documento', 200, 2000], ['documento', 1200, 2000], ['documento', 200, 3500], ['diagrama', 200, 2000], ['diagrama', 1200, 2000], ['sketch', 200, 2000]] as const) test(`undo with the ${kind} open brings it back ready to edit, also in another tab (${ms} ms, undone after ${pause} ms)`, async ({ page, context }) => {
  test.setTimeout(90_000);
  await signUp(page);
  const cloud = await host(page);
  await nav(page).getByRole('button', { name: KINDS[kind].button, exact: true }).click();
  await page.getByRole('textbox', { name: KINDS[kind].field }).first().fill('Aberto');
  await page.keyboard.press('Enter');
  const listed = async () => Object.values(await cloud.manifest()).flatMap(list => Array.isArray(list) ? list.map(item => item.title) : []);
  await expect.poll(listed).toContain('Aberto');
  const edit = async (tab: Page, text: string) => {
    if (kind === 'documento') {
      await tab.locator('.cm-content').first().click();
      await tab.keyboard.type(text);
      await expect.poll(async () => cloud.read(`docs/${(await cloud.manifest()).docs[0]!.slug}.md`), { timeout: 30_000 }).toContain(text);
    }
    if (kind === 'diagrama') {
      const nodes = tab.locator('.react-flow__node'), add = tab.getByRole('button', { name: 'Adicionar nó (N)' });
      await expect(add).toBeEnabled({ timeout: 30_000 }); // enabled only once the room's state is here
      const before = await nodes.count();
      await add.click();
      await expect(nodes).toHaveCount(before + 1);
      const path = `diagrams/${(await cloud.manifest()).diagrams.at(-1)!.slug}.layout.json`;
      await expect.poll(async () => Object.keys(JSON.parse((await cloud.read(path))!).nodes ?? {}).length, { timeout: 30_000 }).toBe(before + 1);
    }
  };
  const other = await context.newPage();
  await lag(page, ms);
  await lag(other, ms);
  await other.goto(`${origin}/app/?lang=pt-BR`);
  await row(other, 'Aberto').click();
  await edit(other, 'antes ');

  await row(page, 'Aberto').click();
  await itemAction(page, 'Aberto', 'Excluir');
  await page.waitForTimeout(pause);
  await page.getByRole('button', { name: /^Desfazer/ }).click();
  await expect.poll(listed, { timeout: 30_000 }).toContain('Aberto');
  await page.waitForTimeout(5000);
  await expect(broken(page)).toHaveCount(0);
  await edit(page, 'depois ');
  await row(other, 'Aberto').click();
  await expect(broken(other)).toHaveCount(0);
  await edit(other, 'outra ');
});

// Three tabs and an agent creating, renaming, moving and deleting in a drawn order: a seed repeats its order.
for (const seed of (process.env.JOINLET_SEEDS ?? '1,2').split(',').map(Number)) test(`three tabs and an agent end with one same list, seed ${seed}`, async ({ page, context }) => {
  test.setTimeout(150_000);
  let state = seed;
  const random = (below: number) => { state = (state * 48271) % 2147483647; return state % below; };
  await signUp(page);
  const cloud = await host(page);
  const failed: number[] = [];
  context.on('response', response => { if (response.url().includes('/api/remote/') && response.status() >= 500) failed.push(response.status()); });
  const start = (await cloud.read('strukt.json'))!;
  expect((await cloud.post({ path: 'strukt.json', text: JSON.stringify({ ...JSON.parse(start), folders: { docs: ['Destino'] } }, null, 2) + '\n', expected: start })).status()).toBe(200);
  await reload(page);
  const tabs = [page, await context.newPage(), await context.newPage()];
  for (const tab of tabs.slice(1)) { await tab.goto(`${origin}/app/?lang=pt-BR`); await expect(nav(tab)).toBeVisible(); }

  /** slug → title of what someone created and nobody deleted. */
  const alive = new Map<string, string>();
  const log: string[] = [];
  let made = 0;
  const agent = async (kind: string, slug: string, title: string) => {
    for (;;) {
      const list = (await cloud.read('strukt.json'))!, next = JSON.parse(list);
      const entry = next.docs.find((item: { slug: string }) => item.slug === slug);
      const files: object[] = [];
      if (kind === 'create') { next.docs.push({ slug, title }); files.push({ path: `docs/${slug}.md`, text: `# ${title}\n`, expected: null }); }
      else if (!entry) return false;
      else if (kind === 'rename') entry.title = title;
      else if (kind === 'move') entry.folder = 'Destino';
      else { next.docs = next.docs.filter((item: { slug: string }) => item.slug !== slug); files.push({ path: `docs/${slug}.md`, text: null, expected: await cloud.read(`docs/${slug}.md`) }); }
      const response = await cloud.post({ merges: true, changes: [{ path: 'strukt.json', text: JSON.stringify(next, null, 2) + '\n', expected: list }, ...files] });
      if (response.status() === 200) return true;
      expect(response.status()).toBe(409);
    }
  };
  const person = async (tab: Page, kind: string, title: string, renamed: string) => {
    if (kind === 'create') { await createNamed(tab, 'documento', title); return true; }
    try {
      await row(tab, title).click({ button: 'right', timeout: 1000 });
      await tab.getByRole('menuitem', { name: kind === 'rename' ? 'Renomear' : kind === 'move' ? 'Destino' : 'Excluir', exact: true }).click({ timeout: 1000 });
      if (kind === 'rename') {
        await tab.getByRole('textbox', { name: 'Renomear documento' }).fill(renamed, { timeout: 1000 });
        await tab.keyboard.press('Enter');
      }
      return true;
    } catch { await tab.keyboard.press('Escape'); return false; } // not on this tab yet, or gone while being acted on
  };

  for (let step = 0; step < 24; step++) {
    const who = random(4), items = [...alive];
    const kind = items.length < 2 ? 'create' : ['create', 'create', 'rename', 'move', 'delete'][random(5)]!;
    const [slug, title] = kind === 'create' ? [`t${++made}`, `T${made}`] : items[random(items.length)]!;
    const renamed = `${title.split('-')[0]}-${step}`;
    const done = who === 3 ? await agent(kind, slug, kind === 'rename' ? renamed : title) : await person(tabs[who]!, kind, title, renamed);
    log.push(`${who === 3 ? 'agent' : `tab ${who}`} ${kind} ${title}${done ? '' : ' (skipped)'}`);
    if (done) {
      if (kind === 'delete') alive.delete(slug);
      else if (kind === 'create') alive.set(slug, title);
      else if (kind === 'rename') alive.set(slug, renamed);
    }
    await page.waitForTimeout([0, 100, 300, 1500, 6000][random(5)]!);
  }

  const story = log.join('; ');
  await page.waitForTimeout(12_000);
  const docs = async () => (JSON.parse((await cloud.read('strukt.json'))!) as { docs: { slug: string; title: string }[] }).docs;
  expect((await docs()).map(item => item.slug).sort(), story).toEqual([...alive.keys()].sort());
  for (const slug of alive.keys()) expect(await cloud.read(`docs/${slug}.md`), `${slug}: ${story}`).not.toBeNull();
  const titles = (await docs()).map(item => item.title).sort();
  for (const [index, tab] of tabs.entries()) {
    await expect.poll(async () => (await nav(tab).getByRole('button', { name: /^Ações de T\d/, includeHidden: true }).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')!.slice('Ações de '.length)))).sort(), { message: `tab ${index}: ${story}`, timeout: 20_000 }).toEqual(titles);
  }
  expect(failed, story).toEqual([]);
});

// The save that says an item is gone, or back as it was, can read like the last one this tab wrote itself.
const LEARNT = [
  { name: 'documento', list: 'docs', path: 'docs/dois.md', text: '# Dois\n' },
  { name: 'diagrama', list: 'diagrams', path: 'diagrams/dois.strukt.json', text: JSON.stringify({ $schema: './strukt.schema.json', version: 1, nodes: [{ id: 'N' }] }, null, 2) + '\n' },
  { name: 'sketch', list: 'sketches', path: 'sketches/dois.excalidraw', text: JSON.stringify({ type: 'excalidraw', version: 2, source: 'joinlet', elements: [], appState: {}, files: {} }) },
] as const;

for (const item of LEARNT) for (const by of ['the agent', 'another tab'] as const) test(`a ${item.name} made by ${by} after this tab opened stays deleted`, async ({ page, context }) => {
  test.setTimeout(60_000);
  await signUp(page);
  const cloud = await host(page);
  await createNamed(page, 'documento', 'Um');
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(1);
  if (by === 'the agent') await cloud.create(item.list, item.path, 'dois', 'Dois', item.text);
  else {
    const other = await context.newPage();
    await other.goto(`${origin}/app/?lang=pt-BR`);
    await createNamed(other, item.name, 'Dois');
    await expect.poll(() => cloud.read(item.path)).not.toBeNull();
    await other.close();
  }
  await expect(row(page, 'Dois')).toBeVisible({ timeout: 30_000 });
  await itemAction(page, 'Dois', 'Excluir');
  await expect.poll(() => cloud.read(item.path), { timeout: 30_000 }).toBeNull();
  await expect.poll(async () => ((await cloud.manifest()) as unknown as Record<string, unknown[]>)[item.list]!.length, { timeout: 10_000 }).toBe(item.list === 'docs' ? 1 : 0);
  await reload(page);
  await expect(row(page, 'Um')).toBeVisible();
  await expect(row(page, 'Dois')).toHaveCount(0);
});

/** Another writer changes one document's entry in the list. */
async function change(cloud: Awaited<ReturnType<typeof host>>, entry: object) {
  const before = (await cloud.read('strukt.json'))!, next = JSON.parse(before);
  Object.assign(next.docs[0], entry);
  next.folders = { docs: ['Destino'] };
  expect((await cloud.post({ path: 'strukt.json', text: JSON.stringify(next, null, 2) + '\n', expected: before })).status()).toBe(200);
}
const listedDoc = async (cloud: Awaited<ReturnType<typeof host>>) => (await cloud.manifest()).docs[0] as { title: string; folder?: string };

test('renaming and moving back what another person changed is saved', async ({ page }) => {
  test.setTimeout(60_000);
  await signUp(page);
  const cloud = await host(page);
  await cloud.create('docs', 'docs/um.md', 'um', 'Um', '# Um\n');
  await change(cloud, {});
  await reload(page);
  await change(cloud, { title: 'Outro nome' });
  await expect(row(page, 'Outro nome')).toBeVisible({ timeout: 30_000 });
  await itemAction(page, 'Outro nome', 'Renomear');
  await page.getByRole('textbox', { name: 'Renomear documento' }).fill('Um');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await listedDoc(cloud)).title).toBe('Um');
  await change(cloud, { folder: 'Destino', title: 'Movido' });
  await expect(row(page, 'Movido')).toBeVisible({ timeout: 30_000 });
  await itemAction(page, 'Movido', 'Sem pasta');
  await expect.poll(async () => (await listedDoc(cloud)).folder).toBeUndefined();
});

test('undo of a deleted document this tab learnt about brings it back, and it can be deleted again', async ({ page }) => {
  test.setTimeout(60_000);
  await signUp(page);
  const cloud = await host(page);
  await cloud.create('docs', 'docs/dois.md', 'dois', 'Dois', '# Dois\n');
  await expect(row(page, 'Dois')).toBeVisible({ timeout: 30_000 });
  await itemAction(page, 'Dois', 'Excluir');
  await expect.poll(async () => (await cloud.manifest()).docs.length, { timeout: 10_000 }).toBe(0);
  await page.getByRole('button', { name: /^Desfazer/ }).click();
  await expect.poll(async () => [(await cloud.manifest()).docs.length, await cloud.read('docs/dois.md')]).toEqual([1, '# Dois\n']);
  await itemAction(page, 'Dois', 'Excluir');
  await expect.poll(async () => [(await cloud.manifest()).docs.length, await cloud.read('docs/dois.md')]).toEqual([0, null]);
});

/** The tab does not look at the list until it saves, so what another writer does is news to its save. */
async function unaware(page: Page) {
  await page.route(url => url.pathname === '/api/remote/revision', route => route.abort());
  let saving = false;
  await page.route(url => url.pathname === '/api/remote/workspace', route => {
    saving ||= route.request().method() === 'POST';
    return !saving && route.request().url().includes('strukt.json') ? route.abort() : route.fallback();
  });
}

for (const [theirs, mine] of [['rename', 'move'], ['move', 'rename']] as const) test(`a ${mine} made before the tab learnt of a ${theirs} keeps both`, async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await cloud.create('docs', 'docs/um.md', 'um', 'Um', '# Um\n');
  await change(cloud, {});
  await reload(page);
  await unaware(page);
  await change(cloud, theirs === 'rename' ? { title: 'Outro nome' } : { folder: 'Destino' });
  if (mine === 'move') await itemAction(page, 'Um', 'Destino');
  else {
    await itemAction(page, 'Um', 'Renomear');
    await page.getByRole('textbox', { name: 'Renomear documento' }).fill('Outro nome');
    await page.keyboard.press('Enter');
  }
  await expect.poll(async () => { const { title, folder } = await listedDoc(cloud); return [title, folder]; }).toEqual(['Outro nome', 'Destino']);
});

test('removing a card someone else had just moved on the Overview needs no decision', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await createNamed(page, 'documento', 'Um');
  await createNamed(page, 'documento', 'Dois');
  const cards = async () => (JSON.parse((await cloud.read('board.json')) ?? '{"cards":[]}') as { cards: { slug: string; x: number }[] }).cards;
  await expect.poll(async () => (await cards()).length).toBe(2);
  await page.route(url => url.pathname === '/api/remote/revision', route => route.abort());
  const before = (await cloud.read('board.json'))!, moved = JSON.parse(before);
  for (const card of moved.cards) card.x += 500;
  expect((await cloud.post({ path: 'board.json', text: JSON.stringify(moved, null, 2) + '\n', expected: before })).status()).toBe(200);
  await itemAction(page, 'Um', 'Excluir');
  await expect.poll(async () => (await cards()).map(card => card.slug), { timeout: 30_000 }).toEqual(['dois']);
  await expect(page.getByText('Não salvo')).toHaveCount(0);
});

test('what could not be saved while the internet was away is saved when it returns', async ({ page, context }) => {
  test.setTimeout(60_000);
  await signUp(page);
  const cloud = await host(page);
  await createNamed(page, 'documento', 'Um');
  await expect.poll(() => cloud.read('docs/um.md')).not.toBeNull();
  await context.setOffline(true);
  await itemAction(page, 'Um', 'Renomear');
  await page.getByRole('textbox', { name: 'Renomear documento' }).fill('Sem rede');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Não salvo')).toBeVisible({ timeout: 30_000 });
  await context.setOffline(false);
  await expect.poll(async () => (await listedDoc(cloud)).title, { timeout: 15_000 }).toBe('Sem rede');
});
