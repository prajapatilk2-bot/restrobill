/**
 * Part 5 – Admin dashboard: paid money and unpaid bills are shown separately (item 10).
 *
 * Bills today: T1 ₹246 (paid), T1 ₹252 (paid; its first copy was voided), T1 ₹116 (paid),
 *              T2 ₹168 (NOT paid). The voided bill must not count anywhere.
 */
import { test, expect } from '@playwright/test';
import { login, billTotal, rs } from '../support/helpers';

test('item 10 – "Paid" counts only money received; unpaid bills are shown on their own; voided bills are ignored', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

  const paid = billTotal(26000, 2600) + billTotal(24000) + billTotal(12000, 1000); // 246 + 252 + 116 = ₹614.00
  const unpaid = billTotal(16000);                                                  // ₹168.00
  await expect(page.getByTestId('stat-paid')).toContainText(rs(paid));
  await expect(page.getByTestId('stat-unpaid')).toContainText(rs(unpaid));
  await expect(page.getByTestId('stat-unpaid')).toContainText('1 bill waiting for payment');
  await expect(page.getByTestId('stat-bills')).toContainText('4');          // the voided bill is not counted
  // open orders: T2 (billed, unpaid) and T3 (printer test). All T1 orders are closed.
  await expect(page.getByTestId('stat-orders')).toContainText('2');
  await expect(page.getByRole('heading', { name: 'Active Orders (2)' })).toBeVisible();
  // "Today's Revenue" no longer exists: it used to add up unpaid bills
  await expect(page.getByText("Today's Revenue")).toHaveCount(0);
});
