/**
 * Part 15 – the "Shop PC" screen. It has two faces and this test checks the one that belongs to the server it runs on:
 *   on the cloud:    make a pairing code (once, 8 letters and numbers), see the print agent card
 *   on a billing PC: the pairing form refuses a bad address in plain words and stays unpaired
 * (The full cloud-to-PC pairing, the copy and the printing are tested with real processes in apps/server/test.)
 */
import { test, expect } from '@playwright/test';
import { login } from '../support/helpers';

test('Shop PC screen: the face that matches this server works and speaks plainly', async ({ page, request }) => {
  const info = (await (await request.get('/api/setup/info')).json()) as { role?: 'cloud' | 'local' };
  await login(page, 'admin', 'Admin', '482115');
  await page.goto('/admin/standby');

  if (info.role === 'cloud') {
    await expect(page.getByTestId('standby-cloud')).toBeVisible();
    await expect(page.getByTestId('agent-card')).toContainText('Tickets waiting');
    await expect(page.getByTestId('print-waiting')).toHaveText(/^\d+$/);
    await expect(page.getByTestId('pairing-code-box')).toHaveCount(0);

    await page.getByTestId('make-code').click();
    await expect(page.getByTestId('pairing-code')).toHaveText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    await expect(page.getByTestId('cloud-address')).toContainText('http');
    // no shop PC yet: the screen says so instead of looking healthy
    await expect(page.getByTestId('agent-card')).toContainText('No shop PC is paired yet');
  } else {
    await expect(page.getByTestId('standby-pc-unpaired')).toBeVisible();
    await expect(page.getByTestId('pair-submit')).toBeDisabled();
    await page.getByTestId('pair-url').fill('not an address');
    await page.getByTestId('pair-code').fill('AAAA-BBBB');
    await page.getByTestId('pair-secret').fill('x'.repeat(20));
    await page.getByTestId('pair-submit').click();
    await expect(page.getByText(/not a web address/i).last()).toBeVisible();
    await expect(page.getByTestId('standby-pc-unpaired')).toBeVisible();
  }
});
