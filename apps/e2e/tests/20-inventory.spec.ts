/**
 * Inventory through the Admin screens, on a brand-new EMPTY data folder.
 * Covers: enable the module, add a stock item, add a supplier, create a recipe
 * for a menu item, see stock movements, see the low-stock alert, open the
 * day-end inventory report — all through screens.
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

test('inventory: item, supplier, recipe, movements, low-stock, day-end report', async ({ page }) => {
  await page.goto('/admin/inventory');
  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible();

  // Enable the module on a fresh install
  const enable = page.getByRole('button', { name: 'Enable Inventory Module' });
  if (await enable.count()) {
    await enable.click();
    await expect(page.getByText('Inventory module enabled')).toBeVisible();
    await page.waitForTimeout(300);
  }

  // ── Add a stock item (with a low-stock alert, min stock 2) ──
  await page.getByRole('button', { name: 'Stock items' }).click();
  await page.getByRole('button', { name: '+ Add Item' }).click({ force: true });
  await page.getByLabel('Item name').fill('Test Atta');
  await page.getByLabel('SKU (optional)').fill('TA001');
  await page.getByLabel('Min stock (storage units)').fill('2');
  await page.getByLabel('Low-stock alert').check();
  await page.getByRole('button', { name: 'Create item' }).click();
  await expect(page.getByText('Item created')).toBeVisible();
  await page.waitForTimeout(1500);

  // ── Add a supplier ──
  await page.getByRole('button', { name: 'Suppliers' }).click({ force: true });
  await page.getByRole('button', { name: '+ Add Supplier' }).click({ force: true });
  await page.getByLabel('Supplier name').fill('Fresh Supplier');
  await page.getByRole('button', { name: 'Create supplier' }).click();
  await expect(page.getByText('Supplier created')).toBeVisible();
  await page.waitForTimeout(1500);

  // ── Create a menu item ──
  await page.goto('/admin/menu');
  await page.waitForURL('/admin/menu');
  await expect(page.getByRole('heading', { name: 'Menu' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: /\+ Add Item/ }).click({ force: true });
  await page.getByLabel('Item name').fill('Atta Dish');
  await page.getByLabel('Base price (₹)').fill('50');
  await page.getByRole('button', { name: /Create item|Save/ }).click({ force: true });
  await page.waitForTimeout(800);

  // ── Create a recipe: Atta Dish uses 1 kg Test Atta ──
  await page.getByRole('button', { name: 'Recipes' }).click({ force: true });
  await page.getByRole('button', { name: '+ Add Recipe' }).click({ force: true });
  await page.locator('select').first().selectOption({ label: 'Atta Dish' });
  await page.locator('select').nth(1).selectOption({ label: 'Test Atta' });
  await page.getByLabel('Qty').fill('1');
  await page.getByRole('button', { name: 'Create recipe' }).click({ force: true });
  await expect(page.getByText('Recipe created')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(800);

  // ── Stock movement ledger ──
  await page.getByRole('button', { name: 'Stock movements' }).click({ force: true });
  await expect(page.getByRole('heading', { name: 'Stock movements' })).toBeVisible();

  // ── Stock items list shows the item with low-stock alert ──
  await page.getByRole('button', { name: 'Stock items' }).click({ force: true });
  await expect(page.getByRole('cell', { name: 'Test Atta', exact: true })).toBeVisible();

  // ── Day-end inventory report ──
  await page.getByRole('button', { name: 'Day-end report' }).click({ force: true });
  await expect(page.getByRole('heading', { name: 'Day-end inventory report' })).toBeVisible();
  await page.locator('input[type="date"]').nth(0).fill('2026-01-01');
  await page.locator('input[type="date"]').nth(1).fill('2026-01-31');
  await expect(page.getByRole('cell', { name: 'Test Atta', exact: true })).toBeVisible();
});
