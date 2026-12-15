/**
 * Part 4 – printer switched off, then back on (automatic reprint) and the KOT numbering summary.
 */
import { test, expect } from '@playwright/test';
import { newSession, printer, waiterOrder } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

test('printer off: the order is still taken; when the printer is back the KOT prints by itself', async ({ browser }) => {
  const before = (await printer.history()).length;
  await printer.offline();
  try {
    const { page, context } = await newSession(browser, 'waiter', 'Ravi', '1111');
    await waiterOrder(page, 'T3', [{ name: 'Lassi', qty: 1 }]);   // waiter still gets "Order sent to kitchen!"
    await page.waitForTimeout(3000);
    expect((await printer.history()).length).toBe(before);          // nothing printed while the printer is off
    await context.close();
  } finally {
    await printer.online();
  }
  // the server retries failed prints every 30 seconds
  const kot = await printer.waitFor('KOT printed after the printer came back', (t) => /KOT #7\b/.test(t) && /Table:\s+T3/.test(t), 50_000);
  expect(kot.text).toContain('1x Lassi');
});

test('item 9 – every KOT of the day has its own running number: 1 2 3 4 5 6 7', async () => {
  expect(await printer.kotNumbers()).toEqual([1, 2, 3, 4, 5, 6, 7]);
});
