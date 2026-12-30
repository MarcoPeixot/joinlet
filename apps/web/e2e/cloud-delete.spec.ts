import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// Deleting in a cloud workspace against the real hosted server: what is deleted stays deleted, undo gives it back,
// and a workspace left with a listed item and no file works again.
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

let created = 0;
async function createDoc(page: Page) {
  await nav(page).getByRole('button', { name: 'Novo documento' }).click();
  await page.getByRole('textbox', { name: /documento/i }).fill(`Novo ${++created}`);
  await page.keyboard.press('Enter');
  await expect(row(page, `Novo ${created}`)).toBeVisible();
}

async function itemAction(page: Page, title: string, action: string) {
  await row(page, title).hover();
  await nav(page).getByRole('button', { name: `Ações de ${title}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}
const reload = async (page: Page) => { await page.reload(); await expect(nav(page)).toBeVisible(); };

test('a deletion is saved, and so is everything done after it', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await cloud.add('sai', 'Sai', '# Sai\n');
  await cloud.add('fica', 'Fica', '# Fica\n');
  await reload(page);

  await itemAction(page, 'Sai', 'Excluir');
  await expect.poll(async () => (await cloud.manifest()).docs.map(d => d.slug)).toEqual(['fica']);
  await createDoc(page);
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(2);
  await reload(page);
  await expect(row(page, 'Sai')).toHaveCount(0);
  await expect(row(page, 'Fica')).toBeVisible();
  expect(await cloud.read('docs/sai.md')).toBeNull();
});

test('undo gives back the whole content after the deletion was saved, also text written elsewhere', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await cloud.add('plano', 'Plano', '# Plano\n');
  await reload(page);
  // Someone else writes after this tab loaded the workspace.
  expect((await cloud.post({ path: 'docs/plano.md', text: '# Plano\n\nescrito depois\n', expected: '# Plano\n' })).status()).toBe(200);

  await itemAction(page, 'Plano', 'Excluir');
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(0);
  await page.getByRole('button', { name: /^Desfazer/ }).click();
  await expect.poll(() => cloud.read('docs/plano.md')).toBe('# Plano\n\nescrito depois\n');
  await reload(page);
  await row(page, 'Plano').click();
  await expect(page.locator('.cm-content').first()).toContainText('escrito depois');
  expect((await cloud.manifest()).docs.map(d => d.slug)).toEqual(['plano']);
});

test('a workspace with a listed item and no file says which one, and saves again', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await cloud.add('perdido', 'Perdido', null);
  await reload(page);
  await expect(page.getByText(/Conteúdo não encontrado.*Perdido/)).toBeVisible();

  await createDoc(page);
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(2);
  await itemAction(page, 'Perdido', 'Excluir');
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(1);
});

test('a revision conflict answers 409, and the tab merges the other change instead of stopping', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  expect((await cloud.post({ merges: true, changes: [{ path: 'board.json', text: '{}', expected: 'stale' }] })).status()).toBe(409);
  // Removing what is already gone is not a conflict: tabs loaded before this fix send exactly this.
  expect((await cloud.post({ changes: [{ path: 'docs/nada.md', text: null, expected: 'old text' }] })).status()).toBe(200);

  const before = (await cloud.read('board.json'))!, board = JSON.parse(before);
  board.cards.push({ id: 'n-other', kind: 'note', x: 900, y: 900, w: 200, h: 160, text: 'from someone else' });
  expect((await cloud.post({ path: 'board.json', text: JSON.stringify(board), expected: before })).status()).toBe(200);

  await createDoc(page);
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(1);
  const slug = (await cloud.manifest()).docs[0]!.slug;
  await expect.poll(() => cloud.read('board.json')).toContain(`doc:${slug}`);
  expect(await cloud.read('board.json')).toContain('from someone else');
  // The next save must not write this tab's older board over the merge.
  await createDoc(page);
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(2);
  await expect.poll(() => cloud.read('board.json')).toContain((await cloud.manifest()).docs[1]!.slug);
  expect(await cloud.read('board.json')).toContain('from someone else');
});

async function createNamed(page: Page, kind: string, title: string) {
  await nav(page).getByRole('button', { name: `Novo ${kind}` }).click();
  await page.getByRole('textbox', { name: `Nome do ${kind}` }).fill(title);
  await page.keyboard.press('Enter');
}
const diagram = (node: string) => JSON.stringify({ $schema: './strukt.schema.json', version: 1, nodes: [{ id: node }] }, null, 2) + '\n';
const sketch = (id: string) => JSON.stringify({ type: 'excalidraw', version: 2, source: 'joinlet', elements: [{ id, type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }], appState: {}, files: {} });
const cases = [
  { kind: 'diagram', title: 'diagrama', folder: 'diagrams', path: (slug: string) => `diagrams/${slug}.strukt.json`, body: diagram('DoAgente') },
  { kind: 'doc', title: 'documento', folder: 'docs', path: (slug: string) => `docs/${slug}.md`, body: '# DoAgente\n' },
  { kind: 'sketch', title: 'sketch', folder: 'sketches', path: (slug: string) => `sketches/${slug}.excalidraw`, body: sketch('DoAgente') },
] as const;

for (const item of cases) test(`creating a ${item.kind} never touches one of the same name the tab has not seen yet`, async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  // Another writer creates it; the tab's manifest poll is held, so it cannot know.
  await page.route(url => url.pathname === '/api/remote/revision', route => route.abort());
  await cloud.create(item.folder, item.path('mesmo'), 'mesmo', 'Mesmo', item.body);
  await createNamed(page, item.title, 'Mesmo');
  await expect.poll(async () => (await cloud.manifest())[item.folder].map(entry => entry.slug).sort()).toEqual(['mesmo', 'mesmo-2']);
  expect(await cloud.read(item.path('mesmo'))).toContain('DoAgente');
  expect(await cloud.read(item.path('mesmo-2'))).not.toContain('DoAgente');
});

test('two tabs creating documents of one name keep both and both go on saving', async ({ page, context }) => {
  await signUp(page);
  const cloud = await host(page);
  const other = await context.newPage();
  await other.goto(`${origin}/app/?lang=pt-BR`);
  await expect(nav(other)).toBeVisible();
  await createNamed(page, 'documento', 'Ata');
  await createNamed(other, 'documento', 'Ata');
  await expect.poll(async () => (await cloud.manifest()).docs.map(d => d.slug).sort()).toEqual(['ata', 'ata-2']);
  await createNamed(other, 'documento', 'Depois');
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(3);
});

for (const item of cases) test(`undo of a deleted ${item.kind} gives back what someone else wrote after this tab loaded`, async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  const old = item.body.replace('DoAgente', 'Antigo'), newer = item.body.replace('DoAgente', 'MaisNovo');
  await cloud.create(item.folder, item.path('item'), 'item', 'Item', old);
  await cloud.add('outro', 'Outro', '# Outro\n');
  await reload(page);
  // The tab shows another document: the item is loaded, and no room of it is open.
  await row(page, 'Outro').click();
  await expect(page.locator('.cm-content').first()).toContainText('Outro');
  expect((await cloud.post({ path: item.path('item'), text: newer, expected: old })).status()).toBe(200);
  await itemAction(page, 'Item', 'Excluir');
  await expect(page.getByText(/Tinha mudanças de outra pessoa/)).toBeVisible();
  await expect.poll(async () => cloud.read(item.path('item'))).toBeNull();
  await page.getByRole('button', { name: /^Desfazer/ }).click();
  await expect.poll(() => cloud.read(item.path('item'))).toContain('MaisNovo');
});

test('undo never writes over a file that exists again', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await cloud.add('nota', 'Nota', '# antiga\n');
  await reload(page);
  await itemAction(page, 'Nota', 'Excluir');
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(0);
  expect((await cloud.post({ path: 'docs/nota.md', text: '# recriada\n', expected: null })).status()).toBe(200);
  await page.getByRole('button', { name: /^Desfazer/ }).click();
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(1);
  await expect(row(page, 'Nota')).toBeVisible();
  expect(await cloud.read('docs/nota.md')).toBe('# recriada\n');
});

test('a tab loaded before this change works with this server: it can delete, and is never told to retry over another change', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await cloud.add('velho', 'Velho', '# Velho\n');
  // Its deletion: the file is removed, then the batch repeats the removal with the old text as expected.
  expect((await cloud.post({ path: 'docs/velho.md', remove: true, expected: '# Velho\n' })).status()).toBe(200);
  const before = (await cloud.read('strukt.json'))!, next = JSON.parse(before);
  next.docs = [];
  expect((await cloud.post({ changes: [{ path: 'docs/velho.md', text: null, expected: '# Velho\n' }, { path: 'strukt.json', text: JSON.stringify(next, null, 2) + '\n', expected: before }] })).status()).toBe(200);
  expect((await cloud.manifest()).docs).toEqual([]);
  // A stale write from it is refused the way it was before (500), so it does not merge the manifest and write again.
  expect((await cloud.post({ changes: [{ path: 'board.json', text: '{}', expected: 'stale' }] })).status()).toBe(500);
});

/** The tab loses one kind of request to the host; the test's own requests keep working. */
async function cut(page: Page, which: (method: string, path: string | null) => boolean) {
  const match = (url: URL) => url.pathname === '/api/remote/workspace';
  await page.route(match, route => which(route.request().method(), new URL(route.request().url()).searchParams.get('path')) ? route.abort() : route.fallback());
  return () => page.unroute(match);
}
const offline = () => true;
const reads = (_: string, path: string | null) => path === 'docs/ata.md';
const writes = (method: string) => method === 'POST';
const unsaved = (page: Page) => page.getByRole('button', { name: 'Tentar de novo' });
async function withDoc(page: Page) {
  await signUp(page);
  const cloud = await host(page);
  await cloud.add('ata', 'Ata', '# Ata\n\nconteúdo\n');
  await reload(page);
  return cloud;
}
async function stored(page: Page, cloud: Awaited<ReturnType<typeof host>>) {
  await expect.poll(async () => [(await cloud.manifest()).docs.map(d => d.slug), await cloud.read('docs/ata.md')], { timeout: 15_000 }).toEqual([['ata'], '# Ata\n\nconteúdo\n']);
  await reload(page);
  await expect(row(page, 'Ata')).toBeVisible();
}

for (const [name, which] of [['the file read', reads], ['everything', offline]] as const) test(`undo that cannot read (${name}) keeps the offer and loses nothing`, async ({ page }) => {
  const cloud = await withDoc(page);
  await itemAction(page, 'Ata', 'Excluir');
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(0);
  const back = await cut(page, which);
  await page.getByRole('button', { name: /^Desfazer/ }).last().click();
  await expect(page.getByText(/Não foi possível desfazer agora/)).toBeVisible();
  await expect(row(page, 'Ata')).toHaveCount(0);
  await back();
  await page.getByRole('button', { name: /^Desfazer/ }).last().click();
  await stored(page, cloud);
});

test('undo that cannot write shows "Não salvo" and stores the item when the network is back', async ({ page }) => {
  const cloud = await withDoc(page);
  await itemAction(page, 'Ata', 'Excluir');
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(0);
  const back = await cut(page, writes);
  await page.getByRole('button', { name: /^Desfazer/ }).last().click();
  await expect(unsaved(page)).toBeVisible({ timeout: 15_000 });
  await back();
  await unsaved(page).click();
  await stored(page, cloud);
});

test('a deletion that cannot read deletes nothing', async ({ page }) => {
  const cloud = await withDoc(page);
  const back = await cut(page, reads);
  await itemAction(page, 'Ata', 'Excluir');
  await expect(page.getByText(/Sem conexão com o servidor/).first()).toBeVisible();
  await expect(row(page, 'Ata')).toBeVisible();
  await back();
  await stored(page, cloud);
});

test('a deletion that cannot write never leaves a listed item without its file', async ({ page }) => {
  const cloud = await withDoc(page);
  const back = await cut(page, writes);
  await itemAction(page, 'Ata', 'Excluir');
  await expect(unsaved(page)).toBeVisible({ timeout: 15_000 });
  expect(await cloud.read('docs/ata.md')).toContain('conteúdo');
  expect((await cloud.manifest()).docs.length).toBe(1);
  await back();
  await unsaved(page).click();
  await expect.poll(async () => [(await cloud.manifest()).docs.length, await cloud.read('docs/ata.md')]).toEqual([0, null]);
});

for (const [name, which] of [['the file read', reads], ['the file write', writes], ['everything', offline]] as const) test(`creating without network (${name}) keeps the item and its name, and never writes over another`, async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  // Another writer takes the name: before the tab asks when it can still write, after when it cannot.
  const other = () => cloud.create('docs', 'docs/ata-de-reuniao.md', 'ata-de-reuniao', 'Ata de Reunião', '# de outra pessoa\n');
  if (which === reads) { await page.route(url => url.pathname === '/api/remote/revision', route => route.abort()); await other(); }
  const back = await cut(page, which === reads ? (_, path) => !!path?.startsWith('docs/ata-de-reuniao') : which);
  await createNamed(page, 'documento', 'Ata de Reunião');
  await expect(row(page, 'Ata de Reunião')).toBeVisible();
  if (which !== reads) await other();
  await back();
  if (await unsaved(page).isVisible()) await unsaved(page).click();
  await expect.poll(async () => (await cloud.manifest()).docs.length, { timeout: 15_000 }).toBe(2);
  expect(await cloud.read('docs/ata-de-reuniao.md')).toBe('# de outra pessoa\n');
  const mine = (await cloud.manifest()).docs.find(d => d.slug !== 'ata-de-reuniao')!;
  expect(await cloud.read(`docs/${mine.slug}.md`)).toContain('# Ata de Reunião');
});

test('a new document is titled as typed', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await createNamed(page, 'documento', 'Ata de Reunião');
  await expect.poll(() => cloud.read('docs/ata-de-reuniao.md')).toContain('# Ata de Reunião');
});

for (const tried of [true, false]) test(`undo after a deletion the host applied and never confirmed brings the item back${tried ? ', also after a try without network' : ''}`, async ({ page }) => {
  const cloud = await withDoc(page);
  const match = (url: URL) => url.pathname === '/api/remote/workspace';
  let offlineNow = false;
  await page.route(match, async route => {
    if (offlineNow) return route.abort();
    if (route.request().method() !== 'POST') return route.fallback();
    offlineNow = true; // the host applies it, the answer is lost, and the network stays down
    await route.fetch();
    await route.abort();
  });
  await itemAction(page, 'Ata', 'Excluir');
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(0);
  // The automatic retries are over, so none of them can confirm the deletion for the tab later.
  await expect(unsaved(page)).toBeVisible({ timeout: 15_000 });
  if (tried) {
    await page.getByRole('button', { name: /^Desfazer/ }).last().click();
    await expect(page.getByText(/Não foi possível desfazer agora/)).toBeVisible();
  }
  await page.unroute(match);
  await page.getByRole('button', { name: /^Desfazer/ }).last().click();
  await stored(page, cloud);
});

const kept = /mudou enquanto você excluía/;
for (const delayed of [false, true]) test(`what is written while a document is being deleted is kept${delayed ? ', also when the deletion only reaches the host later' : ''}`, async ({ page }) => {
  const cloud = await withDoc(page);
  const newer = '# Ata\n\nescrito pelo agente\n';
  const agent = async () => expect((await cloud.post({ path: 'docs/ata.md', text: newer, expected: '# Ata\n\nconteúdo\n' })).status()).toBe(200);
  const match = (url: URL) => url.pathname === '/api/remote/workspace';
  let posted = false;
  await page.route(match, async route => {
    if (route.request().method() !== 'POST' || posted) return route.fallback();
    if (delayed) return route.abort();
    posted = true;
    await agent();
    await route.fallback();
  });
  await itemAction(page, 'Ata', 'Excluir');
  if (delayed) {
    await expect(unsaved(page)).toBeVisible({ timeout: 15_000 });
    await agent();
    // The offer ends (and reads the file) before the deletion is tried again.
    await page.waitForTimeout(9_000);
    await page.unroute(match);
    await unsaved(page).click();
  }
  await expect(page.getByText(kept)).toBeVisible({ timeout: 15_000 });
  await expect(row(page, 'Ata')).toBeVisible();
  await expect.poll(async () => [(await cloud.manifest()).docs.map(d => d.slug), await cloud.read('docs/ata.md')], { timeout: 15_000 }).toEqual([['ata'], newer]);
  await reload(page);
  await row(page, 'Ata').click();
  await expect(page.locator('.cm-content').first()).toContainText('escrito pelo agente');
});

test('an item created without network can be deleted without network', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  const back = await cut(page, offline);
  await createNamed(page, 'documento', 'Rascunho');
  await expect(row(page, 'Rascunho')).toBeVisible();
  await itemAction(page, 'Rascunho', 'Excluir');
  await expect(row(page, 'Rascunho')).toHaveCount(0);
  await expect(page.getByText(/fetch/i)).toHaveCount(0);
  await back();
  if (await unsaved(page).isVisible()) await unsaved(page).click();
  await createNamed(page, 'documento', 'Depois');
  await expect.poll(async () => (await cloud.manifest()).docs.map(d => d.title)).toEqual(['Depois']);
});

test('two people rewriting one note keep both versions, and the rest goes on being saved', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  const before = (await cloud.read('board.json'))!, board = JSON.parse(before);
  board.cards.push({ id: 'n-nota', kind: 'note', x: 40, y: 40, w: 220, h: 180, text: 'original' });
  expect((await cloud.post({ path: 'board.json', text: JSON.stringify(board, null, 2) + '\n', expected: before })).status()).toBe(200);
  await reload(page);
  await nav(page).getByRole('button', { name: 'Overview', exact: true }).click();
  const notes = page.getByRole('textbox', { name: 'Texto da nota' });
  await expect(notes).toHaveValue('original');
  const stored = (await cloud.read('board.json'))!;
  expect((await cloud.post({ path: 'board.json', text: stored.replace('original', 'da outra pessoa'), expected: stored })).status()).toBe(200);
  await notes.fill('a minha');
  await expect(notes).toHaveCount(2, { timeout: 15_000 });
  const texts = async () => (JSON.parse((await cloud.read('board.json'))!).cards as { kind: string; text?: string }[]).filter(c => c.kind === 'note').map(c => c.text).sort();
  await expect.poll(texts).toEqual(['a minha', 'da outra pessoa']);
  await expect(unsaved(page)).toHaveCount(0);
  // The browser's own undo does not know the text was swapped: it must not mix the two.
  await notes.first().focus(); // the note that was typed in, now showing the other text
  await page.keyboard.press('ControlOrMeta+z');
  expect(await notes.evaluateAll(list => list.map(note => (note as HTMLTextAreaElement).value).sort())).toEqual(['a minha', 'da outra pessoa']);
  await createNamed(page, 'documento', 'Depois');
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(1);
  expect(await texts()).toEqual(['a minha', 'da outra pessoa']);
});

for (const [name, status, failures] of [['cut', 0, 1], ['500', 500, 1], ['cut twice', 0, 2]] as const) test(`undo keeps the item listed when its first save fails (${name}) after an unconfirmed deletion`, async ({ page }) => {
  const cloud = await withDoc(page);
  const match = (url: URL) => url.pathname === '/api/remote/workspace';
  let offlineNow = false;
  await page.route(match, async route => {
    if (offlineNow) return route.abort();
    if (route.request().method() !== 'POST') return route.fallback();
    offlineNow = true; // the host applies it, the answer is lost, and the network stays down
    await route.fetch();
    await route.abort();
  });
  await itemAction(page, 'Ata', 'Excluir');
  await expect.poll(async () => (await cloud.manifest()).docs.length).toBe(0);
  await expect(unsaved(page)).toBeVisible({ timeout: 15_000 });
  await page.unroute(match);
  // The network is back, but the next writes fail while reads work.
  let left: number = failures;
  await page.route(match, route => route.request().method() === 'POST' && left-- > 0 ? (status ? route.fulfill({ status, json: { error: 'Workspace unavailable.' } }) : route.abort()) : route.fallback());
  await page.getByRole('button', { name: /^Desfazer/ }).last().click();
  if (failures > 1) {
    // Nothing is retried on its own any more: the item is listed, unsaved, until the person retries.
    await expect(unsaved(page)).toBeVisible({ timeout: 15_000 });
    await expect(row(page, 'Ata')).toBeVisible();
    await unsaved(page).click();
  }
  await stored(page, cloud);
});

/** Delays everything, live connection included, the way a distant or slow network does. */
const broken = (page: Page) => page.getByText(/Este item foi excluído|Falha na colaboração/);

// Creating needs the host; what the screen shows afterwards must not be lost by reloading.
test('a document asked for without network survives F5 the moment the network is back', async ({ page, context }) => {
  await signUp(page);
  const create = async (title: string) => {
    await nav(page).getByRole('button', { name: 'Novo documento', exact: true }).click();
    await nav(page).getByRole('textbox', { name: 'Nome do documento' }).fill(title);
    await page.keyboard.press('Enter');
  };
  await create('Ancora');
  const { manifest } = await host(page);
  await expect.poll(async () => (await manifest()).docs.map(item => item.title)).toContain('Ancora');
  await context.setOffline(true);
  await create('Criado offline');
  await page.waitForTimeout(5000);
  const shown = await row(page, 'Criado offline').count();
  await context.setOffline(false);
  page.on('dialog', dialog => void dialog.accept());
  await page.reload();
  await expect(row(page, 'Ancora')).toBeVisible();
  // What the screen showed stays; a creation the screen refused is said, not silently dropped.
  if (shown) {
    await expect(row(page, 'Criado offline')).toBeVisible();
    expect((await manifest()).docs.map(item => item.title)).toContain('Criado offline');
  }
  expect(shown).toBe(1);
});

test('a deletion by another person stays deleted when the file that came with it failed to load', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await cloud.add('ata', 'Ata', '# Ata\n');
  await cloud.add('outro', 'Outro', '# Outro\n');
  await reload(page);
  await expect(row(page, 'Ata')).toBeVisible();
  let failed = false;
  await page.route(url => url.searchParams.get('path') === 'docs/novo.md', route => { if (failed) return route.fallback(); failed = true; return route.abort(); });
  const before = (await cloud.read('strukt.json'))!, next = JSON.parse(before);
  next.docs = [...next.docs.filter((item: { slug: string }) => item.slug !== 'ata'), { slug: 'novo', title: 'Novo' }];
  expect((await cloud.post({ changes: [{ path: 'strukt.json', text: JSON.stringify(next, null, 2) + '\n', expected: before }, { path: 'docs/ata.md', text: null, expected: '# Ata\n' }, { path: 'docs/novo.md', text: '# Novo\n', expected: null }] })).status()).toBe(200);
  await expect.poll(() => failed, { timeout: 30_000 }).toBe(true);
  await createNamed(page, 'documento', 'Meu');
  await expect.poll(async () => (await cloud.manifest()).docs.map(item => item.slug).sort()).toEqual(['meu', 'novo', 'outro']);
  await expect(row(page, 'Novo')).toBeVisible({ timeout: 30_000 });
  await expect(row(page, 'Ata')).toHaveCount(0);
});

test('two deletions refused by the same save both come back to the list', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await cloud.add('um', 'Um', '# Um\n');
  await cloud.add('dois', 'Dois', '# Dois\n');
  await reload(page);
  const back = await cut(page, writes);
  await itemAction(page, 'Um', 'Excluir');
  await itemAction(page, 'Dois', 'Excluir');
  await expect(unsaved(page)).toBeVisible({ timeout: 15_000 });
  for (const [path, was] of [['docs/um.md', '# Um\n'], ['docs/dois.md', '# Dois\n']]) expect((await cloud.post({ path, text: `${was}mudado\n`, expected: was })).status()).toBe(200);
  await back();
  // The button goes away by itself when something else saves first.
  await unsaved(page).click({ timeout: 3000 }).catch(() => {});
  await expect(row(page, 'Um')).toBeVisible();
  await expect(row(page, 'Dois')).toBeVisible();
  await expect.poll(async () => (await cloud.manifest()).docs.map(item => item.slug).sort()).toEqual(['dois', 'um']);
  expect(await cloud.read('docs/um.md')).toContain('mudado');
  expect(await cloud.read('docs/dois.md')).toContain('mudado');
});

test('an open document deleted and given back twice in a row keeps working', async ({ page }) => {
  test.setTimeout(90_000);
  await signUp(page);
  const cloud = await host(page);
  await cloud.add('aberto', 'Aberto', '# Aberto\n');
  // The tab's looks at the list are held while the item is away, as when an undo elsewhere is quicker: only the room hears of it.
  let held = Promise.resolve(), release = () => {};
  await page.route(url => url.searchParams.get('path') === 'strukt.json', async route => { await held; await route.fallback().catch(() => {}); });
  await reload(page);
  await row(page, 'Aberto').click();
  const editor = page.locator('.cm-content').first();
  await expect(editor).toContainText('Aberto', { timeout: 30_000 });
  for (const round of [1, 2]) {
    const list = (await cloud.read('strukt.json'))!, text = (await cloud.read('docs/aberto.md'))!;
    const without = JSON.stringify({ ...JSON.parse(list), docs: [] }, null, 2) + '\n';
    held = new Promise<void>(done => { release = done; });
    expect((await cloud.post({ changes: [{ path: 'strukt.json', text: without, expected: list }, { path: 'docs/aberto.md', text: null, expected: text }] })).status()).toBe(200);
    await expect(broken(page)).not.toHaveCount(0);
    expect((await cloud.post({ changes: [{ path: 'strukt.json', text: list, expected: without }, { path: 'docs/aberto.md', text, expected: null }] })).status()).toBe(200);
    release();
    await expect(broken(page)).toHaveCount(0, { timeout: 30_000 });
    await editor.click();
    await page.keyboard.type(`volta${round} `);
    await expect.poll(() => cloud.read('docs/aberto.md'), { timeout: 30_000 }).toContain(`volta${round} `);
  }
});

test('typing in a document while the cloud reads the workspace again loses nothing and keeps the focus', async ({ page }) => {
  test.setTimeout(90_000);
  let changed = false, reading = 0, read = 0;
  await page.route('**/api/repositories', (route) => route.fulfill({ json: { connections: changed ? [{ id: 'c', kind: 'github', phase: 'ready', updatedWorkspace: 'now' }] : [] } }));
  await page.route(/\/api\/remote\/workspace\?.*all=1/, async (route) => {
    if (!changed) return route.continue();
    reading++;
    const response = await route.fetch();
    await new Promise((done) => setTimeout(done, 5000));
    await route.fulfill({ response });
    read++;
  });
  await signUp(page);
  const cloud = await host(page);
  await cloud.add('notas', 'Notas', 'base\n');
  await reload(page);
  await row(page, 'Notas').click();
  const editor = page.getByLabel('Editor do documento').locator('.cm-content');
  await expect(editor).toContainText('base');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await cloud.add('colega', 'Do colega', 'x\n');
  changed = true;
  await expect.poll(() => reading, { timeout: 15_000 }).toBeGreaterThan(0);
  const typed: string[] = [];
  while (!read) { typed.push(`t${typed.length};`); await page.keyboard.type(typed.at(-1)!, { delay: 60 }); }
  await expect(row(page, 'Do colega')).toBeVisible();
  typed.push('depois.');
  await page.keyboard.type('depois.');
  await expect(editor).toContainText(typed.join(''));
  await expect(editor).toBeFocused();
  await expect.poll(() => cloud.read('docs/notas.md'), { timeout: 20_000 }).toContain(typed.join(''));
});

test('naming a new diagram and dragging a node while the cloud reads the workspace again keeps both', async ({ page }) => {
  test.setTimeout(120_000);
  let round = 0, reading = 0, read = 0;
  await page.route('**/api/repositories', (route) => route.fulfill({ json: { connections: round ? [{ id: 'c', kind: 'github', phase: 'ready', updatedWorkspace: `v${round}` }] : [] } }));
  await page.route(/\/api\/remote\/workspace\?.*all=1/, async (route) => {
    if (!round) return route.continue();
    reading++;
    const response = await route.fetch();
    await new Promise((done) => setTimeout(done, 5000));
    await route.fulfill({ response });
    read++;
  });
  await signUp(page);
  const cloud = await host(page);
  /** A colleague writes, and the answer to the re-read it causes is held back. */
  const reread = async (slug: string, title: string) => {
    const before = reading;
    await cloud.add(slug, title, 'x\n');
    round++;
    await expect.poll(() => reading, { timeout: 30_000 }).toBeGreaterThan(before);
  };

  await reread('um', 'Colega um');
  await nav(page).getByRole('button', { name: 'Novo diagrama', exact: true }).click();
  const name = page.getByRole('textbox', { name: 'Nome do diagrama', exact: true });
  await name.fill('');
  await name.pressSequentially('Feito durante a releitura', { delay: 250 });
  expect(read, 'the first answer arrived while the name was being typed').toBeGreaterThan(0);
  await expect(name).toHaveValue('Feito durante a releitura');
  await expect(name).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row(page, 'Feito durante a releitura')).toBeVisible();
  await expect(row(page, 'Colega um')).toBeVisible({ timeout: 30_000 });

  await page.getByRole('button', { name: 'Adicionar nó (N)' }).click();
  await expect(page.locator('.strukt-label-input')).toBeFocused(); // the field mounts a moment after the click
  await page.keyboard.type('Arrastado');
  await page.keyboard.press('Enter');
  const node = page.locator('.react-flow__node').filter({ hasText: 'Arrastado' });
  const at = () => node.evaluate((e) => { const m = new DOMMatrix(getComputedStyle(e).transform); return { x: Math.round(m.m41), y: Math.round(m.m42) }; });
  await page.waitForTimeout(5000);
  const box = (await node.boundingBox())!, x = box.x + box.width / 2, y = box.y + 14;
  await reread('dois', 'Colega dois');
  const answered = read;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 40, { steps: 10 });
  const held = await at();
  await expect.poll(() => read, { timeout: 15_000 }).toBeGreaterThan(answered);
  await page.waitForTimeout(1000);
  expect(await at(), 'the node stays under the pointer').toEqual(held);
  await page.mouse.move(x + 120, y + 80, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  const dropped = await at();
  expect(dropped.x).toBeGreaterThan(held.x);
  await expect(row(page, 'Colega dois')).toBeVisible({ timeout: 40_000 });
  await page.waitForTimeout(3000);
  expect(await at()).toEqual(dropped);
  round = 0; // the page loads again as usual
  await reload(page);
  await row(page, 'Feito durante a releitura').click();
  await expect.poll(at).toEqual(dropped);
});

test('opening something else while a new diagram is still being saved stays there', async ({ page }) => {
  await signUp(page);
  const cloud = await host(page);
  await cloud.add('notas', 'Notas', 'base\n');
  await reload(page);
  let held = 0, sent = 0;
  await page.route('**/api/remote/workspace', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    held++;
    await new Promise((done) => setTimeout(done, 3000));
    await route.continue();
    sent++;
  });
  await nav(page).getByRole('button', { name: 'Novo diagrama', exact: true }).click();
  const name = page.getByRole('textbox', { name: 'Nome do diagrama', exact: true });
  await name.fill('Rede lenta');
  await page.keyboard.press('Enter');
  await expect(row(page, 'Rede lenta')).toBeVisible({ timeout: 15_000 });
  await row(page, 'Notas').click();
  const editor = page.getByLabel('Editor do documento').locator('.cm-content');
  await expect(editor).toContainText('base');
  expect(held).toBeGreaterThan(0);
  await expect.poll(async () => sent === held && (await cloud.manifest()).diagrams.some((d) => d.title === 'Rede lenta'), { timeout: 30_000 }).toBe(true);
  await page.waitForTimeout(1000);
  await expect(editor).toContainText('base');
});
