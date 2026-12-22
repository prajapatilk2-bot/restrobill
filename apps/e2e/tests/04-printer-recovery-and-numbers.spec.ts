/**
 * Part 4 – printer switched off, then back on (automatic reprint) and the KOT numbering summary.
 */
import { test, expect } from '@playwright/test';
import { newSession, printer, waiterOrder, CLOUD, cloudKotJobs } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

test('printer off: the order is still taken; when the printer is back the KOT prints by itself', async ({ browser, request }) => {
  if (CLOUD) {
    // The cloud has no printer. The order is taken and its ticket is kept for the shop PC's agent. (A printer that is off,
    // and the ticket coming out once when it is back, is tested with real processes in apps/server/test/cloud-stage-c.test.js.)
    const { page, context } = await newSession(browser, 'waiter', 'Ravi', '111111');
    const before = (await cloudKotJobs(request)).length;
    await waiterOrder(page, 'T3', [{ name: 'Lassi', qty: 1 }]);
    await expect.poll(async () => (await cloudKotJobs(request)).length, { timeout: 15_000 }).toBe(before + 1);
    await context.close();
    return;
  }
  const before = (await printer.history()).length;
  await printer.offline();
  try {
    const { page, context } = await newSession(browser, 'waiter', 'Ravi', '111111');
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

test('item 9 – every KOT of the day has its own running number: 1 2 3 4 5 6 7', async ({ request }) => {
  if (CLOUD) {
    // numbers are printed on the paper; on the cloud we can only count that every KOT has a kept ticket
    expect((await cloudKotJobs(request)).length).toBeGreaterThanOrEqual(7);
    return;
  }
  expect(await printer.kotNumbers()).toEqual([1, 2, 3, 4, 5, 6, 7]);
});
