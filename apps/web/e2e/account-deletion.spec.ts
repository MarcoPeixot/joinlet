import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const fixtures: { process: ChildProcess; origin: string }[] = [];
async function start(env: Record<string, string>) {
  const process = spawn('bun', [new URL('./fixtures/hosted.ts', import.meta.url).pathname], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...globalThis.process.env, ...env } });
  let errors = '';
  process.stderr!.on('data', chunk => { errors += chunk; });
  const origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(errors || 'Hosted fixture did not start.')), 15_000);
    process.stdout!.once('data', chunk => { clearTimeout(timer); resolve(String(chunk).trim()); });
    process.once('exit', code => { clearTimeout(timer); reject(Error(`Fixture exited ${code}: ${errors}`)); });
  });
  fixtures.push({ process, origin });
  return origin;
}
let passwordOrigin: string, githubOrigin: string;
test.beforeAll(async () => {
  passwordOrigin = await start({ JOINLET_BROWSER_PASSWORD_ONLY: '1' });
  githubOrigin = await start({});
});
test.afterAll(async () => {
  for (const { process } of fixtures) if (process.exitCode === null && !process.killed) { process.kill('SIGTERM'); await new Promise<void>(resolve => process.once('exit', () => resolve())); }
});

test('deletes the account after naming what goes, asking for the password again, and frees the address', async ({ page }) => {
  const email = `${randomUUID()}@example.test`, password = '1234567!';
  const signUp = async () => {
    await page.goto(`${passwordOrigin}/app/?lang=en`);
    await page.getByRole('button', { name: 'Create an account' }).click();
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Share workspace', exact: true })).toBeVisible();
  };
  await signUp();
  await page.getByRole('button', { name: 'Settings (⌘,)' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: 'Delete account', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete account', exact: true });
  await expect(dialog).toContainText('It cannot be undone.');
  for (const erased of ['workspaces', 'Invitation links', 'AI provider keys', 'authorizations']) await expect(dialog.getByRole('listitem').filter({ hasText: erased })).toBeVisible();
  await expect(dialog).toContainText('revoke Joinlet\'s authorization in your GitHub settings');
  const confirm = dialog.getByRole('button', { name: 'Delete account permanently' });
  await expect(confirm).toBeDisabled();

  // Escape only closes the confirmation, not Settings behind it.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(settings).toBeVisible();
  await settings.getByRole('button', { name: 'Delete account', exact: true }).click();

  await dialog.getByLabel('Enter your password to confirm').fill('not-my-password!');
  await dialog.getByLabel('I understand the deletion is permanent.').check();
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText('Incorrect email or password.');
  await dialog.getByLabel('Enter your password to confirm').fill(password);
  await confirm.click();

  // Back at the sign-in screen: the account is gone, and the address can sign up again.
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Incorrect email or password.');
  await signUp();
});

test('a GitHub-only account is deleted right after signing in, without a password', async ({ page }) => {
  await page.route('**/auth/login', async route => {
    const response = await route.fetch({ maxRedirects: 0 });
    const state = new URL(response.headers().location!).searchParams.get('state');
    await route.fulfill({ response, headers: { ...response.headers(), location: `${githubOrigin}/github/callback?code=test&state=${state}` } });
  });
  await page.goto(`${githubOrigin}/app/?lang=en`);
  await page.getByRole('button', { name: 'Continue with GitHub' }).click();
  await expect(page.getByRole('button', { name: 'Share workspace', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Settings (⌘,)' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: 'Delete account', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete account', exact: true });
  await expect(dialog.getByLabel('Enter your password to confirm')).toHaveCount(0);
  await expect(dialog).toContainText('signs in with GitHub only');
  await dialog.getByLabel('I understand the deletion is permanent.').check();
  await dialog.getByRole('button', { name: 'Delete account permanently' }).click();
  await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible();
});
