/**
 * Part 13 – Windows installed printer and COM / Bluetooth port pickers, and the Printer help page.
 *
 * IMPORTANT: this machine is Linux. The server runs with RESTROBILL_PRINTER_SIMULATE=1, which PRETENDS to be a
 * Windows PC with two printers and two COM ports. These tests prove the screens (drop-downs, saving, test result).
 * They do NOT prove that the real Windows print spooler or a real Bluetooth printer works.
 * That is checked on the client's PC with scripts\printer-check.bat.
 */
import { test, expect } from '@playwright/test';
import { login, openPrinterSetup, fillSlot, savePrinters, resetPrintersToBaseline, CLOUD } from '../support/helpers';

// On the cloud: Windows and serial printer pickers belong to the shop PC. Covered by apps/server/test/cloud-stage-c.test.js (cloud + shop PC + fake printer).
test.skip(CLOUD, 'the cloud has no printer: tickets go to the shop PC agent');

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page }) => {
  await login(page, 'admin', 'Admin', '482115');
  await openPrinterSetup(page);
});

test('SIMULATED Windows: the installed printers are a drop-down (no typing of share names); pick, test, save', async ({ page }) => {
  await fillSlot(page, 'kitchen', { connection: 'windows' });
  const pick = page.getByTestId('kitchen-windows-printer');
  await expect(pick.locator('option', { hasText: 'Simulated Receipt Printer' })).toHaveCount(1);
  await expect(pick.locator('option', { hasText: 'Simulated Office Laser' })).toHaveCount(1);
  await expect(page.getByText('does not have to be shared', { exact: false })).toBeVisible();

  await page.getByTestId('kitchen-test').click();
  await expect(page.getByTestId('kitchen-result')).toContainText('Not printed.');          // nothing chosen yet
  await expect(page.getByTestId('kitchen-result')).toContainText('pick the printer from the list');

  await pick.selectOption('Simulated Receipt Printer');
  await page.getByTestId('kitchen-test').click();
  await expect(page.getByTestId('kitchen-result')).toContainText('Printed.');               // (simulated)
  await savePrinters(page);
  await page.reload();
  await expect(page.getByTestId('kitchen-windows-printer')).toHaveValue('Simulated Receipt Printer');
});

test('SIMULATED serial / Bluetooth: the COM ports are a drop-down with a baud rate; pick, test, save', async ({ page }) => {
  await fillSlot(page, 'kitchen', { connection: 'serial' });
  const port = page.getByTestId('kitchen-com-port');
  await expect(port.locator('option', { hasText: 'Bluetooth' })).toHaveCount(1);
  await expect(page.getByTestId('kitchen-baud')).toHaveValue('9600');
  await port.selectOption('COM3');
  await page.getByTestId('kitchen-baud').selectOption('19200');
  await page.getByTestId('kitchen-test').click();
  await expect(page.getByTestId('kitchen-result')).toContainText('Printed.');                // (simulated)
  await savePrinters(page);
  await page.reload();
  await expect(page.getByTestId('kitchen-com-port')).toHaveValue('COM3');
  await expect(page.getByTestId('kitchen-baud')).toHaveValue('19200');
});

test('A4 is only offered for the browser connection', async ({ page }) => {
  await fillSlot(page, 'kitchen', { connection: 'network' });
  await expect(page.getByTestId('kitchen-paper').locator('option[value="a4"]')).toHaveCount(0);
  await fillSlot(page, 'kitchen', { connection: 'browser' });
  await expect(page.getByTestId('kitchen-paper').locator('option[value="a4"]')).toHaveCount(1);
});

test('Printer help page: steps for USB, LAN, Wi-Fi, Bluetooth and any other printer, in English with Hindi lines', async ({ page }) => {
  await page.getByRole('link', { name: 'Printer help (English / हिन्दी)' }).click();
  await expect(page.getByRole('heading', { name: /Printer help/ })).toBeVisible();
  for (const id of ['usb', 'lan', 'wifi', 'bluetooth', 'any', 'screen', 'problems']) await expect(page.getByTestId(`help-${id}`)).toBeVisible();
  await expect(page.getByTestId('help-usb')).toContainText('You do not need to share the printer');
  await expect(page.getByTestId('help-usb')).toContainText('प्रिंटर');                       // Hindi
  await expect(page.getByTestId('help-lan')).toContainText('Find my printer');
  await expect(page.getByTestId('help-bluetooth')).toContainText('COM port');
  await expect(page.getByTestId('help-any')).toContainText('--kiosk-printing');
  await expect(page.getByTestId('help-problems')).toContainText('printer-check.bat');
});

test('back to one network printer', async ({ page }) => {
  await resetPrintersToBaseline(page);
});
