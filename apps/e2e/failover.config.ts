import { defineConfig } from '@playwright/test';

/**
 * Stage D browser tests: the CLOUD, the SHOP PC and a fake printer are started by the test itself (it must kill and restart
 * the cloud while the browser keeps going). Needs a built server and web app, and TEST_DATABASE_URL.
 */
export default defineConfig({
  testDir: './failover',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  outputDir: 'test-results-failover',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 400, height: 800 },
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
});
