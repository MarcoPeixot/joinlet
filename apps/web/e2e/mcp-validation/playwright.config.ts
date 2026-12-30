import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.mcp.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  outputDir: '../../../../e2e-data/pw-output',
  reporter: [['list'], ['./reporter.ts']],
  use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, screenshot: 'off' },
  webServer: { command: './serve.sh', url: 'http://127.0.0.1:41300/ready', reuseExistingServer: true, timeout: 60_000 },
});
