/**
 * Refund restores stock through the real billing refund function.
 * Creates an order → bill → payment via the API (which deducts stock at bill time),
 * then refunds the bill via the API (which should restore stock as a return movement).
 * Each refund restores stock exactly once.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const { Pc, assertOk } = require('./rig');

const login = async (node, userId, pin) => node.api('POST', '/api/auth/login', { userId, pin, setupKey: 'test-setup-key-not-a-real-secret-abcdef' });

function freshFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-refund-'));
  const db = new Database(path.join(dir, 'restrobill.db'));
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
  const { ALL_MIGRATIONS } = require('../dist/database/migrations/all-migrations');
  for (const m of ALL_MIGRATIONS) { db.exec(m.sql); db.prepare('INSERT INTO migrations(name) VALUES(?)').run(m.name); }
  const now = new Date().toISOString();
  const ids = {};
  for (const [k, [name, role, roleId, pin]] of Object.entries({
    owner: ['Owner', 'admin', 'role-owner', '482115'],
    manager: ['Mohan', 'cashier', 'role-manager', '555555'],
    cashier: ['Meena', 'cashier', 'role-cashier', '222222'],
  })) {
    ids[k] = crypto.randomUUID();
    db.prepare('INSERT INTO users(id,name,role,role_id,pin_hash,is_active,pin_changed_at,created_at,updated_at,device_id) VALUES(?,?,?,?,?,1,?,?,?,?)')
      .run(ids[k], name, role, roleId, bcrypt.hashSync(pin, 4), now, now, now, 'old-pc');
  }
  db.close();
  return { dir, ids };
}

function setupInventory(pc, oTok, menuItemId, stockItemId) {
  return Promise.all([
    pc.api('PATCH', '/api/inventory/settings', {
      inventoryEnabled: true, stockDeductionTiming: 'at_bill', defaultDeductionMode: 'recipe_wise',
    }, oTok),
    pc.api('POST', '/api/inventory/adjustments', {
      inventoryItemId: stockItemId, quantity: 10, unit: 'kg', reason: 'opening stock', type: 'add',
    }, oTok),
    pc.api('POST', '/api/inventory/recipes', {
      menuItemId, deductionMode: 'recipe_wise',
      ingredients: [{ inventoryItemId: stockItemId, quantity: 1, unit: 'kg', inventoryItemName: 'Paneer' }],
    }, oTok),
  ]);
}

function movementCounts(db, billId) {
  const usage = db.prepare("SELECT COUNT(*) n FROM stock_movements WHERE reference_type='bill' AND reference_id=? AND type='usage'").get(billId).n;
  const returns = db.prepare("SELECT COUNT(*) n FROM stock_movements WHERE reference_type='bill' AND reference_id=? AND type='return'").get(billId).n;
  return { usage, returns };
}

describe('inventory refund restores stock', () => {
  test('refund through the billing API restores stock (return movement)', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const oTok = (await assertOk(await login(pc, ids.owner, '482115'), 'owner in')).token;
    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Provisions', sortOrder: 1 }, oTok));
    const menuItem = assertOk(await pc.api('POST', '/api/menu/items', {
      categoryId: cat.id, name: 'Paneer Dish', basePrice: 20000, isVeg: true, cgstRate: 250, sgstRate: 250,
    }, oTok));
    const menuItemId = menuItem.id;

    const stockItem = assertOk(await pc.api('POST', '/api/inventory/items', {
      name: 'Paneer', sku: 'PNR001', category: 'dairy', purchaseUnit: 'kg', storageUnit: 'kg', recipeUnit: 'kg',
      purchaseToStorage: 1, storageToRecipe: 1, minStock: 0, lowStockAlert: false, negativeStockPolicy: 'warn',
    }, oTok));
    const stockItemId = stockItem.id;

    await setupInventory(pc, oTok, menuItemId, stockItemId);

    const table = assertOk(await pc.api('POST', '/api/tables', { name: 'T1', capacity: 4 }, oTok));
    const cTok = (await assertOk(await login(pc, ids.cashier, '222222'), 'cashier in')).token;
    const order = assertOk(await pc.api('POST', '/api/orders', {
      idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: table.id,
      items: [{ menuItemId, qty: 2 }],
    }, cTok), 'order');
    const bill = assertOk(await pc.api('POST', '/api/bills', { orderId: order.id, tableId: table.id }, cTok), 'bill');
    const billId = bill.id;
    const payment = assertOk(await pc.api('POST', `/api/payments/bill/${billId}`, { method: 'cash', amount: bill.grandTotal }, cTok), 'pay');
    assertOk(await pc.api('POST', `/api/payments/${payment.id}/confirm`, {}, cTok), 'confirm');

    assertOk(await pc.api('POST', `/api/refunds/bill/${billId}`, { amount: bill.grandTotal, mode: 'cash', reason: 'Food returned' }, mTok), 'refund');

    const db = new Database(path.join(dir, 'restrobill.db'));
    const { usage, returns } = movementCounts(db, billId);
    assert.equal(usage, 1, 'bill deduction created exactly one usage movement');
    assert.equal(returns, 1, 'refund creates exactly one return movement');
    db.close();
  });

  test('refund restores stock exactly once even if triggered twice', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const oTok = (await assertOk(await login(pc, ids.owner, '482115'), 'owner in')).token;
    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Provisions', sortOrder: 1 }, oTok));
    const menuItem = assertOk(await pc.api('POST', '/api/menu/items', {
      categoryId: cat.id, name: 'Paneer Dish', basePrice: 20000, isVeg: true, cgstRate: 250, sgstRate: 250,
    }, oTok));
    const menuItemId = menuItem.id;

    const stockItem = assertOk(await pc.api('POST', '/api/inventory/items', {
      name: 'Paneer', sku: 'PNR001', category: 'dairy', purchaseUnit: 'kg', storageUnit: 'kg', recipeUnit: 'kg',
      purchaseToStorage: 1, storageToRecipe: 1, minStock: 0, lowStockAlert: false, negativeStockPolicy: 'warn',
    }, oTok));
    const stockItemId = stockItem.id;

    await setupInventory(pc, oTok, menuItemId, stockItemId);

    const table = assertOk(await pc.api('POST', '/api/tables', { name: 'T1', capacity: 4 }, oTok));
    const cTok = (await assertOk(await login(pc, ids.cashier, '222222'), 'cashier in')).token;
    const order = assertOk(await pc.api('POST', '/api/orders', {
      idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: table.id,
      items: [{ menuItemId, qty: 2 }],
    }, cTok), 'order');
    const bill = assertOk(await pc.api('POST', '/api/bills', { orderId: order.id, tableId: table.id }, cTok), 'bill');
    const billId = bill.id;
    const payment = assertOk(await pc.api('POST', `/api/payments/bill/${billId}`, { method: 'cash', amount: bill.grandTotal }, cTok), 'pay');
    assertOk(await pc.api('POST', `/api/payments/${payment.id}/confirm`, {}, cTok), 'confirm');

    assertOk(await pc.api('POST', `/api/refunds/bill/${billId}`, { amount: bill.grandTotal, mode: 'cash', reason: 'Food returned' }, mTok), 'first refund');
    const r2 = await pc.api('POST', `/api/refunds/bill/${billId}`, { amount: bill.grandTotal, mode: 'cash', reason: 'Duplicate refund' }, mTok);
    assert.ok(r2.status >= 400, 'second refund should be rejected (already fully refunded)');

    const db = new Database(path.join(dir, 'restrobill.db'));
    const { usage, returns } = movementCounts(db, billId);
    assert.equal(usage, 1, 'exactly one usage movement');
    assert.equal(returns, 1, 'refund restores stock exactly once even if triggered twice');
    db.close();
  });
});
