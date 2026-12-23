/**
 * Part 10 – "Any printer (print from the browser)": A4 / 80 mm / 58 mm print pages, with and without automatic printing.
 * Kitchen = browser, 80 mm.  Bill = browser, A4.
 * (The browser's real print dialog and a real laser/inkjet printer are NOT part of these tests – they check the page that is printed.)
 */
import { test, expect, type Page } from '@playwright/test';
import { billTotal, rs, login, newSession, waiterOrder, printer, printerB, openPrinterSetup, fillSlot, savePrinters, resetPrintersToBaseline, baselineBeforeAll, CLOUD } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => { await baselineBeforeAll(browser); });

const tableCard = (page: Page, name: string) => page.locator('div.cursor-pointer').filter({ has: page.getByText(name, { exact: true }) });

test('admin sets Kitchen = browser (80 mm) and Bill = browser (A4); the test page opens as a clean page', async ({ page, context }) => {
  await login(page, 'admin', 'Admin', '482115');
  await openPrinterSetup(page);
  await page.getByTestId('same-for-both').uncheck();
  await fillSlot(page, 'kitchen', { connection: 'browser', paper: '80', auto: false });
  await fillSlot(page, 'bill', { connection: 'browser', paper: 'a4', auto: false });
  await expect(page.getByTestId('bill-paper').locator('option[value="a4"]')).toHaveCount(1);

  await page.getByTestId('bill-test').click();
  await expect(page.getByTestId('bill-result')).toContainText('Ready.');
  const [popup] = await Promise.all([context.waitForEvent('page'), page.getByTestId('bill-open-test-page').click()]);
  await popup.waitForLoadState();
  const doc = popup.getByTestId('print-document');
  await expect(doc).toBeVisible();
  await expect(doc).toHaveAttribute('data-paper', 'a4');
  await expect(doc).toContainText('TEST PRINT');
  await expect(doc).toContainText('₹123.45');
  expect(await popup.locator('style').allTextContents().then((t) => t.join(' '))).toContain('size: A4');
  await popup.close();
  await savePrinters(page);
});

test('a KOT for a browser printer waits in the Print Queue; "Print now" opens a clean 80 mm KOT page', async ({ browser }) => {
  await printer.reset(); await printerB.reset();
  const w = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(w.page, 'T1', [{ name: 'Masala Dosa', qty: 2 }]);
  await w.context.close();

  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await page.goto('/pos/print');
  const row = page.getByTestId('print-job').first();
  await expect(row).toContainText('KOT');
  await expect(row).toContainText('Waiting for the browser');
  await expect(page.getByTestId('browser-waiting')).toBeVisible();   // yellow bar: tickets waiting for the browser
  expect((await printer.jobs()).length + (await printerB.jobs()).length).toBe(0);   // nothing went to a thermal printer

  const [popup] = await Promise.all([context.waitForEvent('page'), row.getByRole('link', { name: 'Print now' }).click()]);
  await popup.waitForLoadState();
  const doc = popup.getByTestId('print-document');
  await expect(doc).toHaveAttribute('data-paper', '80');
  await expect(doc).toContainText(/KOT #\d+/);
  await expect(doc).toContainText('2x Masala Dosa');
  await expect(doc).toContainText('T1');
  await expect(doc).toContainText('Ravi');
  expect(await popup.locator('style').allTextContents().then((t) => t.join(' '))).toContain('size: 80mm auto');

  await popup.getByTestId('print-now').click();
  await expect(popup.getByText('Printed. You can close this page.')).toBeVisible({ timeout: 15_000 });
  await popup.close();
  await page.reload();
  await expect(page.getByTestId('print-job').first()).toHaveAttribute('data-status', 'done');
  await context.close();
});

test('a bill for the A4 browser printer opens as a clean A4 page with the items and the total in ₹', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await page.goto('/pos/tables');
  await tableCard(page, 'T1').click();
  await page.getByTestId('tab-billing').click();
  await page.getByTestId('create-bill-submit').click();
  await expect(page.getByText('Bill created').last()).toBeVisible();
  await page.getByTestId('tab-billing').click();
  await page.getByRole('button', { name: /🖨️ Print/ }).click();
  await expect(page.getByText('Print queued')).toBeVisible();

  await page.locator('nav').getByRole('link', { name: /Print Queue/ }).click();
  const row = page.getByTestId('print-job').first();
  await expect(row).toContainText('Bill');
  const [popup] = await Promise.all([context.waitForEvent('page'), row.getByRole('link', { name: 'Print now' }).click()]);
  await popup.waitForLoadState();
  const doc = popup.getByTestId('print-document');
  await expect(doc).toHaveAttribute('data-paper', 'a4');
  await expect(doc).toContainText('E2E Kitchen');
  await expect(doc).toContainText('Bill No:');
  await expect(doc).toContainText('Masala Dosa');
  // Everything open on T1 is billed. On a billing PC that is 2×Lassi + 3×Masala Dosa = ₹420 (+ 5% GST) because the printer specs 08 and 09 add
  // orders to T1. Those specs are skipped on the cloud (it has no printer), so there only this spec's 2×Masala Dosa = ₹200 is open.
  // the page is the printer's own layout, so the amount sits at the right-hand edge of the line
  const total = rs(billTotal(CLOUD ? 20000 : 42000));                   // e.g. ₹441.00
  await expect(doc).toContainText(new RegExp(`TOTAL:\\s*${total.replace('.', '\\.')}`));
  await expect(doc).toContainText('CGST');
  expect(await popup.locator('style').allTextContents().then((t) => t.join(' '))).toContain('size: A4');
  await popup.close();
  await context.close();
});

test('automatic browser printing: the open POS screen prints the bill by itself (no click) and the ticket is marked Printed', async ({ browser, page: adminPage }) => {
  // admin turns "print by itself" on for the bill printer
  await login(adminPage, 'admin', 'Admin', '482115');
  await openPrinterSetup(adminPage);
  await adminPage.getByTestId('same-for-both').uncheck();
  await fillSlot(adminPage, 'bill', { connection: 'browser', paper: '80', auto: true });
  await savePrinters(adminPage);

  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await page.goto('/pos/tables');
  await tableCard(page, 'T1').click();
  await page.getByTestId('tab-billing').click();
  await page.getByRole('button', { name: /Print/ }).click();
  // the POS screen opens the print page in a hidden frame by itself
  await expect(page.getByTestId('auto-print-frame')).toHaveCount(1, { timeout: 15_000 });
  await page.locator('nav').getByRole('link', { name: /Print Queue/ }).click();
  await expect(page.getByTestId('print-job').first()).toHaveAttribute('data-status', 'done', { timeout: 20_000 });
  await expect(page.getByTestId('print-job').first()).toContainText('Bill');
  await context.close();
});

test('back to one printer for both', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await resetPrintersToBaseline(page);
});
