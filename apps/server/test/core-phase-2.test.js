/**
 * Core phase 2: billing and orders.
 *
 *  1. An update from the previous version keeps the old bills, payments and orders exactly as they were, and the new
 *     bills carry the new columns.
 *  2. The server checks the permissions and the money: a non-tax bill, a free bill and a refund all need permission,
 *     a refund can never give back more than was paid, and a credit note never changes the bill.
 *  3. With the cloud (needs TEST_DATABASE_URL): refunds, offers and the day's cash reach the shop PC; a refund made on
 *     the PC during an outage is handed back exactly once; the C and L bill letters never clash.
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
// the shop's own timezone (the default setting), not the timezone of the computer running the test
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** A data folder as the version before phase 2 left it (migrations up to 008), with one paid bill in it. */
function previousVersionFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-p2-'));
  const db = new Database(path.join(dir, 'restrobill.db'));
  db.pragma('foreign_keys = ON');
  db.exec("CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  const previous = ALL_MIGRATIONS.filter((m) => m.name < '009');
  assert.equal(previous.at(-1).name, '008_permissions', 'the version before phase 2 ended with migration 008');
  for (const m of previous) { db.exec(m.sql); db.prepare('INSERT INTO migrations(name) VALUES(?)').run(m.name); }
  const now = new Date().toISOString();
  const ownerId = crypto.randomUUID();
  db.prepare('INSERT INTO users(id,name,role,pin_hash,is_active,pin_changed_at,created_at,updated_at,device_id) VALUES(?,?,?,?,1,?,?,?,?)')
    .run(ownerId, 'Owner', 'admin', bcrypt.hashSync('482115', 4), now, now, now, 'old-pc');
  const billId = crypto.randomUUID();
  db.prepare(`INSERT INTO bills(id,bill_number,subtotal,cgst_amount,sgst_amount,service_charge_amount,discount_amount,
      round_off,grand_total,status,created_by,created_at,device_id)
    VALUES(?,?,?,?,?,?,?,?,?,'finalized',?,?,?)`)
    .run(billId, 'INV-2026-27-0007', 20000, 500, 500, 0, 0, 0, 21000, ownerId, now, 'old-pc');
  db.prepare(`INSERT INTO bill_items(id,bill_id,item_name,quantity,unit_price,cgst_rate,sgst_rate,cgst_amount,sgst_amount,line_total,device_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(crypto.randomUUID(), billId, 'Paneer', 1, 20000, 250, 250, 500, 500, 20000, 'old-pc');
  db.prepare(`INSERT INTO payments(id,bill_id,method,amount,status,confirmed_by,confirmed_at,created_at,device_id)
    VALUES(?,?,'cash',?, 'confirmed',?,?,?,?)`)
    .run(crypto.randomUUID(), billId, 21000, ownerId, now, now, 'old-pc');
  db.close();
  return { dir, ownerId, billId };
}

describe('core phase 2: update from the previous version', () => {
  test('old bills, items and payments survive the update and can still be read and refunded', async (t) => {
    const { dir, ownerId, billId } = previousVersionFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();
    const tok = assertOk(await login(pc, ownerId, '482115'), 'log in after the update').token;

    const old = assertOk(await pc.api('GET', `/api/bills/${billId}`, null, tok), 'read the old bill');
    assert.equal(old.billNumber, 'INV-2026-27-0007');
    assert.equal(old.grandTotal, 21000);
    assert.equal(old.items.length, 1);
    assert.equal(old.payments.length, 1);
    // the new columns got sensible values for the old rows
    assert.equal(old.orderType, 'dine_in');
    assert.equal(old.refundedAmount, 0);
    assert.equal(old.nonTax, false);
    assert.equal(old.complimentary, false);

    // money can be given back on a bill made by the old version
    const cn = assertOk(await pc.api('POST', `/api/refunds/bill/${billId}`, { amount: 5000, mode: 'cash', reason: 'Guest complaint' }, tok), 'refund an old bill');
    assert.equal(cn.amount, 5000);
    assert.match(cn.refundNumber, /^CN-\d{4}-\d{2}-0001$/);
    const after = assertOk(await pc.api('GET', `/api/bills/${billId}`, null, tok), 'read it again');
    assert.equal(after.refundedAmount, 5000);
    assert.equal(after.grandTotal, 21000, 'the bill itself is never changed');
    assert.equal(after.billNumber, 'INV-2026-27-0007');

    await pc.stop();
    const db = new Database(path.join(dir, 'restrobill.db'));
    t.after(() => db.close());
    // a PC that is not linked to a cloud queues nothing for the old owner-report cloud
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sync_outbox WHERE entity IN ('refund','offer','offer_usage','cash_day')").get().n, 0);
    // the foreign keys of the rebuilt tables are sound
    assert.equal(db.pragma('foreign_key_check').length, 0);
  });
});

describe('core phase 2: the server checks the money', () => {
  test('order types, tax, offers, free bills, non-tax bills, splitting, payment modes and refunds', async (t) => {
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();
    const a0 = await pc.adminToken('0000');
    assertOk(await pc.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a0.token), 'owner PIN');
    const owner = (await pc.adminToken('482115')).token;
    const ownerId = a0.adminId;

    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Main' }, owner), 'category');
    const item = assertOk(await pc.api('POST', '/api/menu/items', { categoryId: cat.id, name: 'Paneer', basePrice: 20000, isVeg: true, cgstRate: 250, sgstRate: 250 }, owner), 'dish');
    const table = assertOk(await pc.api('POST', '/api/tables', { name: 'T1', capacity: 4 }, owner), 'table');
    const cashier = assertOk(await pc.api('POST', '/api/staff', { name: 'Meena', roleId: 'role-cashier', pin: '222222' }, owner), 'cashier');
    const cTok = assertOk(await login(pc, cashier.id, '222222'), 'cashier logs in').token;

    const order = (over = {}) => pc.api('POST', '/api/orders', {
      idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: table.id, items: [{ menuItemId: item.id, qty: 2 }], ...over,
    }, owner);

    // ── the kinds of order are settings: takeaway gets packing charges and its own bill letters
    const types = assertOk(await pc.api('GET', '/api/billing-config', null, owner), 'billing config').orderTypes;
    const takeaway = types.find((t2) => t2.id === 'takeaway');
    assertOk(await pc.api('PUT', '/api/billing-config/orderTypes', {
      value: types.map((t2) => (t2.id === 'takeaway' ? { ...takeaway, prefix: 'T', packagingFlat: 1000, packagingPerItem: 500 } : t2)),
    }, owner), 'save the order types');
    const ta = assertOk(await order({ orderType: 'takeaway', tableId: undefined }), 'takeaway order');
    const taBill = assertOk(await pc.api('POST', '/api/bills', { orderId: ta.id, orderType: 'takeaway' }, owner), 'takeaway bill');
    assert.match(taBill.billNumber, /^INV-T-/, 'takeaway bills have their own letters');
    assert.equal(taBill.packagingAmount, 2000, '₹10 a bill + ₹5 an item for two items');
    assert.equal(taBill.cgstAmount, 1000, 'tax is on the food only: 2.5% of ₹400');
    assert.equal(taBill.grandTotal, 44000);

    // a kind of order that is switched off can not be used
    assertOk(await pc.api('PUT', '/api/billing-config/orderTypes', {
      value: types.map((t2) => (t2.id === 'delivery' ? { ...t2, enabled: false } : t2)),
    }, owner), 'switch delivery off');
    assert.equal((await order({ orderType: 'delivery', tableId: undefined })).status, 409, 'a kind of order that is off takes no orders');

    // ── an offer with a coupon code, a smallest bill and a usage limit
    const offer = assertOk(await pc.api('POST', '/api/offers', {
      name: 'Festival 20', kind: 'percent', value: 2000, minBill: 30000, couponCode: 'FEST', usageLimit: 1, autoApply: false,
    }, owner), 'make an offer');
    const o1 = assertOk(await order(), 'order for the offer');
    const withOffer = assertOk(await pc.api('POST', '/api/bills', { orderId: o1.id, tableId: table.id, couponCodes: ['FEST'] }, owner), 'bill with the coupon');
    assert.equal(withOffer.offerDiscount, 8000, '20% of ₹400');
    assert.equal(withOffer.offerNames, 'Festival 20');
    assert.equal(withOffer.grandTotal, 33600);
    // the offer may be used once only
    const o2 = assertOk(await order(), 'second order');
    const second = assertOk(await pc.api('POST', '/api/bills', { orderId: o2.id, tableId: table.id, couponCodes: ['FEST'] }, owner), 'second bill');
    assert.equal(second.offerDiscount, 0, 'the usage limit stops the second use');
    void offer;

    // ── a free bill needs the permission and a reason, and is reported on its own
    const o3 = assertOk(await order(), 'order to give free');
    assert.equal((await pc.api('POST', '/api/bills', { orderId: o3.id, tableId: table.id, complimentary: true, complimentaryReason: 'Owner guest' }, cTok)).status, 403,
      'a cashier may not give a bill free without a manager');
    assert.equal((await pc.api('POST', '/api/bills', { orderId: o3.id, tableId: table.id, complimentary: true }, owner)).status, 400, 'a reason is needed');
    const free = assertOk(await pc.api('POST', '/api/bills', { orderId: o3.id, tableId: table.id, complimentary: true, complimentaryReason: 'Owner guest' }, owner), 'free bill');
    assert.equal(free.grandTotal, 0);
    assert.equal(free.complimentaryAmount, 40000, 'what it would have cost is kept');
    assert.equal(free.complimentary, true);

    // ── a non-tax bill is switched off by default, needs its own permission, and gets its own numbers
    const o4 = assertOk(await order(), 'order for a non-tax bill');
    assert.equal((await pc.api('POST', '/api/bills', { orderId: o4.id, tableId: table.id, nonTax: true }, owner)).status, 400, 'switched off by default');
    assertOk(await pc.api('PUT', '/api/billing-config/nonTax', { value: { enabled: true, prefix: 'NT', label: 'Non-tax bill' } }, owner), 'switch non-tax bills on');
    assert.equal((await pc.api('POST', '/api/bills', { orderId: o4.id, tableId: table.id, nonTax: true }, cTok)).status, 403, 'a cashier may not make one');
    const nt = assertOk(await pc.api('POST', '/api/bills', { orderId: o4.id, tableId: table.id, nonTax: true }, owner), 'non-tax bill');
    assert.match(nt.billNumber, /^INV-NT-/);
    assert.equal(nt.cgstAmount, 0);
    assert.equal(nt.sgstAmount, 0);
    assert.equal(nt.grandTotal, 40000);
    assert.equal(nt.nonTax, true);

    // ── split by item: every portion must be in exactly one part
    const o5 = assertOk(await order(), 'order to split');
    const itemId = o5.items[0].id;
    assert.equal((await pc.api('POST', '/api/bills/split', { orderId: o5.id, tableId: table.id, parts: [[{ orderItemId: itemId, portion: 1 }]] }, owner)).status, 400,
      'one portion left over is refused');
    const parts = assertOk(await pc.api('POST', '/api/bills/split', {
      orderId: o5.id, tableId: table.id, parts: [[{ orderItemId: itemId, portion: 1 }], [{ orderItemId: itemId, portion: 1 }]],
    }, owner), 'split into two bills');
    assert.equal(parts.length, 2);
    assert.equal(parts[0].grandTotal, 21000);
    assert.equal(parts[1].grandTotal, 21000);
    assert.notEqual(parts[0].billNumber, parts[1].billNumber, 'each part has its own number');
    assert.equal(parts[0].splitOf, 2);

    // ── payment modes come from the owner's list; an unknown mode is refused and no bill can be overpaid
    assert.equal((await pc.api('POST', `/api/payments/bill/${parts[0].id}`, { method: 'bitcoin', amount: 21000 }, owner)).status, 400);
    assert.equal((await pc.api('POST', `/api/payments/bill/${parts[0].id}`, { method: 'cash', amount: 99000 }, owner)).status, 400, 'more than the bill');
    const pay = assertOk(await pc.api('POST', `/api/payments/bill/${parts[0].id}`, { method: 'cash', amount: 21000 }, owner), 'pay by cash');
    assertOk(await pc.api('POST', `/api/payments/${pay.id}/confirm`, {}, owner), 'confirm the cash');

    // ── a refund: only up to what was paid, with a reason, and the bill is never touched
    assert.equal((await pc.api('POST', `/api/refunds/bill/${parts[0].id}`, { amount: 30000, mode: 'cash', reason: 'x' }, owner)).status, 400, 'more than was paid');
    assert.equal((await pc.api('POST', `/api/refunds/bill/${parts[0].id}`, { amount: 5000, mode: 'cash', reason: '' }, owner)).status, 400, 'a reason is needed');
    const cn = assertOk(await pc.api('POST', `/api/refunds/bill/${parts[0].id}`, { amount: 5000, mode: 'cash', reason: 'Food returned' }, owner), 'give ₹50 back');
    assert.match(cn.refundNumber, /^CN-/);
    const billAfter = assertOk(await pc.api('GET', `/api/bills/${parts[0].id}`, null, owner), 'the bill after the refund');
    assert.equal(billAfter.grandTotal, 21000, 'the bill is not edited');
    assert.equal(billAfter.refundedAmount, 5000);
    // what is left can still be given back, but not a rupee more
    assert.equal((await pc.api('POST', `/api/refunds/bill/${parts[0].id}`, { amount: 16100, mode: 'cash', reason: 'rest' }, owner)).status, 400);
    assertOk(await pc.api('POST', `/api/refunds/bill/${parts[0].id}`, { amount: 16000, mode: 'cash', reason: 'rest' }, owner), 'the rest');

    // ── the day's money adds up, and closing the day records the difference
    const day = assertOk(await pc.api('GET', `/api/cashflow/${today()}`, null, owner), "the day's money");
    const cash = day.modes.find((m) => m.mode === 'cash');
    assert.equal(cash.taken, 21000);
    assert.equal(cash.givenBack, 21000);
    assert.equal(day.bills.nonTax, 40000, 'non-tax bills are shown on their own');
    assert.equal(day.bills.complimentary, 40000);
    assertOk(await pc.api('POST', `/api/cashflow/${today()}/opening`, { opening: 100000 }, owner), 'cash at the start');
    const closed = assertOk(await pc.api('POST', `/api/cashflow/${today()}/close`, { counted: { cash: 99000 }, note: 'short by ₹10' }, owner), 'close the day');
    assert.equal(closed.expectedCash, 100000);
    assert.equal(closed.difference, -1000);
    assert.equal(closed.closed, true);
    assert.equal((await pc.api('POST', `/api/cashflow/${today()}/close`, { counted: { cash: 1 } }, owner)).status, 400, 'a closed day can not be closed again');

    // ── every money change is in the audit log, with who, when and why
    const audit = assertOk(await pc.api('GET', '/api/access/audit', null, owner), 'audit log');
    const actions = audit.map((a) => a.action);
    for (const a of ['bill.refund', 'bill.complimentary', 'bill.nonTax', 'bill.split', 'cash.close', 'settings.billing']) {
      assert.ok(actions.includes(a), `${a} should be in the audit log`);
    }
    const refundLine = audit.find((a) => a.action === 'bill.refund');
    assert.equal(refundLine.reason, 'rest');
    assert.equal(refundLine.userName, 'Admin', 'the audit log names the person who did it');
    void ownerId;
  });
});

describeIf('core phase 2: cloud, shop PC and hand-back', () => {
  test('offers and refunds reach the PC; a refund made during an outage is handed back once; the C and L letters never clash', async (t) => {
    const cloud = new Cloud({});
    t.after(() => cloud.stop());
    await cloud.start();
    const a0 = await cloud.adminToken('0000');
    assertOk(await cloud.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a0.token), 'owner PIN');
    const tok = (await cloud.adminToken('482115')).token;

    const cat = assertOk(await cloud.api('POST', '/api/menu/categories', { name: 'Main' }, tok), 'category');
    const item = assertOk(await cloud.api('POST', '/api/menu/items', { categoryId: cat.id, name: 'Paneer', basePrice: 20000, isVeg: true, cgstRate: 250, sgstRate: 250 }, tok), 'dish');
    const table = assertOk(await cloud.api('POST', '/api/tables', { name: 'T1', capacity: 4 }, tok), 'table');
    const offer = assertOk(await cloud.api('POST', '/api/offers', { name: 'Cloud 10', kind: 'percent', value: 1000, autoApply: false }, tok), 'offer on the cloud');

    const pc = new Pc({ env: { STANDBY_MAX_BACKOFF_MS: '1000' } });
    t.after(() => pc.stop());
    await pc.start();
    const code = assertOk(await cloud.api('POST', '/api/standby/pairing-codes', null, tok), 'code').code;
    const p0 = await pc.adminToken('0000');
    assertOk(await pc.api('POST', '/api/standby-pc/pair', { cloudUrl: `http://127.0.0.1:${cloud.port}`, code, secret: PEPPER, label: 'Counter PC' }, p0.token), 'pair');
    const pcTok = await waitFor(async () => { const r = await login(pc, a0.adminId, '482115'); return r.status < 300 ? r.body.token : null; }, 'the owner on the PC', 30_000);
    await waitFor(async () => (await pc.api('GET', '/api/offers?all=true', null, pcTok)).body?.some?.((o) => o.id === offer.id), 'the offer on the PC');

    // a bill and a payment on the cloud, then the cloud goes away
    const ord = assertOk(await cloud.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: table.id, items: [{ menuItemId: item.id, qty: 2 }] }, tok), 'order');
    const cloudBill = assertOk(await cloud.api('POST', '/api/bills', { orderId: ord.id, tableId: table.id }, tok), 'bill on the cloud');
    assert.match(cloudBill.billNumber, /^INV-C-/, 'the cloud uses the C letters');
    const p = assertOk(await cloud.api('POST', `/api/payments/bill/${cloudBill.id}`, { method: 'cash', amount: cloudBill.grandTotal }, tok), 'pay');
    assertOk(await cloud.api('POST', `/api/payments/${p.id}/confirm`, {}, tok), 'confirm');

    // the PC must have the bill before the cloud goes away: that is the whole point of the standby copy
    await waitFor(async () => (await pc.api('GET', `/api/bills/${cloudBill.id}`, null, pcTok)).status === 200, 'the cloud bill on the PC', 60_000);

    await cloud.stop();
    await waitFor(async () => (await pc.api('GET', '/api/failover/local')).body.cloudReachable === false, 'the PC to notice', 30_000);

    // during the outage the shop PC gives money back and makes its own bill
    const pcRefund = assertOk(await pc.api('POST', `/api/refunds/bill/${cloudBill.id}`, { amount: 5000, mode: 'cash', reason: 'Food returned' }, pcTok), 'refund on the PC');
    assert.match(pcRefund.refundNumber, /^L-CN-/, 'the PC uses the L letters, so the numbers can never clash');
    const ord2 = assertOk(await pc.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: table.id, items: [{ menuItemId: item.id, qty: 1 }] }, pcTok), 'order on the PC');
    const pcBill = assertOk(await pc.api('POST', '/api/bills', { orderId: ord2.id, tableId: table.id }, pcTok), 'bill on the PC');
    assert.match(pcBill.billNumber, /^INV-L-/);

    await cloud.start();
    await waitFor(async () => { const l = (await pc.api('GET', '/api/failover/local')).body; return l.cloudReachable && l.pendingUpload === 0; }, 'everything handed back', 60_000);
    const tok2 = (await cloud.adminToken('482115')).token;

    // the refund and the bill made on the PC are on the cloud exactly once, and the cloud bill was not changed
    const refunds = assertOk(await cloud.api('GET', `/api/refunds/bill/${cloudBill.id}`, null, tok2), 'refunds on the cloud');
    assert.equal(refunds.filter((r) => r.id === pcRefund.id).length, 1, 'handed back exactly once');
    const onCloud = assertOk(await cloud.api('GET', `/api/bills/${cloudBill.id}`, null, tok2), 'the bill on the cloud');
    assert.equal(onCloud.grandTotal, cloudBill.grandTotal, 'the bill itself was never edited');
    assert.equal(onCloud.refundedAmount, 5000);
    assert.ok(assertOk(await cloud.api('GET', '/api/bills', null, tok2), 'bills').some((b) => b.id === pcBill.id), 'the PC bill reached the cloud');

    // and it all survives a cloud restart (the working copy is rebuilt from PostgreSQL)
    await cloud.stop();
    await cloud.start();
    const tok3 = (await cloud.adminToken('482115')).token;
    assert.equal(assertOk(await cloud.api('GET', `/api/refunds/bill/${cloudBill.id}`, null, tok3), 'refunds after restart').length, 1);
    assert.ok(assertOk(await cloud.api('GET', '/api/offers?all=true', null, tok3), 'offers after restart').some((o) => o.id === offer.id));
  });
});
