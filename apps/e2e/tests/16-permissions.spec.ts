/**
 * Core phase 1 – permissions, staff, roles, approvals, salary and the audit log, all through the screens.
 *
 *  - new staff: name, phone, role, PIN (must be 6 digits), "Is a waiter" switch, salary
 *  - a person without the waiter switch can not open the waiter app; a waiter can not open the POS or Admin
 *  - a personal exception: the cashier's discount limit is lowered to 5% for her alone;
 *    above it a manager approves with their PIN on the same screen; the audit log shows who, what and who approved
 *  - the owner sets "Void a bill" to need approval from a manager: the cashier asks, the manager approves on their own
 *    screen, then the void goes through
 *  - salary: a manager can not see salaries and can only ASK for a change; the owner approves it; the audit log has it
 *
 * Money: Lassi ₹60, GST 2.5% + 2.5%, rounded to the rupee.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import { newSession, login, waiterOrder, billTotal, rs } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

const OWNER = ['Admin', '482115'] as const;
const tab = (page: Page, name: 'order' | 'billing' | 'payment') => page.getByTestId(`tab-${name}`);
const tableCard = (page: Page, name: string) => page.locator('div.cursor-pointer').filter({ has: page.getByText(name, { exact: true }) });
const staffRow = (page: Page, name: string) => page.getByTestId('staff-row').filter({ has: page.getByText(name, { exact: true }) });

async function openTable(page: Page, name: string): Promise<void> {
  await page.goto('/pos/tables');
  await tableCard(page, name).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

async function addStaff(page: Page, s: { name: string; phone: string; role: string; pin: string; waiter?: boolean; salary?: string }): Promise<void> {
  await page.goto('/admin/users');
  await page.getByTestId('add-staff').click();
  await page.getByLabel('Staff name').fill(s.name);
  await page.getByLabel('Staff phone').fill(s.phone);
  await page.getByLabel('Staff role').selectOption({ label: s.role });
  if (s.waiter !== undefined) await page.getByLabel('Is a waiter').setChecked(s.waiter);
  await page.getByLabel('Staff PIN').fill(s.pin);
  if (s.salary) await page.getByLabel('Salary', { exact: true }).fill(s.salary);
  await page.getByTestId('save-staff').click();
}

async function waiterPlaces(browser: Browser, table: string, items: { name: string; qty: number }[]): Promise<void> {
  const w = await newSession(browser, 'waiter', 'Ravi', '111111');
  await waiterOrder(w.page, table, items);
  await w.context.close();
}

test('the owner adds a table P1 and a waiter with phone, PIN and salary; a 4-digit PIN is refused', async ({ page }) => {
  await login(page, 'admin', ...OWNER);
  await page.goto('/admin/tables');
  await page.getByRole('button', { name: '+ Add Table' }).click();
  await page.getByPlaceholder('e.g. Table 1, Bar 1').fill('P1');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('P1', { exact: true })).toBeVisible();

  await addStaff(page, { name: 'Kiran', phone: '98765 43210', role: 'Waiter', pin: '4321', salary: '12000' });
  await expect(page.getByText('The PIN must be 6 digits.')).toBeVisible();
  await page.getByLabel('Staff PIN').fill('739251');
  await page.getByTestId('save-staff').click();
  await expect(page.getByText('Staff created')).toBeVisible();
  await expect(staffRow(page, 'Kiran')).toContainText('9876543210');
  await expect(staffRow(page, 'Kiran')).toContainText('₹12000.00 per month');
  await expect(staffRow(page, 'Kiran')).toContainText('Waiter');
});

test('"Is a waiter" OFF: that person can not open the waiter app; a waiter can not open the POS or Admin', async ({ browser }) => {
  const owner = await newSession(browser, 'admin', ...OWNER);
  await addStaff(owner.page, { name: 'Sunil', phone: '', role: 'Kitchen', pin: '864213', waiter: false });
  await expect(owner.page.getByText('Staff created')).toBeVisible();
  await owner.context.close();

  const sunil = await newSession(browser, 'waiter', 'Sunil', '864213');
  await expect(sunil.page.getByTestId('not-allowed')).toContainText('not allowed to use the waiter app');
  await sunil.context.close();

  const kiran = await newSession(browser, 'pos', 'Kiran', '739251');
  await expect(kiran.page.getByTestId('not-allowed')).toContainText('not allowed to use the POS screen');
  await kiran.page.goto('/admin/dashboard');
  await expect(kiran.page.getByTestId('not-allowed')).toContainText('not allowed to open Admin');
  await kiran.context.close();
});

test('the owner gives the cashier her own lower discount limit (5%); above it a manager approves with a PIN; the audit log shows it', async ({ browser }) => {
  const owner = await newSession(browser, 'admin', ...OWNER);
  await addStaff(owner.page, { name: 'Asha', phone: '9000000001', role: 'Manager', pin: '520936' });
  await expect(owner.page.getByText('Staff created')).toBeVisible();
  await staffRow(owner.page, 'Meena').getByTestId('edit-staff').click();
  await owner.page.getByTestId('toggle-exceptions').click();
  await owner.page.getByLabel('Exception bill.discount', { exact: true }).selectOption('allow');
  await owner.page.getByLabel('Exception bill.discount max percent').fill('5');
  await owner.page.getByTestId('save-staff').click();
  await expect(owner.page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(staffRow(owner.page, 'Meena')).toContainText('Own exceptions');
  await owner.context.close();

  await waiterPlaces(browser, 'P1', [{ name: 'Lassi', qty: 2 }]);
  const pos = await newSession(browser, 'pos', 'Meena', '222222');
  await openTable(pos.page, 'P1');
  await tab(pos.page, 'billing').click();
  await pos.page.getByLabel('Percent %').fill('10');
  await pos.page.getByTestId('create-bill-submit').click();

  // 10% is above her 5%: the approval window opens; a wrong manager PIN is refused
  await expect(pos.page.getByTestId('approval-message')).toContainText('more than your limit (5% of the bill)');
  await pos.page.getByTestId('approver').selectOption({ label: 'Asha' });
  await pos.page.getByTestId('approver-pin').fill('000111');
  await pos.page.getByTestId('approve-with-pin').click();
  // the window stays open and says so; nothing was made
  await expect(pos.page.getByTestId('approval-message')).toHaveText('Wrong PIN for the approver.');
  await expect(pos.page.getByTestId('approver')).toHaveValue(await pos.page.getByTestId('approver').locator('option', { hasText: 'Asha' }).getAttribute('value') ?? '');
  await expect(pos.page.getByText(/^Bill #/)).toHaveCount(0);

  await pos.page.getByTestId('approver-pin').fill('520936');
  await pos.page.getByTestId('approve-with-pin').click();
  await expect(pos.page.getByText('Bill created').last()).toBeVisible();
  await tab(pos.page, 'billing').click();
  await expect(pos.page.getByText('Discount', { exact: true }).locator('..')).toContainText(`-${rs(1200)}`);
  await expect(pos.page.getByText(rs(billTotal(12000, 1200))).first()).toBeVisible();   // ₹113.00
  await pos.context.close();

  const audit = await newSession(browser, 'admin', ...OWNER);
  await audit.page.goto('/admin/audit');
  const row = audit.page.getByTestId('audit-row').filter({ hasText: 'Discount 10%' }).first();
  await expect(row).toContainText('Meena');
  await expect(row).toContainText('approved by Asha');
  await expect(row).toContainText('"discountAmount":1200');
  await audit.context.close();
});

test('"Void a bill" set to need approval: the cashier asks, the manager approves on her own screen, the void goes through', async ({ browser }) => {
  const owner = await newSession(browser, 'admin', ...OWNER);
  await owner.page.goto('/admin/roles');
  await owner.page.getByLabel('Rule bill.void').selectOption('approval');
  await owner.page.getByTestId('save-rules').click();
  await expect(owner.page.getByText('Rules saved')).toBeVisible();
  await owner.context.close();

  const pos = await newSession(browser, 'pos', 'Meena', '222222');
  await openTable(pos.page, 'P1');
  await tab(pos.page, 'billing').click();
  await pos.page.getByRole('button', { name: 'Void', exact: true }).click();
  await pos.page.getByPlaceholder('Reason for void…').fill('Wrong table');
  await pos.page.getByRole('button', { name: 'Void Bill' }).click();
  await expect(pos.page.getByTestId('approval-prompt')).toHaveAttribute('data-mode', 'approval');
  await pos.page.getByTestId('approval-reason').fill('Customer was at the wrong table');
  await pos.page.getByTestId('ask-approval').click();
  await expect(pos.page.getByTestId('approval-status')).toContainText('Waiting for a manager');

  const asha = await newSession(browser, 'admin', 'Asha', '520936');
  await asha.page.goto('/admin/approvals');
  const req = asha.page.getByTestId('approval-row').filter({ hasText: 'Cancel (void) or re-make a bill' }).filter({ hasText: 'Meena' }).first();
  await expect(req).toContainText('Customer was at the wrong table');
  await req.getByTestId('approve').click();
  await expect(asha.page.getByText('Approved', { exact: true })).toBeVisible();

  await expect(pos.page.getByText('Bill voided')).toBeVisible({ timeout: 15_000 });
  await asha.context.close();
  await pos.context.close();
});

test('salary: a manager sees no salaries and can only ask; the owner approves; the audit log has it', async ({ browser }) => {
  const asha = await newSession(browser, 'admin', 'Asha', '520936');
  await asha.page.goto('/admin/users');
  await expect(staffRow(asha.page, 'Kiran')).toBeVisible();
  await expect(asha.page.getByTestId('salary')).toHaveCount(0);
  await expect(asha.page.getByText('₹12000.00')).toHaveCount(0);
  await staffRow(asha.page, 'Kiran').getByTestId('change-salary').click();
  await asha.page.getByLabel('New salary', { exact: true }).fill('13500');
  await asha.page.getByLabel('Reason for the salary change').fill('Six months, good work');
  await asha.page.getByTestId('send-salary-request').click();
  await expect(asha.page.getByText('Salary change sent for approval')).toBeVisible();
  await expect(asha.page.getByTestId('approve-salary')).toHaveCount(0);
  await asha.context.close();

  const owner = await newSession(browser, 'admin', ...OWNER);
  await owner.page.goto('/admin/users');
  await expect(staffRow(owner.page, 'Kiran')).toContainText('₹12000.00 per month');   // not changed yet
  const r = owner.page.getByTestId('salary-request-row').filter({ hasText: 'Kiran' });
  await expect(r).toContainText('₹12000.00 per month → ₹13500.00 per month');
  await r.getByTestId('approve-salary').click();
  await expect(owner.page.getByText('Salary change approved')).toBeVisible();
  await expect(staffRow(owner.page, 'Kiran')).toContainText('₹13500.00 per month');

  await owner.page.goto('/admin/audit');
  const row = owner.page.getByTestId('audit-row').filter({ hasText: 'Approved the salary change for Kiran' });
  await expect(row).toContainText('{"amount":1200000,"type":"monthly"} → {"amount":1350000,"type":"monthly"}');
  await owner.context.close();
});
