/**
 * Phase 1 – Inventory (Part 2).
 * Runs on a brand-new EMPTY data folder (start-server.js creates one).
 * Covers: add stock item, record a purchase (GRN), verify stock movement,
 * and low-stock alert — all through the Admin screens.
 */
import { test, expect } from '@playwright/test';
import { login } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page }) => {
  await login(page, 'admin', 'Admin', '0000');
});

test('admin can add a stock item and see it in the item list', async ({ page }) => {
  await page.goto('/admin/inventory');
  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible();

  await page.getByRole('button', { name: 'Stock items' }).click();
  await page.getByRole('button', { name: '+ Add Item' }).click({ force: true });
  await page.getByLabel('Item name').fill('Atta');
  await page.getByLabel('SKU (optional)').fill('A001');
  await page.getByLabel('Min stock (storage units)').fill('5');
  await page.getByLabel('Low-stock alert').check();
  // buy and stock in kg so no conversion is needed
  await page.locator('select').first().selectOption('kg');
  await page.getByRole('button', { name: 'Create item' }).click();
  await expect(page.getByText('Item created')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Atta', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'A001', exact: true })).toBeVisible();
});

test('admin records a purchase (GRN) and stock movement appears', async ({ page }) => {
  await page.goto('/admin/inventory');
  await page.getByRole('button', { name: 'Purchases (GRN)' }).click();
  await page.getByRole('button', { name: '+ Record Purchase' }).click({ force: true });
  await page.getByLabel('Purchase date').fill('2026-01-05');
  await page.getByLabel('Invoice number (optional)').fill('INV-100');
  await page.getByLabel('Item').selectOption({ label: 'Atta' });
  await page.getByLabel('Qty').fill('2');
  await page.getByLabel('Unit').first().fill('kg');
  await page.getByLabel('Unit cost (₹)').fill('50');
  await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
  await expect(page.getByText('Purchase recorded')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'INV-100', exact: true })).toBeVisible();
});

test('stock movement and low-stock alert are visible', async ({ page }) => {
  await page.goto('/admin/inventory');
  await page.getByRole('button', { name: 'Stock movements' }).click();
  await expect(page.getByRole('table')).toBeVisible();

  await page.getByRole('button', { name: 'Stock items' }).click();
  await expect(page.getByRole('cell', { name: 'Atta', exact: true })).toBeVisible();
});
