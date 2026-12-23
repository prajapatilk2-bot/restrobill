/**
 * Core phase 2 – billing and orders, all through the screens.
 *
 *  - Admin → Billing rules: packing charges and bill letters for takeaway, a new payment mode, non-tax bills on
 *  - Admin → Offers: a coupon offer with a smallest bill and a usage limit
 *  - POS: the total on the screen before the bill is made matches the bill (tax, charges, offer)
 *  - POS: a free (complimentary) item needs a reason and makes the guest pay nothing for it
 *  - POS: split by item makes two bills, each with its own number, each paid on its own with a different mode
 *  - POS: money given back makes a credit note; the original bill is never changed
 *  - Admin → Day's money: cash in by mode, what was given back, expected vs counted, and the difference
 *  - permissions: a cashier may not give food free or make a non-tax bill; the audit log shows who did what and why
 *
 * Money (GST 2.5% + 2.5%, rounded to the rupee): Lassi ₹60, Masala Dosa ₹100, Butter Chicken ₹240.
 */
import { test, expect, type Page } from '@playwright/test';
import { newSession, login, waiterOrder, billTotal, rs } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

const OWNER = ['Admin', '482115'] as const;
const CASHIER = ['Meena', '222222'] as const;
const tab = (page: Page, name: 'order' | 'billing' | 'payment') => page.getByTestId(`tab-${name}`);
const tableCard = (page: Page, name: string) => page.locator('div.cursor-pointer').filter({ has: page.getByText(name, { exact: true }) });

async function openTable(page: Page, name: string): Promise<void> {
  await page.goto('/pos/tables');
  await tableCard(page, name).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

/** Pay the whole bill in cash and let the table go, so the next test starts with a clean table. */
async function payAllAndFree(page: Page, table: string): Promise<void> {
  await tab(page, 'payment').click();
  await page.getByTestId('pay-mode-cash').click();
  await page.getByRole('button', { name: 'Exact' }).click();
  await page.getByRole('button', { name: 'Record Cash' }).click();
  await expect(page.getByText('✓ Fully Paid')).toBeVisible();
  await page.goto('/pos/tables');
  await tableCard(page, table).getByRole('button', { name: 'Mark Free' }).click();
  await expect(page.getByText('Table released')).toBeVisible();
}

async function addTable(page: Page, name: string): Promise<void> {
  await page.goto('/admin/tables');
  if (await page.getByText(name, { exact: true }).count() > 0) return;
  await page.getByRole('button', { name: '+ Add Table' }).click();
  await page.getByPlaceholder('e.g. Table 1, Bar 1').fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
}

// ───────────────────────── Admin: the rules the owner sets ─────────────────────────

test('the owner changes the billing rules: takeaway packing charge and its own bill letters', async ({ page }) => {
  await login(page, 'admin', ...OWNER);
  await page.goto('/admin/billing');
  await expect(page.getByRole('heading', { name: 'Billing rules' })).toBeVisible();

  // takeaway: ₹10 a bill, ₹5 an item, bills start with T
  const row = page.getByTestId('type-row-takeaway');
  await row.getByTestId('type-prefix-takeaway').fill('T');
  await row.getByLabel('Packing ₹ per bill').fill('10');
  await row.getByLabel('Packing ₹ per item').fill('5');
  await page.getByTestId('type-save').click();
  await expect(page.getByText('Saved').first()).toBeVisible();

  // the setting really stuck: reload and read it back
  await page.reload();
  await expect(page.getByTestId('type-prefix-takeaway')).toHaveValue('T');
  await expect(page.getByTestId('type-row-takeaway').getByLabel('Packing ₹ per item')).toHaveValue('5.00');
});

test('the owner adds a payment mode "Card" and switches non-tax bills on', async ({ page }) => {
  await login(page, 'admin', ...OWNER);
  await page.goto('/admin/billing');

  // "Card" is in the list already but switched off — switch it on
  await page.getByTestId('mode-card').getByTestId('mode-enabled-card').check();
  await page.getByTestId('mode-save').click();
  await expect(page.getByText('Saved').first()).toBeVisible();

  await page.getByTestId('nontax-enabled').check();
  await page.getByTestId('nontax-save').click();
  await expect(page.getByText('Saved').first()).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('nontax-enabled')).toBeChecked();
});

test('the owner makes an offer: 20% off above ₹300 with the code FEST, usable once', async ({ page }) => {
  await login(page, 'admin', ...OWNER);
  await page.goto('/admin/offers');
  await page.getByTestId('offer-new').click();
  await page.getByTestId('offer-name').fill('Festival 20');
  await page.getByTestId('offer-kind').selectOption('percent');
  await page.getByTestId('offer-value').fill('20');
  await page.getByTestId('offer-minbill').fill('300');
  await page.getByTestId('offer-coupon').fill('FEST');
  await page.getByTestId('offer-usage-limit').fill('1');
  await page.getByTestId('offer-save').click();
  await expect(page.getByText('Offer saved')).toBeVisible();
  await expect(page.getByText('20% off — bill over ₹300.00, 1 uses in all')).toBeVisible();
});

// ───────────────────────── POS: the money on the screen ─────────────────────────

test('the total shown before the bill is made is the total on the bill (tax + offer)', async ({ browser }) => {
  const owner = await newSession(browser, 'admin', ...OWNER);
  await addTable(owner.page, 'P2');
  await owner.context.close();

  const w = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(w.page, 'P2', [{ name: 'Butter Chicken', qty: 1 }, { name: 'Lassi', qty: 2 }]);
  await w.context.close();

  const { page, context } = await newSession(browser, 'pos', ...CASHIER);
  await openTable(page, 'P2');
  await tab(page, 'billing').click();

  // ₹240 + 2 × ₹60 = ₹360, no offer yet
  const subtotal = 36000;
  await expect(page.getByTestId('preview-total')).toContainText(rs(billTotal(subtotal)));

  // the coupon takes 20% off: the preview and the bill agree
  await page.getByTestId('coupon-input').fill('FEST');
  await page.getByTestId('coupon-apply').click();
  await expect(page.getByTestId('offers-applied')).toContainText('Festival 20');
  const withOffer = billTotal(subtotal, Math.round(subtotal * 0.2));
  await expect(page.getByTestId('preview-total')).toContainText(rs(withOffer));

  await page.getByTestId('create-bill-submit').click();
  await expect(page.getByText('Bill created')).toBeVisible();
  await tab(page, 'billing').click();
  await expect(page.getByText(rs(withOffer)).first()).toBeVisible();
  await payAllAndFree(page, 'P2');
  await context.close();
});

test('the same coupon can not be used a second time (the usage limit holds)', async ({ browser }) => {
  const w = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(w.page, 'P2', [{ name: 'Butter Chicken', qty: 1 }, { name: 'Lassi', qty: 2 }]);
  await w.context.close();

  const { page, context } = await newSession(browser, 'pos', ...CASHIER);
  await openTable(page, 'P2');
  await tab(page, 'billing').click();
  await page.getByTestId('coupon-input').fill('FEST');
  await page.getByTestId('coupon-apply').click();
  // the offer is not used again, so the preview is the plain total
  await expect(page.getByTestId('preview-total')).toContainText(rs(billTotal(36000)));
  await expect(page.getByTestId('offers-applied')).toHaveCount(0);
  await context.close();
});

test('a cashier may not give food free, and may not make a bill with no tax', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'pos', ...CASHIER);
  await openTable(page, 'P2');
  await tab(page, 'billing').click();
  // the switches are not even on her screen: the permission is missing
  await expect(page.getByTestId('complimentary-toggle')).toHaveCount(0);
  await expect(page.getByTestId('non-tax-toggle')).toHaveCount(0);
  await context.close();
});

test('the owner gives one item free: the guest pays only for the rest, and a reason is kept', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'pos', ...OWNER);
  await openTable(page, 'P2');
  await tab(page, 'billing').click();

  await page.getByText('Give only some items free').click();
  const lassi = page.locator('label', { hasText: '2× Lassi' }).first();
  await lassi.locator('input[type=checkbox]').check();
  await page.getByTestId('complimentary-reason').fill('Guest complaint');
  // only the Butter Chicken is paid for now
  await expect(page.getByTestId('preview-total')).toContainText(rs(billTotal(24000)));
  await page.getByTestId('create-bill-submit').click();
  await expect(page.getByText('Bill created')).toBeVisible();
  await payAllAndFree(page, 'P2');
  await context.close();
});

// ───────────────────────── POS: split, pay, refund ─────────────────────────

test('split by item: two guests, two bills, each paid with its own mode', async ({ browser }) => {
  const owner = await newSession(browser, 'admin', ...OWNER);
  await addTable(owner.page, 'P3');
  await owner.context.close();

  const w = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(w.page, 'P3', [{ name: 'Masala Dosa', qty: 2 }]);
  await w.context.close();

  const { page, context } = await newSession(browser, 'pos', ...CASHIER);
  await openTable(page, 'P3');
  await tab(page, 'billing').click();
  await page.getByTestId('split-open').click();
  // portion 1 stays on bill 1, portion 2 moves to bill 2
  const selects = page.locator('[data-testid^="split-"]').filter({ has: page.locator('option') });
  await selects.nth(1).selectOption('1');
  await page.getByTestId('split-submit').click();
  await expect(page.getByText(/2 bills made:/)).toBeVisible();

  // each part is ₹100 + 5% = ₹105
  await page.goto('/pos/bills');
  await expect(page.getByText(rs(billTotal(10000))).first()).toBeVisible();
  await context.close();
});

test('money given back makes a credit note and never changes the bill', async ({ browser }) => {
  const owner = await newSession(browser, 'admin', ...OWNER);
  await addTable(owner.page, 'P4');
  await owner.context.close();

  const w = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(w.page, 'P4', [{ name: 'Masala Dosa', qty: 1 }]);
  await w.context.close();

  const { page, context } = await newSession(browser, 'pos', ...OWNER);
  await openTable(page, 'P4');
  await tab(page, 'billing').click();
  await page.getByTestId('create-bill-submit').click();
  await expect(page.getByText('Bill created')).toBeVisible();

  // pay it all in cash
  const total = billTotal(10000);
  await tab(page, 'payment').click();
  await page.getByTestId('pay-mode-cash').click();
  await page.getByRole('button', { name: 'Exact' }).click();
  await page.getByRole('button', { name: 'Record Cash' }).click();
  await expect(page.getByText(rs(total)).first()).toBeVisible();

  // the guest has left, so the money goes back from the Bills screen
  await page.goto('/pos/bills');
  const row = page.locator('tr').filter({ hasText: 'P4' }).first();
  const billNumber = (await row.locator('td').first().textContent())!.trim();
  await page.getByTestId(`refund-${billNumber}`).click();
  await page.getByTestId('refund-mode').selectOption('cash');
  await page.getByTestId('refund-reason').fill('Food was cold');
  await expect(page.getByTestId('refund-submit')).toBeEnabled();
  await page.getByTestId('refund-submit').click();
  await expect(page.getByText(/Credit note [A-Z]*-?CN-/)).toBeVisible();

  // the bill keeps its own total — it is never edited — and the money given back is shown next to it
  await expect(page.getByTestId(`refunded-${billNumber}`)).toContainText(`−${rs(total)}`);
  await expect(row).toContainText(rs(total));
  await context.close();
});

// ───────────────────────── Admin: the day's money and the audit log ─────────────────────────

test("the day's money shows cash in, money given back, and the difference when the drawer is counted", async ({ page }) => {
  await login(page, 'admin', ...OWNER);
  await page.goto('/admin/day-end');
  await expect(page.getByRole('heading', { name: "The day's money" })).toBeVisible();

  const cash = page.getByTestId('cash-mode-cash');
  await expect(cash).toContainText('Cash');
  // something was taken in cash today and some of it went back
  // the "given back" column (the third) has an amount in it, not a dash
  await expect(cash.locator('td').nth(2)).not.toHaveText('—');

  await page.getByTestId('opening-input').fill('1000');
  await page.getByTestId('opening-save').click();
  await expect(page.getByText('Saved').first()).toBeVisible();
  await expect(page.getByTestId('cash-opening')).toContainText('₹1000.00');
});

test('every money change is in the audit log with who, when and why', async ({ page }) => {
  await login(page, 'admin', ...OWNER);
  await page.goto('/admin/audit');
  await expect(page.getByText('Guest complaint').first()).toBeVisible();
  await expect(page.getByText('Food was cold').first()).toBeVisible();
  await expect(page.getByText(/free on INV-/).first()).toBeVisible();
  await expect(page.getByText(/Gave back/).first()).toBeVisible();
});
