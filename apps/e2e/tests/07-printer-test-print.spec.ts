/**
 * Part 7 – Test print for a printer slot: plain answers ("Printed" / "Not printed, because …"),
 * paper width, paper cut, the rupee sign (Rs. / symbol) and "text as picture".
 * (Network printer = the fake printer on port 9100.)
 */
import { test, expect } from '@playwright/test';
import { login, printer, openPrinterSetup, fillSlot, resetPrintersToBaseline, CLOUD } from '../support/helpers';

// On the cloud: test printing straight to a printer; the cloud cannot reach shop printers. Covered by apps/server/test/cloud-stage-c.test.js (cloud + shop PC + fake printer).
test.skip(CLOUD, 'the cloud has no printer: tickets go to the shop PC agent');

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await openPrinterSetup(page);
  await printer.reset();
});

test('a wrong address is explained in plain words: "Not printed, because …"', async ({ page }) => {
  await fillSlot(page, 'kitchen', { connection: 'network', host: '127.0.0.1', port: 9199 });
  await page.getByTestId('kitchen-test').click();
  const result = page.getByTestId('kitchen-result');
  await expect(result).toContainText('Not printed.');
  await expect(result).toContainText('refused the connection');
  await expect(result).toHaveAttribute('data-ok', 'false');
  expect((await printer.jobs()).length).toBe(0);

  await fillSlot(page, 'kitchen', { host: 'no-such-printer.invalid', port: 9100 });
  await page.getByTestId('kitchen-test').click();
  await expect(page.getByTestId('kitchen-result')).toContainText('Not printed.');
  await expect(page.getByTestId('kitchen-result')).toContainText(/was not found|could not be reached|cannot reach/);
});

test('an empty address asks for the IP address instead of failing silently', async ({ page }) => {
  await fillSlot(page, 'kitchen', { connection: 'network', host: '' });
  await page.getByTestId('kitchen-test').click();
  await expect(page.getByTestId('kitchen-result')).toContainText(/IP address/);
});

test('test page prints with a line-width check, the rupee lines and a paper cut (80 mm = 48 characters)', async ({ page }) => {
  await fillSlot(page, 'kitchen', { connection: 'network', host: '127.0.0.1', port: 9100, paper: '80', style: 'text', rupeeAsRs: true });
  await page.getByTestId('kitchen-test').click();
  await expect(page.getByTestId('kitchen-result')).toContainText('Printed.');
  const job = await printer.waitFor('test page', (t) => t.includes('TEST PRINT'));
  expect(job.cut).toBe(true);
  expect(job.raster).toBe(false);
  expect(job.text).toContain('Printer is working correctly');
  expect(job.text).toMatch(/Paper:\s+80 mm/);
  expect(job.text).toContain('1234567890'.repeat(4) + '12345678');          // 48 characters
  expect(job.text).not.toContain('1234567890'.repeat(4) + '123456789');       // …and not 49
  expect(job.text).toMatch(/As set in Printer Setup:\s+Rs\.123\.45/);
  expect(job.text).toMatch(/As Rs\.:\s+Rs\.123\.45/);
  expect(job.text).toMatch(/As symbol:\s+₹123\.45/);
});

test('58 mm paper: lines are 32 characters wide', async ({ page }) => {
  await fillSlot(page, 'kitchen', { connection: 'network', host: '127.0.0.1', port: 9100, paper: '58' });
  await page.getByTestId('kitchen-test').click();
  await expect(page.getByTestId('kitchen-result')).toContainText('Printed.');
  const job = await printer.waitFor('58 mm test page', (t) => t.includes('TEST PRINT'));
  expect(job.text).toMatch(/Paper:\s+58 mm/);
  expect(job.text).toContain('1234567890'.repeat(3) + '12');
  expect(job.text).not.toContain('1234567890'.repeat(3) + '123');
  expect(job.cut).toBe(true);
});

test('"Print the rupee sign as Rs." switch off: the ₹ symbol is sent', async ({ page }) => {
  await fillSlot(page, 'kitchen', { connection: 'network', host: '127.0.0.1', port: 9100, paper: '80', style: 'text', rupeeAsRs: false });
  await page.getByTestId('kitchen-test').click();
  await expect(page.getByTestId('kitchen-result')).toContainText('Printed.');
  const job = await printer.waitFor('test page with symbol', (t) => t.includes('TEST PRINT'));
  expect(job.text).toMatch(/As set in Printer Setup:\s+₹123\.45/);
});

test('"Text as picture": the page is sent as a picture (₹ always correct) and is cut', async ({ page }) => {
  await fillSlot(page, 'kitchen', { connection: 'network', host: '127.0.0.1', port: 9100, paper: '80', style: 'picture' });
  await expect(page.getByTestId('kitchen-rs')).toHaveCount(0);     // the Rs. switch is only for normal text
  await page.getByTestId('kitchen-test').click();
  await expect(page.getByTestId('kitchen-result')).toContainText('Printed.');
  const job = await printer.waitFor('picture test page', (_t, j) => j.raster);
  expect(job.rasterRows).toBeGreaterThan(300);
  expect(job.cut).toBe(true);
  expect(job.text.trim()).toBe('');            // no readable text: it is all dots
  expect(job.bytes).toBeGreaterThan(5000);
});

test('the Kitchen paper and connection are remembered after Save (back to normal text, 80 mm)', async ({ page }) => {
  await resetPrintersToBaseline(page);
  await page.reload();
  await expect(page.getByTestId('kitchen-host')).toHaveValue('127.0.0.1');
  await expect(page.getByTestId('kitchen-paper')).toHaveValue('80');
  await expect(page.getByTestId('kitchen-style-text')).toBeChecked();
});
