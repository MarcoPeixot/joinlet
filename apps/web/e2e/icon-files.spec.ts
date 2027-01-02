// Icons come from files that load when first needed. One that does not arrive must not cost the icon, or the export, until a reload.
// It runs on the built app: the browser keeps a failed file, and asking at another address depends on how the build writes the request.
import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILE_NAMES = ['lucide', 'simple-subset', 'iconNames', 'simple-icons', 'logos-subset', 'gcp', 'specialist-icons'];
const FILES = new RegExp(`/assets/(${FILE_NAMES.join('|')})-[\\w-]+\\.js`);
/** At least one name from each of them. */
const ICONS = ['archive-restore', 'rails', 'zotero', 'aws-ec2', 'gcp:cloud-run', 'domain:qubit'];

let server: ChildProcess, origin: string;
test.beforeAll(async () => {
  const data = mkdtempSync(join(tmpdir(), 'joinlet-icon-files-'));
  mkdirSync(join(data, 'posts'));
  writeFileSync(join(data, 'posts', 'icones.json'), JSON.stringify({ version: 1, nodes: ICONS.map((icon, index) => ({ id: `n${index}`, label: icon, icon })) }));
  server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], { env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1', JOINLET_BROWSER_OPTIONAL_LOGIN: '1', JOINLET_BROWSER_DATA: data }, stdio: ['ignore', 'pipe', 'inherit'] });
  origin = await new Promise<string>((done, reject) => {
    const timer = setTimeout(() => reject(Error('Hosted backend did not start')), 15_000);
    server.stdout!.once('data', (chunk) => { clearTimeout(timer); done(String(chunk).trim()); });
    server.once('exit', () => reject(Error('Backend exited')));
  });
});
test.afterAll(async () => { server?.kill('SIGTERM'); if (server?.exitCode === null) await new Promise((done) => server.once('exit', done)); });

test.use({ locale: 'pt-BR', storageState: { cookies: [], origins: [] } });

test('an icon whose file did not arrive shows "?", comes by itself later, and does not stop the export for good', async ({ page }) => {
  await page.route(FILES, (route) => route.abort());
  await page.goto(`${origin}/app/?post=icones`);
  const unknown = page.locator('#canvas .react-flow__node path[d="M12 17h.01"]'); // the dot of the "?"
  await expect(unknown).toHaveCount(ICONS.length);
  const exportSvg = async () => {
    await page.getByRole('button', { name: 'Exportar', exact: true }).click();
    await page.getByRole('menuitem', { name: /Exportar SVG/ }).click();
  };
  await exportSvg();
  await expect(page.getByText('Sem conexão com o Joinlet.')).toBeVisible();

  // The whole screen asks again once every 5 s, and dragging a card does not start that over at each frame.
  let asked = 0;
  page.on('request', (request) => { if (FILES.test(request.url())) asked++; });
  const card = (await page.locator('#canvas .react-flow__node').first().boundingBox())!;
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await page.mouse.down();
  for (let step = 1; step <= 60; step++) await page.mouse.move(card.x + card.width / 2 + step * 2, card.y + card.height / 2);
  await page.mouse.up();
  expect(asked).toBeLessThanOrEqual(2 * FILE_NAMES.length);

  await page.unroute(FILES);
  const downloading = page.waitForEvent('download');
  await exportSvg();
  const svg = await readFile((await (await downloading).path())!, 'utf8');
  expect(svg).toContain('#D30001'); // the red of Rails
  expect(svg).not.toContain('M12 17h.01');
  await expect(unknown).toHaveCount(0, { timeout: 10_000 });
});
