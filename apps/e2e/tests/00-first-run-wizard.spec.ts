/**
 * Part 0 – the first-run wizard (opened after install) and the staff link + QR page.
 * Runs FIRST, like on a real new PC: it forces the admin PIN away from the default 0000 (to 482115 here);
 * every later test logs in with that new PIN.
 */
import { test, expect } from '@playwright/test';
import { login } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

test('the wizard forces a new PIN: 0000, mismatching and too-short PINs are refused', async ({ page }) => {
  await page.goto('/admin/welcome');
  await expect(page.getByTestId('welcome')).toBeVisible();
  await expect(page.getByText('Step 1 – Choose your own PIN')).toBeVisible();

  await page.getByTestId('new-pin').fill('0000');
  await page.getByTestId('new-pin-2').fill('0000');
  await page.getByTestId('save-pin').click();
  await expect(page.getByText('Please choose a PIN other than 0000.').last()).toBeVisible();

  await page.getByTestId('new-pin').fill('482115');
  await page.getByTestId('new-pin-2').fill('482216');
  await page.getByTestId('save-pin').click();
  await expect(page.getByText('The two PINs are not the same.').last()).toBeVisible();

  await page.getByTestId('new-pin').fill('4821');
  await page.getByTestId('new-pin-2').fill('4821');
  await page.getByTestId('save-pin').click();
  await expect(page.getByText('The PIN must be 6 digits.').last()).toBeVisible();
});

test('wizard: new PIN → restaurant name → printer → skip cloud → staff link and QR → Admin', async ({ page }) => {
  await page.goto('/admin/welcome');
  // on the cloud the very first login also needs the setup key (the test server is started with one)
  await expect(page.getByTestId('new-pin')).toBeVisible();
  if (process.env.SETUP_KEY && await page.getByTestId('welcome-setup-key').count()) await page.getByTestId('welcome-setup-key').fill(process.env.SETUP_KEY);
  await page.getByTestId('new-pin').fill('482115');
  await page.getByTestId('new-pin-2').fill('482115');
  await page.getByTestId('save-pin').click();

  await expect(page.getByText('Step 2 – Your restaurant')).toBeVisible();
  await page.getByTestId('restaurant-name').fill('Wizard Cafe');
  await page.getByLabel('Address').fill('1 Market Road');
  await page.getByTestId('save-restaurant').click();

  await expect(page.getByText('Step 3 – Printer')).toBeVisible();
  await expect(page.getByTestId('open-printer-setup')).toBeVisible();
  await page.getByTestId('printer-next').click();

  await expect(page.getByText(/Step 4 – Link to the cloud/)).toBeVisible();
  await page.getByTestId('skip-cloud').click();

  await expect(page.getByText('Step 5 – Share with your staff')).toBeVisible();
  const qr = page.getByTestId('waiter-qr');
  await expect(qr).toBeVisible();
  await expect.poll(() => qr.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(100);
  await expect(page.getByTestId('waiter-url')).toContainText(/^http:\/\/[\d.]+:\d+\/waiter$/);
  await expect(page.getByText('Add to Home screen', { exact: true })).toBeVisible();   // Android wording
  await expect(page.getByText('Add to Home Screen', { exact: true })).toBeVisible();   // iPhone wording

  await page.getByTestId('finish-setup').click();
  await expect(page).toHaveURL(/\/admin\/dashboard/);
});

test('the default PIN 0000 no longer works; the new PIN does; the restaurant name was saved', async ({ page }) => {
  await page.goto('/admin/login');
  await page.getByRole('button', { name: 'Load Staff List' }).click();
  const select = page.locator('select').first();
  await select.selectOption({ index: 1 });
  await page.getByPlaceholder('Enter PIN').fill('0000');
  await page.getByRole('button', { name: 'Login', exact: true }).click();
  await expect(page.getByText(/Invalid|incorrect|wrong/i).first()).toBeVisible();

  await login(page, 'admin', 'Admin', '482115');
  await expect(page).toHaveURL(/\/admin\/dashboard/);
  await page.goto('/admin/settings');
  await expect(page.getByLabel('Restaurant Name')).toHaveValue('Wizard Cafe');
});

test('the staff link page works without logging in (the "Kitchen / Waiter link" shortcut)', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/admin/share');
  await expect(page.getByRole('heading', { name: /Wizard Cafe – staff link/ })).toBeVisible();
  await expect(page.getByTestId('waiter-qr')).toBeVisible();
  await expect(page.getByTestId('waiter-url')).toContainText('/waiter');
  await ctx.close();
});
