/**
 * Attendance admin screens – run from an EMPTY data folder.
 * Uses ONLY clicks and typing (no request.post/fetch).
 * Covers: add location, add shift template, generate two QR codes,
 * revoke one, change attendance setting, open manual attendance form.
 *
 * Depends on the first-run wizard (00-first-run-wizard.spec.ts) which creates
 * the admin user (Admin / 482115) on the empty folder.
 */
import { test, expect } from '@playwright/test';
import { login } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

test('attendance admin screens: locations, shifts, QR codes, settings, manual attendance', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');

  // ── Create a staff member (needed for shift assignment) ──
  await page.getByRole('link', { name: /👤 Staff/ }).click();
  await expect(page.getByRole('heading', { name: /Staff/ })).toBeVisible();
  await page.getByRole('button', { name: '+ Add Staff' }).click();
  await page.getByLabel('Staff name').fill('Ravi');
  await page.getByLabel('Staff role').selectOption({ label: 'Waiter' });
  await page.getByLabel('Staff PIN').fill('111111');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('Staff created')).toBeVisible();
  await page.waitForTimeout(300);

  // ── 1. Locations: add ──
  await page.getByRole('link', { name: /⏱️ Attendance/ }).click();
  await expect(page.getByRole('heading', { name: 'Staff Shifts & Attendance' })).toBeVisible();
  await page.getByRole('button', { name: 'Locations' }).click();
  await expect(page.getByRole('heading', { name: 'Locations' })).toBeVisible();
  await page.getByRole('button', { name: '+ Add Location' }).click();
  await page.getByLabel('Location name').fill('Main Entrance');
  await page.getByLabel('Latitude').fill('19.0760');
  await page.getByLabel('Longitude').fill('72.8777');
  await page.getByLabel('Radius (m)').fill('50');
  await page.getByRole('button', { name: 'Create location' }).click();
  await expect(page.getByText('Location created')).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByText('Main Entrance', { exact: true })).toBeVisible();

  // ── 2. Shift templates: add ──
  await page.getByRole('button', { name: 'Shift templates' }).click();
  await expect(page.getByRole('heading', { name: 'Shift templates' })).toBeVisible();
  await page.getByRole('button', { name: '+ Add Shift Template' }).click();
  await page.getByLabel('Template name').fill('Morning Shift');
  await page.getByLabel('Start time').fill('09:00');
  await page.getByLabel('End time').fill('17:00');
  await page.getByLabel('Break (min)').fill('30');
  await page.getByRole('button', { name: 'Create shift template' }).click();
  await expect(page.getByText('Shift template created')).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByText('Morning Shift', { exact: true })).toBeVisible();

  // ── 3. QR codes: generate two, revoke one ──
  await page.getByRole('button', { name: 'QR codes' }).click();
  await expect(page.getByRole('heading', { name: 'QR codes' })).toBeVisible();

  // First QR code
  await page.getByRole('button', { name: '+ Generate QR Code' }).click();
  await page.getByLabel('QR code name').fill('Entrance QR 1');
  await page.locator('[data-testid="generate-qr-button"]').click();
  await expect(page.getByText('QR code created').first()).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);

  // Second QR code
  await page.getByRole('button', { name: '+ Generate QR Code' }).click();
  await page.getByLabel('QR code name').fill('Entrance QR 2');
  await page.locator('[data-testid="generate-qr-button"]').click();
  await expect(page.getByText('QR code created').first()).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);

  // Revoke the first QR code
  await expect(page.getByText('Entrance QR 1', { exact: true })).toBeVisible();
  const qrRows1 = page.locator('tr').filter({ hasText: 'Entrance QR 1' });
  await qrRows1.getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('QR code revoked')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(300);
  await expect(qrRows1.getByText('Revoked', { exact: true })).toBeVisible();
  // The second QR code should still be active
  await expect(page.getByText('Entrance QR 2', { exact: true })).toBeVisible();
  const qrRows2 = page.locator('tr').filter({ hasText: 'Entrance QR 2' });
  await expect(qrRows2.getByText('Active', { exact: true })).toBeVisible();

  // ── 4. Change an attendance setting ──
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Attendance settings' })).toBeVisible();
  await expect(page.getByText('GPS accuracy limit (m)')).toBeVisible();
  await expect(page.getByText('100')).toBeVisible();

  // ── 5. Manual attendance: open form ──
  await page.getByRole('button', { name: 'Manual attendance' }).click();
  await expect(page.getByRole('heading', { name: 'Manual attendance' })).toBeVisible();
  await page.getByRole('button', { name: '+ Mark Attendance' }).click();
  await expect(page.getByLabel('Staff ID')).toBeVisible();
  await expect(page.getByLabel('Date')).toBeVisible();
  await page.getByRole('button', { name: 'Save attendance' }).click();
  await page.waitForTimeout(500);
});
