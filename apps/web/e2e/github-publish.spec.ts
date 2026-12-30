import { togglePanel } from './panelMenu';
import { test, expect } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

// The real server, real git and a real remote (a bare repository on disk). Only GitHub's `gh` is a stand-in.
let home: string, dir: string, origin: string, api: string, child: ReturnType<typeof spawn>;

const GH = `#!/usr/bin/env node
const fs = require('fs'), file = __dirname + '/prs.json';
const prs = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : [];
const [area, action, target] = process.argv.slice(2);
const flag = (name) => process.argv[process.argv.indexOf(name) + 1];
const save = () => fs.writeFileSync(file, JSON.stringify(prs));
if (area === 'auth') process.exit(0);
if (area === 'repo') console.log(flag('--json').startsWith('nameWithOwner') ? 'x/y\\nmain' : 'main');
else if (action === 'list') console.log(JSON.stringify(prs.filter((pr) => pr.head === flag('--head'))));
else if (action === 'create') { const pr = { url: 'https://github.com/x/y/pull/' + (prs.length + 1), state: 'OPEN', head: flag('--head'), body: flag('--body'), mergeable: 'MERGEABLE' }; prs.push(pr); save(); console.log(pr.url); }
else if (action === 'edit') { prs.find((pr) => pr.url === target).body = flag('--body'); save(); }
`;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const prs = async () => JSON.parse(await readFile(join(home, 'prs.json'), 'utf8').catch(() => '[]')) as { url: string; head: string; body: string; mergeable: string }[];
const diagram = (...ids: string[]) => JSON.stringify({ version: 1, nodes: ids.map((id) => ({ id })), connections: [] }, null, 2) + '\n';

test.beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'joinlet-publish-'));
  dir = join(home, 'project');
  origin = join(home, 'origin.git');
  await writeFile(join(home, 'gh'), GH);
  await chmod(join(home, 'gh'), 0o755);
  git(home, 'init', '-q', '--bare', '-b', 'main', origin);
  git(home, 'init', '-q', '-b', 'main', dir);
  for (const [key, value] of [['user.name', 'Pessoa de Exemplo'], ['user.email', 'exemplo@example.test'], ['commit.gpgsign', 'false']]) git(dir, 'config', key!, value!);
  await writeFile(join(dir, 'README.md'), '# Loja\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'início');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-q', 'origin', 'main');
  // The project's first architecture, not committed anywhere yet.
  await mkdir(join(dir, '.arch', 'diagrams'), { recursive: true });
  await writeFile(join(dir, '.arch', 'strukt.json'), JSON.stringify({ version: 1, name: 'Loja', diagrams: [{ slug: 'a', title: 'A' }], docs: [], sketches: [] }) + '\n');
  await writeFile(join(dir, '.arch', 'diagrams', 'a.strukt.json'), diagram('API'));
  // The "GitHub" side can refuse a push.
  await writeFile(join(origin, 'hooks', 'pre-receive'), `#!/bin/sh\n[ -f "${home}/refuse" ] && { echo "Permission denied to x"; exit 1; }\nexit 0\n`);
  await chmod(join(origin, 'hooks', 'pre-receive'), 0o755);

  const script = `import {createApp} from './apps/server/src/app';
 let root=null;
 const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:createApp({allowedOrigins:['http://localhost:'+process.env.STRUKT_E2E_PORT],selectedRepo:{get:()=>root,set:async value=>{root=value}}}).fetch});console.log('PORT:'+server.port);`;
  child = spawn('bun', ['-e', script], { cwd: new URL('../../..', import.meta.url).pathname, env: { ...process.env, PATH: home + delimiter + process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'] });
  api = await new Promise<string>((resolve, reject) => {
    let text = '';
    const timeout = setTimeout(() => reject(Error('Publish test API did not start.')), 15_000);
    child.stdout!.on('data', (chunk) => { text += String(chunk); const match = text.match(/PORT:(\d+)/); if (match) { clearTimeout(timeout); resolve('http://127.0.0.1:' + match[1]); } });
    child.once('exit', () => reject(Error('Publish test API exited.')));
  });
});
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });
test.afterAll(async () => { child?.kill('SIGTERM'); await rm(home, { recursive: true, force: true }); });

test('publishing survives a refused push and a reload, keeps the branch, and updates the same PR', async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.endsWith('/events')) return route.fulfill({ status: 503, body: 'Polling fallback.' });
    const response = await fetch(api + url.pathname + url.search, { method: request.method(), headers: { 'content-type': 'application/json' }, body: ['GET', 'HEAD'].includes(request.method()) ? undefined : request.postData() ?? '{}' });
    await route.fulfill({ status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? 'application/json' }, body: await response.text() });
  });
  await page.goto('/app/');
  await togglePanel(page, 'GitHub');
  const panel = page.getByRole('complementary', { name: 'GitHub' });
  await panel.getByPlaceholder('/caminho/do/repositório').fill(dir);
  await panel.getByRole('button', { name: 'Conectar repositório' }).click();
  const publish = panel.getByRole('button', { name: 'Publicar PR' });
  await expect(publish).toBeVisible({ timeout: 20_000 });
  git(dir, 'add', '.arch/strukt.json');
  const before = git(dir, 'status', '--porcelain');

  await writeFile(join(home, 'refuse'), '');
  await publish.click();
  await expect(panel.getByRole('alert').last()).toContainText('recusou o envio', { timeout: 20_000 });
  expect(git(dir, 'branch', '--show-current')).toBe('main');
  await rm(join(home, 'refuse'));
  await publish.click();
  const link = panel.getByRole('link', { name: 'https://github.com/x/y/pull/1' });
  await expect(link).toBeVisible({ timeout: 20_000 });
  const [first] = await prs();
  expect(first!.body).toContain('API');
  expect(git(origin, 'rev-list', '--count', `main..${first!.head}`)).toBe('1');
  expect(git(dir, 'branch', '--show-current')).toBe('main');
  expect(git(dir, 'status', '--porcelain')).toBe(before);
  await expect(publish).toBeHidden();

  await page.reload();
  await togglePanel(page, 'GitHub');
  await expect(link).toBeVisible({ timeout: 20_000 });

  await writeFile(join(dir, '.arch', 'diagrams', 'a.strukt.json'), diagram('API', 'Fila'));
  await panel.getByRole('button', { name: 'Atualizar', exact: true }).click();
  await publish.click();
  await expect.poll(() => git(origin, 'show', `${first!.head}:.arch/diagrams/a.strukt.json`), { timeout: 20_000 }).toContain('Fila');
  await expect(link).toBeVisible();
  expect(await prs()).toHaveLength(1);
  expect(git(origin, 'rev-list', '--count', `main..${first!.head}`)).toBe('2');

  await writeFile(join(home, 'prs.json'), JSON.stringify((await prs()).map((pr) => ({ ...pr, mergeable: 'CONFLICTING' }))));
  await panel.getByRole('button', { name: 'Atualizar', exact: true }).click();
  await expect(panel.getByRole('alert').filter({ hasText: 'conflito' })).toBeVisible({ timeout: 20_000 });
});
