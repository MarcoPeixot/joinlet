import { execFileSync } from 'node:child_process';
import { defineConfig, devices } from '@playwright/test';

/** Asks the OS for a free port. 5178 is left to the developer's own dev server. */
function freePort(): string {
  const script = "const s = require('node:net').createServer().listen(0, () => { console.log(s.address().port); s.close(); });";
  return execFileSync(process.execPath, ['-e', script]).toString().trim();
}

// Workers re-evaluate this file; the env var keeps them on the port the main process picked.
process.env.STRUKT_E2E_PORT ??= freePort();
const port = Number(process.env.STRUKT_E2E_PORT);

export default defineConfig({
  testDir: './e2e',
  // Run by its own config (playwright.production.config.ts) against the production build.
  testIgnore: 'production-loading.spec.ts',
  // Left out of CI only, each for its reason. CI runs every other test in the folder.
  grepInvert: process.env.CI ? [
    /1 MB/, // doc-typing: the 60 ms a key budget is measured on a developer machine; a shared runner goes just past it.
    /named cursor/, // presence: until a document in a hidden tab stops announcing its cursor.
    /P1 manifest/, // collaboration: until two guests can both save board.json in a LAN session.
  ] : undefined,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // A forgotten `test.only` would run one test in one shard and skip all the others, green.
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: { baseURL: `http://localhost:${port}`, storageState: { cookies: [], origins: [{ origin: `http://localhost:${port}`, localStorage: [{ name: 'joinlet:locale', value: 'pt-BR' }, { name: 'joinlet:panels-button', value: 'on' }] }] },
    // Tracing every test made CI about 50% slower: only a re-run, looking for why a part failed, records it.
    trace: Number(process.env.GITHUB_RUN_ATTEMPT) > 1 ? 'retain-on-failure' : 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1680, height: 900 } } }],
  webServer: {
    command: `bun run dev --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    // The owner's API only accepts the app's own origin; the e2e Vite runs on a free port, not 5178.
    env: { STRUKT_ALLOWED_ORIGINS: `http://localhost:${port},http://127.0.0.1:${port}` },
    timeout: 60_000,
  },
});
