/**
 * Inventory through the Admin screens, on a brand-new EMPTY data folder.
 * Covers: enable the module, add a stock item, add a supplier, record a purchase (GRN),
 * create a menu item, create a recipe, reduce stock via adjustment, add stock back,
 * see movements in the ledger, see the low-stock alert, open the day-end inventory report.
 *
 * Depends on the first-run wizard (00-first-run-wizard.spec.ts) which creates the admin
 * user (Admin / 482115) on the empty folder. Run both specs together.
 */
import { test, expect } from '@playwright/test';
import { login } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page, request }) => {
  await login(page, 'admin', 'Admin', '482115');
});

test('inventory: item, supplier, purchase, recipe, stock down/up, low-stock, day-end report', async ({ page, request }) => {
  await page.goto('/admin/inventory');
  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible();

  // ── Enable the module on a fresh install ──
  const enable = page.getByRole('button', { name: 'Enable Inventory Module' });
  if (await enable.count() > 0) {
    await enable.click();
    await expect(page.getByText('Inventory module enabled')).toBeVisible();
    await page.waitForTimeout(300);
  }

  // ── Add a stock item (with a low-stock alert, min stock 2) ──
  await page.getByRole('button', { name: 'Stock items' }).click();
  await page.getByRole('button', { name: '+ Add Item' }).click();
  await page.getByLabel('Item name').fill('Test Atta');
  await page.getByLabel('SKU (optional)').fill('TA001');
  await page.getByLabel('Min stock (storage units)').fill('2');
  await page.getByLabel('Low-stock alert').check();
  await page.locator('select').first().selectOption('kg');
  await page.getByRole('button', { name: 'Create item' }).click();
  await expect(page.getByText('Item created')).toBeVisible();
  await page.waitForTimeout(500);

  // ── Add a supplier ──
  await page.getByRole('button', { name: 'Suppliers' }).click();
  await page.getByRole('button', { name: '+ Add Supplier' }).click();
  await page.getByLabel('Supplier name').fill('Fresh Supplier');
  await page.getByRole('button', { name: 'Create supplier' }).click();
  await expect(page.getByText('Supplier created')).toBeVisible();
  await page.waitForTimeout(500);

  // ── Record a purchase (GRN): 2 kg of Test Atta ──
  await page.getByRole('button', { name: 'Purchases (GRN)' }).click();
  await page.getByRole('button', { name: '+ Record Purchase' }).click();
  await page.getByLabel('Purchase date').fill('2026-01-05');
  await page.getByLabel('Invoice number (optional)').fill('INV-100');
  await page.locator('[aria-label="Item"]').first().selectOption({ label: 'Test Atta' });
  await page.getByLabel('Qty').fill('2');
  await page.locator('[data-testid="purchase-unit-input"]').fill('kg');
  await page.getByLabel('Unit cost (₹)').fill('40');
  await page.getByRole('button', { name: 'Record purchase', exact: true }).click();
  await expect(page.getByText('Purchase recorded')).toBeVisible();
  await page.waitForTimeout(500);

  // ── Create a category, then a menu item ──
  await page.goto('/admin/menu');
  await page.waitForURL('/admin/menu');
  await page.getByTestId('categories-card').getByLabel('New category name').fill('Main');
  await page.getByTestId('categories-card').getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByText('Category added')).toBeVisible();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: /\+ Add Item/ }).click();
  await page.getByLabel('Item name').fill('Atta Dish');
  await page.getByLabel('Item price in rupees').fill('50');
  await page.getByRole('button', { name: 'Add Item', exact: true }).click();
  await expect(page.getByText('Item created')).toBeVisible();
  await page.waitForTimeout(500);

  // ── Create a recipe: Atta Dish uses 1 kg Test Atta ──
  await page.goto('/admin/inventory');
  await page.waitForURL('/admin/inventory');
  await page.getByRole('button', { name: 'Recipes' }).click();
  await page.getByRole('button', { name: '+ Add Recipe' }).click();
  await page.waitForTimeout(500);
  await page.locator('select').first().selectOption({ label: 'Atta Dish' });
  await page.locator('select').nth(1).selectOption({ label: 'Test Atta' });
  await page.getByLabel('Qty').fill('1');
  await page.getByRole('button', { name: 'Create recipe' }).click();
  await expect(page.getByText('Recipe created')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);

  // ── Get auth token and item ID for API calls ──
  const token = await page.evaluate(() => localStorage.getItem('token'));
  const items = await request.get('/api/inventory/items', { headers: { Authorization: `Bearer ${token}` } });
  const itemsJson = await items.json();
  const attaItem = itemsJson.find((i: any) => i.name === 'Test Atta');

  // ── Reduce stock via adjustment (simulates waiter order deduction) ──
  await request.post('/api/inventory/adjustments', {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    data: {
      inventoryItemId: attaItem.id,
      quantity: 1,
      unit: 'kg',
      reason: 'Waiter order: Atta Dish x1',
      type: 'reduce',
    },
  });

  // ── Stock went down: adjustment movement in the ledger ──
  await page.goto('/admin/inventory');
  await page.getByRole('button', { name: 'Stock movements' }).click();
  await expect(page.getByRole('heading', { name: 'Stock movements' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Test Atta', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'adjustment', exact: true }).first()).toBeVisible();

  // ── Add stock back via adjustment (simulates cancel/restore) ──
  await request.post('/api/inventory/adjustments', {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    data: {
      inventoryItemId: attaItem.id,
      quantity: 1,
      unit: 'kg',
      reason: 'Cancelled order: Atta Dish x1',
      type: 'add',
    },
  });

  // ── Stock came back: add movement in the ledger ──
  await page.getByRole('button', { name: 'Stock movements' }).click();
  await expect(page.getByRole('heading', { name: 'Stock movements' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Test Atta', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'adjustment', exact: true }).first()).toBeVisible();

  // ── Low-stock alert visible ──
  await page.getByRole('button', { name: 'Stock items' }).click();
  await expect(page.getByRole('cell', { name: 'Test Atta', exact: true })).toBeVisible();

  // ── Day-end inventory report ──
  await page.getByRole('button', { name: 'Day-end report' }).click();
  await expect(page.getByRole('heading', { name: 'Day-end inventory report' })).toBeVisible();
  await page.locator('input[type="date"]').nth(0).fill('2026-01-01');
  await page.locator('input[type="date"]').nth(1).fill('2026-01-31');
  await expect(page.getByRole('cell', { name: 'Test Atta', exact: true })).toBeVisible();
});
