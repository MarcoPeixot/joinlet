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
type Kind = 'documento' | 'diagrama' | 'sketch';
const create = async (page: Page, kind: Kind, name: string) => {
  await nav(page).getByRole('button', { name: `Novo ${kind}`, exact: true }).click();
  const box = page.getByRole('textbox', { name: `Nome do ${kind}` });
  await box.fill(name);
  await box.press('Enter');
  await expect(item(page, name)).toBeVisible();
};

const node = (page: Page, id: string) => page.locator(`#canvas .react-flow__node[data-id="${id}"]`);
const addNode = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Adicionar nó (N)' }).click();
  await expect(page.locator('.strukt-label-input')).toBeFocused();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(node(page, name)).toBeVisible();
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
  const { diagrams, docs, sketches } = JSON.parse(files['strukt.json']!) as Record<'diagrams' | 'docs' | 'sketches', { slug: string; title: string }[]>;
  expect([...diagrams, ...docs, ...sketches].map((entry) => entry.title).sort()).toEqual(['Exemplo', ...titles].sort());
  for (const { slug } of diagrams) expect(files[`diagrams/${slug}.strukt.json`], slug).toBeTruthy();
  for (const { slug } of docs) expect(files[`docs/${slug}.md`], slug).toBeTruthy();
  for (const { slug } of sketches) expect(files[`sketches/${slug}.excalidraw`], slug).toBeTruthy();
};
/** One window with two tabs: the one that is not in front notices nothing until it is again. */
const inFront = (page: Page, front: boolean) => page.evaluate((front) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => front ? 'visible' : 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  if (front) window.dispatchEvent(new Event('focus'));
}, front);

test('what each tab creates stays in the list of both', async ({ context }) => {
  // The look at the storage every 4 to 8 seconds never comes: each tab is told at once.
  await context.addInitScript(() => {
    const { setTimeout } = window;
    window.setTimeout = ((run: TimerHandler, ms = 0, ...rest: unknown[]) => ms >= 4000 && ms <= 8000 ? 0 : setTimeout(run, ms, ...rest)) as typeof setTimeout;
  });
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

test('also with a network that stopped answering as soon as they opened', async ({ context }) => {
  const first = await open(context), second = await open(context);
  // No answer and no error either: bad Wi-Fi, the subway. Nothing a save or a reload needs may be left to download.
  await context.route(/.*/, () => new Promise(() => {}));
  // The first assistant and the first perspective of the project, which neither tab has read yet.
  await second.evaluate(() => new Promise<void>((done) => {
    const opening = indexedDB.open('strukt');
    opening.onsuccess = () => {
      const files = opening.result.transaction('files', 'readwrite').objectStore('files');
      for (const path of ['assistants.json', 'diagrams/exemplo.perspectives.json']) files.put('{}', path);
      files.transaction.oncomplete = () => { opening.result.close(); localStorage.setItem('joinlet:touched:', '1'); done(); };
    };
  }));
  await create(second, 'documento', 'Feito na segunda');
  await addNode(first, 'Meu');
  await expect.poll(async () => (await stored(first))['diagrams/exemplo.strukt.json'], { timeout: 3000 }).toContain('"Meu"');
  await expect(item(first, 'Feito na segunda')).toBeVisible();
  for (const page of [first, second]) await saved(page);
  await expectStored(first, ['Feito na segunda']);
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

test('one reading takes in what the other tab saved, also while this one is writing', async ({ context }) => {
  // Each reading asks for the list once, and each save changes the mark once.
  await context.addInitScript(() => {
    const { get } = IDBObjectStore.prototype, { setItem } = Storage.prototype, done = Object.assign(window, { readings: 0, saves: 0 });
    IDBObjectStore.prototype.get = function (key) { if (key === 'strukt.json' && this.transaction.mode === 'readonly') done.readings++; return get.call(this, key); };
    Storage.prototype.setItem = function (key, value) { if (key === 'joinlet:touched:') done.saves++; setItem.call(this, key, value); };
  });
  const first = await open(context);
  for (const name of ['Dela', 'Minha']) await create(first, 'documento', name);
  await saved(first);
  const second = await open(context), editor = (page: Page) => page.locator('.cm-content:visible');
  await item(second, 'Dela').click();
  for (const page of [first, second]) await editor(page).click();
  const done = () => Promise.all([first, second].map((page) => page.evaluate(() => { const { readings, saves } = window as unknown as Record<'readings' | 'saves', number>; return { readings, saves }; })));
  const before = await done();
  await second.keyboard.type('x');
  await expect.poll(async () => { await first.keyboard.type('y'); return (await stored(first))['docs/dela.md']; }, { intervals: [100] }).toContain('x');
  await item(second, 'Minha').click();
  await expect(editor(second)).toContainText('y');
  await first.waitForTimeout(1000);
  const after = await done();
  for (const [mine, theirs] of [[0, 1], [1, 0]] as const) expect(after[mine]!.readings - before[mine]!.readings).toBeLessThanOrEqual(after[theirs]!.saves - before[theirs]!.saves);
  for (const [file, word] of [['docs/dela.md', 'x'], ['docs/minha.md', 'y']] as const) expect((await stored(first))[file]).toContain(word);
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

const connect = async (page: Page, from: string, to: string) => {
  await page.keyboard.press('Escape');
  await node(page, from).hover();
  const [start, end] = [(await node(page, from).boundingBox())!, (await node(page, to).boundingBox())!];
  await page.mouse.move(start.x + start.width, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
  await page.mouse.up();
};

// One tab compares a version, or has a proposal waiting, and the other draws on the same diagram meanwhile. What the
// first then removes goes, and with it only the connection the other made to it.
const removals: Record<string, { gone: string; ask(page: Page): Promise<void>; confirm: string }> = {
  'restoring a version': { gone: 'Meu', confirm: 'Restaurar esta versão', async ask(page) {
    await page.keyboard.press('ControlOrMeta+s');
    const dialog = page.getByRole('dialog', { name: 'Salvar versão' });
    await dialog.getByLabel('Descrição da versão').fill('Antes');
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(dialog).toHaveCount(0);
    await addNode(page, 'Meu');
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('Versões');
    await page.keyboard.press('Enter');
    await page.getByRole('complementary', { name: 'Versões' }).getByRole('button', { name: /Antes/ }).click();
  } },
  'applying a proposal of the AI': { gone: 'Kafka', confirm: 'Aplicar', async ask(page) {
    await page.route('**/api/ai/**', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"IA indisponível: defina ANTHROPIC_API_KEY no servidor."}' }));
    await page.keyboard.press('ControlOrMeta+j');
    const ai = page.getByRole('region', { name: 'Assistente de IA' });
    await ai.getByLabel('Instrução para a IA').fill('remova Kafka');
    await ai.getByRole('button', { name: 'Enviar' }).click();
  } },
};
for (const [what, { gone, ask, confirm }] of Object.entries(removals)) test(`${what} leaves what the other tab drew meanwhile`, async ({ context }) => {
  const first = await open(context), second = await open(context);
  await ask(first);
  const button = first.getByRole('button', { name: confirm, exact: true });
  await expect(button).toBeVisible();
  await expect(node(second, gone)).toBeVisible();
  for (const name of ['Solto', 'Ligado']) await addNode(second, name);
  await connect(second, 'Ligado', gone);
  const diagram = async () => JSON.parse((await stored(first))['diagrams/exemplo.strukt.json']!) as { nodes: { id: string }[]; connections: { from: string; to: string }[] };
  await expect.poll(async () => (await diagram()).connections.filter(({ from, to }) => from === 'Ligado' && to === gone).length).toBe(1);
  // It waits for the person's answer without the notice of a folder an agent wrote to.
  await expect(first.getByText(/mudou no disco/)).toHaveCount(0);
  await button.click();
  for (const page of [first, second]) {
    await expect(node(page, gone)).toHaveCount(0);
    for (const name of ['Solto', 'Ligado']) await expect(node(page, name)).toBeVisible();
    await saved(page);
  }
  const { nodes, connections } = await diagram();
  expect(nodes.map(({ id }) => id)).toEqual(expect.arrayContaining(['Solto', 'Ligado']));
  expect(JSON.stringify({ nodes, connections })).not.toContain(`"${gone}"`);
});

/** An item of each kind, and how a word gets into it while it is open. */
const ITEMS: Record<Kind, { name: string; file: string; write(page: Page, word: string): Promise<void> }> = {
  documento: { name: 'Notas', file: 'docs/notas.md', async write(page, word) {
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(`\n\n${word}`);
  } },
  diagrama: { name: 'Mapa', file: 'diagrams/mapa.strukt.json', write: addNode },
  sketch: { name: 'Rascunho', file: 'sketches/rascunho.excalidraw', async write(page, word) {
    const tool = page.locator('.excalidraw [data-testid="toolbar-text"]');
    await tool.click({ force: true });
    await expect(tool).toBeChecked();
    await page.mouse.click(600, word === 'Antes' ? 300 : 420);
    await page.locator('textarea.excalidraw-wysiwyg').fill(word);
    await page.keyboard.press('Escape');
  } },
};
for (const kind of Object.keys(ITEMS) as Kind[]) {
  const { name, file, write } = ITEMS[kind];
  const holds = (page: Page, word: string) => expect.poll(async () => (await stored(page))[file] ?? '').toContain(word);
  /** The item, open in `first` with a word in it, just deleted in `second`. */
  const deleted = async (context: BrowserContext) => {
    const first = await open(context);
    await create(first, kind, name);
    await write(first, 'Antes');
    await holds(first, 'Antes');
    const second = await open(context);
    await inFront(first, false);
    await itemAction(second, name, 'Excluir');
    await expect.poll(async () => Object.hasOwn(await stored(second), file)).toBe(false);
    return { first, second };
  };

  test(`a ${kind} written in one tab stays, though the other has just deleted it`, async ({ context }) => {
    const { first, second } = await deleted(context);
    await write(first, 'Depois');
    await holds(first, 'Depois');
    await inFront(first, true);
    // The tab that deleted it has it again, and is told why.
    await expect(second.getByText(`“${name}” mudou enquanto você excluía`)).toBeVisible();
    await expect(second.getByRole('button', { name: 'Desfazer', exact: true })).toHaveCount(0);
    for (const page of [first, second]) {
      await expect(item(page, name)).toBeVisible();
      await saved(page);
      await page.reload();
      await expect(item(page, name)).toBeVisible();
    }
    await expectStored(first, [name]);
    await holds(first, 'Antes');
    await holds(first, 'Depois');
  });

  test(`"Desfazer" in one tab leaves in a ${kind} what the other wrote since`, async ({ context }) => {
    const { first, second } = await deleted(context);
    await inFront(second, false);
    await write(first, 'Depois');
    await holds(first, 'Depois');
    await second.getByRole('button', { name: 'Desfazer', exact: true }).click();
    await expect(item(second, name)).toBeVisible();
    await saved(second);
    for (const page of [first, second]) await inFront(page, true);
    for (const page of [first, second]) {
      await saved(page);
      await page.reload();
      await expect(item(page, name)).toBeVisible();
    }
    await expectStored(first, [name]);
    await holds(first, 'Antes');
    await holds(first, 'Depois');
  });
}

// Two readers of the same files in one page are two tabs that have not heard of each other yet.
test('saves that cross keep what each one changed', async ({ page }) => {
  await page.goto('/app/');
  await expect(page.locator('.react-flow')).toBeVisible();
  const { leftovers, sameInstant, oneBehind } = await page.evaluate(async () => {
    await import('/src/workspace/appWorkspace.ts');
    const { createIdbAdapter } = await import('/src/workspace/idb.ts');
    const list = (...docs: string[]) => JSON.stringify({ version: 1, name: 'Duas abas', diagrams: [], docs: docs.map((slug) => ({ slug, title: slug })), sketches: [] });
    const notes = 'Começo\n\nFim\n';
    const cross = async (project: string, save: (one: ReturnType<typeof createIdbAdapter>, two: ReturnType<typeof createIdbAdapter>) => Promise<unknown>) => {
      await createIdbAdapter(project).batch!([{ path: 'strukt.json', text: list('notas'), expected: null }, { path: 'docs/notas.md', text: notes, expected: null }]);
      const one = createIdbAdapter(project), two = createIdbAdapter(project);
      for (const tab of [one, two]) for (const path of ['strukt.json', 'docs/notas.md', 'evidence.json']) await tab.read(path);
      await save(one, two);
      return { list: (JSON.parse((await one.read('strukt.json'))!) as { docs: { slug: string }[] }).docs.map(({ slug }) => slug).sort(), notes: await one.read('docs/notas.md'), evidence: await one.read('evidence.json') };
    };
    const change = (slug: string, text: string) => [{ path: 'strukt.json', text: list('notas', slug), expected: list('notas') }, { path: 'docs/notas.md', text, expected: notes }];
    const left = createIdbAdapter('sobras'), other = createIdbAdapter('sobras');
    await other.batch!([{ path: 'docs/sobra.md', text: 'De um item antigo', expected: null }, { path: 'docs/outra.md', text: 'Do outro', expected: null }]);
    await left.read('docs/outra.md');
    await other.batch!([{ path: 'docs/outra.md', text: 'Do outro, depois', expected: 'Do outro' }]);
    // Level again without having read either: what an older item of this name left behind is no one's text.
    (await left.reread!()).accept();
    await left.batch!([{ path: 'docs/sobra.md', text: 'Novo', expected: null }]);
    await other.batch!([{ path: 'docs/outra.md', text: 'Do outro, por fim', expected: 'Do outro, depois' }]);
    // A project replaced by the one of a ZIP is exactly that one.
    await left.batch!([{ path: 'docs/outra.md', text: 'Do ZIP', expected: 'Do outro' }], { exact: true });
    const leftovers = [await left.read('docs/sobra.md'), await left.read('docs/outra.md')];
    const fromOne = change('uma', notes.replace('Começo', 'Começo daqui')), fromTwo = change('outra', notes.replace('Fim', 'Fim dali'));
    return {
      leftovers,
      sameInstant: await cross('juntas', (one, two) => Promise.all([one.batch!(fromOne), two.batch!(fromTwo)])),
      oneBehind: await cross('atras', async (one, two) => {
        await one.batch!([...fromOne, { path: 'evidence.json', text: '{}', expected: null }]);
        // Read and not accepted: the screen never had it.
        const reading = await two.reread!();
        for (const path of ['strukt.json', 'docs/notas.md']) await reading.read(path);
        // A save also says which optional files this tab does not have: those of the other stay.
        await two.batch!([...fromTwo, { path: 'evidence.json', text: null, expected: null }]);
      }),
    };
  });
  const both = { list: ['notas', 'outra', 'uma'], notes: 'Começo daqui\n\nFim dali\n' };
  expect(leftovers).toEqual(['Novo', 'Do ZIP']);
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
    const stamp = async (tab: typeof one) => Object.values(await tab.stamps!())[0], behind = async (tab = two) => await stamp(tab) !== 0;
    const save = (text: string) => one.batch!([{ path: 'docs/notas.md', text, expected: null }]);
    const opened = await behind(), mark = () => localStorage.getItem('joinlet:touched:avisos'), { transaction } = IDBDatabase.prototype;
    // The page may close before its save is confirmed: the others were told already.
    let marked: string | null = null;
    IDBDatabase.prototype.transaction = function (...args) { const tx = transaction.apply(this, args); tx.addEventListener('complete', () => { marked ??= mark(); }); return tx; };
    await save('Um');
    IDBDatabase.prototype.transaction = transaction;
    const told = await behind(), toldFirst = marked !== null && marked === mark(), ownSave = await behind(one);
    // Every look finds it, until it is taken in: the first one may come while the tab cannot.
    const everyLook = await stamp(two) !== await stamp(two);
    const reading = await two.reread!();
    await save('Dois');
    const readAgain = reading.stale();
    reading.accept();
    const stillBehind = await behind();
    (await two.reread!()).accept();
    const takenIn = await behind();
    // Of two marks set in the same instant a tab may only see its own, but it hears of the other.
    window.dispatchEvent(new StorageEvent('storage', { key: 'joinlet:touched:avisos' }));
    return { opened, told, toldFirst, ownSave, everyLook, readAgain, stillBehind, takenIn, heard: await behind() };
  });
  expect(steps).toEqual({ opened: false, told: true, toldFirst: true, ownSave: false, everyLook: true, readAgain: true, stillBehind: true, takenIn: false, heard: true });
});

/** Two whole workspaces over the same files in one page, `tabs(project)`: each acts exactly when a test says. */
const lab = async (page: Page) => {
  await page.goto('/app/');
  await expect(page.locator('.react-flow')).toBeVisible();
  await page.evaluate(async () => {
    await import('/src/workspace/appWorkspace.ts');
    const [{ createIdbAdapter }, { createWorkspace }, { createDiagramStore }] = await Promise.all([import('/src/workspace/idb.ts'), import('/src/workspace/workspace.ts'), import('/src/state/diagramStore.ts')]);
    const scene = (...ids: string[]) => JSON.stringify({ type: 'excalidraw', version: 2, source: 'x', elements: ids.map((id) => ({ id, type: 'text', text: id, version: 1 })), appState: {}, files: {} });
    const open = async (project: string) => {
      const adapter = createIdbAdapter(project), diagram = createDiagramStore(), workspace = createWorkspace(diagram, { saveDelay: 60_000 });
      await workspace.open(adapter, () => ({ manifest: { version: 1, name: 'Loja', diagrams: [], docs: [], sketches: [] }, diagrams: {}, docs: {}, sketches: {}, board: { version: 1, cards: [], connections: [], sections: [] } }));
      const data = () => workspace.store.getState().data!;
      const write = {
        doc: (word: string, line = 'um') => workspace.setDoc('notas', data().docs.notas!.replace(line, `${line} ${word}`)),
        diagram: (word: string) => void diagram.getState().apply([{ op: 'add_node', id: word }], { [word]: { x: 400, y: 0 } }),
        sketch: (word: string) => workspace.setSketch('rascunho', scene(...JSON.parse(data().sketches.rascunho!).elements.map(({ id }: { id: string }) => id), word)),
        concern: (word: string) => workspace.setConcerns([...(data().concerns ?? []), { id: word, diagram: 'mapa', message: word, status: 'open', createdAt: '2027-01-01T00:00:00.000Z' }]),
      };
      const shows = () => ({
        listed: [...data().manifest.diagrams, ...data().manifest.docs, ...data().manifest.sketches].map(({ slug }) => slug), doc: data().docs.notas, api: data().diagrams.mapa?.layout.nodes.API?.y,
        nodes: [...(data().diagrams.mapa?.model.order ?? [])].sort(), elements: data().sketches.rascunho && JSON.parse(data().sketches.rascunho!).elements.map(({ id }: { id: string }) => id).sort(), concerns: (data().concerns ?? []).map(({ id }) => id).sort(),
      });
      return { adapter, diagram, workspace, write, shows };
    };
    Object.assign(window, {
      async tabs(project: string) {
        const first = await open(project);
        await first.workspace.create('doc', 'Notas', 'um\n\ndois\n\ntrês\n');
        await first.workspace.create('sketch', 'Rascunho', scene('antes'));
        await first.workspace.create('diagram', 'Mapa');
        first.diagram.getState().apply([{ op: 'add_node', id: 'API' }], { API: { x: 0, y: 0 } });
        await first.workspace.flush();
        const second = await open(project);
        await second.workspace.openDiagram('mapa');
        return [first, second];
      },
      /** What each tab shows once it has nothing to save nor to take in, and what a new one finds. */
      async settled(project: string, tabs: Awaited<ReturnType<typeof open>>[]) {
        for (let round = 0; round < 5; round++) for (const { workspace, adapter } of tabs) {
          await workspace.flush();
          if (Object.values(await adapter.stamps!())[0] !== 0) await workspace.reload().catch(() => {});
        }
        return [...tabs, await open(project)].map(({ shows }) => shows());
      },
    });
  });
};

test('what the person does at any moment of taking in the other tab is kept', async ({ page }) => {
  await lab(page);
  const rounds = await page.evaluate(async () => {
    const { transaction } = IDBDatabase.prototype, rounds = [];
    // One round for each access to the storage, in which they write a word, add a node and move another.
    for (let at = 0, calls = 1; calls > at; at++) {
      const [first, second] = await tabs(`momento-${at}`);
      second.write.doc('de fora');
      await second.workspace.flush();
      let typed = false;
      // Typed while the first reload reads: the next ones find it unwritten.
      first.workspace.onBeforeSwitch(() => { if (!typed) first.write.doc('antes', 'dois'); typed = true; });
      calls = 0;
      IDBDatabase.prototype.transaction = function (...args) {
        if (calls++ === at) {
          first.write.doc('depois', 'três');
          first.write.diagram('Novo');
          first.diagram.getState().apply([], { API: { x: 0, y: 300 } });
        }
        return transaction.apply(this, args);
      };
      await Promise.all([1, 2, 3].map(() => first.workspace.reload().catch(() => {})));
      await first.workspace.flush();
      IDBDatabase.prototype.transaction = transaction;
      if (calls > at) rounds.push(await settled(`momento-${at}`, [first, second]));
    }
    return rounds;
  });
  expect(rounds.length).toBeGreaterThan(20);
  rounds.forEach((shown, at) => { for (const { doc, nodes, api } of shown) expect({ doc, nodes, api }, `access ${at}`).toEqual({ doc: 'um de fora\n\ndois antes\n\ntrês depois\n', nodes: ['API', 'Novo'], api: 300 }); });
});

test('an item is deleted as this tab took it in, also when the other has saved something else since', async ({ page }) => {
  await lab(page);
  const shown = await page.evaluate(async () => {
    const [one, two] = await tabs('tomado');
    one.write.doc('dela');
    await one.workspace.flush();
    await two.workspace.reload();
    one.write.diagram('Novo');
    await one.workspace.flush();
    await two.workspace.remove('doc', 'notas');
    await two.workspace.flush();
    return settled('tomado', [one, two]);
  });
  for (const { listed, nodes } of shown) expect({ listed, nodes }).toEqual({ listed: ['mapa', 'rascunho'], nodes: ['API', 'Novo'] });
});

test('what both save in the same instant is kept, in every kind of file', async ({ page }) => {
  await lab(page);
  const { together, deleted } = await page.evaluate(async () => {
    const { createIdbAdapter } = await import('/src/workspace/idb.ts');
    const kinds = ['doc', 'diagram', 'sketch'] as const, slugs = { doc: 'notas', diagram: 'mapa', sketch: 'rascunho' };
    const together = [], deleted: Record<string, unknown[]> = {};
    for (const project of ['ida', 'volta']) {
      const pair = await tabs(project);
      pair.forEach((tab, n) => { tab.write.doc(`w${n}`, ['um', 'três'][n]); for (const kind of ['diagram', 'sketch', 'concern'] as const) tab.write[kind](`w${n}`); });
      await Promise.all((project === 'ida' ? pair : [...pair].reverse()).map(({ workspace }) => workspace.flush()));
      together.push(...await settled(project, pair));
    }
    for (const kind of kinds) for (const how of ['written first', 'deleted first', 'deleted on the way to another project']) {
      const project = `${kind} ${how}`, [one, two] = await tabs(project);
      // Whoever deletes is not looking at it, or its screen would have to leave it first.
      await two.workspace.show({ kind: 'board' });
      await two.workspace.remove(kind, slugs[kind]);
      one.write[kind]('escrito');
      if (how.endsWith('project')) { await one.workspace.flush(); await two.workspace.open(createIdbAdapter('outro'), () => two.workspace.store.getState().data!); }
      else await Promise.all((how === 'written first' ? [one, two] : [two, one]).map(({ workspace }) => workspace.flush()));
      deleted[project] = (await settled(project, how.endsWith('project') ? [one] : [one, two])).flatMap((shown) => [shown.listed.includes(slugs[kind]), JSON.stringify(shown).includes('escrito')]);
    }
    return { together, deleted };
  });
  for (const { doc, nodes, elements, concerns } of together) expect({ doc, nodes, elements, concerns }).toEqual({ doc: 'um w0\n\ndois\n\ntrês w1\n', nodes: ['API', 'w0', 'w1'], elements: ['antes', 'w0', 'w1'], concerns: ['w0', 'w1'] });
  for (const [what, shown] of Object.entries(deleted)) expect(shown, what).not.toContain(false);
});
