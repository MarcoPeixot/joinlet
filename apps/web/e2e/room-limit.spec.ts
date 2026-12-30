import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { emptyModel } from '@strukt/core';
import { serializeDiagram } from '@strukt/workspace';

// The open rooms have a weight limit: past it a room waits, says so, and gets in once there is room.
let backend: ChildProcess;
let origin: string;
test.beforeAll(async () => {
  backend = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], {
    stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1' },
  });
  origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Room limit fixture did not start.')), 15_000);
    backend.stdout!.once('data', (chunk) => { clearTimeout(timer); resolve(String(chunk).trim()); });
    backend.once('exit', (code) => { clearTimeout(timer); reject(Error(`Fixture exited ${code}`)); });
  });
});
test.afterAll(async () => {
  if (backend.exitCode !== null) return;
  backend.kill('SIGTERM');
  await new Promise((done) => backend.once('exit', done));
});

test('a room past the limit says so and opens once another closes', async ({ page }) => {
  test.setTimeout(90_000);
  const api = page.context().request;
  const credentials = { email: 'limit@example.test', password: 'synthetic-password-1' };
  await api.post(`${origin}/api/auth/register`, { headers: { origin }, data: credentials });
  await api.post(`${origin}/api/auth/login`, { headers: { origin }, data: credentials });
  const { repo, csrf } = await (await api.get(`${origin}/api/remote/session`)).json() as { repo: string; csrf: string };
  const headers = { origin, 'x-strukt-csrf': csrf, 'x-joinlet-workspace': repo };
  const read = async (path: string) => (await (await api.get(`${origin}/api/remote/workspace`, { headers, params: { repo, path } })).json()) as { text: string | null };
  const write = async (path: string, text: string) => api.post(`${origin}/api/remote/workspace`, { headers, data: { repo, path, expected: (await read(path)).text, text } });

  // Four diagrams of ~800 KB each: three fit in one account's 3 MB.
  const slugs = ['d1', 'd2', 'd3', 'd4'];
  const listed = await (await api.get(`${origin}/api/remote/workspace`, { headers, params: { repo } })).json() as { files: string[] };
  // Context files of diagrams this large would pass the file limit.
  for (const path of listed.files.filter((file) => file.startsWith('context/'))) await api.post(`${origin}/api/remote/workspace`, { headers, data: { repo, path, remove: true } });
  for (const slug of slugs) {
    const model = emptyModel();
    model.elements = { API: { kind: 'node', id: 'API', description: 'x'.repeat(800_000) } };
    model.order = ['API'];
    const { json, layout } = serializeDiagram({ model, layout: { nodes: { API: { x: 0, y: 0 } }, edges: {} } });
    expect((await write(`diagrams/${slug}.strukt.json`, json)).ok()).toBe(true);
    expect((await write(`diagrams/${slug}.layout.json`, layout)).ok()).toBe(true);
  }
  const manifest = JSON.parse((await read('strukt.json')).text!) as object;
  await write('strukt.json', JSON.stringify({ ...manifest, diagrams: slugs.map((slug) => ({ slug, title: slug })) }));

  await page.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
  let joined = false;
  page.on('websocket', (socket) => {
    if (socket.url().includes('slug=d4')) socket.on('framereceived', ({ payload }) => { if (typeof payload !== 'string' && payload[0] === 1) joined = true; });
  });
  await page.goto(`${origin}/app/?lang=pt-BR`);
  const item = (name: string) => page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name, exact: true });
  await expect(item('d4')).toBeVisible();

  // Three rooms held open by other connections of the same account.
  await page.evaluate(async (workspace) => {
    const held: WebSocket[] = [];
    for (const slug of ['d1', 'd2', 'd3']) {
      const socket = new WebSocket(`ws://${location.host}/api/collaboration?repo=${encodeURIComponent(workspace)}&kind=diagram&slug=${slug}`);
      socket.binaryType = 'arraybuffer';
      await new Promise<void>((done, reject) => {
        socket.onopen = () => socket.send(new Uint8Array([0, 0]));
        socket.onmessage = (event) => { if (new Uint8Array(event.data as ArrayBuffer)[0] === 1) done(); };
        socket.onclose = (event) => reject(Error(`${slug} closed ${event.code}`));
      });
      held.push(socket);
    }
    Object.assign(window, { held });
  }, repo);

  await item('d4').click();
  const notice = page.getByText('o que você digitou fica guardado neste navegador');
  await expect(notice).toBeVisible({ timeout: 20_000 });
  // Longer than a toast and across retries: the reason stays, in one language.
  await page.waitForTimeout(6_000);
  await expect(notice).toBeVisible();
  await expect(page.getByText(/Nothing was lost|Erro na colaboração|Verifique a conexão/)).toHaveCount(0);
  expect(joined).toBe(false);

  await page.evaluate(() => (window as unknown as { held: WebSocket[] }).held[1]!.close());
  await expect.poll(() => joined, { timeout: 40_000 }).toBe(true);
  await expect(notice).toHaveCount(0);
});
