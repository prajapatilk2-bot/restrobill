/**
 * Inventory through the Admin screens, on a brand-new EMPTY data folder.
 * Covers: enable the module, add a stock item, add a supplier, view the stock
 * movement ledger and open the day-end inventory report — all through screens.
 *
 * Depends on the first-run wizard (00-first-run-wizard.spec.ts) which creates the admin
 * user (Admin / 482115) on the empty folder. Run both specs together.
 */
import { test, expect } from '@playwright/test';
import { login } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
});

test('inventory: item, supplier, stock movements and day-end report', async ({ page }) => {
  await page.goto('/admin/inventory');
  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible();

  // Enable the module on a fresh install
  const enable = page.getByRole('button', { name: 'Enable Inventory Module' });
  if (await enable.count()) {
    await enable.click();
    await expect(page.getByText('Inventory module enabled')).toBeVisible();
  }

  // ── Add a stock item (with a low-stock alert) ──
  await page.getByRole('button', { name: 'Stock items' }).click();
  await page.getByRole('button', { name: '+ Add Item' }).click({ force: true });
  await page.getByLabel('Item name').fill('Test Atta');
  await page.getByLabel('SKU (optional)').fill('TA001');
  await page.getByLabel('Min stock (storage units)').fill('2');
  await page.getByLabel('Low-stock alert').check();
  await page.getByRole('button', { name: 'Create item' }).click();
  await expect(page.getByText('Item created')).toBeVisible();
  await page.reload(); // clear modals, keep server data + login

  // ── Add a supplier ──
  await page.getByRole('button', { name: 'Suppliers' }).click();
  await page.getByRole('button', { name: '+ Add Supplier' }).click({ force: true });
  await page.getByLabel('Supplier name').fill('Fresh Supplier');
  await page.getByRole('button', { name: 'Create supplier' }).click();
  await expect(page.getByText('Supplier created')).toBeVisible();
  await page.reload();

  // ── Stock movements ledger ──
  await page.getByRole('button', { name: 'Stock movements' }).click();
  await expect(page.getByRole('heading', { name: 'Stock movements' })).toBeVisible();
  await page.reload();

  // ── Day-end inventory report ──
  await page.getByRole('button', { name: 'Day-end report' }).click();
  await expect(page.getByRole('heading', { name: 'Day-end inventory report' })).toBeVisible();
  await page.locator('input[type="date"]').nth(0).fill('2026-01-01');
  await page.locator('input[type="date"]').nth(1).fill('2026-01-31');
  await expect(page.getByRole('cell', { name: 'Test Atta', exact: true })).toBeVisible();
});
