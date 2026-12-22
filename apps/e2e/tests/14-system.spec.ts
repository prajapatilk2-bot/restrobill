/**
 * Part 14 – the System screen: version, Back up now, Restore (asks first), update card.
 */
import { test, expect } from '@playwright/test';
import { login } from '../support/helpers';

test('System screen: version, "Back up now" shows the new backup, Restore asks first; update card is calm', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/system');
  await expect(page.getByRole('heading', { name: 'System' })).toBeVisible();
  await expect(page.getByTestId('current-version')).toHaveText(/^\d+\.\d+\.\d+/);
  await expect(page.getByTestId('no-update')).toBeVisible();
  await expect(page.getByTestId('update-now')).toHaveCount(0);

  const before = await page.getByTestId('backup-row').count();
  await page.getByTestId('backup-now').click();
  await expect(page.getByText('Backup saved').last()).toBeVisible();
  await expect(page.getByTestId('backup-row')).toHaveCount(before + 1);
  await expect(page.getByTestId('backup-list')).toContainText('Back up now');

  await page.getByTestId('backup-row').first().getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('Today\'s data will be')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Today\'s data will be')).toHaveCount(0);
});
