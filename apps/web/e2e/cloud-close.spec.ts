import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// Its tests do not depend on each other: CI may split this file between parts (see ci.yml).
test.describe.configure({ mode: 'parallel' });

// What a person sees on screen survives closing the tab or pressing F5 right away (cloud, real hosted server).
for (const latency of [0, 400]) test.describe(`${latency} ms network`, () => {
  let server: ChildProcess, origin: string;
  test.beforeAll(async () => {
    server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], {
      stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1', JOINLET_BROWSER_LATENCY: String(latency) },
    });
    origin = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Hosted fixture did not start.')), 15_000);
      server.stdout!.once('data', chunk => { clearTimeout(timer); resolve(String(chunk).trim()); });
      server.once('exit', code => { clearTimeout(timer); reject(Error(`Fixture exited ${code}`)); });
    });
  });
  test.afterAll(async () => {
    if (server && server.exitCode === null && !server.killed) { server.kill('SIGTERM'); await new Promise(done => server.once('exit', done)); }
  });

  const nav = (page: Page) => page.getByRole('navigation', { name: 'Workspace', exact: true });
  const row = (page: Page, title: string) => nav(page).getByRole('button', { name: title, exact: true });
  const saved = (page: Page) => expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();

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

  /** The files the host stores. */
  async function stored(page: Page) {
    const session = await (await page.request.get(`${origin}/api/remote/session`)).json() as { repo: string };
    const workspace = await (await page.request.get(`${origin}/api/remote/workspace?repo=${encodeURIComponent(session.repo)}&all=1`)).json() as { contents: Record<string, string> };
    return { files: workspace.contents, manifest: JSON.parse(workspace.contents['strukt.json']!) as { docs: { title: string; folder?: string }[]; diagrams: { title: string; slug: string }[]; sketches: { title: string }[]; folders?: { docs?: string[] }; logo?: string } };
  }
  const titles = (items: { title: string }[]) => items.map(item => item.title);

  const name = async (page: Page, button: string, box: string, value: string) => {
    await nav(page).getByRole('button', { name: button, exact: true }).click();
    await page.getByRole('textbox', { name: box }).fill(value);
    await page.keyboard.press('Enter');
  };
  /** An item that is already stored, to act on. */
  const existing = async (page: Page, kind: 'documento' | 'diagrama', title: string) => {
    await name(page, `Novo ${kind}`, `Nome do ${kind}`, title);
    await expect.poll(async () => titles((await stored(page)).manifest[kind === 'documento' ? 'docs' : 'diagrams'])).toContain(title);
    await saved(page);
  };
  const layout = async (page: Page) => (await stored(page)).files['diagrams/mapa.layout.json'] ?? '';

  /** `act` is the last thing the person does; `check` must hold for the host after they are gone. */
  interface Case { title: string; setup?(page: Page): Promise<unknown>; act(page: Page): Promise<unknown>; check(page: Page, state: Awaited<ReturnType<typeof stored>>): void }
  let before = '';
  const cases: Case[] = [
    { title: 'creating a document', act: page => name(page, 'Novo documento', 'Nome do documento', 'Fechado correndo'),
      check: (_, { manifest }) => expect(titles(manifest.docs)).toContain('Fechado correndo') },
    { title: 'creating a diagram', act: page => name(page, 'Novo diagrama', 'Nome do diagrama', 'Fechado correndo'),
      check: (_, { manifest }) => expect(titles(manifest.diagrams)).toContain('Fechado correndo') },
    { title: 'creating a sketch', act: page => name(page, 'Novo sketch', 'Nome do sketch', 'Fechado correndo'),
      check: (_, { manifest }) => expect(titles(manifest.sketches)).toContain('Fechado correndo') },
    { title: 'creating a folder', act: page => name(page, 'Nova pasta de documentos', 'Nome da pasta', 'Pasta nova'),
      check: (_, { manifest }) => expect(manifest.folders?.docs).toContain('Pasta nova') },
    { title: 'renaming', setup: page => existing(page, 'documento', 'Antes'),
      act: async page => {
        await row(page, 'Antes').click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Renomear' }).click();
        await page.getByRole('textbox', { name: 'Renomear documento' }).fill('Depois');
        await page.keyboard.press('Enter');
      }, check: (_, { manifest }) => expect(titles(manifest.docs)).toContain('Depois') },
    { title: 'moving into a folder', setup: async page => { await name(page, 'Nova pasta de documentos', 'Nome da pasta', 'Destino'); await existing(page, 'documento', 'Movido'); },
      act: async page => {
        await row(page, 'Movido').click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Destino' }).click();
      }, check: (_, { manifest }) => expect(manifest.docs.find(item => item.title === 'Movido')?.folder).toBe('Destino') },
    { title: 'deleting', setup: page => existing(page, 'documento', 'Apagado'),
      act: async page => { await row(page, 'Apagado').click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Excluir' }).click(); await expect(page.getByText('Apagado', { exact: true })).toHaveCount(0); },
      check: (_, { manifest, files }) => { expect(titles(manifest.docs)).not.toContain('Apagado'); expect(files['docs/apagado.md']).toBeUndefined(); } },
    { title: 'changing the logo',
      act: async page => {
        await page.keyboard.press('Meta+Comma');
        await page.getByRole('button', { name: 'Workspace', exact: true }).last().click();
        await page.getByLabel('Arquivo da logo').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: await page.screenshot({ clip: { x: 0, y: 0, width: 32, height: 32 } }) });
        await expect(page.getByRole('button', { name: 'Remover logo' })).toBeVisible();
        await page.getByRole('button', { name: 'Salvar alterações' }).click();
      }, check: (_, { manifest }) => expect(manifest.logo).toMatch(/^data:image/) },
    { title: 'moving a node',
      setup: async page => {
        await existing(page, 'diagrama', 'Mapa');
        await page.getByRole('button', { name: 'Adicionar nó (N)' }).click();
        await expect(page.locator('.strukt-label-input')).toBeFocused(); // the field mounts a moment after the click
        await page.keyboard.type('Movel'); await page.keyboard.press('Enter');
        await expect.poll(async () => (await stored(page)).files['diagrams/mapa.strukt.json']).toContain('Movel');
        await page.waitForTimeout(1500);
        before = await layout(page);
      },
      act: async page => {
        const box = (await page.locator('.react-flow__node').filter({ hasText: 'Movel' }).boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
        await page.mouse.move(box.x + 220, box.y + 160, { steps: 6 }); await page.mouse.up();
      }, check: (_, { files }) => expect(files['diagrams/mapa.layout.json']).not.toBe(before) },
    { title: 'typing in a document',
      setup: async page => { await existing(page, 'documento', 'Texto'); await page.locator('.cm-content:visible').click(); await page.keyboard.type('base. '); await expect.poll(async () => (await stored(page)).files['docs/texto.md']).toContain('base.'); },
      act: page => page.keyboard.type('ULTIMA-FRASE'),
      check: (_, { files }) => { expect(files['docs/texto.md']!.split('ULTIMA-FRASE').length).toBe(2); } },
  ];

  for (const { title, setup, act, check } of cases) for (const leave of ['close', 'F5'] as const) test(`${title} survives ${leave === 'F5' ? 'F5' : 'closing the tab'} right away`, async ({ page }) => {
    test.setTimeout(90_000);
    await signUp(page);
    await setup?.(page);
    await act(page);
    let again = page;
    if (leave === 'F5') { page.on('dialog', dialog => void dialog.accept()); await page.reload(); }
    else { again = await page.context().newPage(); await page.close(); }
    if (leave === 'close') await again.goto(`${origin}/app/?lang=pt-BR`);
    await expect(nav(again)).toBeVisible();
    await expect(async () => check(again, await stored(again))).toPass({ timeout: 6000 });
  });

  const leaveNow = async (page: Page, how: 'close' | 'F5') => {
    let again = page;
    if (how === 'F5') { page.on('dialog', dialog => void dialog.accept()); await page.reload(); }
    else { again = await page.context().newPage(); await page.close(); await again.goto(`${origin}/app/?lang=pt-BR`); }
    await expect(nav(again)).toBeVisible();
    return again;
  };
  const KINDS = { documento: 'docs', diagrama: 'diagrams', sketch: 'sketches' } as const;
  const listed = async (page: Page, kind: keyof typeof KINDS) => titles((await stored(page)).manifest[KINDS[kind]]).sort();

  for (const kind of Object.keys(KINDS) as (keyof typeof KINDS)[]) for (const how of ['stay', 'F5'] as const) test(`a ${kind} whose creation was applied but never answered is one item (${how})`, async ({ page }) => {
    await signUp(page);
    let lost = false;
    await page.route(url => url.pathname === '/api/remote/workspace', async route => {
      if (lost || route.request().method() !== 'POST') return route.fallback();
      lost = true;
      await route.fetch();
      await route.abort();
    });
    await name(page, `Novo ${kind}`, `Nome do ${kind}`, 'Perdido');
    await expect.poll(() => lost).toBe(true);
    const again = how === 'F5' ? await leaveNow(page, 'F5') : page;
    await expect(row(again, 'Perdido')).toHaveCount(1);
    await saved(again);
    await again.waitForTimeout(2000);
    expect(await listed(again, kind)).toEqual(['Perdido']);
  });

  for (const gap of [0, 150, 600]) test(`two documents created ${gap} ms apart both survive closing the tab`, async ({ page }) => {
    await signUp(page);
    await name(page, 'Novo documento', 'Nome do documento', 'Um');
    await page.waitForTimeout(gap);
    await name(page, 'Novo documento', 'Nome do documento', 'Dois');
    const again = await leaveNow(page, 'close');
    await expect.poll(() => listed(again, 'documento')).toEqual(['Dois', 'Um']);
  });

  test('a document created right after somebody else changed the list survives closing the tab', async ({ page }) => {
    test.setTimeout(60_000);
    await signUp(page);
    const session = await (await page.request.get(`${origin}/api/remote/session`)).json() as { repo: string; csrf: string };
    const before = (await stored(page)).files['strukt.json']!, next = JSON.parse(before);
    next.docs.push({ slug: 'deles', title: 'Deles' });
    const response = await page.request.post(`${origin}/api/remote/workspace`, { headers: { 'x-strukt-csrf': session.csrf, origin }, data: { repo: session.repo, changes: [{ path: 'strukt.json', text: JSON.stringify(next, null, 2) + '\n', expected: before }, { path: 'docs/deles.md', text: '# Deles\n', expected: null }] } });
    expect(response.status()).toBe(200);
    await expect(row(page, 'Deles')).toBeVisible({ timeout: 30_000 });
    await name(page, 'Novo documento', 'Nome do documento', 'Meu');
    const again = await leaveNow(page, 'close');
    await expect.poll(() => listed(again, 'documento')).toEqual(['Deles', 'Meu']);
  });

  test('the screen says it is saving while a creation is on its way', async ({ page }) => {
    await signUp(page);
    await saved(page);
    let release = () => {};
    const held = new Promise<void>(done => { release = done; });
    await page.route(url => url.pathname === '/api/remote/workspace', async route => { if (route.request().method() === 'POST') await held; await route.fallback(); });
    await name(page, 'Novo documento', 'Nome do documento', 'Lento');
    await expect(page.getByRole('status', { name: /^Salvando/ })).toBeVisible();
    release();
    await expect(row(page, 'Lento')).toBeVisible();
    await saved(page);
  });
});
