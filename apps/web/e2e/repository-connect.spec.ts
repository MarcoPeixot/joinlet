import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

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
  await page.getByRole('button', { name: /^Panels/ }).click();
  await page.getByRole('menuitemcheckbox', { name: /^GitHub/ }).click();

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
