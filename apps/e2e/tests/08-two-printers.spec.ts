/**
 * Part 8 – two different printers: KOTs go to the Kitchen printer (A, 80 mm), bills go to the Bill printer (B, 58 mm).
 */
import { test, expect } from '@playwright/test';
import { login, newSession, waiterOrder, printer, printerB, openPrinterSetup, fillSlot, savePrinters, resetPrintersToBaseline, CLOUD } from '../support/helpers';

// On the cloud: tickets on the kitchen and bill printers; on the cloud they go to the shop PC agent. Covered by apps/server/test/cloud-stage-c.test.js (cloud + shop PC + fake printer).
test.skip(CLOUD, 'the cloud has no printer: tickets go to the shop PC agent');

test.describe.configure({ mode: 'serial' });

test('admin: "Use the same printer for both" off → separate Kitchen and Bill printers, tested and saved', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await openPrinterSetup(page);
  await expect(page.getByTestId('bill-card')).toHaveCount(0);
  await page.getByTestId('same-for-both').uncheck();
  await expect(page.getByTestId('bill-card')).toBeVisible();

  await fillSlot(page, 'kitchen', { connection: 'network', host: '127.0.0.1', port: 9100, paper: '80' });
  await fillSlot(page, 'bill', { connection: 'network', host: '127.0.0.1', port: 9102, paper: '58' });

  await printer.reset(); await printerB.reset();
  await page.getByTestId('kitchen-test').click();
  await expect(page.getByTestId('kitchen-result')).toContainText('Printed.');
  await page.getByTestId('bill-test').click();
  await expect(page.getByTestId('bill-result')).toContainText('Printed.');
  await printer.waitFor('kitchen test page', (t) => /Paper:\s+80 mm/.test(t));
  await printerB.waitFor('bill test page', (t) => /Paper:\s+58 mm/.test(t));
  // each test went to its own printer only
  expect((await printer.jobs()).length).toBe(1);
  expect((await printerB.jobs()).length).toBe(1);

  await savePrinters(page);
});

test('a waiter order prints its KOT on the KITCHEN printer only', async ({ browser }) => {
  await printer.reset(); await printerB.reset();
  const { page, context } = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(page, 'T4', [{ name: 'Butter Chicken', qty: 1 }, { name: 'Dal Makhani', qty: 2 }]);
  const kot = await printer.waitFor('KOT on the kitchen printer', (t) => t.includes('--- KOT ---') && t.includes('Butter Chicken'));
  expect(kot.text).toContain('2x Dal Makhani');
  expect(kot.cut).toBe(true);
  await new Promise((r) => setTimeout(r, 1500));
  expect((await printerB.jobs()).length).toBe(0);
  await context.close();
});

test('the customer bill prints on the BILL printer only, in 58 mm width', async ({ browser }) => {
  await printer.reset(); await printerB.reset();
  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await page.goto('/pos/tables');
  await page.locator('div.cursor-pointer').filter({ has: page.getByText('T4', { exact: true }) }).click();
  await page.getByTestId('tab-billing').click();
  await page.getByTestId('create-bill-submit').click();
  await expect(page.getByText('Bill created').last()).toBeVisible();
  await page.getByTestId('tab-billing').click();
  await page.getByRole('button', { name: /Print/ }).click();

  const bill = await printerB.waitFor('bill on the bill printer', (t) => t.includes('Bill No:'));
  expect(bill.text).toContain('E2E Kitchen');
  expect(bill.text).toContain('Butter Chicken');
  expect(bill.text).toMatch(/TOTAL:\s+Rs\./);
  for (const line of bill.text.split('\n')) expect(line.length, `58 mm line too long: "${line}"`).toBeLessThanOrEqual(32);
  expect(bill.cut).toBe(true);
  await new Promise((r) => setTimeout(r, 1500));
  expect((await printer.jobs()).length).toBe(0);                      // nothing on the kitchen printer
  await context.close();
});

test('back to one printer for both', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await resetPrintersToBaseline(page);
});
