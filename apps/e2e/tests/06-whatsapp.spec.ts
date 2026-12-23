/**
 * Part 6 – WhatsApp (item 7). The server used to log "WhatsApp init failed: logger.child is not a function"
 * and never produced a QR code.
 *
 * - The first test needs no internet: it proves the crash is gone.
 * - The second test needs the real WhatsApp servers (a QR code only exists once WhatsApp answers),
 *   so it only runs when E2E_WHATSAPP_QR=1 (the CI job sets it; the sandbox this was written in has no WhatsApp access).
 */
import { test, expect } from '@playwright/test';
import { login, serverLog } from '../support/helpers';

test('item 7 – the server no longer crashes WhatsApp start-up with "logger.child is not a function"', async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/whatsapp');
  await expect(page.getByRole('heading', { name: 'WhatsApp' })).toBeVisible();
  await page.waitForTimeout(3000);
  expect(serverLog()).not.toContain('logger.child is not a function');
});

test('item 7 – the WhatsApp screen shows a QR code to scan', async ({ page }) => {
  test.skip(!process.env.E2E_WHATSAPP_QR, 'needs internet access to WhatsApp (set E2E_WHATSAPP_QR=1)');
  test.setTimeout(120_000);
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/whatsapp');
  await expect(page.locator('img[src^="data:image/png"]').first()).toBeVisible({ timeout: 90_000 });
});
