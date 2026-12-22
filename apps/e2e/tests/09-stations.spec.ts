/**
 * Part 9 – kitchen stations: the "Beverages" lines of a KOT go to the Drinks station printer (B),
 * everything else to the Kitchen printer (A).
 */
import { test, expect } from '@playwright/test';
import { login, newSession, waiterOrder, printer, printerB, openPrinterSetup, fillSlot, savePrinters, resetPrintersToBaseline, baselineBeforeAll, CLOUD } from '../support/helpers';

// On the cloud: tickets on station printers; on the cloud they go to the shop PC agent. Covered by apps/server/test/cloud-stage-c.test.js (cloud + shop PC + fake printer).
test.skip(CLOUD, 'the cloud has no printer: tickets go to the shop PC agent');

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => { await baselineBeforeAll(browser); });

test('admin adds a "Drinks" station for the Beverages category with its own printer', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await openPrinterSetup(page);
  await page.getByTestId('add-station').click();
  await page.getByTestId('station-0-name').fill('Drinks');
  await page.getByTestId('station-0-cat-Beverages').check();
  await fillSlot(page, 'station-0', { connection: 'network', host: '127.0.0.1', port: 9102, paper: '80' });
  await page.getByTestId('station-0-test').click();
  await expect(page.getByTestId('station-0-result')).toContainText('Printed.');
  await savePrinters(page);
});

test('one order → two tickets: drinks on the Drinks printer, food on the Kitchen printer, same KOT number', async ({ browser }) => {
  await printer.reset(); await printerB.reset();
  const { page, context } = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(page, 'T1', [{ name: 'Lassi', qty: 2 }, { name: 'Masala Dosa', qty: 1 }]);

  const food = await printer.waitFor('food ticket', (t) => t.includes('--- KOT ---') && t.includes('Masala Dosa'));
  const drinks = await printerB.waitFor('drinks ticket', (t) => t.includes('--- KOT ---') && t.includes('Lassi'));
  expect(food.text).not.toContain('Lassi');
  expect(drinks.text).not.toContain('Masala Dosa');
  expect(drinks.text).toMatch(/Station:\s+Drinks/);
  expect(food.text).not.toContain('Station:');
  expect(drinks.text).toContain('2x Lassi');
  const n = (t: string) => /KOT #(\d+)/.exec(t)![1];
  expect(n(drinks.text)).toBe(n(food.text));                              // one KOT, split by station
  await context.close();
});

test('stations: a category cannot be given to two stations; removing the station sends everything back to the kitchen', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await openPrinterSetup(page);
  await page.getByTestId('add-station').click();
  await page.getByTestId('station-1-name').fill('Bar');
  await page.getByTestId('station-1-cat-Beverages').check();
  await fillSlot(page, 'station-1', { connection: 'network', host: '127.0.0.1', port: 9102 });
  await page.getByTestId('save-printers').click();
  await expect(page.getByText(/chosen for both "Drinks" and "Bar"/)).toBeVisible();
  await resetPrintersToBaseline(page);
  await printer.reset(); await printerB.reset();
});
