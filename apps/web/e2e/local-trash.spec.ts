import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { portugueseContext } from './support/collabHost';
import { startShareStack } from './support/shareStack';
import type { ShareStack } from './support/shareStack';

// The local app with a connected repository, an agent on its `/mcp`: what the agent deletes is on the person's screen.
let stack: ShareStack;
test.beforeEach(async () => { stack = await startShareStack(); });
test.afterEach(async () => { await stack?.dispose(); });

const file = (path: string) => join(stack.root, '.arch', path);
const put = async (path: string, value: unknown) => {
  await mkdir(dirname(file(path)), { recursive: true });
  await writeFile(file(path), typeof value === 'string' ? value : JSON.stringify(value));
};
const json = async (path: string) => JSON.parse(await readFile(file(path), 'utf8')) as Record<string, any>;
const comment = (text: string) => ({ version: 1, threads: [{ id: 't1', anchor: { kind: 'canvas', x: 10, y: 10 }, comments: [{ id: 'c1', author: 'Ana', authorId: 'u:ana', at: '2026-01-01T00:00:00.000Z', text }] }] });

for (const sharing of [false, true]) {
  test(`what an agent deletes is restored from the local app${sharing ? ' while sharing' : ''}, as it was`, async ({ browser }) => {
    test.setTimeout(90_000);
    execFileSync('git', ['init', '--quiet'], { cwd: stack.root });
    // Where the person left things: the Overview cards with a line between them, comments, and what ties the diagram to code.
    await put('board.json', { version: 1, sections: [], cards: [
      { id: 'diagram:mapa', kind: 'diagram', slug: 'mapa', x: 900, y: 500, w: 280, h: 200 },
      { id: 'doc:notas', kind: 'doc', slug: 'notas', x: 120, y: 640, w: 280, h: 200 },
    ], connections: [{ id: 'l1', from: 'doc:notas', to: 'diagram:mapa', label: 'explica' }] });
    await put('comments/doc-notas.json', comment('sobre o texto'));
    await put('comments/diagram-mapa.json', comment('sobre o mapa'));
    await put('evidence.json', { version: 1, diagrams: { mapa: { API: [{ path: 'README.md' }] } } });
    // As the app writes it: while sharing, the host rewrites the open diagram's files that way at any moment.
    await put('diagrams/mapa.layout.json', { version: 1, ...await json('diagrams/mapa.layout.json') });
    const context = await portugueseContext(browser);
    await context.addInitScript((root) => localStorage.setItem('strukt:repo', root), await realpath(stack.root));
    const page = await context.newPage();
    await page.goto(`${stack.owner}/app/`);
    const nav = page.getByRole('navigation', { name: 'Workspace' });
    const row = (title: string) => nav.getByRole('button', { name: title, exact: true });
    await expect(row('Notas')).toBeVisible();
    if (sharing) {
      expect((await stack.api('/api/share/start', { dir: await realpath(stack.root) })).status).toBe(200);
      await page.reload();
      await expect(row('Notas')).toBeVisible();
    }
    const before = {
      text: await readFile(file('docs/notas.md'), 'utf8'), model: await json('diagrams/mapa.strukt.json'), layout: await json('diagrams/mapa.layout.json'),
      board: await json('board.json'), evidence: await json('evidence.json'), doc: await json('comments/doc-notas.json'), diagram: await json('comments/diagram-mapa.json'),
    };

    const client = new Client({ name: 'e2e', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${stack.owner}/mcp`)));
    for (const item of [{ kind: 'doc', slug: 'notas' }, { kind: 'diagram', slug: 'mapa' }]) {
      const result = await client.callTool({ name: 'delete_item', arguments: item }) as { isError?: boolean; content: { text: string }[] };
      expect(result.isError, result.content[0]?.text).toBeFalsy();
    }
    await client.close();
    await page.reload();
    await expect(row('Notas')).toHaveCount(0);
    for (const title of ['Notas', 'Mapa']) {
      await nav.getByRole('button', { name: `Restaurar ${title}`, exact: true }).click();
      await expect(row(title)).toBeVisible();
    }
    await expect(nav.getByRole('button', { name: /Restaurar/ })).toHaveCount(0);

    expect(await readFile(file('docs/notas.md'), 'utf8')).toBe(before.text);
    expect(await json('diagrams/mapa.strukt.json')).toEqual(before.model);
    expect(await json('diagrams/mapa.layout.json')).toEqual(before.layout);
    expect(await json('evidence.json')).toEqual(before.evidence);
    expect(await json('comments/doc-notas.json')).toEqual(before.doc);
    expect(await json('comments/diagram-mapa.json')).toEqual(before.diagram);
    const board = await json('board.json');
    const byId = (list: { id: string }[]) => [...list].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(board.cards)).toEqual(byId(before.board.cards));
    expect(board.connections).toEqual(before.board.connections);
    await row('Notas').click();
    await expect(page.locator('.cm-content')).toContainText(before.text);
    await context.close();
  });
}

test('a guest on the local network who creates an item under a deleted name leaves its comments alone', async ({ browser }) => {
  test.setTimeout(90_000);
  execFileSync('git', ['init', '--quiet'], { cwd: stack.root });
  await put('comments/doc-notas.json', comment('sobre o texto'));
  await put('comments/diagram-mapa.json', comment('sobre o mapa'));
  const before = { doc: await json('comments/doc-notas.json'), diagram: await json('comments/diagram-mapa.json') };
  // The person has the repository open: sharing is of the connected one.
  const own = await portugueseContext(browser);
  await own.addInitScript((root) => localStorage.setItem('strukt:repo', root), await realpath(stack.root));
  const app = await own.newPage();
  await app.goto(`${stack.owner}/app/`);
  await expect(app.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Notas', exact: true })).toBeVisible();
  const started = await stack.api<{ invites: { role: string; url: string }[] }>('/api/share/start', { dir: await realpath(stack.root) });
  expect(started.status).toBe(200);
  const client = new Client({ name: 'e2e', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${stack.owner}/mcp`)));
  for (const item of [{ kind: 'doc', slug: 'notas' }, { kind: 'diagram', slug: 'mapa' }]) {
    const result = await client.callTool({ name: 'delete_item', arguments: item }) as { isError?: boolean };
    expect(result.isError).toBeFalsy();
  }
  await client.close();
  const context = await portugueseContext(browser);
  const guest = await context.newPage();
  const invite = new URL(started.body.invites.find((each) => each.role === 'edit')!.url);
  await guest.goto(`${stack.collab}${invite.pathname}${invite.search}`);
  const nav = guest.getByRole('navigation', { name: 'Workspace' });
  for (const [button, field, title] of [['Novo documento', 'Nome do documento', 'Notas'], ['Novo diagrama', 'Nome do diagrama', 'Mapa']] as const) {
    await nav.getByRole('button', { name: button, exact: true }).click();
    await guest.getByRole('textbox', { name: field }).fill(title);
    await guest.keyboard.press('Enter');
    await expect(nav.getByRole('button', { name: title, exact: true })).toBeVisible();
  }
  await expect.poll(async () => (await json('strukt.json')).docs.map((each: { slug: string }) => each.slug)).toEqual(['notas-2']);
  await expect.poll(async () => (await json('strukt.json')).diagrams.map((each: { slug: string }) => each.slug)).toEqual(['mapa-2']);
  expect(await json('comments/doc-notas.json')).toEqual(before.doc);
  expect(await json('comments/diagram-mapa.json')).toEqual(before.diagram);
  await context.close();
  await own.close();
});

for (const first of ['restores it too', 'empties the trash']) test(`a restore in one tab of the local app while the other ${first} brings the item back once`, async ({ browser }) => {
  execFileSync('git', ['init', '--quiet'], { cwd: stack.root });
  const client = new Client({ name: 'e2e', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${stack.owner}/mcp`)));
  expect((await client.callTool({ name: 'delete_item', arguments: { kind: 'doc', slug: 'notas' } }) as { isError?: boolean }).isError).toBeFalsy();
  await client.close();
  const context = await portugueseContext(browser);
  await context.addInitScript((root) => localStorage.setItem('strukt:repo', root), await realpath(stack.root));
  const tabs = [await context.newPage(), await context.newPage()];
  const restore = tabs.map((tab) => tab.getByRole('button', { name: 'Restaurar Notas', exact: true }));
  for (const [index, tab] of tabs.entries()) {
    await tab.goto(`${stack.owner}/app/`);
    await expect(restore[index]!).toBeVisible();
  }
  // The second tab's restore is held until the first is done: both decided on the same trash. Its other writes go on:
  // held in its place, one of them let the second tab look at the trash again, already empty.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let waiting = () => {};
  const asked = new Promise<void>((resolve) => { waiting = resolve; });
  await tabs[1]!.route('**/api/workspace/batch', async (route) => {
    if (route.request().postData()!.includes('.joinlet-trash/')) { waiting(); await held; }
    await route.continue();
  });
  await restore[1]!.click();
  await asked;
  const emptied = first === 'empties the trash';
  if (emptied) {
    await tabs[0]!.getByRole('button', { name: 'Esvaziar' }).click();
    await tabs[0]!.getByRole('dialog').getByRole('button', { name: 'Apagar de vez' }).click();
    await expect.poll(async () => (await readdir(file('.joinlet-trash'), { recursive: true })).filter((path) => path.endsWith('.json') || path.endsWith('.md'))).toEqual([]);
  } else {
    await restore[0]!.click();
    await expect.poll(async () => (await json('strukt.json')).docs.length).toBe(1);
  }
  await expect(restore[0]!).toHaveCount(0);
  release();
  // Told that it is back only when someone else brought it.
  if (!emptied) await expect(tabs[1]!.getByText('Este item já voltou ou foi apagado de vez.')).toBeVisible();
  for (const tab of tabs) await expect(tab.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Notas', exact: true })).toBeVisible();
  expect((await json('strukt.json')).docs.map((each: { slug: string }) => each.slug)).toEqual(['notas']);
});
