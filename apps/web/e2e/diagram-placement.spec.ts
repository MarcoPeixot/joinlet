import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// Where boxes land: a diagram written by an agent without positions, and nodes added by button or key.
let server: ChildProcess, origin: string;
test.beforeAll(async () => {
  server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], { env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  origin = await new Promise<string>((done, reject) => {
    const timer = setTimeout(() => reject(Error('Hosted backend did not start')), 15000);
    server.stdout!.once('data', (chunk) => { clearTimeout(timer); done(String(chunk).trim()); });
    server.once('exit', () => reject(Error('Backend exited')));
  });
});
test.afterAll(async () => { server?.kill('SIGTERM'); if (server?.exitCode === null) await new Promise((done) => server.once('exit', done)); });

const boxes = (page: Page) => page.locator('.react-flow__node').evaluateAll((nodes) => nodes.map((node) => {
  const r = node.getBoundingClientRect();
  return { id: node.getAttribute('data-id')!, x: r.x, y: r.y, w: r.width, h: r.height };
}));
const overlaps = async (page: Page) => {
  const all = await boxes(page);
  return all.flatMap((a, i) => all.slice(i + 1).filter((b) => a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1).map((b) => `${a.id} × ${b.id}`));
};

/** A new account whose workspace holds one diagram written through the API, as an agent does: no positions. */
async function agentDiagram(page: Page, ids: string[]) {
  const user = { email: `${randomUUID()}@example.test`, password: `fixture-${randomUUID()}` };
  const signIn = async (target: Page) => expect((await target.request.post(`${origin}/api/auth/login`, { headers: { origin }, data: user })).ok()).toBe(true);
  expect((await page.request.post(`${origin}/api/auth/register`, { headers: { origin }, data: user })).ok()).toBe(true);
  await signIn(page);
  const session = await (await page.request.get(`${origin}/api/remote/session`)).json() as { repo: string; csrf: string };
  const read = async (path: string) => (await (await page.request.get(`${origin}/api/remote/workspace?repo=${encodeURIComponent(session.repo)}&path=${path}`)).json()).text as string | null;
  const write = async (path: string, text: string) => {
    const response = await page.request.post(`${origin}/api/remote/workspace`, {
      headers: { origin, 'x-strukt-csrf': session.csrf, 'x-joinlet-workspace': session.repo },
      data: { repo: session.repo, path, expected: await read(path), text },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  const writeNodes = (all: string[]) => write('diagrams/agente.strukt.json', JSON.stringify({ version: 1, nodes: all.map((id) => ({ id })), connections: all.slice(1).map((to, i) => ({ from: all[i % 3]!, to })) }));
  await writeNodes(ids);
  const manifest = JSON.parse((await read('strukt.json'))!) as { diagrams: { slug: string; title: string }[] };
  await write('strukt.json', JSON.stringify({ ...manifest, diagrams: [{ slug: 'agente', title: 'Agente' }] }));
  const positions = async () => (JSON.parse((await read('diagrams/agente.layout.json')) ?? '{"nodes":{}}') as { nodes: Record<string, { x: number; y: number }> }).nodes;
  return { signIn, writeNodes, positions, saved: async () => Object.keys(await positions()).length };
}

/** Where each node is on the canvas itself, whatever the camera does. */
const placed = (page: Page) => page.locator('.react-flow__node').evaluateAll((nodes) => Object.fromEntries(nodes.map((node) => [node.getAttribute('data-id')!, (node as HTMLElement).style.transform])));
const drag = async (page: Page, id: string, dx: number, dy: number) => {
  const box = (await page.locator(`.react-flow__node[data-id="${id}"]`).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 8 });
  await page.mouse.up();
};
const IDS = ['Web', 'API', 'Auth', 'Fila', 'Banco', 'Cache'];
const open = async (page: Page, count: number) => {
  await page.goto(`${origin}/app/?lang=pt-BR`);
  await expect(page.locator('.react-flow__node')).toHaveCount(count);
  await expect.poll(() => overlaps(page)).toEqual([]);
  await page.waitForTimeout(2000);
};

test('a diagram without positions opens laid out and unsaved; new nodes never land on top of each other', async ({ page }) => {
  const { saved } = await agentDiagram(page, Array.from({ length: 12 }, (_, i) => `Servico ${i}`));

  await page.goto(`${origin}/app/?lang=pt-BR`);
  await expect(page.locator('.react-flow__node')).toHaveCount(12);
  await expect.poll(() => overlaps(page)).toEqual([]);
  await page.waitForTimeout(2000);
  // Opening saved no position.
  expect(await saved()).toBe(0);

  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'Adicionar nó (N)' }).click();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
  }
  await page.keyboard.press('n');
  await page.keyboard.press('Enter');
  await expect(page.locator('.react-flow__node')).toHaveCount(15);
  await expect.poll(() => overlaps(page)).toEqual([]);
  // The first edit saves every position, so the next visit shows the same picture.
  await expect.poll(saved).toBe(15);
});

test('two people make their first edit apart: both moves stay, and undo takes back only one’s own', async ({ page, browser }) => {
  const agent = await agentDiagram(page, IDS);
  // A's live connection can be cut while everything else stays up.
  const link = { cut: false }, sockets: { close(): Promise<void> }[] = [];
  await page.routeWebSocket(/\/api\/collaboration/, (socket) => {
    if (link.cut) return void socket.close();
    const server = socket.connectToServer();
    sockets.push(socket);
    socket.onMessage((message) => { if (!link.cut) server.send(message); });
    server.onMessage((message) => { if (!link.cut) socket.send(message); });
  });
  const context = await browser.newContext(), other = await context.newPage();
  await agent.signIn(other);
  await open(page, 6);
  await open(other, 6);
  const arranged = await placed(page);
  expect(await placed(other)).toEqual(arranged);
  expect(await agent.saved()).toBe(0);

  link.cut = true;
  for (const socket of sockets.splice(0)) await socket.close();
  await page.waitForTimeout(500);
  await drag(page, 'API', 120, 90);
  await drag(other, 'Banco', -130, 80);
  const moved = { API: (await placed(page)).API!, Banco: (await placed(other)).Banco! };
  await expect.poll(agent.saved).toBe(6);
  link.cut = false;
  for (const target of [page, other]) await expect.poll(() => placed(target), { timeout: 40_000 }).toEqual({ ...arranged, ...moved });

  await page.keyboard.press('ControlOrMeta+z');
  for (const target of [page, other]) await expect.poll(() => placed(target)).toEqual({ ...arranged, Banco: moved.Banco });
  await context.close();
});

test('an agent adds a node while someone is looking: nothing else moves, camera included', async ({ page }) => {
  const agent = await agentDiagram(page, IDS);
  await open(page, 6);
  const before = await placed(page), camera = () => page.locator('.react-flow__viewport').getAttribute('style');
  const view = await camera();
  await agent.writeNodes([...IDS, 'Novo']);
  await expect(page.locator('.react-flow__node')).toHaveCount(7, { timeout: 20_000 });
  await page.waitForTimeout(1000);
  const { Novo, ...rest } = await placed(page);
  expect(Novo).toBeDefined();
  expect(rest).toEqual(before);
  expect(await camera()).toBe(view);
  expect(await agent.saved()).toBe(0);
});

test('a node made with N while the view is full is brought into view', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 640 });
  await agentDiagram(page, IDS);
  await open(page, 6);
  for (let i = 0; i < 5; i++) await page.getByRole('button', { name: /^(Aumentar zoom|Zoom In)$/i }).click().then(() => page.waitForTimeout(300));
  await page.waitForTimeout(500);
  // Shortcuts are read from the page, not from the zoom button that still has the focus.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('n');
    await expect(page.locator('.react-flow__node')).toHaveCount(7 + i);
    // The node being named is the new one.
    await expect(page.locator('.react-flow__node:has(input, textarea)')).toBeInViewport({ ratio: 0.99 });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
  }
});
