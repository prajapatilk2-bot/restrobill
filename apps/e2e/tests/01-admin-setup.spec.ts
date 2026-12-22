/**
 * Part 1 – a brand-new restaurant, set up using only the Admin screens.
 * Covers: Bulk Create tables (6), creating/renaming categories (5), "+ Add Item" on a fresh
 * install, CSV import with the app's own sample file (4), staff creation, printer settings.
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { login, printer, CLOUD } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => { await printer.reset(); });

test('admin logs in on an empty install and sees an empty dashboard', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await expect(page).toHaveURL(/\/admin\/dashboard/);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByTestId('stat-paid')).toContainText('₹0.00');
  await expect(page.getByTestId('stat-unpaid')).toContainText('₹0.00');
});

test('admin sets the restaurant name and UPI id on the Settings screen', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/settings');
  await page.getByLabel('Restaurant Name').fill('E2E Kitchen');
  await page.getByLabel('UPI ID (e.g. restaurant@upi)').fill('e2e@upi');
  await page.getByLabel('UPI Display Name').fill('E2E Kitchen');
  // the raw printer fields are gone from Settings: there is a link to Printer Setup instead
  await expect(page.getByLabel('Printer IP Address')).toHaveCount(0);
  await expect(page.getByTestId('open-printer-setup')).toBeVisible();
  await page.getByRole('button', { name: 'Save Settings' }).click();
  await expect(page.getByText('Settings saved')).toBeVisible();
});

test('admin sets up the network printer: Find my printer, Test print, Save', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/settings');
  await page.getByTestId('open-printer-setup').click();
  await expect(page.getByRole('heading', { name: 'Printer Setup' })).toBeVisible();

  // one printer for both kitchen and bill, connected by network
  await expect(page.getByTestId('same-for-both')).toBeChecked();
  await page.getByTestId('kitchen-connection').selectOption('network');
  await page.getByTestId('kitchen-find').click();
  await expect(page.getByTestId('kitchen-found')).toContainText('127.0.0.1');
  await page.getByTestId('kitchen-use-127.0.0.1').click();
  await expect(page.getByTestId('kitchen-host')).toHaveValue('127.0.0.1');
  await expect(page.getByTestId('kitchen-port')).toHaveValue('9100');

  await page.getByTestId('kitchen-test').click();
  if (CLOUD) {
    // The cloud has no printer to reach: it says so plainly instead of pretending. The shop PC prints the cloud's tickets.
    await expect(page.getByTestId('kitchen-result')).toContainText('cannot reach a printer in the shop');
  } else {
    await expect(page.getByTestId('kitchen-result')).toContainText('Printed.');
    const test = await printer.waitFor('test page', (t) => t.includes('TEST PRINT'));
    expect(test.cut).toBe(true);
  }

  await page.getByTestId('save-printers').click();
  await expect(page.getByText('Printer setup saved')).toBeVisible();
});

test('item 6 – Bulk Create makes the tables (was HTTP 500 "tables is not iterable")', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/tables');
  await expect(page.getByRole('heading', { name: /Tables \(0\)/ })).toBeVisible();
  await page.getByRole('button', { name: 'Bulk Create' }).click();
  await page.getByLabel('Number of tables').fill('4');
  await page.getByRole('button', { name: 'Create 4 tables' }).click();
  await expect(page.getByText('Created 4 tables')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Tables \(4\)/ })).toBeVisible();
  for (const t of ['T1', 'T2', 'T3', 'T4']) await expect(page.getByText(t, { exact: true })).toBeVisible();
});

test('item 5 – on a fresh install "+ Add Item" explains that a category is needed, and categories can be created and renamed', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/menu');
  const cats = page.getByTestId('categories-card');
  await expect(cats.getByText('No categories yet')).toBeVisible();

  // Add Item with no category: told what to do, cannot save
  await page.getByRole('button', { name: '+ Add Item' }).click();
  await expect(page.getByText('Add a category first')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Item', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '×' }).click();

  // create a category, then rename it
  await cats.getByLabel('New category name').fill('Snaks');
  await cats.getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByText('Category added')).toBeVisible();
  await expect(cats.getByText('Snaks', { exact: true })).toBeVisible();
  await cats.getByRole('button', { name: 'Rename category Snaks' }).click();
  await cats.getByLabel('New name for Snaks').fill('Snacks');
  await cats.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Category renamed')).toBeVisible();
  await expect(cats.getByText('Snacks', { exact: true })).toBeVisible();
  await expect(cats.getByText('Snaks', { exact: true })).toHaveCount(0);

  // a duplicate name is refused with a clear message
  await cats.getByLabel('New category name').fill('snacks');
  await cats.getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByText(/already exists/)).toBeVisible();
});

test('item 5 – "+ Add Item" now works and the new dish is on the menu', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/menu');
  await page.getByRole('button', { name: '+ Add Item' }).click();
  await page.getByLabel('Item name').fill('Masala Dosa');
  await page.getByLabel('Item price in rupees').fill('100');
  await page.getByRole('button', { name: 'Add Item', exact: true }).click();
  await expect(page.getByText('Item created')).toBeVisible();
  await expect(page.getByText('Masala Dosa', { exact: true })).toBeVisible();
  await expect(page.getByText('₹100.00')).toBeVisible();
});

test('item 4 – CSV import works with the app\'s own sample file (was HTTP 400)', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/menu');

  // 1. download the sample file from the screen
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '↓ Sample CSV' }).click(),
  ]);
  // (plain ASCII folder: the auto-made test-results folder name contains a dash character some file pickers choke on)
  const samplePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-csv-')), 'menu-sample.csv');
  await download.saveAs(samplePath);
  expect(fs.readFileSync(samplePath, 'utf8')).toContain('Paneer Tikka');

  // 2. choose that same file in the Import dialog
  await page.locator('input[type=file]').setInputFiles(samplePath);
  await expect(page.getByText('CSV Preview (5 rows)')).toBeVisible();
  await page.getByRole('button', { name: 'Import 5 valid rows' }).click();
  await expect(page.getByText('Imported 5 items')).toBeVisible();

  // 3. the dishes and their categories are on the menu
  for (const name of ['Paneer Tikka', 'Chicken 65', 'Dal Makhani', 'Butter Chicken', 'Lassi']) {
    await expect(page.getByText(name, { exact: true })).toBeVisible();
  }
  const cats = page.getByTestId('categories-card');
  for (const c of ['Starters', 'Main Course', 'Beverages']) await expect(cats.getByText(c, { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Menu (6 items)' })).toBeVisible();
});

test('a bad CSV is explained on screen instead of failing silently', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/menu');
  const bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-csv-')), 'bad.csv');
  fs.writeFileSync(bad, 'category,name,price_rupees\nStarters,,abc\n');
  await page.locator('input[type=file]').setInputFiles(bad);
  await page.getByRole('button', { name: /^Import 0 valid rows/ }).click();
  await expect(page.getByText('Import errors:')).toBeVisible();
  await expect(page.getByText(/Row 2: Missing name/)).toBeVisible();
});

test('admin creates a waiter and a cashier on the Staff screen', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/users');
  for (const s of [{ name: 'Ravi', role: 'Waiter', pin: '111111' }, { name: 'Meena', role: 'Cashier', pin: '222222' }]) {
    await page.getByRole('button', { name: '+ Add Staff' }).click();
    await page.getByLabel('Staff name').fill(s.name);
    await page.getByLabel('Staff role').selectOption({ label: s.role });
    await page.getByLabel('Staff PIN').fill(s.pin);
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByText('Staff created')).toBeVisible();
    await expect(page.getByText(s.name, { exact: true })).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: /Staff \(3\)/ })).toBeVisible();
});
