import { expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// What the screen shows and says after a reload, without a live connection and when the session is over.
let root: string, origin: string, port: number, backend: ChildProcess | null = null;
let seed: { token: string; workspace: string; outsider: string };
const checkout = new URL('../../..', import.meta.url).pathname;

async function start(): Promise<void> {
  const child = spawn('bun', ['apps/web/e2e/fixtures/restartableBackend.ts'], { cwd: checkout, env: { ...process.env, TEST_ORIGIN: origin, TEST_DATABASE: join(root, 'remote.sqlite') }, stdio: ['ignore', 'pipe', 'pipe'] });
  backend = child;
  child.stderr!.on('data', (chunk) => process.stderr.write(chunk));
  seed = await new Promise((done, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(Error('Backend did not start')), 20_000);
    child.stdout!.on('data', (chunk) => { text += String(chunk); if (text.includes('\n')) { clearTimeout(timer); done(JSON.parse(text.split('\n')[0]!)); } });
    child.once('exit', () => reject(Error('Backend exited')));
  });
}
async function stop(): Promise<void> {
  const child = backend;
  backend = null;
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((done) => child.once('exit', done));
}

test.beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'joinlet-live-'));
  port = await new Promise<number>((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
  origin = `http://127.0.0.1:${port}`;
  await start();
});
test.afterEach(async () => { await stop(); await rm(root, { recursive: true, force: true }); });

async function signedIn(context: BrowserContext): Promise<Page> {
  await context.addCookies([{ name: 'joinlet_session', value: seed.token, url: origin }]);
  await context.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
  return context.newPage();
}
const item = (page: Page, name: string) => page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name, exact: true });
const editor = (page: Page) => page.getByLabel('Editor do documento').locator('.cm-content');
/** What the server holds, asked outside the app. */
async function saved(page: Page, path: string): Promise<string> {
  const response = await page.context().request.get(`${origin}/api/remote/workspace`, { params: { repo: seed.workspace, path } });
  return ((await response.json()) as { text: string }).text;
}
async function openDoc(page: Page): Promise<void> {
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await item(page, 'Plano').click();
  await expect(editor(page)).toContainText('base');
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ControlOrMeta+ArrowDown');
}

/** Runs SQL on the service's own database (to make its writes fail for real). */
const sql = (statement: string) => execFileSync('bun', ['-e', 'const { Database } = require("bun:sqlite"); const db = new Database(process.argv[1]); db.run("PRAGMA busy_timeout = 5000"); db.run(process.argv[2]);', join(root, 'remote.sqlite'), statement]);
/** A network that lets the pages load but never the live connection. */
async function liveBlocked(page: Page): Promise<{ allow(): void; tries(): number }> {
  let blocked = true, tries = 0;
  await page.routeWebSocket(/\/api\/collaboration/, (socket) => { tries++; if (blocked) void socket.close(); else socket.connectToServer(); });
  return { allow: () => { blocked = false; }, tries: () => tries };
}
/** The properties of the selected node show their values, take no input and say why. */
async function expectLockedFields(page: Page, why: RegExp): Promise<void> {
  const panel = page.getByRole('complementary', { name: 'Propriedades' });
  await panel.getByRole('tab', { name: 'Editar' }).click();
  await expect(panel.getByRole('status').filter({ hasText: why })).toBeVisible();
  await expect(panel.getByLabel('Rótulo')).toBeDisabled();
  await expect(panel.getByLabel('Rótulo')).toHaveAttribute('placeholder', 'API');
  await expect(panel.getByLabel('Descrição')).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Excluir', exact: true })).toHaveCount(0);
}
/** An invite of the seeded workspace, made with the owner's session. */
async function share(owner: BrowserContext, path: string, body: object) {
  const session = await (await owner.request.get(`${origin}/api/remote/session`)).json() as { csrf: string };
  const response = await owner.request.post(`${origin}${path}`, { headers: { origin, 'x-strukt-csrf': session.csrf }, data: body });
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as { invites: { id: string; url: string }[] };
}
async function visitor(browser: import('@playwright/test').Browser, token?: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  if (token) await context.addCookies([{ name: 'joinlet_session', value: token, url: origin }]);
  await context.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
  return { context, page: await context.newPage() };
}
const keptText = (page: Page) => page.getByRole('textbox', { name: /que não foi enviado|Texto não aceito/ });
const waitingNotice = (page: Page) => page.getByText('Entre com a mesma conta que o digitou');
const banner = (page: Page) => page.getByRole('status').filter({ hasText: 'Sem conexão ao vivo' });

test('a reload without a live connection shows what was just typed, read-only, and can try again', async ({ browser }) => {
  test.setTimeout(60_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await page.keyboard.type('VERSAO-DOIS');
  await page.waitForTimeout(300); // sent, not yet written to the file
  const net = await liveBlocked(page);
  await page.reload();
  await expect(editor(page)).toContainText('VERSAO-DOIS', { timeout: 6_000 });
  await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
  await expect(banner(page)).toBeVisible({ timeout: 6_000 });
  // Clicked while still blocked: once the network is back, the next automatic retry may take the banner away first.
  const before = net.tries();
  await banner(page).getByRole('button', { name: 'Tentar de novo' }).click();
  await expect.poll(net.tries, { timeout: 2_000 }).toBeGreaterThan(before);
  net.allow();
  await expect(editor(page)).toHaveAttribute('contenteditable', 'true', { timeout: 10_000 });
  await expect(banner(page)).toHaveCount(0);
  await context.close();
});

test('a diagram without a live connection is shown with a notice, and no AI proposal panel', async ({ browser }) => {
  test.setTimeout(60_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await liveBlocked(page);
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await item(page, 'Mapa').click();
  await page.locator('.react-flow__node[data-id="API"]').click();
  await expect(banner(page)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Proposta da IA')).toHaveCount(0);
  await expectLockedFields(page, /Conectando/);
  await context.close();
});

test('a reload comes back to the same place in the document and the same node selected', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await page.keyboard.insertText(Array.from({ length: 200 }, (_, i) => `\n\nparagrafo ${i}`).join(''));
  const scroller = page.getByLabel('Editor do documento').locator('.cm-scroller');
  await scroller.evaluate((element) => { element.scrollTop = 2500; });
  await page.waitForTimeout(1_000);
  const before = await scroller.evaluate((element) => element.scrollTop);
  await page.reload();
  await expect(editor(page)).toContainText('paragrafo', { timeout: 20_000 });
  await expect.poll(async () => Math.abs(await scroller.evaluate((element) => element.scrollTop) - before), { timeout: 10_000 }).toBeLessThan(200);

  await item(page, 'Mapa').click();
  await page.locator('.react-flow__node[data-id="API"]').click();
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.react-flow__node.selected[data-id="API"]')).toHaveCount(1, { timeout: 20_000 });
  await context.close();
});

test('a session that ends says so, and signing in again brings back the item with the typed text', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await stop();
  await page.keyboard.type('digitado sem sessao');
  await context.clearCookies();
  await start();
  const ended = page.getByRole('alertdialog', { name: 'Acesso encerrado' });
  await expect(ended).toContainText('Sua sessão terminou', { timeout: 45_000 });
  // Signed out, nobody can be confirmed as who typed: it says text is waiting and shows none.
  await expect(waitingNotice(ended)).toBeVisible();
  await expect(keptText(page)).toHaveCount(0);
  await ended.getByRole('button', { name: 'Entrar de novo' }).click();
  await expect(page.getByRole('button', { name: 'Continuar com GitHub' })).toBeVisible();
  await page.reload();
  await expect(waitingNotice(page)).toBeVisible();
  await expect(keptText(page)).toHaveCount(0);
  await expect(page.getByText('digitado sem sessao')).toHaveCount(0);
  await context.addCookies([{ name: 'joinlet_session', value: seed.token, url: origin }]);
  await page.reload();
  await expect(editor(page)).toContainText('digitado sem sessao', { timeout: 20_000 });
  await expect.poll(() => saved(page, 'docs/plano.md'), { timeout: 20_000 }).toContain('digitado sem sessao');
  await context.close();
});

test('a guest whose invite is revoked keeps the typed text to copy, also after a reload', async ({ browser }) => {
  test.setTimeout(90_000);
  const owner = await browser.newContext(), host = await signedIn(owner);
  await openDoc(host);
  const invite = (await share(owner, '/api/share/invites', { name: 'Convidado', role: 'edit', ttl: '24h' })).invites[0]!;
  const context = await browser.newContext();
  await context.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
  const page = await context.newPage();
  await page.goto(invite.url);
  await item(page, 'Plano').click();
  await expect(editor(page)).toContainText('base', { timeout: 20_000 });
  await page.routeWebSocket(/\/api\/collaboration/, (socket) => { const server = socket.connectToServer(); socket.onMessage(() => {}); server.onMessage((message) => socket.send(message)); });
  await page.reload();
  await editor(page).click();
  await page.keyboard.type('do convidado ');
  await share(owner, '/api/share/invites/revoke', { id: invite.id });
  const ended = page.getByRole('alertdialog', { name: 'Acesso encerrado' });
  await expect(ended).toContainText('convite foi revogado', { timeout: 45_000 });
  await expect(ended.getByRole('textbox')).toHaveValue(/do convidado/);
  await page.reload();
  await expect(keptText(page)).toHaveValue(/do convidado/, { timeout: 20_000 });
  await page.reload();
  await expect(keptText(page)).toHaveValue(/do convidado/, { timeout: 20_000 });
  // Another account on the same browser does not even learn that it exists.
  await context.addCookies([{ name: 'joinlet_session', value: seed.outsider, url: origin }]);
  await context.clearCookies({ name: 'joinlet_guest' });
  await page.goto(`${origin}/app/?lang=pt-BR&workspace=${encodeURIComponent(seed.workspace)}`);
  await expect(page.getByRole('alert')).toContainText('não tem acesso a este workspace');
  await expect(keptText(page)).toHaveCount(0);
  await expect(waitingNotice(page)).toHaveCount(0);
  await context.close();
  await owner.close();
});

/** Someone signed in enters as a guest, types what never arrives, and the invite is revoked. */
async function revokedGuest(browser: import('@playwright/test').Browser, type: boolean) {
  const owner = await browser.newContext(), host = await signedIn(owner);
  await openDoc(host);
  const invite = (await share(owner, '/api/share/invites', { name: 'Convidado', role: 'edit', ttl: '24h' })).invites[0]!;
  const { context, page } = await visitor(browser, seed.outsider);
  await page.goto(invite.url);
  await item(page, 'Plano').click();
  await expect(editor(page)).toContainText('base', { timeout: 20_000 });
  if (type) {
    await page.routeWebSocket(/\/api\/collaboration/, (socket) => { const server = socket.connectToServer(); socket.onMessage(() => {}); server.onMessage((message) => socket.send(message)); });
    await page.reload();
    await editor(page).click();
    await page.keyboard.type('de quem tem conta ');
  }
  await share(owner, '/api/share/invites/revoke', { id: invite.id });
  await expect(page.getByRole('alertdialog', { name: 'Acesso encerrado' })).toContainText('convite foi revogado', { timeout: 45_000 });
  return { page, close: async () => { await context.close(); await owner.close(); } };
}
const ownWorkspace = async (page: Page) => {
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('convite', { exact: false })).toHaveCount(0);
};

test('someone signed in keeps the text of a revoked invite on screen until they decide to leave', async ({ browser }) => {
  test.setTimeout(90_000);
  const { page, close } = await revokedGuest(browser, true);
  // The question of who typed fails once: nothing is shown, and nothing is given up.
  let asked = 0;
  await page.route(/\/api\/remote\/session$/, (route) => asked++ ? route.fulfill({ status: 503, json: {} }) : route.continue());
  await page.reload();
  await expect(page.getByText('Não deu para saber agora quem o digitou')).toBeVisible({ timeout: 20_000 });
  await page.unroute(/\/api\/remote\/session$/);
  for (let visit = 0; visit < 2; visit++) {
    await page.reload();
    await expect(keptText(page)).toHaveValue(/de quem tem conta/, { timeout: 20_000 });
    await expect(page.getByText('Copie o texto antes de abrir um link novo')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copiar o texto' })).toBeVisible();
  }
  for (const name of ['Ir para o meu workspace', 'Entrar com outra conta']) {
    let question = '';
    page.once('dialog', (dialog) => { question = dialog.message(); void dialog.dismiss(); });
    await page.getByRole('button', { name }).click();
    expect(question).toContain('Copie antes o texto não enviado');
    await expect(keptText(page)).toHaveValue(/de quem tem conta/);
  }
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Ir para o meu workspace' }).click();
  await ownWorkspace(page);
  await close();
});

test('someone signed in with nothing to keep sees a revoked invite once', async ({ browser }) => {
  test.setTimeout(90_000);
  const { page, close } = await revokedGuest(browser, false);
  const forgotten = page.waitForResponse((response) => response.url().includes('/api/remote/session?seen=1'));
  await page.reload();
  await expect(page.getByRole('button', { name: 'Ir para o meu workspace' })).toBeVisible({ timeout: 20_000 });
  await forgotten;
  await page.reload();
  await ownWorkspace(page);
  await close();
});

test('a second invite shows the unsent text first, and swaps only after a click', async ({ browser }) => {
  test.setTimeout(90_000);
  const owner = await browser.newContext(), host = await signedIn(owner);
  await openDoc(host);
  const first = (await share(owner, '/api/share/invites', { name: 'Primeiro', role: 'edit', ttl: '24h' })).invites[0]!;
  const context = await browser.newContext();
  await context.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
  const page = await context.newPage();
  await page.goto(first.url);
  await item(page, 'Plano').click();
  await expect(editor(page)).toContainText('base', { timeout: 20_000 });
  await page.routeWebSocket(/\/api\/collaboration/, (socket) => { const server = socket.connectToServer(); socket.onMessage(() => {}); server.onMessage((message) => socket.send(message)); });
  await page.reload();
  await editor(page).click();
  await page.keyboard.type('do primeiro convite ');
  await share(owner, '/api/share/invites/revoke', { id: first.id });
  await expect(page.getByRole('alertdialog', { name: 'Acesso encerrado' })).toBeVisible({ timeout: 45_000 });
  const second = (await share(owner, '/api/share/invites', { name: 'Segundo', role: 'edit', ttl: '24h' })).invites.find((entry) => (entry as { name?: string }).name === 'Segundo')!;
  const cookie = async () => (await context.cookies()).find((entry) => entry.name === 'joinlet_guest')?.value;
  const before = await cookie();
  // From another site, the parameter the app uses to accept changes nothing.
  const outside = await context.request.get(`${second.url}?go=1`, { headers: { accept: 'text/html', 'sec-fetch-site': 'cross-site' }, maxRedirects: 0 });
  expect(outside.headers()['location']).toContain('#join=');
  expect(await cookie()).toBe(before);
  await page.goto(second.url);
  await expect(keptText(page)).toHaveValue(/do primeiro convite/, { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Copiar o texto' })).toBeVisible();
  expect(await cookie()).toBe(before);
  await page.getByRole('button', { name: 'Continuar para o novo convite' }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible({ timeout: 20_000 });
  expect(await cookie()).not.toBe(before);
  await context.close();
  await owner.close();
});

test('a second invite with nothing unsent enters without loading the app twice', async ({ browser }) => {
  const owner = await browser.newContext();
  await signedIn(owner);
  const links = async (name: string) => (await share(owner, '/api/share/invites', { name, role: 'edit', ttl: '24h' })).invites.find((entry) => (entry as { name?: string }).name === name)!.url;
  const first = await links('Um'), second = await links('Dois');
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(first);
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible({ timeout: 20_000 });
  let sessions = 0;
  page.on('request', (request) => { if (request.url().includes('/api/remote/session')) sessions++; });
  await page.goto(second);
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible({ timeout: 20_000 });
  expect(sessions).toBe(1);
  await context.close();
  await owner.close();
});

test('an ended invite link opens a Joinlet page, and stays JSON for programs', async ({ browser }) => {
  const owner = await browser.newContext();
  await signedIn(owner);
  const invite = (await share(owner, '/api/share/invites', { name: 'Fim', role: 'edit', ttl: '24h' })).invites[0]!;
  await share(owner, '/api/share/invites/revoke', { id: invite.id });
  for (const [locale, title, enter] of [['pt-BR', 'Este convite foi revogado ou expirou.', 'Entrar no Joinlet'], ['en-US', 'This invitation has expired or was revoked.', 'Open Joinlet']] as const) {
    const context = await browser.newContext({ locale });
    const page = await context.newPage();
    await page.goto(invite.url);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByRole('link', { name: enter })).toHaveAttribute('href', '/app/');
    await context.close();
  }
  const answer = await owner.request.get(invite.url, { headers: { accept: 'application/json' } });
  expect(answer.status()).toBe(401);
  expect(await answer.json()).toMatchObject({ code: 'invite_ended' });
  await owner.close();
});

test('a link this account cannot open says so in the screen language and offers a way out', async ({ browser }) => {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'joinlet_session', value: seed.outsider, url: origin }]);
  await context.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
  const page = await context.newPage();
  await page.goto(`${origin}/app/?lang=pt-BR&workspace=${encodeURIComponent(seed.workspace)}`);
  await expect(page.getByRole('alert')).toContainText('não tem acesso a este workspace');
  await expect(page.getByRole('button', { name: 'Entrar com outra conta' })).toBeVisible();
  const theirs = await page.getByRole('alert').innerText();
  await page.goto(`${origin}/app/?lang=pt-BR&workspace=cloud%3Anao-existe`);
  await expect(page.getByRole('alert')).toContainText('não tem acesso');
  expect(await page.getByRole('alert').innerText()).toBe(theirs);
  await page.getByRole('button', { name: 'Ir para o meu workspace' }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible({ timeout: 20_000 });
  await context.close();
});

test('a file the server cannot write is never called saved', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  sql("CREATE TRIGGER full BEFORE INSERT ON hosted_files WHEN NEW.path = 'docs/plano.md' BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END");
  await page.keyboard.type('sem espaco');
  await expect(page.getByRole('status').filter({ hasText: 'Não salvo no arquivo' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('status').filter({ hasText: 'vai tentar de novo' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'workspace está cheio' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Não salvo no arquivo' })).toBeVisible({ timeout: 20_000 });
  sql('DROP TRIGGER full');
  await expect.poll(() => saved(page, 'docs/plano.md'), { timeout: 45_000 }).toContain('sem espaco');
  await expect(page.getByRole('status').filter({ hasText: 'Não salvo no arquivo' })).toHaveCount(0, { timeout: 20_000 });
  await context.close();
});

test('a tab left open across a publish offers to reload', async ({ browser }) => {
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await page.route(`${origin}/app/**`, async (route) => {
    if (route.request().resourceType() !== 'fetch') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace(/(\/assets\/[\w.-]+)\.js/g, '$1-novo.js') });
  });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('status').filter({ hasText: 'versão nova' })).toBeVisible();
  await context.close();
});

const recovery = (page: Page) => page.getByRole('alertdialog', { name: 'Texto não aceito' });
/** Cuts the live connection while the pages keep loading and saving over HTTP. */
async function cutLive(page: Page): Promise<{ cut(): Promise<void>; allow(): void }> {
  let down = false;
  const open: import('@playwright/test').WebSocketRoute[] = [];
  await page.routeWebSocket(/\/api\/collaboration/, (socket) => {
    if (down) return void socket.close();
    const server = socket.connectToServer();
    open.push(socket);
    socket.onMessage((message) => { if (!down) server.send(message); });
    server.onMessage((message) => { if (!down) socket.send(message); });
  });
  return { async cut() { down = true; for (const socket of open) await socket.close(); }, allow: () => { down = false; } };
}
const fillStorage = (page: Page) => page.evaluate(() => {
  for (let size = 1 << 22, i = 0; size > 16;) {
    try { localStorage.setItem(`junk${i++}`, 'j'.repeat(size)); } catch { size >>= 1; }
  }
});

for (const full of [false, true]) test(`a document somebody else deleted while this tab was offline gives the text back${full ? ', even with the browser storage full' : ''}`, async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  const net = await cutLive(page);
  const elsewhere = await browser.newContext(), other = await signedIn(elsewhere);
  await openDoc(page);
  await openDoc(other);
  await net.cut();
  await page.keyboard.type('NAO PODE SUMIR ');
  if (full) await fillStorage(page);
  await item(other, 'Plano').click({ button: 'right' });
  await other.getByRole('menuitem', { name: /Excluir/ }).click();
  await expect(recovery(page).getByRole('textbox')).toHaveValue(/NAO PODE SUMIR/, { timeout: 45_000 });
  await expect(recovery(page)).toContainText('"Plano"');
  if (full) {
    await expect(recovery(page)).toContainText('armazenamento do navegador está cheio');
    let asked = false;
    page.once('dialog', (dialog) => { asked = dialog.type() === 'beforeunload'; void dialog.accept(); });
    await page.reload();
    expect(asked).toBe(true);
  } else {
    await page.reload();
    await expect(recovery(page).getByRole('textbox')).toHaveValue(/NAO PODE SUMIR/, { timeout: 20_000 });
  }
  await elsewhere.close();
  await context.close();
});

test('a room recreated while the tab was open never gets the old text twice', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await stop();
  await page.keyboard.type('SO OFFLINE ');
  sql('DELETE FROM collaboration_rooms');
  sql('DELETE FROM collaboration_updates');
  await start();
  await expect(recovery(page).getByRole('textbox')).toHaveValue(/SO OFFLINE/, { timeout: 45_000 });
  await page.waitForTimeout(6_000);
  expect((await saved(page, 'docs/plano.md')).split('base').length - 1).toBe(1);
  await context.close();
});

test('the 1 MB limit of a Cloud file is said before it is passed', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  // Just under the limit, written before anyone opens it.
  sql("UPDATE hosted_files SET text = 'base' || char(10) || hex(zeroblob(499000)) WHERE path = 'docs/plano.md'");
  await openDoc(page);
  await expect(page.getByText('perto do limite de 1 MB')).toBeVisible({ timeout: 20_000 });
  await page.keyboard.insertText('b'.repeat(5_000));
  await expect(page.getByText('chegou ao limite de 1 MB')).toBeVisible();
  await page.waitForTimeout(5_000);
  expect(await saved(page, 'docs/plano.md')).not.toContain('bbbb');
  await context.close();
});

test('a document past 1 MB asks to be split, not to wait, until it fits', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  // How two large pastes at once leave it: each editor let its own through.
  sql("UPDATE hosted_files SET text = 'base' || char(10) || hex(zeroblob(520000)) WHERE path = 'docs/plano.md'");
  await openDoc(page);
  const notice = page.getByRole('status').filter({ hasText: 'passou de 1 MB' });
  await expect(notice).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('vai tentar de novo')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('curto');
  await expect(notice).toHaveCount(0);
  await expect.poll(() => saved(page, 'docs/plano.md'), { timeout: 20_000 }).toBe('curto');
  await context.close();
});

test('a full workspace is said to be full', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  sql(`INSERT INTO hosted_files(workspace,path,text) VALUES ('${seed.workspace}', 'versions/x/a.json', hex(zeroblob(13200000)))`);
  await page.keyboard.type('nao cabe');
  await expect(page.getByRole('status').filter({ hasText: 'workspace está cheio' })).toBeVisible({ timeout: 20_000 });
  await context.close();
});

test('"Salvo" comes back within 2 seconds of the last key', async ({ browser }) => {
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  const salvo = page.getByRole('status').filter({ hasText: /^Salvo$/ });
  await expect(salvo).toBeVisible();
  await page.keyboard.type('rapido');
  const typed = Date.now();
  await expect(salvo).toHaveCount(0);
  await expect(salvo).toBeVisible({ timeout: 10_000 });
  expect(Date.now() - typed).toBeLessThan(2_000);
  expect(await saved(page, 'docs/plano.md')).toContain('rapido');
  await context.close();
});

test('a read-only invite shows the properties and takes no input', async ({ browser }) => {
  const owner = await browser.newContext();
  await signedIn(owner);
  const invite = (await share(owner, '/api/share/invites', { name: 'Leitor', role: 'view', ttl: '24h' })).invites[0]!;
  const { context, page } = await visitor(browser);
  await page.goto(invite.url);
  await item(page, 'Mapa').click();
  await page.locator('.react-flow__node[data-id="API"]').click();
  await expectLockedFields(page, /somente leitura/);
  await context.close();
  await owner.close();
});

test('another account entering the same tab never sees what the first one typed', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  await stop();
  await page.keyboard.type('SEGREDO DE A ');
  await context.clearCookies();
  await context.addCookies([{ name: 'joinlet_session', value: seed.outsider, url: origin }]);
  await start();
  const ended = page.getByRole('alertdialog', { name: 'Acesso encerrado' });
  await expect(ended).toContainText('não tem acesso', { timeout: 45_000 });
  await expect(keptText(page)).toHaveCount(0);
  await page.goto(`${origin}/app/?lang=pt-BR&workspace=${encodeURIComponent(seed.workspace)}`);
  await expect(page.getByRole('alert')).toContainText('não tem acesso');
  await page.waitForTimeout(1_000);
  await expect(keptText(page)).toHaveCount(0);
  await expect(page.getByText('SEGREDO DE A')).toHaveCount(0);
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible({ timeout: 20_000 });
  await expect(keptText(page)).toHaveCount(0);
  // A comes back and the text is still theirs.
  await context.addCookies([{ name: 'joinlet_session', value: seed.token, url: origin }]);
  await openDoc(page);
  await expect(editor(page)).toContainText('SEGREDO DE A', { timeout: 20_000 });
  await context.close();
});

for (const change of ['delete-account', 'change-password'] as const) test(`after ${change} elsewhere, the sign-in screen shows nothing of what was typed`, async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext(), page = await signedIn(context);
  const net = await cutLive(page);
  await openDoc(page);
  await net.cut();
  await page.keyboard.type('SO DA CONTA ');
  const { csrf } = await (await context.request.get(`${origin}/api/auth/me`)).json() as { csrf: string };
  const body = change === 'delete-account' ? { password: 'senha-do-teste!' } : { currentPassword: 'senha-do-teste!', password: 'outra-senha-1!' };
  const response = await context.request.post(`${origin}/api/auth/${change}`, { headers: { origin, 'x-strukt-csrf': csrf }, data: body });
  expect(response.ok(), await response.text()).toBeTruthy();
  await page.reload();
  await expect(waitingNotice(page)).toBeVisible({ timeout: 20_000 });
  await expect(keptText(page)).toHaveCount(0);
  await expect(page.getByText('SO DA CONTA')).toHaveCount(0);
  await expect(page.getByText('Plano')).toHaveCount(0);
  net.allow();
  if (change === 'change-password') {
    const login = await context.request.post(`${origin}/api/auth/login`, { headers: { origin }, data: { email: 'unsent@example.test', password: 'outra-senha-1!' } });
    expect(login.ok(), await login.text()).toBeTruthy();
    await openDoc(page);
    await expect(editor(page)).toContainText('SO DA CONTA', { timeout: 20_000 });
  }
  await context.close();
});

test('what was typed after a restored backup goes to the recovery box', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext(), page = await signedIn(context);
  await openDoc(page);
  const database = join(root, 'remote.sqlite');
  const connected = () => expect(editor(page)).toHaveAttribute('contenteditable', 'true', { timeout: 30_000 });
  await stop();
  for (const suffix of ['', '-wal', '-shm']) await copyFile(database + suffix, `${database}${suffix}.copia`).catch(() => {});
  await start();
  await connected();
  await page.keyboard.type('DEPOIS DA COPIA');
  await expect.poll(() => saved(page, 'docs/plano.md'), { timeout: 20_000 }).toContain('DEPOIS DA COPIA');
  await stop();
  await start(); // the tab joins again, now knowing the room with that text
  await page.waitForTimeout(8_000);
  await stop();
  for (const suffix of ['', '-wal', '-shm']) {
    await rm(database + suffix, { force: true });
    await copyFile(`${database}${suffix}.copia`, database + suffix).catch(() => {});
  }
  await start();
  await expect(recovery(page).getByRole('textbox')).toHaveValue(/DEPOIS DA COPIA/, { timeout: 45_000 });
  await context.close();
});

test('the cursor of a doc left in a hidden tab goes away, and comes back with the person', async ({ browser }) => {
  test.setTimeout(60_000);
  const context = await browser.newContext(), page = await signedIn(context);
  const elsewhere = await browser.newContext(), other = await signedIn(elsewhere);
  await openDoc(page);
  await openDoc(other);
  await page.keyboard.type('AQUI '); // editing keeps the tab open when another item is picked
  const caret = other.locator('.cm-remote-caret');
  await expect(caret).toHaveCount(1);
  await item(page, 'Mapa').click();
  // Until the server answers for the diagram (the app gives it 15 s), it may not have heard that the cursor left either.
  await expect(page.getByRole('button', { name: 'Adicionar nó (N)' })).toBeEnabled({ timeout: 20_000 });
  await expect(caret).toHaveCount(0);
  await page.getByRole('tab', { name: /Plano/ }).click();
  await expect(caret).toHaveCount(1);
  await expect(editor(page)).toContainText('AQUI');
  await elsewhere.close();
  await context.close();
});
