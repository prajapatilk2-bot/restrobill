import { defineConfig } from '@playwright/test';

const PORT = process.env.E2E_PORT || '3100';

export default defineConfig({
  testDir: './tests',
  // The tests tell one story on one restaurant (set up → order → bill → pay), so run them in order.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'report' }]],
  outputDir: 'test-results',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    viewport: { width: 1280, height: 900 },
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  webServer: [
    {
      command: 'node support/fake-printer.js',
      url: 'http://127.0.0.1:9101/health',
      reuseExistingServer: false,
      timeout: 20_000,
    },
    {
      command: 'node support/fake-printer.js',
      url: 'http://127.0.0.1:9103/health',
      env: { FAKE_PRINTER_PORT: '9102', FAKE_PRINTER_CONTROL_PORT: '9103' },
      reuseExistingServer: false,
      timeout: 20_000,
    },
    {
      command: 'node support/start-server.js',
      url: `http://127.0.0.1:${PORT}/api/auth/users`,
      reuseExistingServer: false,
      timeout: 90_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
