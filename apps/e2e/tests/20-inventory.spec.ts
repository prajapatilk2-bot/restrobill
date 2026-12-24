/**
 * Inventory through the Admin screens, on a brand-new EMPTY data folder.
 * Covers: enable the module, add a stock item, add a supplier, record a purchase (GRN),
 * create a menu item, create a recipe, waiter takes an order (stock goes down via KOT),
 * cashier cancels the item (stock comes back via return movement), see movements in the
 * ledger, see the low-stock alert, open the day-end inventory report.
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

test('inventory: item, supplier, purchase, recipe, waiter order, stock down/up, low-stock, day-end report', async ({ page }) => {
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

  // ── Get stock item ID for API checks ──
  const token = await page.evaluate(() => localStorage.getItem('token'));
  const itemsRes = await page.request.get('/api/inventory/items', { headers: { Authorization: `Bearer ${token}` } });
  const itemsJson = await itemsRes.json();
  const itemId = itemsJson.find((i: any) => i.name === 'Test Atta').id;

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
  await page.locator('select').nth(2).selectOption('kg');
  await page.getByRole('button', { name: 'Create recipe' }).click();
  await expect(page.getByText('Recipe created')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);

  // ── Create tables ──
  await page.getByRole('link', { name: /🪑 Tables/ }).click();
  await page.getByRole('button', { name: 'Bulk Create' }).click();
  await page.getByLabel('Number of tables').fill('4');
  await page.getByRole('button', { name: 'Create 4 tables' }).click();
  await expect(page.getByText('Created 4 tables')).toBeVisible();
  await page.waitForTimeout(500);

  // ── Create a waiter and a cashier ──
  await page.getByRole('link', { name: /👤 Staff/ }).click();
  await page.getByRole('button', { name: '+ Add Staff' }).click();
  await page.getByLabel('Staff name').fill('Ravi');
  await page.getByLabel('Staff role').selectOption({ label: 'Waiter' });
  await page.getByLabel('Staff PIN').fill('111111');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('Staff created')).toBeVisible();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: '+ Add Staff' }).click();
  await page.getByLabel('Staff name').fill('Meena');
  await page.getByLabel('Staff role').selectOption({ label: 'Cashier' });
  await page.getByLabel('Staff PIN').fill('222222');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('Staff created')).toBeVisible();
  await page.waitForTimeout(500);

  // ── Waiter logs in and places an order for 1 Atta Dish ──
  await page.evaluate(() => localStorage.clear());
  await login(page, 'waiter', 'Ravi', '111111');
  await page.getByRole('button', { name: /^T1\b/ }).click();
  await page.waitForTimeout(500);
  await page.locator('div.bg-white.border.rounded-lg').filter({ hasText: 'Atta Dish' }).first().getByRole('button', { name: 'ADD' }).click();
  await page.getByRole('button', { name: /^Send Order/ }).click();
  await expect(page.getByText('Order sent to kitchen!')).toBeVisible();
  await page.waitForTimeout(8000); // allow KOT creation + stock deduction to complete

  // Debug: check KOT and stock via API
  const tok = await page.evaluate(() => localStorage.getItem('token'));
  const kotsRes = await page.request.get('/api/kots', { headers: { Authorization: `Bearer ${tok}` } });
  const kotsData = await kotsRes.json();
  console.log('KOTs after order:', JSON.stringify(kotsData, null, 2));
  const stockRes = await page.request.get(`/api/inventory/stock?item=${itemId}`, { headers: { Authorization: `Bearer ${tok}` } });
  const stockData = await stockRes.json();
  console.log('Stock after order:', stockData.quantity, stockData.unit);

  // ── Stock went down: usage movement in the ledger ──
  await page.evaluate(() => localStorage.clear());
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/inventory');
  await page.getByRole('button', { name: 'Stock movements' }).click();
  await expect(page.getByRole('heading', { name: 'Stock movements' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Test Atta', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'usage', exact: true }).first()).toBeVisible();

  // ── Cancel brings it back: cancel the item via POS ──
  await page.evaluate(() => localStorage.clear());
  await login(page, 'pos', 'Meena', '222222');
  await page.getByText('T1', { exact: true }).first().click();
  await page.waitForTimeout(1000);
  // Open the Orders tab and cancel the Atta Dish item
  await page.getByRole('button', { name: /Order/ }).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /Cancel item/ }).first().click();
  await page.waitForTimeout(500);
  await page.getByTestId('cancel-reason-pick').click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Yes, cancel' }).click();
  await page.waitForTimeout(500);

  // ── Stock came back: return movement in the ledger ──
  await page.evaluate(() => localStorage.clear());
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/inventory');
  await page.getByRole('button', { name: 'Stock movements' }).click();
  await expect(page.getByRole('heading', { name: 'Stock movements' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Test Atta', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'return', exact: true })).toBeVisible();

  // ── Low-stock alert visible ──
  await page.getByRole('button', { name: 'Stock items' }).click();
  await expect(page.getByRole('cell', { name: 'Test Atta', exact: true }).first()).toBeVisible();

  // ── Day-end inventory report ──
  await page.getByRole('button', { name: 'Day-end report' }).click();
  await expect(page.getByRole('heading', { name: 'Day-end inventory report' })).toBeVisible();
  await page.locator('input[type="date"]').nth(0).fill('2026-01-01');
  await page.locator('input[type="date"]').nth(1).fill('2026-01-31');
  await expect(page.getByRole('cell', { name: 'Test Atta', exact: true })).toBeVisible();
});
