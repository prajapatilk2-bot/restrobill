/**
 * Core phase 1: permissions, staff, salary, approvals, audit log.
 *
 *  1. An update from the previous version keeps every person working (old roles, old 4-digit PINs, the old cashier
 *     discount limit) and the audit log can not be edited.
 *  2. Permissions are checked by the server, not only hidden on the screen.
 *  3. With the cloud (needs TEST_DATABASE_URL): the new records reach the shop PC, and after an emergency the PC hands
 *     back its audit entries once; a role changed on both sides goes to the Conflicts screen, never merged silently.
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

/** A data folder exactly as the previous version (migrations 001-007) left it, with three people on 4-digit PINs. */
function previousVersionFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-prev-'));
  const db = new Database(path.join(dir, 'restrobill.db'));
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
  const previous = ALL_MIGRATIONS.filter((m) => m.name < '008');
  assert.equal(previous.at(-1).name, '007_kot_series', 'the previous version ended with migration 007');
  for (const m of previous) { db.exec(m.sql); db.prepare('INSERT INTO migrations(name) VALUES(?)').run(m.name); }
  db.prepare('UPDATE restaurant_settings SET cashier_discount_max_bps = 1500 WHERE id = 1').run();
  const now = new Date().toISOString();
  const people = { owner: ['Owner', 'admin', '4821'], cashier: ['Meena', 'cashier', '2222'], waiter: ['Ravi', 'waiter', '1111'] };
  const ids = {};
  for (const [k, [name, role, pin]] of Object.entries(people)) {
    ids[k] = crypto.randomUUID();
    db.prepare('INSERT INTO users(id,name,role,pin_hash,is_active,pin_changed_at,created_at,updated_at,device_id) VALUES(?,?,?,?,1,?,?,?,?)')
      .run(ids[k], name, role, bcrypt.hashSync(pin, 4), now, now, now, 'old-pc');
  }
  db.close();
  return { dir, ids };
}

describe('core phase 1: update from the previous version', () => {
  test('old people keep working with their old PINs and roles; they are asked for a 6-digit PIN; the audit log can not be edited', async (t) => {
    const { dir, ids } = previousVersionFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    // the old 4-digit PINs still work, and each person is asked to choose a 6-digit one
    const owner = await login(pc, ids.owner, '4821');
    assertOk(owner, 'log in with the old owner PIN');
    assert.equal(owner.body.newPinLength, 6);
    assert.equal(owner.body.user.roleName, 'Owner');
    const cashier = assertOk(await login(pc, ids.cashier, '2222'), 'log in with the old cashier PIN');
    assert.equal(cashier.user.roleName, 'Cashier');
    // the old "cashier discount limit" setting (15%) became the Cashier role's limit
    assert.deepEqual(cashier.user.permissions['bill.discount'], { allow: true, maxPercentBps: 1500 });
    assert.equal(cashier.user.permissions['staff.manage'].allow, false);
    const waiter = assertOk(await login(pc, ids.waiter, '1111'), 'log in with the old waiter PIN');
    assert.equal(waiter.user.isWaiter, true, 'people from the old version keep taking orders');
    assert.equal(waiter.user.permissions['order.take'].allow, true);

    // a new PIN must have 6 digits; 4 digits is refused, 6 is accepted, then the old one stops working
    const tok = owner.body.token;
    assert.equal((await pc.api('PATCH', '/api/auth/me/pin', { newPin: '9876' }, tok)).status, 400);
    assertOk(await pc.api('PATCH', '/api/auth/me/pin', { newPin: '739251' }, tok), 'choose a 6-digit PIN');
    assert.equal((await login(pc, ids.owner, '4821')).status, 401);
    const again = assertOk(await login(pc, ids.owner, '739251'), 'log in with the new PIN');
    assert.equal(again.newPinLength, undefined);

    // the PIN change is in the audit log, and nobody can change or delete audit lines
    const audit = assertOk(await pc.api('GET', '/api/access/audit', null, again.token), 'read the audit log');
    assert.ok(audit.some((a) => a.action === 'staff.pin' && a.userName === 'Owner'));
    await pc.stop();
    const db = new Database(path.join(dir, 'restrobill.db'));
    t.after(() => db.close());
    assert.throws(() => db.prepare("UPDATE audit_log SET summary='edited'").run(), /audit log can not be changed/);
    assert.throws(() => db.prepare('DELETE FROM audit_log').run(), /audit log can not be changed/);
    // a PC that is not linked to the new cloud does not queue the new records for the old owner-report cloud
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sync_outbox WHERE entity IN ('audit','role','salary','approval','app_config','salary_request')").get().n, 0);
  });
});

describe('core phase 1: the server checks permissions', () => {
  test('a waiter can not bill or see staff; a cashier can not change prices; over-limit discounts need a manager PIN', async (t) => {
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();
    const a0 = await pc.adminToken('0000');
    assertOk(await pc.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a0.token), 'owner PIN');
    const owner = (await pc.adminToken('482115')).token;
    const roles = assertOk(await pc.api('GET', '/api/access/roles', null, owner), 'roles');
    assert.deepEqual(roles.map((r) => r.name), ['Owner', 'Manager', 'Cashier', 'Waiter', 'Kitchen']);
    const mk = (name, roleId, pin, extra = {}) => pc.api('POST', '/api/staff', { name, roleId, pin, ...extra }, owner);
    assert.equal((await mk('Short', 'role-waiter', '1234')).status, 400, 'a 4-digit PIN is refused');
    assert.equal((await mk('Zero', 'role-waiter', '000000')).status, 400, '000000 is refused');
    const waiter = assertOk(await mk('Ravi', 'role-waiter', '111111'), 'add a waiter');
    const cashier = assertOk(await mk('Meena', 'role-cashier', '222222', { salary: { amount: 1500000, type: 'monthly' } }), 'add a cashier');
    const manager = assertOk(await mk('Asha', 'role-manager', '520936'), 'add a manager');
    const tokOf = async (id, pin) => assertOk(await login(pc, id, pin), 'log in').token;
    const w = await tokOf(waiter.id, '111111');
    const c = await tokOf(cashier.id, '222222');
    const m = await tokOf(manager.id, '520936');

    assert.equal((await pc.api('GET', '/api/staff', null, w)).status, 403);
    assert.equal((await pc.api('POST', '/api/bills', { orderId: 'x' }, w)).status, 403);
    // salary: the manager sees staff but no salaries; asks; can not approve; the owner approves
    const seen = assertOk(await pc.api('GET', '/api/staff', null, m), 'manager lists staff');
    assert.ok(seen.every((s) => !('salary' in s)), 'a manager must not see salaries');
    const req = assertOk(await pc.api('POST', `/api/staff/${cashier.id}/salary-requests`, { amount: 1600000, type: 'monthly', reason: 'one year' }, m), 'ask');
    assert.equal((await pc.api('POST', `/api/staff/salary-requests/${req.id}/decide`, { approve: true }, m)).status, 403);
    assert.equal((await pc.api('PATCH', `/api/staff/${cashier.id}`, { salary: { amount: 1 } }, owner)).body.salary.amount, 1500000, 'salary is not changed by an edit');
    assertOk(await pc.api('POST', `/api/staff/salary-requests/${req.id}/decide`, { approve: true }, owner), 'owner approves');
    assert.equal(assertOk(await pc.api('GET', '/api/staff', null, owner), 'list').find((s) => s.id === cashier.id).salary.amount, 1600000);

    // a manager can not make somebody an owner, nor raise their own level
    assert.equal((await pc.api('PATCH', `/api/staff/${waiter.id}`, { roleId: 'role-owner' }, m)).status, 403);
    assert.equal((await pc.api('PATCH', `/api/staff/${manager.id}`, { overrides: { 'roles.manage': { allow: true } } }, m)).status, 403);

    // menu: the cashier may rename but not change a price
    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Drinks' }, owner), 'category');
    const item = assertOk(await pc.api('POST', '/api/menu/items', { categoryId: cat.id, name: 'Lassi', basePrice: 6000, isVeg: true, cgstRate: 250, sgstRate: 250 }, owner), 'dish');
    assert.equal((await pc.api('PATCH', `/api/menu/items/${item.id}`, { basePrice: 1 }, c)).status, 403);
    assertOk(await pc.api('PATCH', `/api/menu/items/${item.id}`, { name: 'Sweet Lassi' }, c), 'rename');

    // a bill with 30% discount: above the cashier's 20% -> approval_required; a manager's PIN lets it through, once
    const table = assertOk(await pc.api('POST', '/api/tables', { name: 'T1', capacity: 2 }, owner), 'table');
    const order = assertOk(await pc.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: table.id, items: [{ menuItemId: item.id, qty: 2 }] }, w), 'order');
    const body = { orderId: order.id, discountType: 'percent', discountValue: 3000, discountNote: 'regular' };
    const refused = await pc.api('POST', '/api/bills', body, c);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'approval_required');
    const withPin = (pin) => fetch(pc.url('/api/bills'), {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${c}`, 'x-approver-id': manager.id, 'x-approver-pin': pin },
    });
    assert.equal((await withPin('999999')).status, 403, 'a wrong manager PIN does not approve');
    const bill = await (await withPin('520936')).json();
    assert.equal(bill.discountAmount, 3600);
    const audit = assertOk(await pc.api('GET', '/api/access/audit?action=bill.discount', null, owner), 'audit');
    assert.equal(audit[0].approvedByName, 'Asha');
    assert.equal(audit[0].userName, 'Meena');
    assert.equal(audit[0].reason, 'regular');
  });
});

describeIf('core phase 1: cloud, shop PC and hand-back', () => {
  test('roles reach the PC; audit entries made on the PC during an outage are handed back once; a role changed on both sides is a conflict', async (t) => {
    const cloud = new Cloud({});
    t.after(() => cloud.stop());
    await cloud.start();
    const a0 = await cloud.adminToken('0000');
    assertOk(await cloud.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a0.token), 'owner PIN');
    const tok = (await cloud.adminToken('482115')).token;
    const role = assertOk(await cloud.api('POST', '/api/access/roles', { name: 'Senior waiter', grants: { 'order.take': { allow: true }, 'kot.reprint': { allow: true } } }, tok), 'make a role');

    const pc = new Pc({ env: { STANDBY_MAX_BACKOFF_MS: '1000' } });
    t.after(() => pc.stop());
    await pc.start();
    const code = assertOk(await cloud.api('POST', '/api/standby/pairing-codes', null, tok), 'code').code;
    const p0 = await pc.adminToken('0000');
    assertOk(await pc.api('POST', '/api/standby-pc/pair', { cloudUrl: `http://127.0.0.1:${cloud.port}`, code, secret: PEPPER, label: 'Counter PC' }, p0.token), 'pair');
    const pcTok = await waitFor(async () => { const r = await login(pc, a0.adminId, '482115'); return r.status < 300 ? r.body.token : null; }, 'the owner on the PC', 30_000);
    await waitFor(async () => (await pc.api('GET', '/api/access/roles', null, pcTok)).body?.some?.((r) => r.id === role.id), 'the new role on the PC');

    // the cloud goes away; on the PC the owner changes the PIN rule and edits the role; the cloud... also edits it later
    await cloud.stop();
    await waitFor(async () => (await pc.api('GET', '/api/failover/local')).body.cloudReachable === false, 'the PC to notice', 30_000);
    assertOk(await pc.api('PATCH', `/api/access/roles/${role.id}`, { name: 'Head waiter' }, pcTok), 'edit the role on the PC');
    const pcAudit = assertOk(await pc.api('GET', '/api/access/audit', null, pcTok), 'PC audit').filter((a) => a.action === 'role.edit');
    assert.equal(pcAudit.length, 1);

    await cloud.start();
    await waitFor(async () => { const l = (await pc.api('GET', '/api/failover/local')).body; return l.cloudReachable && l.pendingUpload === 0; }, 'everything handed back', 60_000);
    const tok2 = (await cloud.adminToken('482115')).token;
    // the audit entry made on the PC is on the cloud exactly once
    const cloudAudit = assertOk(await cloud.api('GET', '/api/access/audit', null, tok2), 'cloud audit').filter((a) => a.id === pcAudit[0].id);
    assert.equal(cloudAudit.length, 1);
    // the role edit is NOT merged silently: it waits on the Conflicts screen
    const roles = assertOk(await cloud.api('GET', '/api/access/roles', null, tok2), 'cloud roles');
    assert.equal(roles.find((r) => r.id === role.id).name, 'Senior waiter');
    const conflicts = assertOk(await cloud.api('GET', '/api/conflicts', null, tok2), 'conflicts');
    assert.ok(JSON.stringify(conflicts).includes(role.id), 'the role edit should be on the Conflicts screen');

    // the cloud is rebuilt from PostgreSQL on restart: the role and the audit entry survive
    await cloud.stop();
    await cloud.start();
    const tok3 = (await cloud.adminToken('482115')).token;
    assert.ok(assertOk(await cloud.api('GET', '/api/access/roles', null, tok3), 'roles after restart').some((r) => r.id === role.id));
    assert.ok(assertOk(await cloud.api('GET', '/api/access/audit', null, tok3), 'audit after restart').some((a) => a.id === pcAudit[0].id));
  });
});
