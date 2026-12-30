import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { diagramJson, portugueseContext } from './support/collabHost';
import { startShareStack } from './support/shareStack';
import type { ShareStack, StackInvite, StackStatus } from './support/shareStack';
import { realFolder } from './support/realFolder';

// The owner keeps the shared folder open from disk while a guest edits through the host. Needs the web build.
let stack: ShareStack;
const IDS = ['Web', 'API', 'Auth', 'Fila', 'Banco', 'Cache'];
const at = (name: string) => join(stack.root, '.arch', name);
test.beforeEach(async () => {
  stack = await startShareStack();
  await writeFile(at('diagrams/mapa.strukt.json'), diagramJson(IDS));
  await writeFile(at('diagrams/mapa.layout.json'), JSON.stringify({ nodes: Object.fromEntries(IDS.map((id, i) => [id, { x: (i % 3) * 260, y: Math.floor(i / 3) * 200 }])) }));
  expect((await stack.api('/api/share/start', { dir: stack.root })).status).toBe(200);
});
test.afterEach(async () => { await stack?.dispose(); });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const position = (page: Page, id: string) => node(page, id).evaluate((el) => {
  const [, x, y] = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec((el as HTMLElement).style.transform)!;
  return `${Math.round(+x!)},${Math.round(+y!)}`;
});
const saved = async (id: string) => {
  const box = (JSON.parse(await readFile(at('diagrams/mapa.layout.json'), 'utf8')) as { nodes: Record<string, { x: number; y: number }> }).nodes[id];
  return box ? `${Math.round(box.x)},${Math.round(box.y)}` : null;
};
async function drag(page: Page, id: string, dx: number, dy: number) {
  const box = (await node(page, id).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 8 });
  await page.mouse.up();
}
async function openMap(page: Page) {
  await nav(page).getByRole('button', { name: 'Mapa', exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(IDS.length, { timeout: 20_000 });
}
async function people(browser: Browser) {
  const ownerContext = await portugueseContext(browser);
  const owner = await ownerContext.newPage();
  await realFolder(owner, stack.root);
  await owner.goto(`http://localhost:${new URL(test.info().project.use.baseURL!).port}/app/?lang=pt-BR`);
  await nav(owner).getByRole('button', { name: 'Menu do workspace' }).click();
  await owner.getByRole('menuitem', { name: /Abrir pasta/ }).click();
  await openMap(owner);
  const invite = (await stack.api<StackStatus>('/api/share/invites', { name: 'Ana', role: 'edit', ttl: '24h' })).body.invites.find((entry: StackInvite) => entry.name === 'Ana')!;
  const guestContext = await portugueseContext(browser);
  const guest = await guestContext.newPage();
  await guest.goto(invite.url);
  await openMap(guest);
  await guest.waitForTimeout(1500);
  return { owner, guest, async done() { await ownerContext.close(); await guestContext.close(); } };
}
/** Disk, owner's screen and guest's screen agree on where `id` is, and it is not where it started. */
async function kept(pages: { owner: Page; guest: Page }, id: string, moved: string) {
  await expect.poll(async () => [await saved(id), await position(pages.owner, id), await position(pages.guest, id)], { timeout: 20_000 }).toEqual([moved, moved, moved]);
}

for (const first of ['guest', 'owner'] as const) for (const gap of [200, 1000, 2000, 5000]) {
  test(`both moves stay: ${first} first, the other ${gap} ms later`, async ({ browser }) => {
    const pages = await people(browser);
    const second = first === 'guest' ? 'owner' : 'guest';
    await drag(pages[first], 'API', 60, 110);
    const one = await position(pages[first], 'API');
    await pages[first].waitForTimeout(gap);
    await drag(pages[second], 'Banco', -40, 120);
    const two = await position(pages[second], 'Banco');
    await kept(pages, 'API', one);
    await kept(pages, 'Banco', two);
    // Settled for good: the owner's screen and the file do not go back after the next poll.
    await pages.owner.waitForTimeout(5000);
    await kept(pages, 'API', one);
    await kept(pages, 'Banco', two);
    await pages.done();
  });
}

test('the owner\'s move reaches the guest without waiting for the guest to edit', async ({ browser }) => {
  const pages = await people(browser);
  await drag(pages.owner, 'API', 60, 110);
  const moved = await position(pages.owner, 'API');
  await expect.poll(() => position(pages.guest, 'API'), { timeout: 6000 }).toBe(moved);
  await pages.done();
});

test('what an agent writes in between stays too', async ({ browser }) => {
  const pages = await people(browser);
  await drag(pages.guest, 'API', 60, 110);
  const moved = await position(pages.guest, 'API');
  await pages.guest.waitForTimeout(1000);
  const model = JSON.parse(await readFile(at('diagrams/mapa.strukt.json'), 'utf8')) as { nodes: unknown[] };
  model.nodes.push({ id: 'Agente' });
  await writeFile(at('diagrams/mapa.strukt.json'), JSON.stringify(model));
  await drag(pages.owner, 'Banco', -40, 120);
  const two = await position(pages.owner, 'Banco');
  await kept(pages, 'API', moved);
  await kept(pages, 'Banco', two);
  // It crossed the owner's save: the banner takes itself away and the node is there, with nothing to click.
  await expect(node(pages.owner, 'Agente')).toBeVisible({ timeout: 10_000 });
  await expect(pages.owner.getByRole('button', { name: 'Recarregar', exact: true })).toHaveCount(0);
  await expect(node(pages.guest, 'Agente')).toBeVisible();
  expect(await readFile(at('diagrams/mapa.strukt.json'), 'utf8')).toContain('Agente');
  await pages.done();
});

test('a node each side deletes stays deleted', async ({ browser }) => {
  const pages = await people(browser);
  await node(pages.guest, 'API').click();
  await pages.guest.keyboard.press('Delete');
  await expect(node(pages.guest, 'API')).toHaveCount(0);
  await pages.guest.waitForTimeout(2000);
  await node(pages.owner, 'Banco').click();
  await pages.owner.keyboard.press('Delete');
  // Gone on the three, and still gone after the next poll.
  await pages.owner.waitForTimeout(6000);
  for (const page of [pages.owner, pages.guest]) for (const id of ['API', 'Banco']) await expect(node(page, id)).toHaveCount(0);
  expect((await readFile(at('diagrams/mapa.strukt.json'), 'utf8'))).not.toMatch(/"(API|Banco)"/);
  await pages.done();
});

test('text the two type in a document stays', async ({ browser }) => {
  const pages = await people(browser);
  const editor = (page: Page) => page.getByLabel('Editor do documento').locator('.cm-content');
  for (const page of [pages.owner, pages.guest]) {
    await nav(page).getByRole('button', { name: 'Notas' }).click();
    await expect(editor(page)).toContainText('Olá');
  }
  const type = async (page: Page, key: string, text: string) => {
    await editor(page).click();
    await expect(editor(page)).toBeFocused();
    await page.keyboard.press(key);
    await page.keyboard.type(text);
  };
  await type(pages.owner, 'ControlOrMeta+ArrowDown', ' primeiro.');
  await pages.owner.waitForTimeout(1000);
  await type(pages.guest, 'ControlOrMeta+ArrowUp', 'segundo. ');
  await expect.poll(() => readFile(at('docs/notas.md'), 'utf8'), { timeout: 20_000 }).toBe('segundo. Olá primeiro.');
  for (const page of [pages.owner, pages.guest]) await expect(editor(page)).toHaveText('segundo. Olá primeiro.', { timeout: 10_000 });
  await pages.done();
});
