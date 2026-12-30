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
  return { read, post, manifest, add };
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
  expect((await cloud.post({ changes: [{ path: 'board.json', text: '{}', expected: 'stale' }] })).status()).toBe(409);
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
