/**
 * Part 12 – a printer fails: the ticket is kept, a red banner appears on the POS screen,
 * it prints by itself when the printer is back, or can be printed in the browser instead.
 */
import { test, expect } from '@playwright/test';
import { newSession, waiterOrder, printer, baselineBeforeAll, CLOUD } from '../support/helpers';

// On the cloud: a printer that is off; on the cloud the shop PC agent handles that. Covered by apps/server/test/cloud-stage-c.test.js (cloud + shop PC + fake printer).
test.skip(CLOUD, 'the cloud has no printer: tickets go to the shop PC agent');

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => { await baselineBeforeAll(browser); });

test('printer off: red "Kitchen printer not working" bar, ticket kept in the queue; printer back → prints by itself, bar goes', async ({ browser }) => {
  const pos = await newSession(browser, 'pos', 'Meena', '222222');
  await pos.page.goto('/pos/tables');
  await expect(pos.page.getByTestId('print-banner')).toHaveCount(0);       // all fine at the start

  await printer.reset();
  await printer.offline();
  const w = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(w.page, 'T4', [{ name: 'Lassi', qty: 3 }]);              // the waiter is not blocked
  await w.context.close();

  const banner = pos.page.getByTestId('print-banner');
  await expect(banner).toBeVisible({ timeout: 15_000 });
  await expect(banner).toContainText('Kitchen printer not working');
  await expect(banner).toContainText('1 ticket waiting');
  await expect(banner).toContainText('refused the connection');             // the reason, in plain words
  await expect(banner.getByTestId('print-in-browser')).toContainText('Print this KOT in the browser instead');

  // the ticket is in the Print Queue, not lost
  await pos.page.locator('nav').getByRole('link', { name: /Print Queue/ }).click();
  const row = pos.page.getByTestId('print-job').first();
  await expect(row).toContainText('KOT');
  await expect(row).toContainText('Not printed — will retry');
  await expect(row).toContainText('Kitchen printer');
  await expect(row).toHaveAttribute('data-status', 'failed');
  expect((await printer.jobs()).length).toBe(0);

  // the printer comes back: the ticket prints by itself and the bar disappears
  await printer.online();
  const kot = await printer.waitFor('the waiting KOT', (t) => t.includes('3x Lassi'), 20_000);
  expect(kot.text).toContain('--- KOT ---');
  await expect(pos.page.getByTestId('print-banner')).toHaveCount(0, { timeout: 15_000 });
  await expect(pos.page.getByTestId('print-job').first()).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await pos.context.close();
});

test('printer off again: "Print this KOT in the browser instead" shows the KOT page and the ticket is not printed twice later', async ({ browser }) => {
  const pos = await newSession(browser, 'pos', 'Meena', '222222');
  await pos.page.goto('/pos/tables');
  await printer.reset();
  await printer.offline();
  const w = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(w.page, 'T4', [{ name: 'Dal Makhani', qty: 2 }]);
  await w.context.close();

  const banner = pos.page.getByTestId('print-banner');
  await expect(banner).toBeVisible({ timeout: 15_000 });
  const [popup] = await Promise.all([pos.context.waitForEvent('page'), banner.getByTestId('print-in-browser').click()]);
  await popup.waitForLoadState();
  const doc = popup.getByTestId('print-document');
  await expect(doc).toContainText(/KOT #\d+/);
  await expect(doc).toContainText('2x Dal Makhani');
  await expect(doc).toContainText('T4');
  await expect(pos.page.getByTestId('print-banner')).toHaveCount(0, { timeout: 15_000 });   // moved to the browser: bar is gone

  await popup.getByTestId('print-now').click();
  await expect(popup.getByText('Printed. You can close this page.')).toBeVisible({ timeout: 15_000 });
  await popup.close();

  await printer.online();
  await new Promise((r) => setTimeout(r, 7000));                      // two retry rounds
  expect((await printer.jobs()).filter((j) => j.text.includes('Dal Makhani')).length).toBe(0);   // not printed again on the thermal printer
  await pos.context.close();
});
