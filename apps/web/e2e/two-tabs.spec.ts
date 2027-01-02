import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { itemAction } from './sidebarMenu';

// Without an account the work lives in the browser, and two tabs of it are open on the same files.
let server: ChildProcess, origin: string;
test.beforeAll(async () => {
  server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], { env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1', JOINLET_BROWSER_OPTIONAL_LOGIN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  origin = await new Promise<string>((done, reject) => {
    const timer = setTimeout(() => reject(Error('Hosted backend did not start')), 15000);
    server.stdout!.once('data', (chunk) => { clearTimeout(timer); done(String(chunk).trim()); });
    server.once('exit', () => reject(Error('Backend exited')));
  });
});
test.afterAll(async () => { server?.kill('SIGTERM'); if (server?.exitCode === null) await new Promise((done) => server.once('exit', done)); });

test.use({ storageState: { cookies: [], origins: [] }, locale: 'pt-BR' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Workspace', exact: true });
const item = (page: Page, name: string) => nav(page).getByRole('button', { name, exact: true });
const saved = (page: Page) => expect(page.getByRole('status', { name: /^Salvo/ })).toBeVisible();
const open = async (context: BrowserContext) => {
  const page = await context.newPage();
  await page.goto(origin + '/app/');
  await expect(item(page, 'Exemplo')).toBeVisible();
  await saved(page);
  return page;
};
const create = async (page: Page, kind: 'documento' | 'diagrama', name: string) => {
  await nav(page).getByRole('button', { name: `Novo ${kind}`, exact: true }).click();
  const box = page.getByRole('textbox', { name: `Nome do ${kind}` });
  await box.fill(name);
  await box.press('Enter');
  await expect(item(page, name)).toBeVisible();
};

/** Every file of the browser's workspace, as stored. */
const stored = (page: Page) => page.evaluate(() => new Promise<Record<string, string>>((done, reject) => {
  const opening = indexedDB.open('strukt');
  opening.onerror = () => reject(opening.error);
  opening.onsuccess = () => {
    const files: Record<string, string> = {}, cursor = opening.result.transaction('files').objectStore('files').openCursor();
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      if (!cursor.result) { opening.result.close(); done(files); return; }
      if (typeof cursor.result.key === 'string') files[cursor.result.key] = cursor.result.value as string;
      cursor.result.continue();
    };
  };
}));
/** What is stored lists exactly these items, each with its own file. */
const expectStored = async (page: Page, titles: string[]) => {
  const files = await stored(page);
  const { diagrams, docs } = JSON.parse(files['strukt.json']!) as Record<'diagrams' | 'docs', { slug: string; title: string }[]>;
  expect([...diagrams, ...docs].map((entry) => entry.title).sort()).toEqual(['Exemplo', ...titles].sort());
  for (const { slug } of diagrams) expect(files[`diagrams/${slug}.strukt.json`], slug).toBeTruthy();
  for (const { slug } of docs) expect(files[`docs/${slug}.md`], slug).toBeTruthy();
};

test('what each tab creates stays in the list of both', async ({ context }) => {
  const first = await open(context), second = await open(context);
  await create(second, 'documento', 'Feito na segunda');
  await saved(second);
  await expect(item(first, 'Feito na segunda')).toBeVisible();
  await create(first, 'diagrama', 'Feito na primeira');
  await saved(first);
  await expect(item(second, 'Feito na primeira')).toBeVisible();
  await create(second, 'diagrama', 'De novo na segunda');
  await saved(second);
  await expect(item(first, 'De novo na segunda')).toBeVisible();
  // Each of them rewrites the agent context after taking something in: that wakes nobody, or they would never rest.
  const lastSave = () => first.evaluate(() => localStorage.getItem('joinlet:touched:'));
  const rest = await lastSave();
  await first.waitForTimeout(1500);
  expect(await lastSave()).toBe(rest);
  const all = ['Feito na segunda', 'Feito na primeira', 'De novo na segunda'];
  for (const page of [first, second]) {
    await page.reload();
    for (const title of all) await expect(item(page, title)).toBeVisible();
  }
  await expectStored(first, all);
});

test('also when both create at the same moment', async ({ context }) => {
  const first = await open(context), second = await open(context);
  const all: string[] = [];
  for (const round of [1, 2, 3]) {
    const [one, two] = [`Primeira ${round}`, `Segunda ${round}`];
    await Promise.all([create(first, 'documento', one), create(second, 'documento', two)]);
    all.push(one, two);
  }
  for (const page of [first, second]) {
    for (const title of all) await expect(item(page, title)).toBeVisible();
    await saved(page);
  }
  await expectStored(first, all);
});

test('also when the tab closes right after creating', async ({ context }) => {
  const first = await open(context), second = await open(context);
  await create(second, 'documento', 'Criado e fechado');
  await second.close({ runBeforeUnload: false });
  await create(first, 'documento', 'Depois');
  await saved(first);
  await first.reload();
  for (const title of ['Criado e fechado', 'Depois']) await expect(item(first, title)).toBeVisible();
  await expectStored(first, ['Criado e fechado', 'Depois']);
});

test('also in a tab left open across a publish, which can load nothing more', async ({ context }) => {
  const first = await open(context), second = await open(context);
  await first.route('**/assets/join-*.js', (route) => route.fulfill({ status: 404, body: '' }));
  await create(second, 'documento', 'Feito na segunda');
  await saved(second);
  await create(first, 'documento', 'Feito na primeira');
  await saved(first);
  await first.reload();
  for (const title of ['Feito na segunda', 'Feito na primeira']) await expect(item(first, title)).toBeVisible();
  await expectStored(first, ['Feito na segunda', 'Feito na primeira']);
});

test('a tab that is presenting takes it in when it leaves', async ({ context }) => {
  const first = await open(context), second = await open(context);
  await first.getByRole('button', { name: /^Apresentar/ }).click();
  await expect(nav(first)).toHaveCount(0);
  await create(second, 'documento', 'Durante a apresentação');
  await saved(second);
  await first.keyboard.press('Escape');
  await expect(item(first, 'Durante a apresentação')).toBeVisible({ timeout: 10_000 });
});

test('what one tab deletes stays that way after the other saves', async ({ context }) => {
  const first = await open(context);
  await create(first, 'documento', 'Sai');
  await create(first, 'documento', 'Muda');
  await saved(first);
  const second = await open(context);
  await itemAction(second, 'Sai', 'Excluir');
  await expect(item(second, 'Sai')).toHaveCount(0);
  await expect(item(first, 'Sai')).toHaveCount(0);
  await create(first, 'documento', 'Fica');
  await saved(first);
  await expect(item(second, 'Fica')).toBeVisible();
  await expectStored(second, ['Muda', 'Fica']);
});

test('the same document written in both tabs keeps both texts', async ({ context }) => {
  const first = await open(context);
  await create(first, 'documento', 'Notas');
  await first.locator('.cm-content').click();
  await first.keyboard.press('ControlOrMeta+End');
  await first.keyboard.type('\n\nComeço\n\nFim');
  await saved(first);
  const second = await open(context);
  await item(second, 'Notas').click();
  await expect(second.locator('.cm-content')).toContainText('Fim');
  const write = async (page: Page, line: string, text: string) => {
    await page.locator('.cm-line', { hasText: line }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(text);
  };
  await Promise.all([write(first, 'Começo', ' da primeira'), write(second, 'Fim', ' da segunda')]);
  for (const page of [first, second]) {
    await expect(page.locator('.cm-content')).toContainText('Começo da primeira');
    await expect(page.locator('.cm-content')).toContainText('Fim da segunda');
    await saved(page);
  }
  const text = (await stored(first))['docs/notas.md']!;
  expect(text).toContain('Começo da primeira');
  expect(text).toContain('Fim da segunda');
});

// Two readers of the same files in one page are two tabs that have not heard of each other yet.
test('saves that cross keep what each one changed', async ({ page }) => {
  await page.goto('/app/');
  await expect(page.locator('.react-flow')).toBeVisible();
  const { sameInstant, oneBehind } = await page.evaluate(async () => {
    await import('/src/workspace/appWorkspace.ts');
    const { createIdbAdapter } = await import('/src/workspace/idb.ts');
    const list = (...docs: string[]) => JSON.stringify({ version: 1, name: 'Duas abas', diagrams: [], docs: docs.map((slug) => ({ slug, title: slug })), sketches: [] });
    const notes = 'Começo\n\nFim\n';
    const cross = async (project: string, save: (one: ReturnType<typeof createIdbAdapter>, two: ReturnType<typeof createIdbAdapter>) => Promise<unknown>) => {
      await createIdbAdapter(project).batch!([{ path: 'strukt.json', text: list('notas'), expected: null }, { path: 'docs/notas.md', text: notes, expected: null }]);
      const one = createIdbAdapter(project), two = createIdbAdapter(project);
      await save(one, two);
      return { list: (JSON.parse((await one.read('strukt.json'))!) as { docs: { slug: string }[] }).docs.map(({ slug }) => slug).sort(), notes: await one.read('docs/notas.md'), evidence: await one.read('evidence.json') };
    };
    const change = (slug: string, text: string) => [{ path: 'strukt.json', text: list('notas', slug), expected: list('notas') }, { path: 'docs/notas.md', text, expected: notes }];
    const fromOne = change('uma', notes.replace('Começo', 'Começo daqui')), fromTwo = change('outra', notes.replace('Fim', 'Fim dali'));
    return {
      sameInstant: await cross('juntas', (one, two) => Promise.all([one.batch!(fromOne), two.batch!(fromTwo)])),
      oneBehind: await cross('atras', async (one, two) => {
        await one.batch!([...fromOne, { path: 'evidence.json', text: '{}', expected: null }]);
        // A save also says which optional files this tab does not have: those of the other stay.
        await two.batch!([...fromTwo, { path: 'evidence.json', text: null, expected: null }]);
      }),
    };
  });
  const both = { list: ['notas', 'outra', 'uma'], notes: 'Começo daqui\n\nFim dali\n' };
  expect(sameInstant).toEqual({ ...both, evidence: null });
  expect(oneBehind).toEqual({ ...both, evidence: '{}' });
});

test('a tab is behind from the save of another until it has taken it in', async ({ page }) => {
  await page.goto('/app/');
  await expect(page.locator('.react-flow')).toBeVisible();
  const steps = await page.evaluate(async () => {
    await import('/src/workspace/appWorkspace.ts');
    const { createIdbAdapter } = await import('/src/workspace/idb.ts');
    const one = createIdbAdapter('avisos'), two = createIdbAdapter('avisos');
    const behind = async () => Object.values(await two.stamps!())[0] !== 0;
    const save = (text: string) => one.batch!([{ path: 'docs/notas.md', text, expected: null }]);
    const opened = await behind();
    await save('Um');
    const told = await behind();
    const reading = await two.reread!();
    await save('Dois');
    const readAgain = reading.stale();
    reading.accept();
    const stillBehind = await behind();
    (await two.reread!()).accept();
    return { opened, told, readAgain, stillBehind, takenIn: await behind() };
  });
  expect(steps).toEqual({ opened: false, told: true, readAgain: true, stillBehind: true, takenIn: false });
});
