import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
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
