/**
 * Part 11 – "No printer / show on kitchen screen only": the KOT appears on /kitchen with a Ready button.
 * Kitchen = screen only, Bill = network printer A.
 */
import { test, expect } from '@playwright/test';
import { login, newSession, waiterOrder, printer, printerB, openPrinterSetup, fillSlot, savePrinters, resetPrintersToBaseline, baselineBeforeAll } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => { await baselineBeforeAll(browser); });

test('admin sets the kitchen to "No printer — show on the Kitchen screen only"', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await openPrinterSetup(page);
  // with one shared printer "screen only" is not offered (the bill still needs a printer)
  await expect(page.getByTestId('kitchen-connection').locator('option[value="screen"]')).toHaveCount(0);
  await page.getByTestId('same-for-both').uncheck();
  await fillSlot(page, 'bill', { connection: 'network', host: '127.0.0.1', port: 9100, paper: '80' });
  await fillSlot(page, 'kitchen', { connection: 'screen' });
  await expect(page.getByText('Nothing is printed. Tickets appear on the Kitchen screen')).toBeVisible();
  await page.getByTestId('kitchen-test').click();
  await expect(page.getByTestId('kitchen-result')).toContainText('Kitchen screen');
  await savePrinters(page);
});

test('an order shows on the Kitchen screen (nothing prints); "Ready" clears it', async ({ browser }) => {
  await printer.reset(); await printerB.reset();
  const kitchen = await newSession(browser, 'pos', 'Meena', '222222');          // log in once; the kitchen tablet uses the same login
  await kitchen.page.goto('/kitchen');
  await expect(kitchen.page.getByRole('heading', { name: /Kitchen/ })).toBeVisible();

  const w = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(w.page, 'T3', [{ name: 'Chicken 65', qty: 1 }, { name: 'Lassi', qty: 2 }]);
  await w.context.close();

  // appears by itself (live)
  // (older tickets from the earlier tests are still open on this screen, so pick ours by table and items)
  const ours = () => kitchen.page.getByTestId('kitchen-card').filter({ hasText: 'T3' }).filter({ hasText: '1× Chicken 65' }).filter({ hasText: '2× Lassi' });
  const card = ours();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText(/KOT #\d+/);
  await expect(card).toContainText('T3');
  await expect(card).toContainText('1× Chicken 65');
  await expect(card).toContainText('2× Lassi');
  await expect(card).toContainText('Ravi');
  expect((await printer.jobs()).length + (await printerB.jobs()).length).toBe(0);

  await card.getByTestId('kitchen-ready').click();
  await expect(ours()).toHaveCount(0);
  await kitchen.page.reload();
  await expect(kitchen.page.getByTestId('kitchen-card').first()).toBeVisible();   // other tickets are still there…
  await expect(ours()).toHaveCount(0);                                             // …ours stays cleared
  await kitchen.context.close();
});

test('a cancelled item shows as a red "do NOT make" card on the Kitchen screen', async ({ browser }) => {
  const kitchen = await newSession(browser, 'pos', 'Meena', '222222');
  await kitchen.page.goto('/kitchen');
  const w = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(w.page, 'T3', [{ name: 'Dal Makhani', qty: 1 }]);
  await w.context.close();
  const dal = kitchen.page.getByTestId('kitchen-card').filter({ hasText: 'T3' }).filter({ hasText: '1× Dal Makhani' });
  await expect(dal).toBeVisible({ timeout: 15_000 });

  // the cashier cancels it on the POS table screen
  const pos = await newSession(browser, 'pos', 'Meena', '222222');
  await pos.page.goto('/pos/tables');
  await pos.page.locator('div.cursor-pointer').filter({ has: pos.page.getByText('T3', { exact: true }) }).click();
  await pos.page.getByRole('button', { name: 'Cancel item Dal Makhani' }).click();
  await pos.page.getByTestId('cancel-reason').fill('Wrong item sent');
  await pos.page.getByTestId('cancel-item-confirm').click();
  await pos.context.close();

  const cancelCard = kitchen.page.getByTestId('kitchen-card').filter({ hasText: 'Cancelled — do NOT make' }).filter({ hasText: 'Dal Makhani' });
  await expect(cancelCard).toBeVisible({ timeout: 15_000 });
  await expect(cancelCard).toContainText('Dal Makhani');
  await cancelCard.getByTestId('kitchen-ready').click();
  await expect(cancelCard).toHaveCount(0);
  await kitchen.context.close();
});

test('back to one printer for both', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await resetPrintersToBaseline(page);
});
