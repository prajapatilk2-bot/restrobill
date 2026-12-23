/**
 * Core phase 4 – tables and holds, expenses, and reports, all through the screens.
 *
 *  - POS: add, rename and remove a table, with a section; a cashier can not
 *  - POS: hold a table with a reason and a time; the waiter app shows it held and will not open it; lift the hold
 *  - POS: hold a whole service (takeaway); the server refuses its orders until the hold is lifted
 *  - Expenses: a cash expense lowers the day's cash; a big one waits for approval and does not count until approved;
 *    a photo of the bill is asked for above the owner's amount; a mistake is cancelled with a reason
 *  - Reports: a cashier sees only the reports she may; the numbers agree between reports; CSV, Excel and PDF download
 */
import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import { login, newSession, rs } from '../support/helpers';

test.describe.configure({ mode: 'serial' });

const OWNER = ['Admin', '482115'] as const;
const CASHIER = ['Meena', '222222'] as const;
const WAITER = ['Ravi', '111111'] as const;
const card = (page: Page, name: string) => page.getByTestId(`table-card-${name}`);

/** A tiny picture, made here, so the test never depends on a file on disk. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

async function ownerAddsTable(page: Page, name: string): Promise<void> {
  await page.goto('/admin/tables');
  if (await page.getByText(name, { exact: true }).count() > 0) return;
  await page.getByRole('button', { name: '+ Add Table' }).click();
  await page.getByPlaceholder('e.g. Table 1, Bar 1').fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
}

// ───────────────────────── tables in the POS ─────────────────────────

test('the owner adds a table in a section from the POS, renames it and removes it; a cashier can not', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'pos', ...OWNER);
  await page.goto('/pos/tables');
  await page.getByTestId('table-add').click();
  await page.getByTestId('table-name').fill('Roof 1');
  await page.getByTestId('table-capacity').fill('2');
  await page.getByTestId('table-section').fill('Roof');
  await page.getByTestId('table-save').click();
  await expect(page.getByText('Table added')).toBeVisible();
  await expect(page.getByTestId('section-Roof')).toBeVisible();
  await expect(card(page, 'Roof 1')).toBeVisible();

  // rename it
  await page.getByTestId('edit-Roof 1').click();
  await page.getByTestId('table-name').fill('Roof 2');
  await page.getByTestId('table-save').click();
  await expect(page.getByText('Table saved')).toBeVisible();
  await expect(card(page, 'Roof 2')).toBeVisible();
  await expect(card(page, 'Roof 1')).toHaveCount(0);

  // the same name twice is refused in plain words
  await page.getByTestId('table-add').click();
  await page.getByTestId('table-name').fill('Roof 2');
  await page.getByTestId('table-save').click();
  await expect(page.getByText("Table 'Roof 2' already exists")).toBeVisible();
  await page.keyboard.press('Escape');

  // a cashier does not see the add button or the edit link
  const cash = await newSession(browser, 'pos', ...CASHIER);
  await cash.page.goto('/pos/tables');
  await expect(card(cash.page, 'Roof 2')).toBeVisible();
  await expect(cash.page.getByTestId('table-add')).toHaveCount(0);
  await expect(cash.page.getByTestId('edit-Roof 2')).toHaveCount(0);
  await cash.context.close();

  // remove it: it goes from the screen
  await page.reload();
  await page.getByTestId('edit-Roof 2').click();
  await page.getByTestId('table-remove').click();
  await expect(page.getByText('Table removed')).toBeVisible();
  await expect(card(page, 'Roof 2')).toHaveCount(0);
  await context.close();
});

// ───────────────────────── holds ─────────────────────────

test('a held table shows "on hold" with its reason, the waiter app will not open it, and lifting it opens it again', async ({ browser }) => {
  const owner = await newSession(browser, 'admin', ...OWNER);
  await ownerAddsTable(owner.page, 'H1');
  await owner.context.close();

  const cash = await newSession(browser, 'pos', ...CASHIER);
  await cash.page.goto('/pos/tables');
  await cash.page.getByTestId('hold-H1').click();
  // a reason is needed
  await expect(cash.page.getByTestId('hold-submit')).toBeDisabled();
  await cash.page.getByTestId('hold-reason-pick-Reserved for a guest').click();
  await cash.page.getByTestId('hold-minutes').fill('30');
  await cash.page.getByTestId('hold-submit').click();
  await expect(cash.page.getByText('H1 is on hold')).toBeVisible();
  await expect(card(cash.page, 'H1').getByText('On hold', { exact: true })).toBeVisible();
  await expect(cash.page.getByTestId('hold-reason-H1')).toContainText('Reserved for a guest');

  // the waiter's phone shows it held and does not open it
  const w = await newSession(browser, 'waiter', ...WAITER);
  await w.page.goto('/waiter');
  const button = w.page.getByRole('button', { name: /^H1\b/ });
  await expect(button).toBeDisabled();
  await expect(button).toContainText('on hold');

  // lift it: the waiter can open the table again
  await cash.page.getByTestId('lift-H1').click();
  await expect(cash.page.getByText('Hold on H1 lifted')).toBeVisible();
  await w.page.reload();
  await expect(w.page.getByRole('button', { name: /^H1\b/ })).toBeEnabled();
  await w.context.close();
  await cash.context.close();
});

test('a whole service (takeaway) can be held, and the server refuses its orders until the hold is lifted', async ({ browser }) => {
  const cash = await newSession(browser, 'pos', ...CASHIER);
  await cash.page.goto('/pos/tables');
  await expect(cash.page.getByTestId('services-panel')).toBeVisible();
  await cash.page.getByTestId('service-hold-takeaway').click();
  await cash.page.getByTestId('hold-reason').fill('Kitchen is full');
  await cash.page.getByTestId('hold-submit').click();
  await expect(cash.page.getByTestId('service-takeaway')).toContainText('On hold: Kitchen is full');

  // a waiter's phone sends the order (the cashier does not take orders)
  const w = await newSession(browser, 'waiter', ...WAITER);
  const token = await w.page.evaluate(() => localStorage.getItem('token'));
  const cats = (await (await w.page.request.get('/api/menu/categories?withItems=true', { headers: { authorization: `Bearer ${token}` } })).json()) as { items: { id: string }[] }[];
  const refused = await w.page.request.post('/api/orders', {
    headers: { authorization: `Bearer ${token}` },
    data: { idempotencyKey: `held-${Date.now()}`, orderType: 'takeaway', items: [{ menuItemId: cats.flatMap((c) => c.items)[0].id, qty: 1 }] },
  });
  expect(refused.status()).toBe(409);
  expect(((await refused.json()) as { message: string }).message).toContain('Takeaway is on hold: Kitchen is full');

  await cash.page.getByTestId('service-lift-takeaway').click();
  await expect(cash.page.getByTestId('service-hold-takeaway')).toBeVisible();
  await w.context.close();
  await cash.context.close();
});

// ───────────────────────── expenses ─────────────────────────

test('a cash expense lowers the cash in the drawer; a photo is asked for above the owner\'s amount; the owner sets it', async ({ browser }) => {
  // the owner asks for a photo above ₹1000
  const owner = await newSession(browser, 'admin', ...OWNER);
  await owner.page.goto('/admin/expenses');
  await owner.page.getByTestId('exp-tab-settings').click();
  await owner.page.getByTestId('exp-set-photo').fill('1000');
  await owner.page.getByTestId('vendor-add').click();
  await owner.page.getByLabel('Vendor name').last().fill('Sharma Kirana');
  await owner.page.getByTestId('exp-set-save').click();
  await expect(owner.page.getByText('Saved').first()).toBeVisible();
  await owner.context.close();

  // the day's cash before
  const boss = await newSession(browser, 'admin', ...OWNER);
  await boss.page.goto('/admin/day-end');
  await expect(boss.page.getByTestId('expected-cash')).toBeVisible();
  const before = await boss.page.getByTestId('expected-cash').innerText();
  const beforeValue = Number(before.replace(/[₹,]/g, ''));

  const { page, context } = await newSession(browser, 'pos', ...CASHIER);
  await page.goto('/pos/expenses');
  await expect(page.getByRole('heading', { name: 'Expenses', exact: true })).toBeVisible();
  // a cashier does not see the approval or the settings tabs
  await expect(page.getByTestId('exp-tab-waiting')).toHaveCount(0);
  await expect(page.getByTestId('exp-tab-settings')).toHaveCount(0);

  await page.getByTestId('exp-category').selectOption({ label: 'Groceries (किराना)' });
  await page.getByTestId('exp-vendor').selectOption({ label: 'Sharma Kirana' });
  await page.getByTestId('exp-amount').fill('300');
  await page.getByTestId('exp-note').fill('Atta and oil');
  await page.getByTestId('exp-save').click();
  await expect(page.getByText('Expense saved').last()).toBeVisible();
  const row = page.getByTestId('expense-row').filter({ hasText: 'Atta and oil' });
  await expect(row).toContainText('Groceries');
  await expect(row).toContainText('Sharma Kirana');
  await expect(row).toContainText('Approved');
  await expect(row).toContainText(rs(30000));

  // ₹2000 needs a photo: the button is off until one is taken
  await page.getByTestId('exp-category').selectOption('gas');
  await page.getByTestId('exp-amount').fill('2000');
  await page.getByTestId('exp-note').fill('Gas cylinders');
  await expect(page.getByTestId('exp-save')).toBeDisabled();
  await page.getByTestId('photo-file').setInputFiles({ name: 'bill.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByTestId('photo-preview')).toBeVisible();
  await expect(page.getByTestId('exp-save')).toBeEnabled();
  await page.getByTestId('exp-save').click();
  await expect(page.getByText('Expense saved').last()).toBeVisible();
  const gas = page.getByTestId('expense-row').filter({ hasText: 'Gas cylinders' });
  await expect(gas).toContainText('Approved');
  await gas.getByTestId('exp-photo').click();
  await expect(page.getByTestId('exp-photo-big')).toBeVisible();
  await page.keyboard.press('Escape');
  await context.close();

  // the drawer is lower by ₹2300
  await boss.page.reload();
  const spentToday = Number((await boss.page.getByTestId('expenses-total').innerText()).replace(/[^0-9.]/g, ''));
  expect(Math.round(spentToday * 100)).toBe(230000);
  const after = Number((await boss.page.getByTestId('expected-cash').innerText()).replace(/[₹,]/g, ''));
  expect(Math.round((beforeValue - after) * 100)).toBe(230000);
  await boss.context.close();
});

test('a big expense waits for approval and does not count until the owner approves it; a mistake is cancelled with a reason', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'pos', ...CASHIER);
  await page.goto('/pos/expenses');
  await page.getByTestId('exp-category').selectOption('repairs');
  await page.getByTestId('exp-amount').fill('8000');
  await page.getByTestId('exp-note').fill('Fridge repair');
  await expect(page.getByTestId('exp-will-wait')).toBeVisible();
  await page.getByTestId('photo-file').setInputFiles({ name: 'bill.png', mimeType: 'image/png', buffer: PNG });
  await page.getByTestId('exp-save').click();
  await expect(page.getByText('Saved. It waits for somebody to approve it.')).toBeVisible();
  const row = page.getByTestId('expense-row').filter({ hasText: 'Fridge repair' });
  await expect(row).toContainText('Waiting');
  await context.close();

  // the day's money does not count it yet
  const owner = await newSession(browser, 'admin', ...OWNER);
  await owner.page.goto('/admin/day-end');
  await expect(owner.page.getByText(/1 expense is waiting to be approved and not counted yet/)).toBeVisible();
  const countedBefore = await owner.page.getByTestId('expenses-total').innerText();

  // the owner approves it
  await owner.page.goto('/admin/expenses');
  await owner.page.getByTestId('exp-tab-waiting').click();
  const waiting = owner.page.getByTestId('exp-waiting-row').filter({ hasText: 'Fridge repair' });
  await expect(waiting).toContainText('Meena');
  await waiting.getByRole('button', { name: 'Approve' }).click();
  await expect(owner.page.getByText('Approved').first()).toBeVisible();
  await owner.page.goto('/admin/day-end');
  await expect(owner.page.getByTestId('expenses-total')).not.toHaveText(countedBefore);
  // ₹300 (groceries) + ₹2000 (gas) + ₹8000 (fridge) are spent now
  const spent = Number((await owner.page.getByTestId('expenses-total').innerText()).replace(/[^0-9.]/g, ''));
  expect(Math.round(spent * 100)).toBe(30000 + 200000 + 800000);

  // cancel the first one: a reason is needed, and it stays in the list as cancelled
  await owner.page.goto('/admin/expenses');
  const atta = owner.page.getByTestId('expense-row').filter({ hasText: 'Atta and oil' });
  await atta.getByTestId('exp-cancel').click();
  await expect(owner.page.getByTestId('exp-cancel-confirm')).toBeDisabled();
  await owner.page.getByTestId('exp-cancel-reason').fill('Typed the wrong amount');
  await owner.page.getByTestId('exp-cancel-confirm').click();
  await expect(owner.page.getByText('Expense cancelled')).toBeVisible();
  await expect(atta).toContainText('Cancelled');
  await expect(atta).toContainText('Typed the wrong amount');
  await owner.context.close();
});

test('rent that repeats is made once for today, and never twice', async ({ browser }) => {
  const owner = await newSession(browser, 'admin', ...OWNER);
  await owner.page.goto('/admin/expenses');
  await owner.page.getByTestId('exp-tab-repeat').click();
  await owner.page.getByTestId('rec-category').selectOption('rent');
  await owner.page.getByTestId('rec-amount').fill('15000');
  await owner.page.getByTestId('rec-every').selectOption('monthly');
  await owner.page.getByTestId('rec-note').fill('Shop rent');
  await owner.page.getByTestId('rec-save').click();
  await expect(owner.page.getByText('Set up. The first one is made today.')).toBeVisible();
  await expect(owner.page.getByTestId('recurring-row')).toContainText('Rent');

  await owner.page.getByTestId('exp-tab-spend').click();
  for (let i = 0; i < 3; i++) { await owner.page.reload(); await expect(owner.page.getByTestId('expense-row').first()).toBeVisible(); }
  await expect(owner.page.getByTestId('expense-row').filter({ hasText: 'Shop rent' })).toHaveCount(1);
  await owner.context.close();
});

// ───────────────────────── reports ─────────────────────────

/** The total of one column of the table on the screen, as paise (or a count). */
async function total(page: Page, col: string): Promise<number> {
  const text = await page.getByTestId('report-totals').locator(`[data-col="${col}"]`).innerText();
  return Math.round(Number(text.replace(/[₹,%\s]/g, '')) * (text.includes('₹') ? 100 : 1));
}

async function showReport(page: Page, label: string): Promise<void> {
  await page.getByTestId('report-kind').selectOption({ label });
  await page.getByTestId('report-preset-week').click();
  await page.getByTestId('report-run').click();
  await expect(page.getByTestId('report-title')).toHaveText(label);
}

test('the numbers agree from one report to the next, and each report shows what it counts', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'admin', ...OWNER);
  await page.goto('/admin/reports');
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();

  await showReport(page, 'Sales by day');
  await expect(page.getByTestId('report-notes')).toContainText('Cancelled (void) bills are not counted.');
  const bills = await total(page, 'bills');
  const billTotal = await total(page, 'total');
  const tax = await total(page, 'tax');
  expect(bills).toBeGreaterThan(0);
  expect(billTotal).toBeGreaterThan(0);

  // the same bills, grouped by the kind of order: the same total
  await showReport(page, 'Sales by kind of order');
  expect(await total(page, 'total')).toBe(billTotal);
  expect(await total(page, 'bills')).toBe(bills);

  // by staff: the same bills again
  await showReport(page, 'Sales by staff');
  expect(await total(page, 'total')).toBe(billTotal);

  // the tax report adds up to the tax on the bills (bills with no tax carry none)
  await showReport(page, 'Sales by tax rate');
  expect(await total(page, 'tax')).toBe(tax);

  // money by payment mode: what was taken, from the bills' side and from the drawer's side
  await showReport(page, 'Sales by payment mode');
  const taken = await total(page, 'taken');
  await showReport(page, 'Money by payment mode');
  expect(await total(page, 'taken')).toBe(taken);
  // …and the expenses are taken off there
  expect(await total(page, 'spent')).toBeGreaterThan(0);

  // the menu: a dish nobody ordered is shown
  await showReport(page, 'Menu performance');
  await expect(page.getByTestId('report-table')).toContainText('Best seller');

  // the expenses report counts approved ones that were not cancelled
  await showReport(page, 'Expenses');
  await expect(page.getByTestId('report-table')).toContainText('Gas and fuel');
  await expect(page.getByTestId('report-table')).toContainText('Repairs');
  await expect(page.getByTestId('report-table')).toContainText('Rent');
  await expect(page.getByTestId('report-table')).not.toContainText('Groceries');   // the cancelled one is not counted
  await expect(page.getByTestId('report-notes')).toContainText('approved expenses');

  // who gave discounts and free food: the warning level is the owner's setting
  await showReport(page, 'Discounts, voids and refunds by staff');
  await expect(page.getByTestId('report-notes')).toContainText('Look at this');

  // bills with no tax
  await showReport(page, 'Bills with no tax');
  await expect(page.getByTestId('report-notes')).toContainText('not in the GST report');

  // a day with nothing says so plainly
  await page.getByTestId('report-from').fill('2020-01-01');
  await page.getByTestId('report-to').fill('2020-01-02');
  await page.getByTestId('report-kind').selectOption({ label: 'Sales by day' });
  await page.getByTestId('report-run').click();
  await expect(page.getByTestId('report-empty')).toBeVisible();
  await context.close();
});

test('a report downloads as CSV, Excel and PDF with the same numbers', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'admin', ...OWNER);
  await page.goto('/admin/reports');
  await showReport(page, 'Sales by day');
  const billTotal = await total(page, 'total');

  const get = async (testId: string) => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId(testId).click()]);
    const file = await download.path();
    return { name: download.suggestedFilename(), bytes: fs.readFileSync(file!) };
  };

  const csv = await get('report-csv');
  expect(csv.name).toMatch(/^sales-by-day_\d{4}-\d{2}-\d{2}_to_\d{4}-\d{2}-\d{2}\.csv$/);
  const text = csv.bytes.toString('utf8');
  expect(text).toContain('Bill total (Rs.)');
  // the total row of the file is the total row of the screen
  const totalLine = text.split(/\r?\n/).find((l) => l.startsWith('Total,'))!;
  expect(totalLine).toContain((billTotal / 100).toFixed(2));

  const xlsx = await get('report-xlsx');
  expect(xlsx.name).toMatch(/\.xlsx$/);
  expect(xlsx.bytes.slice(0, 2).toString()).toBe('PK');

  const pdf = await get('report-pdf');
  expect(pdf.name).toMatch(/\.pdf$/);
  expect(pdf.bytes.slice(0, 5).toString()).toBe('%PDF-');
  expect(pdf.bytes.toString('latin1')).toContain((billTotal / 100).toFixed(2));
  await context.close();
});

test('a cashier sees only the reports she may see, and can not download', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'admin', ...CASHIER);
  await page.goto('/admin/reports');
  await expect(page.getByTestId('report-kind').locator('option').first()).toBeAttached();
  const options = await page.getByTestId('report-kind').locator('option').allInnerTexts();
  expect(options).toContain('Sales by day');
  expect(options).toContain('Money by payment mode');
  for (const hidden of ['Sales by staff', 'Discounts, voids and refunds by staff', 'GST summary', 'Menu performance', 'Expenses', 'Bills with no tax']) {
    expect(options, `${hidden} is not for a cashier`).not.toContain(hidden);
  }
  await page.getByTestId('report-preset-week').click();
  await page.getByTestId('report-run').click();
  await expect(page.getByTestId('report-table')).toBeVisible();
  await expect(page.getByTestId('report-csv')).toHaveCount(0);

  // asking the server for a report she may not see is refused as well, not just hidden
  const token = await page.evaluate(() => localStorage.getItem('token'));
  const r = await page.request.get('/api/reports/staff-risk?from=2026-01-01&to=2026-12-31', { headers: { authorization: `Bearer ${token}` } });
  expect(r.status()).toBe(403);
  await context.close();
});

test('the audit log names who spent, approved, cancelled, held and downloaded', async ({ browser }) => {
  const { page, context } = await newSession(browser, 'admin', ...OWNER);
  const rows = async (filter: string) => {
    await page.goto('/admin/audit');
    await page.getByLabel('Filter the audit log').selectOption(filter);
    await expect(page.getByTestId('audit-row').first()).toBeVisible();
    return page.getByTestId('audit-page').innerText();
  };
  const expenses = await rows('expense.');
  for (const word of ['Expense ₹300.00 for Groceries', 'Approved Meena', 'Cancelled the expense', 'Typed the wrong amount']) {
    expect(expenses, `the expense audit lines should say: ${word}`).toContain(word);
  }
  const tables = await rows('table.');
  for (const word of ['Added table Roof 1', 'Renamed table Roof 1 to Roof 2', 'Removed table Roof 2', 'Put H1 on hold']) {
    expect(tables, `the table audit lines should say: ${word}`).toContain(word);
  }
  expect(await rows('table.')).toContain('Reserved for a guest');   // the reason is kept
  expect(await rows('service.')).toContain('Kitchen is full');
  expect(await rows('report.')).toContain('Downloaded "Sales by day"');
  await context.close();
});

void login;
