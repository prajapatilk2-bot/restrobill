/**
 * Part 2 – the waiter takes orders on the phone screen. Each order must print a KOT on the kitchen
 * printer. Table T1 gets TWO orders (the situation that used to break billing later).
 * Covers: waiter login, waiter order → KOT print (do-not-break), item 9 (running KOT numbers).
 */
import { test, expect } from '@playwright/test';
import { newSession, printer, waiterOrder, CLOUD, cloudKotJobs } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => { await printer.reset(); });

test('waiter logs in and sees all tables free', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'waiter', 'Ravi', '111111');
  await expect(page).toHaveURL(/\/waiter$/);
  await expect(page.getByText('Select Table')).toBeVisible();
  for (const t of ['T1', 'T2', 'T3', 'T4']) {
    await expect(page.getByRole('button', { name: new RegExp(`^${t}\\s+free`) })).toBeVisible();
  }
  await context.close();
});

test('first order on T1 prints "KOT #1" with the right table, waiter and items', async ({ browser, request }) => {
  const { page, context } = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(page, 'T1', [{ name: 'Masala Dosa', qty: 2 }, { name: 'Paneer Tikka', qty: 1 }]);
  if (CLOUD) {
    // The cloud prints nothing itself: the ticket is kept and waits for the shop PC's agent. (The paper itself is tested
    // with real processes in apps/server/test/cloud-stage-c.test.js.)
    await expect.poll(async () => (await cloudKotJobs(request)).length, { timeout: 15_000 }).toBe(1);
    expect((await cloudKotJobs(request))[0].status).toBe('queued');
    await context.close();
    return;
  }
  const kot = await printer.waitFor('KOT #1 for T1', (t) => /KOT #1\b/.test(t) && t.includes('Masala Dosa'));
  expect(kot.text).toContain('--- KOT ---');
  expect(kot.text).toMatch(/Table:\s+T1/);
  expect(kot.text).toMatch(/Waiter:\s+Ravi/);
  expect(kot.text).toContain('2x Masala Dosa');
  expect(kot.text).toContain('1x Paneer Tikka');
  await context.close();
});

test('item 9 – a second order on the same table prints "KOT #2" (not "KOT #1" again)', async ({ browser, request }) => {
  const { page, context } = await newSession(browser, 'waiter', 'Ravi', '111111');
  // T1 is occupied now, and the waiter can still add another order to it
  await expect(async () => {
    await page.goto('/waiter');
    await expect(page.getByRole('button', { name: /^T1\s+occupied/ })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await waiterOrder(page, 'T1', [{ name: 'Lassi', qty: 1 }]);
  if (CLOUD) {
    await expect.poll(async () => (await cloudKotJobs(request)).length, { timeout: 15_000 }).toBe(2);
    await context.close();
    return;
  }
  const kot = await printer.waitFor('KOT #2', (t) => /KOT #2\b/.test(t) && t.includes('Lassi'));
  expect(kot.text).toMatch(/Table:\s+T1/);
  expect(kot.text).toContain('1x Lassi');
  // every ticket printed so far has its own number
  expect(await printer.kotNumbers()).toEqual([1, 2]);
  await context.close();
});
