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

test('a diagram without positions opens laid out and unsaved; new nodes never land on top of each other', async ({ page }) => {
  const user = { email: `${randomUUID()}@example.test`, password: `fixture-${randomUUID()}` };
  for (const route of ['register', 'login']) expect((await page.request.post(`${origin}/api/auth/${route}`, { headers: { origin }, data: user })).ok()).toBe(true);
  // Written through the API, as an agent does, before anyone has opened it (an open room would still hold the old one).
  const session = await (await page.request.get(`${origin}/api/remote/session`)).json() as { repo: string; csrf: string };
  const read = async (path: string) => (await (await page.request.get(`${origin}/api/remote/workspace?repo=${encodeURIComponent(session.repo)}&path=${path}`)).json()).text as string | null;
  const write = async (path: string, text: string) => {
    const response = await page.request.post(`${origin}/api/remote/workspace`, {
      headers: { origin, 'x-strukt-csrf': session.csrf, 'x-joinlet-workspace': session.repo },
      data: { repo: session.repo, path, expected: await read(path), text },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  const json = 'diagrams/agente.strukt.json', layout = 'diagrams/agente.layout.json';
  const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `Servico ${i}` }));
  const connections = nodes.slice(1).map((node, i) => ({ from: `Servico ${i % 3}`, to: node.id }));
  await write(json, JSON.stringify({ version: 1, nodes, connections }));
  const manifest = JSON.parse((await read('strukt.json'))!) as { diagrams: { slug: string; title: string }[] };
  await write('strukt.json', JSON.stringify({ ...manifest, diagrams: [{ slug: 'agente', title: 'Agente' }] }));
  const saved = async () => Object.keys(JSON.parse((await read(layout)) ?? '{"nodes":{}}').nodes).length;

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
