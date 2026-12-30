import { test, expect } from '@playwright/test';
import type { Browser, BrowserContext, Page, Route } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Comments against the real cloud service (e2e/fixtures/cloudAgentBackend.ts; needs the web build), with the comment
// write itself held, refused or left unanswered in the browser.
let root: string, origin: string, seeded: { tokenA: string; loja: string }, backend: ReturnType<typeof spawn>;
const checkout = new URL('../../..', import.meta.url).pathname;

test.beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'joinlet-cloud-comments-'));
  const port = await new Promise<number>(done => { const s = createServer().listen(Number(process.env.JOINLET_CLOUD_PORT ?? 0), '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
  origin = `http://127.0.0.1:${port}`;
  backend = spawn('bun', ['apps/web/e2e/fixtures/cloudAgentBackend.ts'], { cwd: checkout, env: { ...process.env, TEST_ORIGIN: origin, TEST_DATABASE: join(root, 'remote.sqlite') }, stdio: ['ignore', 'pipe', 'pipe'] });
  backend.stderr!.on('data', chunk => process.stderr.write(chunk));
  seeded = await new Promise((done, reject) => {
    let text = ''; const timer = setTimeout(() => reject(Error('Cloud backend did not start')), 20_000);
    backend.stdout!.on('data', chunk => { text += String(chunk); if (text.includes('\n')) { clearTimeout(timer); done(JSON.parse(text.trim().split('\n')[0]!)); } });
    backend.once('exit', () => reject(Error('Cloud backend exited')));
  });
});
test.afterEach(async () => {
  if (backend.exitCode === null) { backend.kill('SIGTERM'); await new Promise(done => backend.once('exit', done)); }
  await rm(root, { recursive: true, force: true });
});

const pins = (page: Page) => page.locator('[data-comment-pin]');
const WRITE = '**/api/remote/workspace';
const isCommentWrite = (route: Route) => route.request().method() === 'POST' && (route.request().postData() ?? '').includes('"comments/');
/** Only the comment write meets `answer`; everything else goes to the server. */
const onCommentWrite = (page: Page, answer: (route: Route) => unknown) => page.route(WRITE, route => isCommentWrite(route) ? answer(route) : route.continue());
const unavailable = (route: Route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Serviço reiniciando."}' });

async function openDiagram(page: Page) {
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: /^Arquitetura/ }).first().click();
  await expect(page.locator('.react-flow__node[data-id="API"]')).toBeVisible({ timeout: 20_000 });
}
async function context(browser: Browser) {
  const made = await browser.newContext();
  await made.addInitScript(() => { localStorage.setItem('joinlet:locale', 'pt-BR'); localStorage.setItem('strukt:identity', JSON.stringify({ name: 'Dona', cid: 'dona-0000001', color: '#3972dc', named: true })); });
  return made;
}
async function asOwner(of: BrowserContext) {
  await of.addCookies([{ name: 'joinlet_session', value: seeded.tokenA, url: origin }]);
  const page = await of.newPage();
  await page.goto(origin + '/app/?lang=pt-BR');
  await openDiagram(page);
  return page;
}
async function invite(owner: Page, role: 'edit' | 'comment' | 'view'): Promise<string> {
  return owner.evaluate(async ([name]) => {
    const session = await (await fetch('/api/remote/session')).json();
    const status = await (await fetch('/api/share/invites', { method: 'POST', headers: { 'content-type': 'application/json', 'x-strukt-csrf': session.csrf }, body: JSON.stringify({ name, role: name, ttl: '1h' }) })).json();
    return status.invites.find((entry: { name: string }) => entry.name === name).url as string;
  }, [role]);
}
async function join_(of: BrowserContext, link: string) {
  const page = await of.newPage();
  await page.goto(link);
  await openDiagram(page);
  return page;
}
/** What the server holds, read with the owner's access. */
async function stored(owner: Page): Promise<{ owner: string; text: string }[]> {
  return owner.evaluate(async (repo) => {
    const body = await (await fetch(`/api/remote/workspace?repo=${repo}&path=comments/diagram-arquitetura.json`)).json();
    return body.text ? JSON.parse(body.text).threads.flatMap((thread: { messages: { owner: string; text: string }[] }) => thread.messages.map(({ owner: by, text }) => ({ owner: by, text }))) : [];
  }, seeded.loja);
}
const texts = async (owner: Page) => (await stored(owner)).map(entry => entry.text);

async function write(page: Page, text: string, node = 'API') {
  await page.getByRole('button', { name: 'Comentar (C)' }).click();
  await page.locator(`.react-flow__node[data-id="${node}"]`).click();
  const box = page.getByRole('combobox', { name: 'Novo comentário' });
  await box.fill(text);
  await box.press('Enter');
  return box;
}

test('a Cloud guest who may comment or edit comments, and one who may only view does not', async ({ browser }) => {
  const owner = await asOwner(await context(browser));
  for (const role of ['comment', 'edit'] as const) {
    const page = await join_(await context(browser), await invite(owner, role));
    await write(page, `de quem pode ${role}`, role === 'edit' ? 'Web' : 'API');
    await expect.poll(() => texts(owner)).toContain(`de quem pode ${role}`);
  }
  const by = (await stored(owner)).map(entry => entry.owner);
  expect(new Set(by).size).toBe(2);
  for (const id of by) expect(id).toMatch(/^g:[0-9a-f]{32}$/);
  const viewer = await join_(await context(browser), await invite(owner, 'view'));
  await expect(pins(viewer)).toHaveCount(2, { timeout: 10_000 });
  await expect(viewer.getByRole('button', { name: 'Comentar (C)' })).toHaveCount(0);
});

for (const [name, answer] of [['is still on its way', () => {}], ['meets a server that is restarting', unavailable]] as const) {
  test(`F5 while the write ${name} keeps the comment, and it is written once`, async ({ browser }) => {
    const owner = await asOwner(await context(browser));
    const guest = await join_(await context(browser), await invite(owner, 'comment'));
    let writes = 0;
    await onCommentWrite(guest, route => { writes++; return answer(route); });
    await write(guest, 'Não pode sumir');
    await expect.poll(() => writes).toBe(1);
    // Reloaded while still failing: the resend fails too, and the copy stays.
    await guest.reload();
    await openDiagram(guest);
    await expect.poll(() => writes).toBe(2);
    expect(await texts(owner)).toEqual([]);
    await guest.unroute(WRITE);
    await guest.reload();
    await openDiagram(guest);
    await expect.poll(() => texts(owner)).toEqual(['Não pode sumir']);
    await guest.reload();
    await openDiagram(guest);
    await expect(pins(guest)).toHaveCount(1);
    expect(await texts(owner)).toEqual(['Não pode sumir']);
  });
}

test('what was not saved is only sent as whoever wrote it', async ({ browser }) => {
  const shared = await context(browser);
  const owner = await asOwner(shared);
  const link = await invite(owner, 'edit');
  const watcher = await asOwner(await context(browser));
  await onCommentWrite(owner, unavailable);
  await write(owner, 'Texto da dona');
  await expect(owner.getByText(/Ele fica guardado neste navegador/).first()).toBeVisible();
  await owner.close();
  // The same browser, now somebody who joins by the link.
  await shared.clearCookies();
  const guest = await join_(shared, link);
  await write(guest, 'Texto de quem entrou', 'Web');
  await expect.poll(() => texts(watcher)).toEqual(['Texto de quem entrou']);
  await guest.close();
  await shared.clearCookies();
  await asOwner(shared);
  await expect.poll(async () => (await texts(watcher)).sort()).toEqual(['Texto da dona', 'Texto de quem entrou']);
});

test('after an answer that got lost, the box empties once the comment shows up, and the next one is another comment', async ({ browser }) => {
  const owner = await asOwner(await context(browser));
  const guest = await join_(await context(browser), await invite(owner, 'comment'));
  // The server stores it; the browser hears a 503.
  await onCommentWrite(guest, async route => { await route.fetch(); await unavailable(route); });
  const box = await write(guest, 'Chegou sem resposta');
  await expect(guest.getByText(/Ele fica guardado neste navegador/).first()).toBeVisible();
  // The poll finds it in the file: the box empties, so the person sees that it went.
  await expect(box).toHaveValue('', { timeout: 10_000 });
  await guest.unroute(WRITE);
  await box.fill('outro assunto');
  await box.press('Enter');
  await expect.poll(() => texts(owner)).toEqual(['Chegou sem resposta', 'outro assunto']);
});

test('emptying the box after a failure gives the comment up', async ({ browser }) => {
  const owner = await asOwner(await context(browser));
  const guest = await join_(await context(browser), await invite(owner, 'comment'));
  await onCommentWrite(guest, unavailable);
  const box = await write(guest, 'desisti disto');
  await expect(guest.getByText(/Ele fica guardado neste navegador/).first()).toBeVisible();
  await box.fill('');
  await box.press('Escape');
  await guest.unroute(WRITE);
  await guest.reload();
  await openDiagram(guest);
  await write(guest, 'este vai', 'Web');
  await expect.poll(() => texts(owner)).toEqual(['este vai']);
});

test('a removal that failed does not take away an answer written since', async ({ browser }) => {
  const owner = await asOwner(await context(browser));
  const guest = await join_(await context(browser), await invite(owner, 'comment'));
  await write(guest, 'pergunta');
  await expect.poll(() => texts(owner)).toEqual(['pergunta']);
  await guest.reload();
  await openDiagram(guest);
  await onCommentWrite(guest, unavailable);
  await pins(guest).click();
  await guest.getByRole('button', { name: 'Ações da conversa' }).click();
  await guest.getByRole('menuitem', { name: 'Excluir conversa' }).click();
  await expect(guest.getByText(/Ele fica guardado neste navegador/).first()).toBeVisible();
  await pins(owner).click();
  const reply = owner.getByRole('combobox', { name: 'Responder à conversa' });
  await reply.fill('resposta da dona');
  await reply.press('Enter');
  await expect.poll(() => texts(owner)).toEqual(['pergunta', 'resposta da dona']);
  await guest.unroute(WRITE);
  await guest.reload();
  await openDiagram(guest);
  await expect(guest.getByText(/ela não foi excluída/).first()).toBeVisible();
  expect(await texts(owner)).toEqual(['pergunta', 'resposta da dona']);
});

test('a removal that failed does not take away what its author answered since', async ({ browser }) => {
  const owner = await asOwner(await context(browser));
  const guest = await join_(await context(browser), await invite(owner, 'comment'));
  await write(guest, 'pergunta');
  await expect.poll(() => texts(owner)).toEqual(['pergunta']);
  await guest.reload();
  await openDiagram(guest);
  await onCommentWrite(guest, unavailable);
  await pins(guest).click();
  await guest.getByRole('button', { name: 'Ações da conversa' }).click();
  await guest.getByRole('menuitem', { name: 'Excluir conversa' }).click();
  await expect(guest.getByText(/a menos que você apague o texto da caixa.*no máximo 24 horas/).first()).toBeVisible();
  await guest.unroute(WRITE);
  const reply = guest.getByRole('combobox', { name: 'Responder à conversa' });
  await reply.fill('mudei de ideia');
  await reply.press('Enter');
  await expect.poll(() => texts(owner)).toEqual(['pergunta', 'mudei de ideia']);
  await guest.reload();
  await openDiagram(guest);
  await expect(guest.getByText(/ela não foi excluída/).first()).toBeVisible();
  expect(await texts(owner)).toEqual(['pergunta', 'mudei de ideia']);
});

test('an edit that failed does not come back over a newer one', async ({ browser }) => {
  const owner = await asOwner(await context(browser));
  const guest = await join_(await context(browser), await invite(owner, 'comment'));
  await write(guest, 'primeira');
  await expect.poll(() => texts(owner)).toEqual(['primeira']);
  const edit = async (page: Page, text: string) => {
    await page.getByRole('button', { name: /Ações do comentário/ }).click();
    await page.getByRole('menuitem', { name: 'Editar' }).click();
    const box = page.getByRole('combobox', { name: 'Editar comentário' });
    await box.fill(text);
    await box.press('Enter');
  };
  await onCommentWrite(guest, unavailable);
  await edit(guest, 'edição velha');
  await expect(guest.getByText(/Ele fica guardado neste navegador/).first()).toBeVisible();
  await expect(pins(owner)).toHaveCount(1, { timeout: 10_000 });
  await pins(owner).click();
  await edit(owner, 'edição nova');
  await expect.poll(() => texts(owner)).toEqual(['edição nova']);
  await guest.unroute(WRITE);
  await guest.reload();
  await openDiagram(guest);
  await expect.poll(() => guest.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('joinlet:comment-ops:')).length)).toBe(0);
  expect(await texts(owner)).toEqual(['edição nova']);
});
