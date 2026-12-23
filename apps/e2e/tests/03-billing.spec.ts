/**
 * Part 3 – the cashier bills and takes payment on the POS screen.
 *
 *  Sitting 1 on T1 (two orders): cancel an item + reprint KOT (8), 10% discount (3), bill print,
 *            cash part payment, UPI "Payment received" (2), both orders close (1), Mark Free.
 *  Sitting 2 on T1: only the new order is shown, a bill is voided and re-made, then paid.
 *  Sitting 3 on T1: cashier flat-discount limit (3), then paid.
 *  Then an unpaid bill on T2 (for the dashboard test).
 *
 * Money: Masala Dosa ₹100, Lassi ₹60, Butter Chicken ₹240, Chicken 65 ₹160 – GST 2.5% + 2.5%, rounded to the rupee.
 */
import { test, expect, type Page } from '@playwright/test';
import { newSession, printer, waiterOrder, billTotal, rs, CLOUD, cloudKotJobs } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

const tab = (page: Page, name: 'order' | 'billing' | 'payment') => page.getByTestId(`tab-${name}`);
const tableCard = (page: Page, name: string) => page.locator('div.cursor-pointer').filter({ has: page.getByText(name, { exact: true }) });

async function openTable(page: Page, name: string): Promise<void> {
  await page.goto('/pos/tables');
  await tableCard(page, name).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

async function markFree(page: Page, name: string): Promise<void> {
  await page.goto('/pos/tables');
  await expect(tableCard(page, name)).toContainText('cleaning');
  await tableCard(page, name).getByRole('button', { name: 'Mark Free' }).click();
  await expect(page.getByText('Table released')).toBeVisible();
  await expect(tableCard(page, name)).toContainText('free');
}

async function waiterPlaces(browser: import('@playwright/test').Browser, table: string, items: { name: string; qty: number }[]) {
  const w = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(w.page, table, items);
  await w.context.close();
}

test.beforeAll(async () => { await printer.reset(); });

// ───────────────────────────── Sitting 1 ─────────────────────────────

test('cashier logs in; T1 shows TWO open orders', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await expect(page).toHaveURL(/\/pos\/tables/);
  await expect(tableCard(page, 'T1')).toContainText('occupied');
  await openTable(page, 'T1');
  await expect(page.getByTestId('order-card')).toHaveCount(2);
  await context.close();
});

test('item 8 – cancel an item: a CANCEL KOT prints; reprint a KOT: a REPRINT prints', async ({ browser, request }) => {
  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await openTable(page, 'T1');
  await printer.reset();

  // cancel the Paneer Tikka (asks "Yes, cancel" first)
  await page.getByRole('button', { name: 'Cancel item Paneer Tikka' }).click();
  await page.getByRole('button', { name: 'Yes, cancel' }).click();
  await expect(page.getByText(/CANCEL KOT sent/)).toBeVisible();
  if (CLOUD) {
    // nothing prints on the cloud itself: the CANCEL ticket is kept for the shop PC's agent (the third kitchen ticket)
    await expect.poll(async () => (await cloudKotJobs(request)).length, { timeout: 15_000 }).toBe(3);
  } else {
    const cancel = await printer.waitFor('CANCEL KOT', (t) => t.includes('CANCEL KOT'));
    expect(cancel.text).toContain('1x Paneer Tikka');
    expect(cancel.text).toMatch(/Table:\s+T1/);
    expect(cancel.text).toMatch(/KOT #3\b/);
  }
  await expect(page.getByText('cancelled', { exact: true })).toBeVisible();
  await expect(page.getByText('KOT #3 (CANCEL)')).toBeVisible();

  // reprint KOT #1
  await printer.reset();
  await page.getByRole('button', { name: 'Reprint KOT 1', exact: true }).click();
  await expect(page.getByText(/KOT reprint sent/)).toBeVisible();
  if (CLOUD) {
    await expect.poll(async () => (await cloudKotJobs(request)).length, { timeout: 15_000 }).toBe(4);
  } else {
    const re = await printer.waitFor('REPRINT of KOT #1', (t) => t.includes('REPRINT'));
    expect(re.text).toMatch(/KOT #1\b/);
    expect(re.text).toContain('2x Masala Dosa');
  }
  await context.close();
});

test('item 3 – a 10% discount is applied to the bill', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await openTable(page, 'T1');
  await tab(page, 'billing').click();
  await page.getByLabel('Percent %').fill('10');
  await page.getByTestId('create-bill-submit').click();
  await expect(page.getByText('Bill created').last()).toBeVisible();

  // Dosa ×2 (₹200) + Lassi (₹60) = ₹260; Paneer Tikka was cancelled and is not billed
  await tab(page, 'billing').click();
  await expect(page.getByText('Subtotal').locator('..')).toContainText(rs(26000));
  await expect(page.getByText('Discount', { exact: true }).locator('..')).toContainText(`-${rs(2600)}`);
  await expect(page.getByText(rs(billTotal(26000, 2600))).first()).toBeVisible(); // ₹246.00
  await expect(page.getByText(/Paneer/)).toHaveCount(0);
  await context.close();
});

test('bill print: the printed bill shows the discount and the total', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await openTable(page, 'T1');
  await tab(page, 'billing').click();
  await printer.reset();
  await page.getByRole('button', { name: /Print/ }).click();
  if (CLOUD) {
    // the cloud keeps the bill ticket for the shop PC's agent; the paper itself is tested in apps/server/test
    await expect(page.getByText('Print queued').last()).toBeVisible();
    await context.close();
    return;
  }
  const bill = await printer.waitFor('printed bill', (t) => t.includes('Bill No:'));
  expect(bill.text).toContain('E2E Kitchen');
  expect(bill.text).toMatch(/Discount:\s+-Rs\.26\.00/);
  expect(bill.text).toMatch(/TOTAL:\s+Rs\.246\.00/);
  expect(bill.text).toContain('Masala Dosa');
  expect(bill.text).toContain('Lassi');
  expect(bill.text).not.toContain('Paneer');
  await context.close();
});

test('cash part payment, then item 2 – UPI "Payment received" with a reference completes the bill', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await openTable(page, 'T1');
  await tab(page, 'payment').click();
  const total = billTotal(26000, 2600); // 24600

  // part payment in cash: ₹100
  await page.getByPlaceholder(/Amount \(pending/).fill('100');
  await page.getByRole('button', { name: 'Record Cash' }).click();
  await expect(page.getByText('CASH · PENDING')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('CASH ✓')).toBeVisible();
  await expect(page.getByText('Pending', { exact: true }).locator('..')).toContainText(rs(total - 10000)); // ₹146.00

  // UPI tab: QR is shown, with the amount still to pay and a button that records the payment
  await page.getByRole('button', { name: '📱 UPI' }).click();
  const qr = page.getByAltText('UPI QR');
  await expect(qr).toBeVisible();
  await expect.poll(() => qr.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(50);
  await expect(page.getByText(`Amount to receive: ${rs(total - 10000)}`)).toBeVisible();
  await expect(page.getByText('QR does NOT auto-confirm')).toBeVisible();
  await expect(page.getByText('✓ Fully Paid')).toHaveCount(0); // the QR alone does not pay the bill
  await page.getByLabel('UPI reference').fill('UTR-E2E-0001');
  await page.getByRole('button', { name: '✓ Payment received (UPI)' }).click();
  await expect(page.getByText('UPI payment recorded')).toBeVisible();
  await expect(page.getByText('UPI · UTR-E2E-0001 ✓')).toBeVisible();
  await expect(page.getByText('✓ Fully Paid')).toBeVisible();
  await context.close();
});

test('item 1 – full payment closes BOTH orders; the table screen then shows no old orders; Mark Free works', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await page.goto('/pos/tables');
  await expect(tableCard(page, 'T1')).toContainText('cleaning');

  await openTable(page, 'T1');
  await expect(page.getByText('No active orders for this table.')).toBeVisible(); // neither order stayed "placed"
  await expect(page.getByTestId('order-card')).toHaveCount(0);

  await markFree(page, 'T1');
  await openTable(page, 'T1');
  await expect(page.getByText('No active orders for this table.')).toBeVisible();
  await tab(page, 'billing').click();
  await expect(page.getByText('No orders to bill yet.')).toBeVisible(); // old PAID bill is not shown for the next customer
  await expect(page.getByText(/INV-/)).toHaveCount(0);
  await tab(page, 'payment').click();
  await expect(page.getByText('No bill waiting for payment')).toBeVisible();
  await context.close();
});

// ───────────────────────────── Sitting 2 ─────────────────────────────

test('sitting 2 – new customer on T1: only the new order is shown; void and re-make the bill; pay in cash', async ({ browser }) => {
  await waiterPlaces(browser, 'T1', [{ name: 'Butter Chicken', qty: 1 }]);
  if (!CLOUD) await printer.waitFor('KOT #4 Butter Chicken', (t) => /KOT #4\b/.test(t) && t.includes('Butter Chicken'));

  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await openTable(page, 'T1');
  await expect(page.getByTestId('order-card')).toHaveCount(1);
  await expect(page.getByText('Masala Dosa')).toHaveCount(0); // nothing from sitting 1
  await expect(page.getByText('Butter Chicken')).toBeVisible();

  await tab(page, 'billing').click();
  await expect(page.getByText(/INV-/)).toHaveCount(0);       // the old paid bill is gone
  await page.getByTestId('create-bill-submit').click();
  await expect(page.getByText('Bill created').last()).toBeVisible();
  await tab(page, 'billing').click();
  const total = billTotal(24000);                                // ₹252.00
  await expect(page.getByText(rs(total)).first()).toBeVisible();
  const firstNo = (await page.getByText(/^Bill #INV-/).first().textContent())!;

  // void it (reason is required)
  await page.getByRole('button', { name: 'Void', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Void Bill' })).toBeDisabled();
  await page.getByPlaceholder('Reason for void…').fill('Customer changed mind');
  await page.getByRole('button', { name: 'Void Bill' }).click();
  await expect(page.getByText('Bill voided')).toBeVisible();

  // the order is still open, so a new bill can be made
  await tab(page, 'billing').click();
  await expect(page.getByTestId('create-bill-submit')).toBeVisible();
  await page.getByTestId('create-bill-submit').click();
  await expect(page.getByText('Bill created').last()).toBeVisible();
  await tab(page, 'billing').click();
  const secondNo = (await page.getByText(/^Bill #INV-/).first().textContent())!;
  expect(secondNo).not.toBe(firstNo);

  // pay the exact amount in cash
  await tab(page, 'payment').click();
  await page.getByRole('button', { name: 'Exact' }).click();
  await page.getByRole('button', { name: 'Record Cash' }).click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('✓ Fully Paid')).toBeVisible();
  await markFree(page, 'T1');
  await context.close();
});

// ───────────────────────────── Sitting 3 ─────────────────────────────

test('sitting 3 – cashier discount limit applies to a flat ₹ discount too; a small one is accepted; paid and freed', async ({ browser }) => {
  await waiterPlaces(browser, 'T1', [{ name: 'Lassi', qty: 2 }]);
  if (!CLOUD) await printer.waitFor('KOT #5 Lassi', (t) => /KOT #5\b/.test(t) && t.includes('2x Lassi'));

  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await openTable(page, 'T1');
  await expect(page.getByTestId('order-card')).toHaveCount(1);
  await tab(page, 'billing').click();
  await expect(page.getByText(/INV-/)).toHaveCount(0);

  // ₹40 off a ₹120 bill is 33% – more than the cashier limit (20%)
  await page.getByLabel('Fixed ₹').fill('40');
  await page.getByTestId('create-bill-submit').click();
  // above the limit a manager must approve: the approval window opens; without approval nothing is made
  await expect(page.getByTestId('approval-message')).toContainText('more than your limit (20% of the bill)');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByText('Not approved. Nothing was changed.')).toBeVisible();
  await expect(page.getByText(/INV-/)).toHaveCount(0);

  // ₹10 off is fine
  await page.getByLabel('Fixed ₹').fill('10');
  await page.getByTestId('create-bill-submit').click();
  await expect(page.getByText('Bill created').last()).toBeVisible();
  await tab(page, 'billing').click();
  await expect(page.getByText('Discount', { exact: true }).locator('..')).toContainText(`-${rs(1000)}`);
  const total = billTotal(12000, 1000);                           // ₹116.00
  await expect(page.getByText(rs(total)).first()).toBeVisible();

  await tab(page, 'payment').click();
  await page.getByRole('button', { name: 'Exact' }).click();
  await page.getByRole('button', { name: 'Record Cash' }).click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('✓ Fully Paid')).toBeVisible();
  await markFree(page, 'T1');
  await context.close();
});

// ───────────────────── An unpaid bill (for the dashboard test) ─────────────────────

test('T2: an order is billed but NOT paid yet', async ({ browser }) => {
  await waiterPlaces(browser, 'T2', [{ name: 'Chicken 65', qty: 1 }]);
  if (!CLOUD) await printer.waitFor('KOT #6 Chicken 65', (t) => /KOT #6\b/.test(t) && t.includes('Chicken 65'));
  const { page, context } = await newSession(browser, 'pos', 'Meena', '222222');
  await openTable(page, 'T2');
  await tab(page, 'billing').click();
  await page.getByTestId('create-bill-submit').click();
  await expect(page.getByText('Bill created').last()).toBeVisible();
  await tab(page, 'payment').click();
  await expect(page.getByText('Pending', { exact: true }).locator('..')).toContainText(rs(billTotal(16000))); // ₹168.00
  await expect(page.getByText('✓ Fully Paid')).toHaveCount(0);
  await context.close();
});
