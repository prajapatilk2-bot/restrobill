/**
 * Core phase 4: tables and holds, expenses, and reports.
 *
 *  1. An update from the previous version (phase 3) keeps tables, bills and roles; the new permissions reach the roles
 *     that should have them, once; the old bills show up in the reports.
 *  2. The server checks the rules: who may add or remove tables, hold a table or a service, spend, approve, cancel, see
 *     each report and download it. A held table takes no orders; a hold lifts itself at its time; an expense above the
 *     limit waits for somebody else; a cash expense lowers the drawer; the tax and sales numbers add up to the paise.
 *  3. With the cloud (needs TEST_DATABASE_URL): holds and expenses reach the shop PC, an expense made on the PC during an
 *     outage is handed back exactly once, and a repeating expense is never made twice.
 *
 * Honest limit: local processes and a local PostgreSQL, not Render and Neon.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const { Cloud, Pc, PEPPER, assertOk, waitFor } = require('./rig');
const { ALL_MIGRATIONS } = require('../dist/database/migrations/all-migrations');

const describeIf = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const login = async (node, userId, pin) => node.api('POST', '/api/auth/login', { userId, pin });
/** The shop's own today (the default setting is India), not the timezone of the machine running the test. */
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const addDays = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const range = () => `from=${addDays(today(), -1)}&to=${addDays(today(), 1)}`;
const report = (node, kind, tok, extra = '') => node.api('GET', `/api/reports/${kind}?${range()}${extra}`, null, tok);

/** A data folder as phase 3 left it (migrations up to 010): an owner, an old cashier role, a table and one paid bill. */
function previousVersionFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-p4-'));
  const db = new Database(path.join(dir, 'restrobill.db'));
  db.pragma('foreign_keys = ON');
  db.exec("CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  const previous = ALL_MIGRATIONS.filter((m) => m.name < '011');
  assert.equal(previous.at(-1).name, '010_branding_kot', 'the version before phase 4 ended with migration 010');
  for (const m of previous) { db.exec(m.sql); db.prepare('INSERT INTO migrations(name) VALUES(?)').run(m.name); }

  const now = new Date().toISOString();
  // the roles exactly as the earlier version stored them: nothing about holds, expenses or the new reports
  const oldCashier = { 'admin.open': { allow: true }, 'pos.open': { allow: true }, 'bill.create': { allow: true }, 'payment.record': { allow: true }, 'reports.cashflow': { allow: true }, 'expenses.add': { allow: true } };
  const oldWaiter = { 'waiter.app': { allow: true }, 'order.take': { allow: true } };
  const insRole = db.prepare("INSERT INTO roles(id,name,base,is_system,is_waiter,is_active,grants,updated_at,device_id) VALUES(?,?,?,1,?,1,?,?,'old-pc')");
  insRole.run('role-cashier', 'Cashier', 'cashier', 0, JSON.stringify(oldCashier), now);
  insRole.run('role-waiter', 'Waiter', 'waiter', 1, JSON.stringify(oldWaiter), now);
  const ownerId = crypto.randomUUID();
  const cashierId = crypto.randomUUID();
  const insUser = db.prepare('INSERT INTO users(id,name,role,role_id,pin_hash,is_active,pin_changed_at,created_at,updated_at,device_id) VALUES(?,?,?,?,?,1,?,?,?,?)');
  insUser.run(ownerId, 'Owner', 'admin', 'role-owner', bcrypt.hashSync('482115', 4), now, now, now, 'old-pc');
  insUser.run(cashierId, 'Meena', 'cashier', 'role-cashier', bcrypt.hashSync('222222', 4), now, now, now, 'old-pc');
  const tableId = crypto.randomUUID();
  db.prepare('INSERT INTO restaurant_tables(id,name,capacity,status,updated_at,device_id) VALUES(?,?,?,?,?,?)').run(tableId, 'T1', 4, 'free', now, 'old-pc');
  const billId = crypto.randomUUID();
  db.prepare(`INSERT INTO bills(id,bill_number,table_id,table_name,subtotal,cgst_amount,sgst_amount,service_charge_amount,discount_amount,round_off,grand_total,status,created_by,created_at,device_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,'finalized',?,?,?)`).run(billId, 'INV-2026-27-0007', tableId, 'T1', 20000, 500, 500, 0, 0, 0, 21000, ownerId, now, 'old-pc');
  db.prepare(`INSERT INTO bill_items(id,bill_id,item_name,quantity,unit_price,cgst_rate,sgst_rate,cgst_amount,sgst_amount,line_total,device_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(crypto.randomUUID(), billId, 'Paneer', 1, 20000, 250, 250, 500, 500, 20000, 'old-pc');
  db.prepare(`INSERT INTO payments(id,bill_id,method,amount,status,confirmed_by,confirmed_at,created_at,device_id) VALUES(?,?,'cash',?,'confirmed',?,?,?,?)`)
    .run(crypto.randomUUID(), billId, 21000, ownerId, now, now, 'old-pc');
  db.close();
  return { dir, ownerId, cashierId, tableId, billId };
}

describe('core phase 4: update from the previous version', () => {
  test('old tables and bills survive, roles get the new permissions once, and the old bill is in the reports', async (t) => {
    const { dir, ownerId, cashierId, tableId } = previousVersionFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();
    const owner = assertOk(await login(pc, ownerId, '482115'), 'the owner logs in after the update').token;
    const cash = assertOk(await login(pc, cashierId, '222222'), 'the cashier logs in after the update').token;

    // the table is still there, now with an empty section and no hold
    const tables = assertOk(await pc.api('GET', '/api/tables', null, owner), 'tables');
    const t1 = tables.find((x) => x.id === tableId);
    assert.equal(t1.name, 'T1');
    assert.equal(t1.section, '');
    assert.equal(t1.hold, null);

    // the cashier role was topped up with the new keys, and only those
    const roles = assertOk(await pc.api('GET', '/api/access/roles', null, owner), 'roles');
    const cashier = roles.find((r) => r.id === 'role-cashier').grants;
    for (const k of ['table.hold', 'service.hold', 'reports.sales']) assert.ok(cashier[k]?.allow, `${k} should have been added to the Cashier`);
    assert.ok(!cashier['reports.staff'], 'the Cashier does not get the reports about staff');
    assert.ok(!cashier['expenses.approve'], 'and can not approve expenses');
    assert.ok(roles.find((r) => r.id === 'role-waiter').grants['order.cancelItem']?.allow, 'the Waiter gets the phase 3 permission too');

    // the cashier may now see the sales report, but not the staff reports
    const sales = assertOk(await report(pc, 'sales-by-day', cash), 'sales report');
    assert.equal(sales.totals.total, 21000, 'the old bill is in the report');
    assert.equal(sales.rows.length, 1);
    assert.equal((await report(pc, 'staff-risk', cash)).status, 403);

    // an old bill has no menu item link: the category falls back to its name, and the item is still counted
    const byItem = assertOk(await report(pc, 'sales-by-item', owner), 'item report');
    assert.equal(byItem.rows[0].item, 'Paneer');
    assert.equal(byItem.rows[0].qty, 1);
    const cat = assertOk(await report(pc, 'sales-by-category', owner), 'category report');
    assert.equal(cat.rows[0].category, 'Not in the menu any more');

    // a second start does not give back something the owner took away
    const roleAfter = await pc.api('PUT', '/api/access/roles/role-cashier', null, owner);
    void roleAfter;
    await pc.stop();
    const db = new Database(path.join(dir, 'restrobill.db'));
    t.after(() => db.close());
    const stored = JSON.parse(db.prepare("SELECT grants FROM roles WHERE id='role-cashier'").get().grants);
    delete stored['table.hold'];
    db.prepare("UPDATE roles SET grants=? WHERE id='role-cashier'").run(JSON.stringify(stored));
    db.close();
    await pc.start();
    const again = (await pc.api('GET', '/api/access/roles', null, (await login(pc, ownerId, '482115')).body.token)).body;
    assert.ok(!again.find((r) => r.id === 'role-cashier').grants['table.hold'], 'a permission the owner switched off stays off');
    const db2 = new Database(path.join(dir, 'restrobill.db'));
    t.after(() => db2.close());
    assert.equal(db2.pragma('foreign_key_check').length, 0);
    assert.equal(db2.prepare("SELECT COUNT(*) n FROM sync_outbox WHERE entity IN ('hold','expense','expense_void','expense_recurring')").get().n, 0, 'a PC not linked to a cloud queues nothing');
  });
});

describe('core phase 4: the server checks the rules and the numbers', () => {
  test('tables, holds, expenses, the day\'s cash and every report', async (t) => {
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();
    const a0 = await pc.adminToken('0000');
    assertOk(await pc.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a0.token), 'owner PIN');
    const owner = (await pc.adminToken('482115')).token;

    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Main' }, owner), 'category');
    const item = assertOk(await pc.api('POST', '/api/menu/items', { categoryId: cat.id, name: 'Paneer', basePrice: 20000, isVeg: true, cgstRate: 250, sgstRate: 250 }, owner), 'dish');
    const unsold = assertOk(await pc.api('POST', '/api/menu/items', { categoryId: cat.id, name: 'Kheer', basePrice: 8000, isVeg: true, cgstRate: 250, sgstRate: 250 }, owner), 'a dish that never sells');
    void unsold;
    const waiter = assertOk(await pc.api('POST', '/api/staff', { name: 'Ravi', roleId: 'role-waiter', pin: '333333' }, owner), 'waiter');
    const cashier = assertOk(await pc.api('POST', '/api/staff', { name: 'Meena', roleId: 'role-cashier', pin: '222222' }, owner), 'cashier');
    const manager = assertOk(await pc.api('POST', '/api/staff', { name: 'Mohan', roleId: 'role-manager', pin: '555555' }, owner), 'manager');
    const wTok = assertOk(await login(pc, waiter.id, '333333'), 'waiter in').token;
    const cTok = assertOk(await login(pc, cashier.id, '222222'), 'cashier in').token;
    const mTok = assertOk(await login(pc, manager.id, '555555'), 'manager in').token;

    // ── tables: add with a section, rename, remove; the bills made on a removed table keep its name
    assert.equal((await pc.api('POST', '/api/tables', { name: 'G1', capacity: 4, section: 'Garden' }, wTok)).status, 403, 'a waiter may not add tables');
    const g1 = assertOk(await pc.api('POST', '/api/tables', { name: 'G1', capacity: 4, section: 'Garden' }, cTok.length ? owner : owner), 'add a table in the Garden');
    assert.equal(g1.section, 'Garden');
    assert.equal((await pc.api('POST', '/api/tables', { name: 'G1', capacity: 2 }, owner)).status, 409, 'the same name twice');
    const renamed = assertOk(await pc.api('PATCH', `/api/tables/${g1.id}`, { name: 'Garden 1', capacity: 6, section: 'Garden' }, owner), 'rename');
    assert.equal(renamed.name, 'Garden 1');
    assert.deepEqual(assertOk(await pc.api('GET', '/api/tables/sections', null, owner), 'sections'), ['Garden']);
    const t2 = assertOk(await pc.api('POST', '/api/tables', { name: 'T2', capacity: 4 }, owner), 'T2');
    const t3 = assertOk(await pc.api('POST', '/api/tables', { name: 'T3', capacity: 4 }, owner), 'T3');

    // a table with a guest can not be removed; a free one can, and it comes back by name
    const busy = assertOk(await pc.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: t3.id, items: [{ menuItemId: item.id, qty: 1 }] }, wTok), 'a guest at T3');
    assert.equal((await pc.api('DELETE', `/api/tables/${t3.id}`, null, owner)).status, 409);
    assertOk(await pc.api('DELETE', `/api/tables/${t2.id}`, null, owner), 'remove T2');
    assert.ok(!assertOk(await pc.api('GET', '/api/tables', null, owner), 'tables').some((x) => x.id === t2.id), 'a removed table is not listed');
    const back = assertOk(await pc.api('POST', '/api/tables', { name: 'T2', capacity: 2 }, owner), 'add T2 again');
    assert.equal(back.id, t2.id, 'the same table comes back, with its history');
    void busy;

    // ── holds: a held table takes no orders until the hold is lifted; the reason is needed
    assert.equal((await pc.api('POST', `/api/holds/table/${t2.id}`, { reason: 'Reserved' }, wTok)).status, 403, 'a waiter may not hold');
    assert.equal((await pc.api('POST', `/api/holds/table/${t2.id}`, { reason: '' }, cTok)).status, 400, 'a reason is needed');
    assert.equal((await pc.api('POST', `/api/holds/table/${t3.id}`, { reason: 'Reserved' }, cTok)).status, 400, 'a table with a guest can not be held');
    const hold = assertOk(await pc.api('POST', `/api/holds/table/${t2.id}`, { reason: 'Reserved for Sharma', minutes: 30 }, cTok), 'hold T2');
    assert.equal(hold.status, 'active');
    assert.ok(hold.releaseAt, 'it lifts itself after 30 minutes');
    assert.equal((await pc.api('POST', `/api/holds/table/${t2.id}`, { reason: 'again' }, cTok)).status, 409, 'already held');
    assert.equal(assertOk(await pc.api('GET', '/api/tables', null, wTok), 'what the waiter sees').find((x) => x.id === t2.id).hold.reason, 'Reserved for Sharma');
    const refused = await pc.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: t2.id, items: [{ menuItemId: item.id, qty: 1 }] }, wTok);
    assert.equal(refused.status, 409);
    assert.match(refused.body.message, /on hold: Reserved for Sharma/);
    assertOk(await pc.api('DELETE', `/api/holds/table/${t2.id}`, {}, cTok), 'lift the hold');
    assertOk(await pc.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: t2.id, items: [{ menuItemId: item.id, qty: 1 }] }, wTok), 'the table takes orders again');

    // a hold lifts by itself when its time is up (the clock is read every time, so a missed timer can not strand a table)
    const g = assertOk(await pc.api('POST', `/api/holds/table/${g1.id}`, { reason: 'Cleaning', minutes: 5 }, cTok), 'hold the garden table');
    const db = new Database(path.join(pc.dataDir, 'restrobill.db'));
    t.after(() => db.close());
    db.prepare('UPDATE holds SET release_at = ? WHERE id = ?').run(new Date(Date.now() - 60_000).toISOString(), g.id);
    assert.equal(assertOk(await pc.api('GET', '/api/tables', null, owner), 'tables').find((x) => x.id === g1.id).hold, null, 'its time ran out');
    assertOk(await pc.api('POST', `/api/orders`, { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: g1.id, items: [{ menuItemId: item.id, qty: 1 }] }, wTok), 'so it takes orders again');

    // ── a whole service on hold (takeaway), with a reason; delivery is not affected
    assert.equal((await pc.api('POST', '/api/holds/service/takeaway', { reason: 'Kitchen is full' }, wTok)).status, 403);
    assertOk(await pc.api('POST', '/api/holds/service/takeaway', { reason: 'Kitchen is full', minutes: 20 }, cTok), 'hold takeaway');
    const tk = await pc.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'takeaway', items: [{ menuItemId: item.id, qty: 1 }] }, wTok);
    assert.equal(tk.status, 409);
    assert.match(tk.body.message, /Takeaway is on hold: Kitchen is full/);
    assertOk(await pc.api('DELETE', '/api/holds/service/takeaway', {}, cTok), 'lift takeaway');
    const takeaway = assertOk(await pc.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'takeaway', items: [{ menuItemId: item.id, qty: 1 }] }, wTok), 'takeaway works again');
    void takeaway;

    // ── expenses: the settings are the owner's; a small cash expense is approved at once and lowers the drawer
    assert.equal((await pc.api('PUT', '/api/ops-config/expenses', { enabled: true, categories: [] }, cTok)).status, 403, 'a cashier may not change the settings');
    const cfg = assertOk(await pc.api('GET', '/api/ops-config', null, cTok), 'settings').expenses;
    assert.ok(cfg.categories.some((c) => c.id === 'groceries'));
    assert.equal(cfg.approveAbove, 500000, 'the default: above ₹5000 needs approval');
    const grocer = assertOk(await pc.api('PUT', '/api/ops-config/expenses', {
      ...cfg, vendors: [{ name: 'Sharma Kirana', phone: '9876543210', enabled: true }], photoAbove: 100000,
    }, owner), 'add a vendor and ask for a photo above ₹1000').expenses.vendors[0];
    assert.equal(grocer.id, 'sharma-kirana');
    await pc.api('POST', '/api/cashflow/' + today() + '/opening', { opening: 100000 }, owner);

    const e1 = assertOk(await pc.api('POST', '/api/expenses', { categoryId: 'groceries', vendorId: grocer.id, amount: 30000, mode: 'cash', note: 'Atta and oil' }, cTok), 'a ₹300 cash expense');
    assert.equal(e1.status, 'approved');
    assert.equal(e1.vendorName, 'Sharma Kirana');
    assert.equal((await pc.api('POST', '/api/expenses', { categoryId: 'groceries', amount: 0, mode: 'cash' }, cTok)).status, 400, 'an amount is needed');
    assert.equal((await pc.api('POST', '/api/expenses', { categoryId: 'nothing', amount: 100, mode: 'cash' }, cTok)).status, 400, 'a category from the list');
    assert.equal((await pc.api('POST', '/api/expenses', { categoryId: 'groceries', amount: 100, mode: 'bitcoin' }, cTok)).status, 400, 'a payment mode from the list');
    assert.equal((await pc.api('POST', '/api/expenses', { categoryId: 'groceries', amount: 200000, mode: 'cash' }, cTok)).status, 400, 'a photo of the bill is needed above ₹1000');
    assert.equal((await pc.api('POST', '/api/expenses', { categoryId: 'groceries', amount: 200000, mode: 'cash', photo: 'data:text/html;base64,AAAA' }, cTok)).status, 400, 'the photo must be a picture');
    const tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const e2 = assertOk(await pc.api('POST', '/api/expenses', { categoryId: 'gas', amount: 200000, mode: 'cash', photo: tiny, note: 'Cylinders' }, cTok), 'a ₹2000 expense with a photo');
    assert.equal(e2.status, 'approved');
    assert.equal(assertOk(await pc.api('GET', `/api/expenses/${e2.id}`, null, owner), 'one expense').photo, tiny, 'the photo is kept');
    assert.ok(!('photo' in assertOk(await pc.api('GET', '/api/expenses', null, owner), 'the list')[0]) || !assertOk(await pc.api('GET', '/api/expenses', null, owner), 'the list')[0].photo, 'the list does not carry photos');

    // above the limit it waits, and does not touch the drawer until somebody else approves it
    const big = assertOk(await pc.api('POST', '/api/expenses', { categoryId: 'repairs', amount: 800000, mode: 'cash', photo: tiny, note: 'Fridge repair' }, cTok), 'a ₹8000 expense');
    assert.equal(big.status, 'pending');
    let day = assertOk(await pc.api('GET', `/api/cashflow/${today()}`, null, owner), 'the day');
    assert.equal(day.expenses.total, 30000 + 200000, 'only the approved ones are spent');
    assert.equal(day.expenses.waiting, 1);
    assert.equal(day.modes.find((m) => m.mode === 'cash').spent, 230000);
    assert.equal(day.expectedCash, 100000 - 230000, 'the drawer is lowered by cash expenses');
    assert.equal((await pc.api('POST', `/api/expenses/${big.id}/decide`, { approve: true }, cTok)).status, 403, 'a cashier may not approve');
    assert.equal((await pc.api('POST', `/api/expenses/${big.id}/decide`, { approve: false }, mTok)).status, 400, 'a refusal needs a reason');
    assertOk(await pc.api('POST', `/api/expenses/${big.id}/decide`, { approve: true, note: 'Seen the bill' }, mTok), 'the manager approves');
    assert.equal((await pc.api('POST', `/api/expenses/${big.id}/decide`, { approve: true }, mTok)).status, 409, 'answered once only');
    day = assertOk(await pc.api('GET', `/api/cashflow/${today()}`, null, owner), 'the day again');
    assert.equal(day.expenses.total, 30000 + 200000 + 800000);
    assert.equal(day.expectedCash, 100000 - 1030000);

    // nobody approves their own spending (except the owner)
    const mine = assertOk(await pc.api('POST', '/api/expenses', { categoryId: 'repairs', amount: 600000, mode: 'cash', photo: tiny }, mTok), 'a manager adding a big expense');
    assert.equal(mine.status, 'approved', 'a person who may approve is not stopped by their own rule');
    assert.equal(mine.decisionNote, 'Added by somebody who may approve');

    // cancel: a reason, the right permission, and the money comes back into the drawer
    assert.equal((await pc.api('POST', `/api/expenses/${e1.id}/void`, { reason: 'Wrong amount' }, cTok)).status, 403);
    assert.equal((await pc.api('POST', `/api/expenses/${e1.id}/void`, { reason: '' }, mTok)).status, 400);
    const voided = assertOk(await pc.api('POST', `/api/expenses/${e1.id}/void`, { reason: 'Wrong amount' }, mTok), 'cancel');
    assert.equal(voided.voided, true);
    assert.equal((await pc.api('POST', `/api/expenses/${e1.id}/void`, { reason: 'again' }, mTok)).status, 409);
    day = assertOk(await pc.api('GET', `/api/cashflow/${today()}`, null, owner), 'the day after the cancel');
    assert.equal(day.modes.find((m) => m.mode === 'cash').spent, 200000 + 800000 + 600000);

    // a repeating expense is made once for today, however many times anything looks
    assert.equal((await pc.api('POST', '/api/expenses/recurring', { categoryId: 'rent', amount: 1500000, mode: 'cash', every: 'monthly' }, cTok)).status, 403);
    const rec = assertOk(await pc.api('POST', '/api/expenses/recurring', { categoryId: 'rent', amount: 1500000, mode: 'cash', every: 'monthly', note: 'Shop rent' }, mTok), 'monthly rent');
    for (let i = 0; i < 3; i++) await pc.api('GET', '/api/expenses', null, owner);
    const rentToday = assertOk(await pc.api('GET', `/api/expenses?from=${today()}&to=${today()}`, null, owner), 'expenses today').filter((e) => e.recurringId === rec.id);
    assert.equal(rentToday.length, 1, 'made exactly once');
    assert.match(rentToday[0].note, /Shop rent/);
    assertOk(await pc.api('POST', `/api/expenses/recurring/${rec.id}/stop`, {}, mTok), 'stop it');

    // ── bills for the reports: 2 × ₹200 (₹420), 1 × ₹200 with 10% off (₹189), a cancelled one, and one with no tax
    const bill = async (table, qty, extra = {}) => {
      const o = assertOk(await pc.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: table, items: [{ menuItemId: item.id, qty }] }, wTok), 'order');
      return assertOk(await pc.api('POST', '/api/bills', { orderId: o.id, tableId: table, ...extra }, extra.who ?? cTok), 'bill');
    };
    const pay = async (b) => { const p = assertOk(await pc.api('POST', `/api/payments/bill/${b.id}`, { method: 'cash', amount: b.grandTotal }, owner), 'pay'); assertOk(await pc.api('POST', `/api/payments/${p.id}/confirm`, {}, owner), 'confirm'); };
    const tt = assertOk(await pc.api('POST', '/api/tables', { name: 'R1', capacity: 4 }, owner), 'R1');
    const b1 = await bill(tt.id, 2); await pay(b1);
    await pc.api('PATCH', `/api/orders/table/${tt.id}/release`, {}, owner);
    assert.equal(b1.grandTotal, 42000);
    const b2 = await bill(tt.id, 1, { discountType: 'percent', discountValue: 1000, discountNote: 'Regular' }); await pay(b2);
    assert.equal(b2.grandTotal, 18900);
    await pc.api('PATCH', `/api/orders/table/${tt.id}/release`, {}, owner);
    const b3 = await bill(tt.id, 1); // made, then cancelled by the manager
    assertOk(await pc.api('POST', `/api/bills/${b3.id}/void`, { reason: 'Guest left' }, mTok), 'void');
    await pc.api('PATCH', `/api/orders/table/${tt.id}/release`, {}, owner);
    assertOk(await pc.api('PUT', '/api/billing-config/nonTax', { value: { enabled: true, prefix: 'NT', label: 'Non-tax bill' } }, owner), 'non-tax on');
    const b4 = await bill(tt.id, 1, { nonTax: true, who: owner });
    assert.equal(b4.grandTotal, 20000);
    await pay(b4);
    assertOk(await pc.api('POST', `/api/refunds/bill/${b1.id}`, { amount: 10000, mode: 'cash', reason: 'Food returned' }, mTok), 'give ₹100 back');

    // ── the reports add up to the paise
    const sd = assertOk(await report(pc, 'sales-by-day', owner), 'sales by day');
    assert.equal(sd.totals.bills, 3, 'the cancelled bill is not counted: 42000 + 18900 + 20000');
    assert.equal(sd.totals.total, 42000 + 18900 + 20000);
    assert.equal(sd.totals.discount, 2000);
    assert.equal(sd.totals.tax, 1000 + 1000 + 450 + 450);
    assert.equal(sd.totals.refunds, 10000);
    assert.equal(sd.totals.net, 42000 + 18900 + 20000 - 10000);

    const gst = assertOk(await report(pc, 'gst-summary', owner), 'GST summary');
    const five = gst.rows.find((r) => r.rate === '5% GST');
    assert.equal(five.taxable, 40000 + 18000, 'what the guests were taxed on, after the discount');
    assert.equal(five.cgst, 1450);
    assert.equal(five.sgst, 1450);
    const credit = gst.rows.find((r) => r.rate.startsWith('Credit notes'));
    assert.equal(credit.cgst + credit.sgst, -Math.round(10000 * 2000 / 42000) , 'a credit note takes back its share of the tax');
    assert.equal(gst.rows.some((r) => r.rate === 'Rounding on the bills'), false, 'no rounding gap in this case');
    const taxRows = assertOk(await report(pc, 'sales-by-tax', owner), 'sales by tax');
    assert.equal(taxRows.totals.tax, 2900, 'the tax report adds up to the tax on the bills');

    const items = assertOk(await report(pc, 'sales-by-item', owner), 'by item').rows.find((r) => r.item === 'Paneer');
    assert.equal(items.qty, 2 + 1 + 1, 'Paneer sold: 2 + 1 + 1 (the cancelled bill is not counted)');
    const staff = assertOk(await report(pc, 'sales-by-staff', owner), 'by staff');
    assert.equal(staff.rows.find((r) => r.staff === 'Meena').bills, 2);
    const types = assertOk(await report(pc, 'sales-by-order-type', owner), 'by order type');
    assert.equal(types.rows[0].type, 'Dine-in');
    const modes = assertOk(await report(pc, 'sales-by-payment', owner), 'by payment mode');
    const cashRow = modes.rows.find((r) => r.mode === 'Cash');
    assert.equal(cashRow.taken, 42000 + 18900 + 20000);
    assert.equal(cashRow.back, 10000);

    const nt = assertOk(await report(pc, 'non-tax-bills', owner), 'non-tax bills');
    assert.equal(nt.rows.length, 1);
    assert.equal(nt.totals.total, 20000);
    assert.match(nt.rows[0].bill, /^INV-NT-/);

    const menu = assertOk(await report(pc, 'menu-performance', owner), 'menu performance');
    assert.equal(menu.rows.find((r) => r.item === 'Paneer').verdict, 'Best seller');
    assert.equal(menu.rows.find((r) => r.item === 'Kheer').verdict, 'Did not sell', 'a dish on the menu with no sales is shown');

    const risk = assertOk(await report(pc, 'staff-risk', owner), 'staff risk');
    const meena = risk.rows.find((r) => r.staff === 'Meena');
    assert.equal(meena.discN, 1);
    assert.equal(meena.disc, 2000);
    assert.equal(meena.refN, 0, 'money given back is on the person who gave it, not on the person who made the bill');
    assert.equal(meena.flag, '', '₹20 of ₹609 is about 3%, below the 10% warning level');
    const mohan = risk.rows.find((r) => r.staff === 'Mohan');
    assert.equal(mohan.voidN, 1, 'the cancelled bill is on the person who cancelled it');
    assert.equal(mohan.voidAmt, 18900 / 18900 * 21000, 'a cancelled bill: ₹210');
    assert.equal(mohan.refN, 1);
    assert.equal(mohan.ref, 10000);
    assert.equal(mohan.flag, 'Look at this', 'cancelling and refunding with no sales of their own is worth a look');

    const money = assertOk(await report(pc, 'cashflow', owner), 'money by mode');
    const cashMoney = money.rows.find((r) => r.mode === 'Cash');
    assert.equal(cashMoney.spent, 200000 + 800000 + 600000 + 1500000);
    assert.equal(cashMoney.net, cashMoney.taken - cashMoney.back - cashMoney.spent);

    const ex = assertOk(await report(pc, 'expenses', owner), 'expenses');
    assert.equal(ex.totals.amount, 200000 + 800000 + 600000 + 1500000, 'cancelled and waiting ones are not counted');
    assert.equal(assertOk(await report(pc, 'expenses', owner, '&groupBy=vendor'), 'by vendor').rows[0].group, 'No vendor');
    assert.equal(assertOk(await report(pc, 'expenses', owner, '&groupBy=day'), 'by day').rows.length, 1);

    // the "where made" choice: nothing was made on a shop PC in an emergency
    assert.equal(assertOk(await report(pc, 'sales-by-day', owner, '&source=shop-pc'), 'shop PC only').rows.length, 0);
    assert.equal(assertOk(await report(pc, 'sales-by-day', owner, '&source=main'), 'main only').totals.bills, 3);
    assert.equal((await pc.api('GET', '/api/reports/sales-by-day?from=2026-13-01&to=2026-04-01', null, owner)).status, 400, 'a date that is not a date');
    assert.equal((await pc.api('GET', '/api/reports/sales-by-day?from=2026-04-02&to=2026-04-01', null, owner)).status, 400, 'the end before the start');
    assert.equal((await pc.api('GET', '/api/reports/sales-by-day?from=2024-01-01&to=2026-04-01', null, owner)).status, 400, 'more than a year');

    // ── permissions: each report on its own key; a waiter sees none; a cashier only the sales ones
    assert.equal((await report(pc, 'sales-by-day', wTok)).status, 403);
    assert.equal((await report(pc, 'sales-by-day', cTok)).status, 200);
    for (const k of ['sales-by-staff', 'staff-risk', 'gst-summary', 'menu-performance', 'expenses', 'non-tax-bills']) assert.equal((await report(pc, k, cTok)).status, 403, `${k} is not for a cashier`);
    assert.equal((await report(pc, 'cashflow', cTok)).status, 200, 'the cashier already had the day\'s money');
    assert.equal((await report(pc, 'non-tax-bills', mTok)).status, 403, 'a manager does not see non-tax bills unless the owner allows it');
    assert.equal((await report(pc, 'gst-summary', mTok)).status, 200);
    assert.deepEqual(assertOk(await pc.api('GET', '/api/reports/kinds', null, cTok), 'what the cashier is offered').map((k) => k.id).sort(),
      ['cashflow', 'sales-by-category', 'sales-by-day', 'sales-by-item', 'sales-by-order-type', 'sales-by-payment']);

    // ── downloads: their own permission, the right file types, and every download is in the audit log
    const res = async (kind, fmt, tok) => fetch(`http://127.0.0.1:${pc.port}/api/reports/${kind}/export?${range()}&format=${fmt}`, { headers: { authorization: `Bearer ${tok}` } });
    assert.equal((await res('sales-by-day', 'csv', cTok)).status, 403, 'a cashier may see the report but not download it');
    const csv = await res('sales-by-day', 'csv', owner);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.match(csv.headers.get('content-disposition'), /sales-by-day_\d{4}-\d{2}-\d{2}_to_/);
    assert.match(await csv.text(), /Bill total \(Rs\.\)/);
    const x = await res('sales-by-day', 'xlsx', owner);
    assert.match(x.headers.get('content-type'), /spreadsheetml/);
    assert.equal(Buffer.from(await x.arrayBuffer()).slice(0, 2).toString(), 'PK');
    const p = await res('gst-summary', 'pdf', mTok);
    assert.match(p.headers.get('content-type'), /application\/pdf/);
    assert.equal(Buffer.from(await p.arrayBuffer()).slice(0, 5).toString(), '%PDF-');
    assert.equal((await res('non-tax-bills', 'csv', mTok)).status, 403, 'downloading does not get around the report\'s own permission');
    const audit = assertOk(await pc.api('GET', '/api/access/audit', null, owner), 'audit');
    assert.ok(audit.filter((a) => a.action === 'report.export').length >= 3);

    // ── every change of money or tables is in the audit log with who, when and why
    const actions = new Set(audit.map((a) => a.action));
    for (const a of ['table.add', 'table.edit', 'table.remove', 'table.hold', 'service.hold', 'expense.add', 'expense.approve', 'expense.void', 'expense.repeat', 'expense.repeat.stop', 'settings.ops']) {
      assert.ok(actions.has(a), `${a} should be in the audit log`);
    }
    assert.equal(audit.find((a) => a.action === 'expense.void').reason, 'Wrong amount');
    assert.ok(audit.filter((a) => a.action === 'table.hold').some((a) => a.reason === 'Reserved for Sharma'), 'the reason of each hold is kept');

    // ── a closed day can not be changed: no new expense, no cancel
    assertOk(await pc.api('POST', `/api/cashflow/${today()}/close`, { counted: { cash: 0 } }, owner), 'close the day');
    assert.equal((await pc.api('POST', '/api/expenses', { categoryId: 'groceries', amount: 100, mode: 'cash' }, cTok)).status, 409, 'nothing can be added to a closed day');
    assert.equal((await pc.api('POST', `/api/expenses/${e2.id}/void`, { reason: 'too late' }, mTok)).status, 409);
    void mine; void day;
  });
});

describeIf('core phase 4: cloud, shop PC and hand-back', () => {
  test('holds and expenses reach the PC; an expense made during an outage is handed back once; a repeating expense is never doubled', async (t) => {
    const cloud = new Cloud({});
    t.after(() => cloud.stop());
    await cloud.start();
    const a0 = await cloud.adminToken('0000');
    assertOk(await cloud.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a0.token), 'owner PIN');
    const tok = (await cloud.adminToken('482115')).token;
    const table = assertOk(await cloud.api('POST', '/api/tables', { name: 'C1', capacity: 4, section: 'Roof' }, tok), 'table');
    const hold = assertOk(await cloud.api('POST', `/api/holds/table/${table.id}`, { reason: 'Reserved' }, tok), 'hold');
    const exp = assertOk(await cloud.api('POST', '/api/expenses', { categoryId: 'groceries', amount: 45000, mode: 'cash', note: 'Cloud shopping' }, tok), 'an expense on the cloud');
    const rec = assertOk(await cloud.api('POST', '/api/expenses/recurring', { categoryId: 'rent', amount: 1000000, mode: 'cash', every: 'monthly', note: 'Rent' }, tok), 'repeating rent');
    await cloud.api('GET', '/api/expenses', null, tok);

    const pc = new Pc({ env: { STANDBY_MAX_BACKOFF_MS: '1000' } });
    t.after(() => pc.stop());
    await pc.start();
    const code = assertOk(await cloud.api('POST', '/api/standby/pairing-codes', null, tok), 'code').code;
    const p0 = await pc.adminToken('0000');
    assertOk(await pc.api('POST', '/api/standby-pc/pair', { cloudUrl: `http://127.0.0.1:${cloud.port}`, code, secret: PEPPER, label: 'Counter PC' }, p0.token), 'pair');
    const pcTok = await waitFor(async () => { const r = await login(pc, a0.adminId, '482115'); return r.status < 300 ? r.body.token : null; }, 'the owner on the PC', 30_000);

    // the table with its section and its hold, and the expenses, are on the PC
    const t1 = await waitFor(async () => (await pc.api('GET', '/api/tables', null, pcTok)).body?.find?.((x) => x.id === table.id), 'the table on the PC', 60_000);
    assert.equal(t1.section, 'Roof');
    assert.equal(t1.hold?.reason, 'Reserved', 'the hold is on the PC too');
    await waitFor(async () => (await pc.api('GET', '/api/expenses', null, pcTok)).body?.some?.((e) => e.id === exp.id), 'the expense on the PC', 60_000);
    const rentOnPc = assertOk(await pc.api('GET', `/api/expenses?from=${today()}&to=${today()}`, null, pcTok), 'PC expenses today').filter((e) => e.recurringId === rec.id);
    assert.equal(rentOnPc.length, 1, 'the repeating rent is there once, not made again on the PC');

    await cloud.stop();
    await waitFor(async () => (await pc.api('GET', '/api/failover/local')).body.cloudReachable === false, 'the PC to notice', 30_000);

    // during the outage: lift the hold, spend some money, and look at the day's money (the rent must still be one)
    assertOk(await pc.api('DELETE', `/api/holds/table/${table.id}`, {}, pcTok), 'lift the hold on the PC');
    const pcExp = assertOk(await pc.api('POST', '/api/expenses', { categoryId: 'gas', amount: 60000, mode: 'cash', note: 'Gas, during the outage' }, pcTok), 'an expense on the PC');
    await pc.api('GET', '/api/expenses', null, pcTok);
    await pc.api('GET', '/api/expenses', null, pcTok);

    await cloud.start();
    await waitFor(async () => { const l = (await pc.api('GET', '/api/failover/local')).body; return l.cloudReachable && l.pendingUpload === 0; }, 'everything handed back', 60_000);
    const tok2 = (await cloud.adminToken('482115')).token;

    const list = assertOk(await cloud.api('GET', `/api/expenses?from=${today()}&to=${today()}`, null, tok2), 'expenses on the cloud');
    assert.equal(list.filter((e) => e.id === pcExp.id).length, 1, 'the expense made on the PC arrived exactly once');
    assert.equal(list.filter((e) => e.recurringId === rec.id).length, 1, 'the repeating rent was never made twice');
    assert.equal(assertOk(await cloud.api('GET', '/api/tables', null, tok2), 'tables').find((x) => x.id === table.id).hold, null, 'the hold lifted on the PC is lifted on the cloud');
    const holds = assertOk(await cloud.api('GET', '/api/holds/history', null, tok2), 'hold history');
    assert.equal(holds.find((h) => h.id === hold.id).status, 'released');

    // and it all survives a cloud restart
    await cloud.stop();
    await cloud.start();
    const tok3 = (await cloud.adminToken('482115')).token;
    const after = assertOk(await cloud.api('GET', `/api/expenses?from=${today()}&to=${today()}`, null, tok3), 'after a restart');
    assert.equal(after.filter((e) => e.id === pcExp.id).length, 1);
    assert.equal(after.filter((e) => e.recurringId === rec.id).length, 1);
    const day = assertOk(await cloud.api('GET', `/api/cashflow/${today()}`, null, tok3), 'the day\'s money after a restart');
    assert.equal(day.modes.find((m) => m.mode === 'cash').spent, 45000 + 60000 + 1000000);
  });
});
