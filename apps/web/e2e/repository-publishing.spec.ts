import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

let server: ChildProcess, origin: string, control: string;
test.beforeAll(async () => {
  server = spawn('bun', [new URL('./fixtures/githubCloud.ts', import.meta.url).pathname], { stdio: ['ignore', 'pipe', 'inherit'] });
  [origin, control] = await new Promise<[string, string]>((done, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(Error('GitHub cloud fixture did not start')), 15000);
    server.stdout!.on('data', (chunk) => { output += String(chunk); const ready = /^(http:\S+) (http:\S+)$/m.exec(output); if (ready) { clearTimeout(timer); done([ready[1]!, ready[2]!]); } });
  });
});
test.afterAll(async () => { server?.kill('SIGTERM'); if (server?.exitCode === null) await new Promise((done) => server.once('exit', done)); });

const act = async (action: string) => (await (await fetch(`${control}/${action}`)).json()) as { published: string; pulls: { number: number; title: string; state: string }[] };

async function openConnectPanel(page: Page) {
  await page.getByRole('button', { name: 'Workspace menu' }).click();
  await page.getByRole('menuitem', { name: 'Connect computer or repository…', exact: true }).click();
}

test('connects through GitHub, shows the architecture at once and says why publishing stopped', async ({ page }) => {
  test.setTimeout(120_000);
  const email = randomUUID() + '@example.test', password = 'fixture-' + randomUUID();
  // GitHub's authorization page: first the person cancels, then accepts.
  let answer = 'error=access_denied';
  await page.route('https://github.com/login/oauth/authorize?*', async (route) => {
    const asked = new URL(route.request().url()).searchParams;
    await route.fulfill({ status: 302, headers: { location: `${asked.get('redirect_uri')}?${answer}&state=${asked.get('state')}` } });
  });
  await page.goto(origin + '/app/?lang=en');
  await page.getByRole('button', { name: 'Sign in to your account', exact: true }).click();
  await page.getByRole('button', { name: 'Create an account', exact: true }).click();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  const sidebar = page.getByRole('navigation', { name: 'Workspace' });
  await expect(sidebar).toBeVisible();

  await openConnectPanel(page);
  const panel = page.getByRole('complementary', { name: 'GitHub' });
  await panel.getByRole('button', { name: 'Connect GitHub repository', exact: true }).click();
  // Back from GitHub with the panel open, saying what happened.
  await expect(panel.getByRole('alert')).toContainText('You cancelled the authorization on GitHub.');
  answer = 'code=synthetic';
  await panel.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(panel.getByRole('combobox', { name: 'GitHub repository' })).toContainText('org/repo');
  await expect(page).not.toHaveURL(/github=/);

  // Long branch names stay on their own row.
  await panel.getByRole('combobox', { name: 'Repository branch' }).click();
  const rows = page.getByRole('option');
  await expect(rows).toHaveCount(2);
  const [first, second] = [await rows.nth(0).boundingBox(), await rows.nth(1).boundingBox()];
  expect(first!.y + first!.height).toBeLessThanOrEqual(second!.y + 1);
  expect(await rows.evaluateAll((all) => all.every((row) => [...row.querySelectorAll('*')].every((part) => part.getBoundingClientRect().right <= row.getBoundingClientRect().right + 1 && part.getBoundingClientRect().height <= row.getBoundingClientRect().height + 1)))).toBe(true);
  await page.getByRole('option', { name: 'main', exact: true }).click();
  await panel.getByRole('button', { name: 'Analyze and connect', exact: true }).click();

  // "Created" means it is already in the sidebar.
  await expect(panel.getByRole('status').filter({ hasText: /Architecture (created|up to date)|Review required/ })).toBeVisible({ timeout: 30_000 });
  await expect(sidebar.getByText('Overview — repo', { exact: true })).toBeVisible({ timeout: 1000 });
  await expect(panel.getByRole('link', { name: 'Open pull request #1' })).toHaveAttribute('href', 'https://github.com/org/repo/pull/1');
  await expect(panel.getByRole('button', { name: 'Sync', exact: true })).toBeVisible();
  expect((await act('')).pulls[0]!.title).toContain('a arquitetura no Joinlet');
  await panel.getByRole('button', { name: 'Close', exact: true }).click();

  // A second tab, left on the Overview and reloaded there, receives what changes on GitHub.
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.getByRole('navigation', { name: 'Workspace' }).getByText('Overview', { exact: true }).click();
  await other.reload();
  const otherSidebar = other.getByRole('navigation', { name: 'Workspace' });
  await expect(otherSidebar).toBeVisible();
  // Not only the list, which is polled by itself: the whole workspace is read again.
  const readAgain = other.waitForRequest(/\/api\/remote\/workspace\?.*all=1/, { timeout: 30_000 });
  await act('colleague/Runbook');
  await readAgain;
  for (const tab of [sidebar, otherSidebar]) await expect(tab.getByText('Runbook', { exact: true })).toBeVisible({ timeout: 30_000 });
  await other.close();

  // What is created while the tab is reading the workspace again is kept, and so is what GitHub brought.
  let release = () => {}, asked = () => {};
  const held = new Promise<void>((done) => { release = done; }), reading = new Promise<void>((done) => { asked = done; });
  // The answer is taken now and delivered later: it does not have what is created in between.
  await page.route(/\/api\/remote\/workspace\?.*all=1/, async (route) => { const response = await route.fetch(); asked(); await held; await route.fulfill({ response }); }, { times: 1 });
  await act('colleague/Oncall');
  await reading;
  await sidebar.getByRole('button', { name: 'New diagram', exact: true }).click();
  await page.getByRole('textbox', { name: 'Diagram name', exact: true }).fill('Refunds');
  await page.keyboard.press('Enter');
  release();
  await page.waitForTimeout(1500);
  await expect(sidebar.getByText('Refunds', { exact: true })).toBeVisible({ timeout: 100 });
  await expect(sidebar.getByText('Oncall', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.reload();
  for (const name of ['Refunds', 'Oncall', 'Runbook']) await expect(sidebar.getByText(name, { exact: true })).toBeVisible({ timeout: 30_000 });
  await openConnectPanel(page);
  // Cancelling a new authorization is said even to someone who already had one.
  answer = 'error=access_denied';
  await page.goto(await page.evaluate(async () => {
    const session = await (await fetch('/api/remote/session')).json() as { csrf: string; repo: string };
    const response = await fetch('/api/repositories/github/authorize', { method: 'POST', headers: { 'x-strukt-csrf': session.csrf, 'x-joinlet-workspace': session.repo, 'content-type': 'application/json' }, body: '{}' });
    return ((await response.json()) as { url: string }).url;
  }));
  await expect(panel.getByRole('alert')).toContainText('You cancelled the authorization on GitHub.');
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  await expect(sidebar).toBeVisible();

  // A tab that has not read what a publication rewrote still saves what it creates.
  let stale = true;
  await page.route(/\/api\/remote\/workspace\?.*all=1/, (route) => stale ? route.abort() : route.continue());
  await act('colleague/Retro');
  await expect.poll(async () => (await act('')).published, { timeout: 30_000 }).toContain('Retro');
  await page.waitForTimeout(3000);
  await sidebar.getByRole('button', { name: 'New diagram', exact: true }).click();
  await page.getByRole('textbox', { name: 'Diagram name', exact: true }).fill('Invoices');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await act('')).published, { timeout: 30_000 }).toContain('Invoices');
  stale = false;
  await page.reload();
  for (const name of ['Invoices', 'Retro']) await expect(sidebar.getByText(name, { exact: true })).toBeVisible({ timeout: 30_000 });

  // With the panel closed, an archived repository is said on screen, with what to do.
  await act('archive');
  await sidebar.getByRole('button', { name: 'New diagram', exact: true }).click();
  await page.getByRole('textbox', { name: 'Diagram name', exact: true }).fill('Payments');
  await page.keyboard.press('Enter');
  const notice = page.getByRole('alert').filter({ hasText: 'Joinlet is not publishing to GitHub' });
  await expect(notice).toContainText('The repository is archived on GitHub.', { timeout: 20_000 });
  await expect(notice).toContainText('Your changes are still saved in the cloud.');
  await notice.getByRole('button', { name: 'Open GitHub panel', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('Unarchive it');

  // Access comes back: nothing to click.
  await act('unarchive');
  await act('later');
  await expect(panel.getByRole('alert')).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(async () => (await act('')).published, { timeout: 20_000 }).toContain('Payments');
  expect((await act('')).pulls).toHaveLength(1);

  await act('merge');
  await act('later');
  await expect(panel.getByText('Pull request merged')).toBeVisible({ timeout: 20_000 });
});
