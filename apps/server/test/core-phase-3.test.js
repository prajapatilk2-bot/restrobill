/**
 * Core phase 3: the shop's look on paper, the kitchen ticket, and UPI.
 *
 *  1. An update from the previous version (phase 2) keeps old orders, KOTs and bills exactly as they were, and the new
 *     columns get sensible values.
 *  2. The server checks the rules: only somebody allowed may change the shop's look, an item can not come off an order
 *     the kitchen has without a reason, the owner's rule decides who may do it, and a waiter's request is answered once.
 *  3. With the cloud (needs TEST_DATABASE_URL): the business details, the bill design and the UPI ids reach the shop
 *     PC, and a waiter's request made during an outage is handed back exactly once.
 *
 * Honest limit: local processes and a local PostgreSQL, not Render and Neon. No real printer and no real UPI app.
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

/** A data folder as phase 2 left it (migrations up to 009), with an order, a KOT and a bill in it. */
function previousVersionFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-p3-'));
  const db = new Database(path.join(dir, 'restrobill.db'));
  db.pragma('foreign_keys = ON');
  db.exec("CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  const previous = ALL_MIGRATIONS.filter((m) => m.name < '010');
  assert.equal(previous.at(-1).name, '009_billing_core', 'the version before phase 3 ended with migration 009');
  for (const m of previous) { db.exec(m.sql); db.prepare('INSERT INTO migrations(name) VALUES(?)').run(m.name); }

  const now = new Date().toISOString();
  const ownerId = crypto.randomUUID();
  db.prepare('INSERT INTO users(id,name,role,pin_hash,is_active,pin_changed_at,created_at,updated_at,device_id) VALUES(?,?,?,?,1,?,?,?,?)')
    .run(ownerId, 'Owner', 'admin', bcrypt.hashSync('482115', 4), now, now, now, 'old-pc');
  const catId = crypto.randomUUID();
  db.prepare('INSERT INTO menu_categories(id,name,sort_order,created_at,device_id) VALUES(?,?,?,?,?)').run(catId, 'Main', 1, now, 'old-pc');
  const itemId = crypto.randomUUID();
  db.prepare(`INSERT INTO menu_items(id,category_id,name,base_price,is_veg,cgst_rate,sgst_rate,created_at,device_id)
    VALUES(?,?,?,?,1,?,?,?,?)`).run(itemId, catId, 'Paneer', 20000, 250, 250, now, 'old-pc');
  const tableId = crypto.randomUUID();
  db.prepare('INSERT INTO restaurant_tables(id,name,capacity,status,updated_at,device_id) VALUES(?,?,?,?,?,?)')
    .run(tableId, 'T1', 4, 'occupied', now, 'old-pc');
  const orderId = crypto.randomUUID();
  db.prepare(`INSERT INTO orders(id,table_id,order_type,status,waiter_user_id,idempotency_key,created_at,updated_at,device_id)
    VALUES(?,?,'dine_in','placed',?,?,?,?,?)`).run(orderId, tableId, ownerId, crypto.randomUUID(), now, now, 'old-pc');
  const orderItemId = crypto.randomUUID();
  db.prepare(`INSERT INTO order_items(id,order_id,menu_item_id,menu_item_name,menu_item_price,quantity,cgst_rate,sgst_rate,created_at,device_id)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(orderItemId, orderId, itemId, 'Paneer', 20000, 2, 250, 250, now, 'old-pc');
  const kotId = crypto.randomUUID();
  db.prepare(`INSERT INTO kots(id,order_id,table_id,table_name,waiter_name,kot_number,is_cancel,is_reprint,created_at,device_id)
    VALUES(?,?,?,?,?,?,0,0,?,?)`).run(kotId, orderId, tableId, 'T1', 'Owner', 5, now, 'old-pc');
  db.prepare(`INSERT INTO kot_items(id,kot_id,order_item_id,item_name,quantity,device_id) VALUES(?,?,?,?,?,?)`)
    .run(crypto.randomUUID(), kotId, orderItemId, 'Paneer', 2, 'old-pc');
  db.close();
  return { dir, ownerId, orderId, orderItemId, kotId, itemId, tableId };
}

describe('core phase 3: update from the previous version', () => {
  test('old orders, kitchen tickets and staff survive, and the new columns get sensible values', async (t) => {
    const { dir, ownerId, orderId, kotId } = previousVersionFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();
    const tok = assertOk(await login(pc, ownerId, '482115'), 'log in after the update').token;

    const order = assertOk(await pc.api('GET', `/api/orders/${orderId}`, null, tok), 'the old order');
    assert.equal(order.items.length, 1);
    assert.equal(order.covers, 0, 'an old order has no number of people, and that is fine');
    assert.equal(order.items[0].course, 0);
    assert.equal(order.items[0].priority, false);

    const kots = assertOk(await pc.api('GET', `/api/kots/order/${orderId}`, null, tok), 'the old kitchen tickets');
    const old = kots.find((k) => k.id === kotId);
    assert.ok(old, 'the old KOT is still there');
    assert.equal(old.isUpdate, false);
    assert.equal(old.isCancel, false);
    assert.equal(old.reason, null);
    assert.equal(old.waiterCode, '', 'nobody had a short code before');

    const staff = assertOk(await pc.api('GET', '/api/staff', null, tok), 'staff');
    assert.equal(staff.find((s) => s.id === ownerId).staffCode, '');

    // the new settings start at their defaults and can be saved
    const b = assertOk(await pc.api('GET', '/api/branding', null, tok), 'the look settings');
    assert.equal(b.profile.name, '');
    assert.equal(b.kotRules.policy, 'pos', 'by default the billing counter takes items off');
    assert.equal(b.upi.enabled, true, 'UPI is on from the start, but with no id yet, so no QR is printed');
    assert.equal(b.upi.primaryId, '');
    assert.equal(b.billLayout.customer.show.upiQr, true);

    await pc.stop();
    const db = new Database(path.join(dir, 'restrobill.db'));
    t.after(() => db.close());
    assert.equal(db.pragma('foreign_key_check').length, 0);
    // a PC that is not linked to a cloud queues nothing for the old owner-report cloud
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sync_outbox WHERE entity = 'kot_change_request'").get().n, 0);
  });
});

describe('core phase 3: the server checks who may change what', () => {
  test('the look needs permission, a logo is checked, UPI ids are checked, and the kitchen rules hold', async (t) => {
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();
    const a0 = await pc.adminToken('0000');
    assertOk(await pc.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a0.token), 'owner PIN');
    const owner = (await pc.adminToken('482115')).token;

    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Main' }, owner), 'category');
    const item = assertOk(await pc.api('POST', '/api/menu/items', { categoryId: cat.id, name: 'Paneer', basePrice: 20000, isVeg: true, cgstRate: 250, sgstRate: 250 }, owner), 'dish');
    const table = assertOk(await pc.api('POST', '/api/tables', { name: 'T1', capacity: 4 }, owner), 'table');
    const waiter = assertOk(await pc.api('POST', '/api/staff', { name: 'Ravi', roleId: 'role-waiter', pin: '333333', staffCode: 'R1' }, owner), 'waiter');
    const wTok = assertOk(await login(pc, waiter.id, '333333'), 'the waiter logs in').token;
    const cashier = assertOk(await pc.api('POST', '/api/staff', { name: 'Meena', roleId: 'role-cashier', pin: '222222' }, owner), 'cashier');
    const cTok = assertOk(await login(pc, cashier.id, '222222'), 'the cashier logs in').token;

    // ── two people can not share one short code
    assert.equal((await pc.api('POST', '/api/staff', { name: 'Rahul', roleId: 'role-waiter', pin: '444444', staffCode: 'R1' }, owner)).status, 400, 'the code R1 is taken');

    // ── the shop's look is a setting, and only somebody allowed may change it
    assert.equal((await pc.api('PUT', '/api/branding/profile', { name: 'Hacked' }, wTok)).status, 403, 'a waiter may not change the shop details');
    const saved = assertOk(await pc.api('PUT', '/api/branding/profile', {
      name: 'Sharma Bhojnalaya', address: 'Main Road\nIndore', phone: '9876543210', gstin: '23ABCDE1234F1Z5', fssai: '11223344556677', footer: 'Thank you',
    }, owner), 'save the shop details');
    assert.equal(saved.profile.name, 'Sharma Bhojnalaya');
    assert.equal(saved.profile.gstin, '23ABCDE1234F1Z5');
    assert.equal((await pc.api('PUT', '/api/branding/profile', { name: 'X', gstin: 'TOO-SHORT' }, owner)).status, 400, 'a GSTIN is 15 characters');
    assert.equal((await pc.api('PUT', '/api/branding/profile', { name: 'X', logo: 'javascript:alert(1)' }, owner)).status, 400, 'a logo must be a picture');
    const bigLogo = `data:image/png;base64,${'A'.repeat(500_000)}`;
    assert.equal((await pc.api('PUT', '/api/branding/profile', { name: 'X', logo: bigLogo }, owner)).status, 400, 'a logo must be small enough to print');

    // ── UPI: two ids, checked, and the backup can take over
    assert.equal((await pc.api('PUT', '/api/branding/upi', { enabled: true, primaryId: 'not-an-upi-id' }, owner)).status, 400);
    assert.equal((await pc.api('PUT', '/api/branding/upi', { enabled: true, primaryId: 'shop@okhdfcbank', backupId: 'shop@okhdfcbank' }, owner)).status, 400, 'the backup must differ');
    assert.equal((await pc.api('PUT', '/api/branding/upi', { enabled: true, primaryId: 'shop@okhdfcbank', autoSwitchAfter: 2 }, owner)).status, 400, 'no backup to switch to');
    const upi = assertOk(await pc.api('PUT', '/api/branding/upi', {
      enabled: true, primaryId: 'shop@okhdfcbank', primaryName: 'Sharma', backupId: 'shop@ybl', backupName: 'Sharma', printQr: true, autoSwitchAfter: 2,
    }, owner), 'save the UPI ids').upi;
    assert.equal(upi.active, 'primary');

    // a cashier may move to the backup id (they take the money), a waiter may not
    assert.equal((await pc.api('POST', '/api/branding/upi/use/backup', {}, wTok)).status, 403);
    assert.equal(assertOk(await pc.api('POST', '/api/branding/upi/use/backup', {}, cTok), 'cashier uses the backup').active, 'backup');
    assert.equal(assertOk(await pc.api('POST', '/api/branding/upi/use/primary', {}, cTok), 'and back again').active, 'primary');

    // after the number the owner set, the backup takes over by itself
    assert.equal(assertOk(await pc.api('POST', '/api/branding/upi/failed', {}, cTok), 'one payment did not come').failures, 1);
    const second = assertOk(await pc.api('POST', '/api/branding/upi/failed', {}, cTok), 'and a second');
    assert.equal(second.switched, true);
    assert.equal(second.upi.active, 'backup');
    assert.equal(second.failures, 0, 'the count starts again');

    // the gateway secret is never stored or sent back
    assertOk(await pc.api('PUT', '/api/branding/upi', { ...second.upi, gateway: 'razorpay', gatewayKeyId: 'rzp_test_123', gatewayAutoConfirm: true }, owner), 'a gateway');
    const pub = assertOk(await pc.api('GET', '/api/branding', null, cTok), 'what the POS sees');
    assert.equal(pub.upi.gatewayKeyId, 'set', 'the key id is never sent to the POS');
    assert.equal(pub.upi.gatewayAutoConfirm, false, 'no gateway adapter yet, so nothing confirms by itself');
    assert.ok(!JSON.stringify(pub).includes('rzp_test_123'));

    // ── the QR asks for the exact amount, on the id that is in use
    const ord = assertOk(await pc.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: table.id, covers: 4, items: [{ menuItemId: item.id, qty: 2, course: 2, priority: true }] }, owner), 'an order');
    assert.equal(ord.covers, 4);
    assert.equal(ord.items[0].course, 2);
    assert.equal(ord.items[0].priority, true);
    const bill = assertOk(await pc.api('POST', '/api/bills', { orderId: ord.id, tableId: table.id }, owner), 'a bill');
    const qr = assertOk(await pc.api('GET', `/api/payments/upi-qr?billId=${bill.id}&amount=${bill.grandTotal}`, null, cTok), 'the QR');
    assert.match(qr.upiUrl, /^upi:\/\/pay\?/);
    assert.match(qr.upiUrl, /pa=shop%40ybl/, 'the backup id is in use');
    assert.match(qr.upiUrl, new RegExp(`am=${(bill.grandTotal / 100).toFixed(2)}`));
    assert.match(qr.qrDataUrl, /^data:image\/png;base64,/);

    // ── the kitchen ticket: the order type, the table, the waiter code and the number of people are all on it
    const kots = assertOk(await pc.api('GET', `/api/kots/order/${ord.id}`, null, owner), 'the kitchen tickets');
    assert.equal(kots.length, 1);
    assert.equal(kots[0].covers, 4);
    assert.equal(kots[0].waiterCode, '', 'the owner has no short code; the waiter does');
    assert.equal(kots[0].items[0].course, 2);
    assert.equal(kots[0].items[0].priority, true);
    assert.equal(kots[0].isUpdate, false, 'the first ticket of an order is not an update');

    // adding items to an order the kitchen has makes an UPDATE ticket, not a second new one
    assertOk(await pc.api('POST', `/api/orders/${ord.id}/items`, { items: [{ menuItemId: item.id, qty: 1 }] }, owner), 'more items');
    const after = await waitFor(async () => {
      const list = (await pc.api('GET', `/api/kots/order/${ord.id}`, null, owner)).body;
      return list?.length === 2 ? list : null;
    }, 'the update ticket', 10_000);
    assert.equal(after.find((k) => k.id !== kots[0].id).isUpdate, true);

    // ── taking an item off: a reason is always needed
    const ord2 = assertOk(await pc.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: table.id, items: [{ menuItemId: item.id, qty: 2 }] }, owner), 'another order');
    await waitFor(async () => (await pc.api('GET', `/api/kots/order/${ord2.id}`, null, owner)).body?.length === 1, 'the kitchen has it', 10_000);
    assert.equal((await pc.api('PATCH', `/api/orders/${ord2.id}/items/cancel`, { itemIds: [ord2.items[0].id] }, owner)).status, 400, 'no reason, no cancel');

    // the owner's rule: with "manager", even the cashier needs a manager's PIN
    assertOk(await pc.api('PUT', '/api/branding/kotRules', { policy: 'manager', reasons: ['Guest changed mind'], waiterRequests: true }, owner), 'ask for a manager PIN');
    const needsPin = await pc.api('PATCH', `/api/orders/${ord2.id}/items/cancel`, { itemIds: [ord2.items[0].id], reason: 'Guest changed mind' }, cTok);
    assert.equal(needsPin.status, 403);
    assert.equal(needsPin.body.code, 'approval_required');

    // with "the waiter does it", the waiter's own permission is enough, and the reason is printed and kept
    assertOk(await pc.api('PUT', '/api/branding/kotRules', { policy: 'waiter', reasons: ['Guest changed mind', 'Out of stock'], waiterRequests: true }, owner), 'change the rule');
    assertOk(await pc.api('PATCH', `/api/orders/${ord2.id}/items/cancel`, { itemIds: [ord2.items[0].id], reason: 'Out of stock' }, cTok), 'the cashier takes it off');
    const cancelKot = await waitFor(async () => {
      const list = (await pc.api('GET', `/api/kots/order/${ord2.id}`, null, owner)).body;
      return list?.find((k) => k.isCancel) ?? null;
    }, 'the CANCEL ticket', 10_000);
    assert.equal(cancelKot.reason, 'Out of stock', 'the kitchen is told why');

    // ── with "somebody at the billing counter", a waiter asks instead of doing it
    assertOk(await pc.api('PUT', '/api/branding/kotRules', { policy: 'pos', reasons: ['Guest changed mind'], waiterRequests: true }, owner), 'the counter decides');
    const ord3 = assertOk(await pc.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: table.id, items: [{ menuItemId: item.id, qty: 1 }] }, wTok), "the waiter's order");
    await waitFor(async () => (await pc.api('GET', `/api/kots/order/${ord3.id}`, null, owner)).body?.length === 1, 'the kitchen has it', 10_000);
    const refused = await pc.api('PATCH', `/api/orders/${ord3.id}/items/cancel`, { itemIds: [ord3.items[0].id], reason: 'Guest changed mind' }, wTok);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'kot_request_needed');

    const req = assertOk(await pc.api('POST', `/api/orders/${ord3.id}/change-request`, { orderItemId: ord3.items[0].id, reason: 'Guest changed mind' }, wTok), 'the waiter asks');
    assert.equal(req.status, 'pending');
    assert.equal(req.requestedByName, 'Ravi');
    assert.equal((await pc.api('POST', `/api/orders/${ord3.id}/change-request`, { orderItemId: ord3.items[0].id, reason: '' }, wTok)).status, 400, 'a reason is needed to ask too');

    const pending = assertOk(await pc.api('GET', '/api/orders/changes/list?status=pending', null, cTok), 'what is waiting');
    assert.equal(pending.length, 1);
    assertOk(await pc.api('PATCH', `/api/orders/changes/${req.id}/done`, { note: 'Taken off' }, cTok), 'the counter answers');
    assert.equal((await pc.api('PATCH', `/api/orders/changes/${req.id}/refused`, {}, cTok)).status, 409, 'answered once only');

    // ── every change is in the audit log, with who and why
    const audit = assertOk(await pc.api('GET', '/api/access/audit', null, owner), 'audit log');
    const actions = audit.map((a) => a.action);
    for (const a of ['settings.branding', 'kot.request', 'kot.decide', 'order.cancelItem']) {
      assert.ok(actions.includes(a), `${a} should be in the audit log`);
    }
    assert.equal(audit.find((a) => a.action === 'order.cancelItem').reason, 'Out of stock');
    assert.equal(audit.find((a) => a.action === 'kot.request').reason, 'Guest changed mind');
    // a logo is never copied into the audit log, only the fact that it changed
    const logoLine = audit.find((a) => a.action === 'settings.branding' && a.entityId === 'profile');
    assert.ok(!JSON.stringify(logoLine).includes('base64'));
  });
});

describeIf('core phase 3: cloud, shop PC and hand-back', () => {
  test('the look and the UPI ids reach the PC, and a waiter request made during an outage is handed back once', async (t) => {
    const cloud = new Cloud({});
    t.after(() => cloud.stop());
    await cloud.start();
    const a0 = await cloud.adminToken('0000');
    assertOk(await cloud.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a0.token), 'owner PIN');
    const tok = (await cloud.adminToken('482115')).token;

    const cat = assertOk(await cloud.api('POST', '/api/menu/categories', { name: 'Main' }, tok), 'category');
    const item = assertOk(await cloud.api('POST', '/api/menu/items', { categoryId: cat.id, name: 'Paneer', basePrice: 20000, isVeg: true, cgstRate: 250, sgstRate: 250 }, tok), 'dish');
    const table = assertOk(await cloud.api('POST', '/api/tables', { name: 'T1', capacity: 4 }, tok), 'table');
    assertOk(await cloud.api('PUT', '/api/branding/profile', { name: 'Cloud Bhojnalaya', phone: '9876543210' }, tok), 'the shop details on the cloud');
    assertOk(await cloud.api('PUT', '/api/branding/upi', { enabled: true, primaryId: 'cloud@okhdfcbank', backupId: 'cloud@ybl', printQr: true }, tok), 'the UPI ids');
    assertOk(await cloud.api('PUT', '/api/branding/kotRules', { policy: 'pos', reasons: ['Guest changed mind'], waiterRequests: true }, tok), 'the kitchen rule');
    const waiter = assertOk(await cloud.api('POST', '/api/staff', { name: 'Ravi', roleId: 'role-waiter', pin: '333333', staffCode: 'R1' }, tok), 'waiter');

    const pc = new Pc({ env: { STANDBY_MAX_BACKOFF_MS: '1000' } });
    t.after(() => pc.stop());
    await pc.start();
    const code = assertOk(await cloud.api('POST', '/api/standby/pairing-codes', null, tok), 'code').code;
    const p0 = await pc.adminToken('0000');
    assertOk(await pc.api('POST', '/api/standby-pc/pair', { cloudUrl: `http://127.0.0.1:${cloud.port}`, code, secret: PEPPER, label: 'Counter PC' }, p0.token), 'pair');
    const pcTok = await waitFor(async () => { const r = await login(pc, a0.adminId, '482115'); return r.status < 300 ? r.body.token : null; }, 'the owner on the PC', 30_000);

    // the shop's look, the UPI ids and the waiter's short code are all on the PC
    const onPc = await waitFor(async () => {
      const b = (await pc.api('GET', '/api/branding', null, pcTok)).body;
      return b?.profile?.name === 'Cloud Bhojnalaya' ? b : null;
    }, 'the look on the PC', 60_000);
    assert.equal(onPc.upi.primaryId, 'cloud@okhdfcbank');
    assert.equal(onPc.upi.backupId, 'cloud@ybl');
    assert.equal(onPc.kotRules.policy, 'pos');
    await waitFor(async () => (await pc.api('GET', '/api/staff', null, pcTok)).body?.find?.((s) => s.id === waiter.id)?.staffCode === 'R1', "the waiter's code on the PC", 30_000);

    // the waiter's own order on the cloud, then the cloud goes away
    const wCloud = assertOk(await login(cloud, waiter.id, '333333'), 'the waiter logs in on the cloud').token;
    const ord = assertOk(await cloud.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: table.id, covers: 4, items: [{ menuItemId: item.id, qty: 2, course: 1 }] }, wCloud), 'order');
    await waitFor(async () => (await pc.api('GET', `/api/orders/${ord.id}`, null, pcTok)).status === 200, 'the order on the PC', 60_000);

    await cloud.stop();
    await waitFor(async () => (await pc.api('GET', '/api/failover/local')).body.cloudReachable === false, 'the PC to notice', 30_000);

    // during the outage the waiter asks for a change on the shop PC
    const wTok = assertOk(await login(pc, waiter.id, '333333'), 'the waiter logs in on the PC').token;
    const req = assertOk(await pc.api('POST', `/api/orders/${ord.id}/change-request`, { orderItemId: ord.items[0].id, reason: 'Guest changed mind' }, wTok), 'the request');

    await cloud.start();
    await waitFor(async () => { const l = (await pc.api('GET', '/api/failover/local')).body; return l.cloudReachable && l.pendingUpload === 0; }, 'everything handed back', 60_000);
    const tok2 = (await cloud.adminToken('482115')).token;

    // the request is on the cloud exactly once, still waiting for an answer
    const list = assertOk(await cloud.api('GET', '/api/orders/changes/list', null, tok2), 'requests on the cloud');
    assert.equal(list.filter((r) => r.id === req.id).length, 1, 'handed back exactly once');
    assert.equal(list.find((r) => r.id === req.id).status, 'pending');

    // answering it on the cloud works, and the answer survives a restart
    assertOk(await cloud.api('PATCH', `/api/orders/changes/${req.id}/done`, { note: 'Taken off at the counter' }, tok2), 'answer it');
    await cloud.stop();
    await cloud.start();
    const tok3 = (await cloud.adminToken('482115')).token;
    const afterRestart = assertOk(await cloud.api('GET', '/api/orders/changes/list', null, tok3), 'after a restart');
    assert.equal(afterRestart.find((r) => r.id === req.id).status, 'done');
    assert.equal(assertOk(await cloud.api('GET', '/api/branding', null, tok3), 'the look after a restart').profile.name, 'Cloud Bhojnalaya');
  });
});
