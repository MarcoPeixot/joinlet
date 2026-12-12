import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { addItem, newWorkspace, workspaceFiles } from '../../../packages/workspace/src/workspace';

let server: ChildProcess, origin: string;
test.beforeAll(async () => {
  server = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], { env: { ...process.env, JOINLET_BROWSER_PASSWORD_ONLY: '1', JOINLET_BROWSER_OPTIONAL_LOGIN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  origin = await new Promise<string>((done, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(Error('Hosted backend did not start')), 15000);
    server.stdout!.on('data', (chunk) => { output += String(chunk); if (output.includes('\n')) { clearTimeout(timer); done(output.trim().split('\n')[0]!); } });
  });
});
test.afterAll(async () => { server?.kill('SIGTERM'); if (server?.exitCode === null) await new Promise((done) => server.once('exit', done)); });

async function openConnectPanel(page: Page) {
  await page.getByRole('button', { name: 'Workspace menu' }).click();
  await page.getByRole('menuitem', { name: 'Connect computer or repository…', exact: true }).click();
}

const status = (patch: Record<string, unknown>) => ({
  id: 'c1', phase: 'queued', completed: 0, total: 0, analyzedRevision: null, persistedRevision: null, coverage: 'partial', pending: [], proposals: [],
  metrics: { files: 0, reads: 0, aiCalls: 0, written: 0 }, kind: 'github', repo: 'acme/twin', branch: 'main', ...patch,
});

test('connecting a GitHub repository: repositories appear by themselves, progress is visible and the agent step follows', async ({ page }) => {
  const email = randomUUID() + '@example.test', password = 'fixture-' + randomUUID();
  await page.goto(origin + '/app/?lang=en');
  await page.getByRole('button', { name: 'Sign in to your account', exact: true }).click();
  await page.getByRole('button', { name: 'Create an account', exact: true }).click();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();

  // GitHub is already authorized for this account; the connection itself is simulated.
  let connection: Record<string, unknown> | null = null, release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  await page.route('**/api/repositories', async (route) => {
    const data = await (await route.fetch()).json();
    await route.fulfill({ json: { ...data, connections: connection ? [connection] : [], githubConfigured: true, githubConnected: true } });
  });
  await page.route('**/api/repositories/github/repos', (route) => route.fulfill({ json: { repos: [{ name: 'acme/twin', branch: 'main' }] } }));
  await page.route('**/api/repositories/github/branches?*', (route) => route.fulfill({ json: { branches: ['main', 'develop'] } }));
  await page.route('**/api/repositories/github', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await held;
    connection = status({ phase: 'queued' });
    await route.fulfill({ status: 202, json: connection });
  });

  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'New diagram', exact: true }).click();
  await page.getByRole('textbox', { name: 'Diagram name', exact: true }).fill('Twin');
  await page.keyboard.press('Enter');
  await openConnectPanel(page);

  // No "Connect GitHub repository" click: the only repository and its branch are already chosen.
  const repo = page.getByRole('combobox', { name: 'GitHub repository' }), branch = page.getByRole('combobox', { name: 'Repository branch' });
  await expect(repo).toContainText('acme/twin');
  await expect(branch).toContainText('main');
  await expect(page.getByRole('button', { name: 'Connect GitHub repository', exact: true })).toHaveCount(0);

  // A styled list, not the operating system's menu.
  await branch.click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.getByRole('option', { name: 'develop' }).click();
  await expect(branch).toContainText('develop');

  // Something visibly happens while the repository is being reached.
  await page.getByRole('button', { name: 'Analyze and connect', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Connecting to GitHub…', exact: true })).toBeVisible();
  release();
  await expect(page.getByRole('status').filter({ hasText: 'Analysis queued' })).toBeVisible();

  // The architecture is written but the optional AI pass has not run: that is done, not "pending".
  connection = status({ phase: 'paused', completed: 3, total: 3, analyzedRevision: '9cd2b6a5a88a', persistedRevision: '4af8304571d0', pending: ['AI provider is not configured; semantic code analysis is pending.'] });
  await expect(page.getByRole('status').filter({ hasText: 'Architecture created' })).toBeVisible();
  await expect(page.getByText('Analysis pending', { exact: true })).toHaveCount(0);
  const next = page.getByLabel('Next step');
  await expect(next).toContainText('Next step: let your agent polish it');
  await expect(next).toContainText('claude mcp add --scope user --transport http joinlet');
  await expect(next).toContainText('get_architecture');
  await expect(page.getByRole('button', { name: 'Copy request' })).toBeVisible();
});

const PROJECT: Record<string, string> = {
  'README.md': '# Shop\n\nA small shop with a web front end and a Python API.\n',
  '.gitignore': 'local/\n',
  '.env': 'TOKEN=SENTINEL_ENV\n',
  'local/notes.py': 'SENTINEL_IGNORED = 1\n',
  'backend/app/main.py': 'from app.routers import users\n',
  'backend/app/routers/users.py': 'from app.services import accounts\n',
  'backend/app/services/accounts.py': 'def total():\n    return "SENTINEL_BODY"\n',
  'web/src/main.ts': "import { get } from './api/client';\nget();\n",
  'web/src/api/client.ts': 'export const get = () => fetch("/api/users");\n',
};

/** The native picker cannot be driven: hand the app a real directory from the browser's private file system. */
async function pickerReturns(page: Page, files: Record<string, string>) {
  await page.addInitScript((files) => {
    Object.assign(window, { showDirectoryPicker: async () => {
      const project = await (await navigator.storage.getDirectory()).getDirectoryHandle('shop', { create: true });
      for (const [path, text] of Object.entries(files)) {
        const parts = path.split('/'), name = parts.pop()!;
        let dir = project;
        for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
        const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await writable.write(text);
        await writable.close();
      }
      return project;
    } });
  }, files);
}

/** A fresh account on a workspace with one empty diagram. */
async function openNewWorkspace(page: Page) {
  const email = randomUUID() + '@example.test', password = 'fixture-' + randomUUID();
  await page.goto(origin + '/app/?lang=en');
  await page.getByRole('button', { name: 'Sign in to your account', exact: true }).click();
  await page.getByRole('button', { name: 'Create an account', exact: true }).click();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'New diagram', exact: true }).click();
  await page.getByRole('textbox', { name: 'Diagram name', exact: true }).fill('Draft');
  await page.keyboard.press('Enter');
}

test('choosing the project folder draws the architecture in the workspace without uploading the code', async ({ page }) => {
  await pickerReturns(page, PROJECT);
  const sent: string[] = [], failures: string[] = [];
  page.on('request', (request) => sent.push(request.postData() ?? ''));
  page.on('response', (response) => { if (response.status() >= 400 && response.request().method() !== 'GET') failures.push(`${response.status()} ${response.url()}`); });

  await openNewWorkspace(page);
  // The workspace menu's "Open folder…" goes straight to the folder picker.
  await page.getByRole('button', { name: 'Workspace menu' }).click();
  await page.getByRole('menuitem', { name: /^Open folder/ }).click();
  await expect(page.getByText(/Architecture created from \d+ files/).first()).toBeVisible({ timeout: 60000 });
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
  expect(failures).toEqual([]);
  expect(sent.join('\n')).not.toMatch(/SENTINEL/);

  // The panel's button does the same, and choosing again updates instead of failing on what is already there.
  await openConnectPanel(page);
  await page.getByRole('button', { name: 'Choose project folder', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /To update it, choose the folder again/ })).toBeVisible({ timeout: 60000 });
  expect(failures).toEqual([]);

  // It is saved in the workspace, not only drawn: it survives a reload.
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Workspace' }).getByText(/Overview/).first()).toBeVisible();
});

test('a folder that already has .arch opens it in an untouched workspace', async ({ page }) => {
  const data = addItem(newWorkspace('Curated'), 'doc', 'Decisions we made', '# Decisions we made\n\nWritten by hand.\n').data;
  const arch = Object.fromEntries(Object.entries(workspaceFiles(data)).map(([path, text]) => ['.arch/' + path, text]));
  // `cloud.json` is something a cloud workspace refuses to store: it must be left behind, not fail the import.
  await pickerReturns(page, { ...PROJECT, ...arch, '.arch/cloud.json': '{}' });
  await openNewWorkspace(page);

  await page.getByRole('button', { name: 'Workspace menu' }).click();
  await page.getByRole('menuitem', { name: /^Open folder/ }).click();
  await expect(page.getByText(/Architecture created from \d+ files/).first()).toBeVisible({ timeout: 60000 });
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Workspace' }).getByText('Decisions we made')).toBeVisible();
});
