/**
 * A document deleted on one side and edited on the other: both versions, the choice and the way back.
 * Not in CI yet: on cloud GitHub the document still drops off the list. Add it to the e2e step once every
 * document whose file exists is listed there too.
 */
import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

let server: ChildProcess, origin: string, control: string;
test.beforeEach(async () => {
  server = spawn('bun', [new URL('./fixtures/githubCloud.ts', import.meta.url).pathname], { stdio: ['ignore', 'pipe', 'inherit'] });
  [origin, control] = await new Promise<[string, string]>((done, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(Error('GitHub cloud fixture did not start')), 15000);
    server.stdout!.on('data', (chunk) => { output += String(chunk); const ready = /^(http:\S+) (http:\S+)$/m.exec(output); if (ready) { clearTimeout(timer); done([ready[1]!, ready[2]!]); } });
  });
});
test.afterEach(async () => { server?.kill('SIGTERM'); if (server?.exitCode === null) await new Promise((done) => server.once('exit', done)); });

const act = async (action: string) => (await fetch(`${control}/${action}`)).json();
type Side = { text: string | null; listed: boolean };
const doc = () => act('doc/Runbook') as Promise<{ github: Side; cloud: Side }>;

/** A new account connected to the fake repository, with a `Runbook` document both sides agree on. */
async function connected(page: Page) {
  await page.route('https://github.com/login/oauth/authorize?*', async (route) => {
    const asked = new URL(route.request().url()).searchParams;
    await route.fulfill({ status: 302, headers: { location: `${asked.get('redirect_uri')}?code=synthetic&state=${asked.get('state')}` } });
  });
  const password = 'fixture-' + randomUUID();
  await page.goto(origin + '/app/?lang=en');
  await page.getByRole('button', { name: 'Sign in to your account', exact: true }).click();
  await page.getByRole('button', { name: 'Create an account', exact: true }).click();
  await page.getByLabel('Email', { exact: true }).fill(randomUUID() + '@example.test');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  const sidebar = page.getByRole('navigation', { name: 'Workspace' });
  await expect(sidebar).toBeVisible();
  await page.getByRole('button', { name: 'Workspace menu' }).click();
  await page.getByRole('menuitem', { name: 'Connect computer or repository…', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'GitHub' });
  await panel.getByRole('button', { name: 'Connect GitHub repository', exact: true }).click();
  await panel.getByRole('combobox', { name: 'Repository branch' }).click();
  await page.getByRole('option', { name: 'main', exact: true }).click();
  await panel.getByRole('button', { name: 'Analyze and connect', exact: true }).click();
  await expect(panel.getByRole('link', { name: 'Open pull request #1' })).toBeVisible({ timeout: 30_000 });
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await act('colleague/Runbook');
  await expect(sidebar.getByText('Runbook', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(sidebar.getByText('Runbook', { exact: true })).toBeVisible();
  return sidebar;
}

async function bothVersions(page: Page) {
  const notice = page.getByRole('status').filter({ hasText: 'changed the same place in .arch/docs/runbook.md' });
  await notice.getByText('See both versions and choose').click({ timeout: 30_000 });
  return notice;
}

test('deleted on GitHub, edited in Joinlet: keep the edit, then go back to the deletion', async ({ page }) => {
  test.setTimeout(150_000);
  const sidebar = await connected(page);
  await act('drop/Runbook');
  await sidebar.getByText('Runbook', { exact: true }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('Edited in Joinlet.');

  const notice = await bothVersions(page);
  await expect(notice.locator('pre').nth(0)).toContainText('Edited in Joinlet.');
  await expect(notice.locator('pre').nth(1)).toHaveText('(deleted)');
  // Waiting for a choice, the document is still in the list.
  await expect(sidebar.getByText('Runbook', { exact: true })).toBeVisible();

  await notice.getByRole('button', { name: "Keep Joinlet's", exact: true }).click();
  await expect.poll(async () => (await doc()).github, { timeout: 30_000 }).toMatchObject({ text: expect.stringContaining('Edited in Joinlet.'), listed: true });
  expect((await doc()).cloud).toMatchObject({ text: expect.stringContaining('Edited in Joinlet.'), listed: true });
  await page.reload();
  await expect(sidebar.getByText('Runbook', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Go back to the other version', exact: true }).click();
  await expect.poll(doc, { timeout: 30_000 }).toEqual({ github: { text: null, listed: false }, cloud: { text: null, listed: false } });
  await page.reload();
  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByText('Runbook', { exact: true })).toHaveCount(0);
});

test('deleted in Joinlet, edited on GitHub: keep the edit, then go back to the deletion', async ({ page }) => {
  test.setTimeout(150_000);
  const sidebar = await connected(page);
  await act('rewrite/Runbook');
  await sidebar.getByText('Runbook', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();

  const notice = await bothVersions(page);
  await expect(notice.locator('pre').nth(0)).toHaveText('(deleted)');
  await expect(notice.locator('pre').nth(1)).toContainText('Rewritten on GitHub.');

  await notice.getByRole('button', { name: "Keep GitHub's", exact: true }).click();
  await expect.poll(doc, { timeout: 30_000 }).toMatchObject({ github: { listed: true }, cloud: { text: expect.stringContaining('Rewritten on GitHub.'), listed: true } });
  await page.reload();
  await expect(sidebar.getByText('Runbook', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Go back to the other version', exact: true }).click();
  await expect.poll(doc, { timeout: 30_000 }).toEqual({ github: { text: null, listed: false }, cloud: { text: null, listed: false } });
  await page.reload();
  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByText('Runbook', { exact: true })).toHaveCount(0);
});
