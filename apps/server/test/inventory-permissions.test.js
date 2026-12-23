/**
 * Inventory permissions: the new permission keys (not @Roles) guard every inventory route.
 *  Waiter → 403 on every inventory route.
 *  Manager → success (2xx) on every inventory route.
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
const { ALL_MIGRATIONS } = require('../dist/database/migrations/all-migrations');

const login = async (node, userId, pin) => node.api('POST', '/api/auth/login', { userId, pin, setupKey: 'test-setup-key-not-a-real-secret-abcdef' });

/** A fresh folder with all migrations (through 012_inventory) applied and three people. */
function freshFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-inv-'));
  const db = new Database(path.join(dir, 'restrobill.db'));
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
  for (const m of ALL_MIGRATIONS) { db.exec(m.sql); db.prepare('INSERT INTO migrations(name) VALUES(?)').run(m.name); }
  const now = new Date().toISOString();
  const ids = {};
  for (const [k, [name, role, roleId, pin]] of Object.entries({
    owner: ['Owner', 'admin', 'role-owner', '482115'],
    manager: ['Mohan', 'cashier', 'role-manager', '555555'],
    waiter: ['Ravi', 'waiter', 'role-waiter', '333333'],
  })) {
    ids[k] = crypto.randomUUID();
    db.prepare('INSERT INTO users(id,name,role,role_id,pin_hash,is_active,pin_changed_at,created_at,updated_at,device_id) VALUES(?,?,?,?,?,1,?,?,?,?)')
      .run(ids[k], name, role, roleId, bcrypt.hashSync(pin, 4), now, now, now, 'old-pc');
  }
  db.close();
  return { dir, ids };
}

describe('inventory permissions', () => {
  test('waiter gets 403 on every inventory route; manager gets 200', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;
    const wTok = (await assertOk(await login(pc, ids.waiter, '333333'), 'waiter in')).token;

    // ── Pre-create data a manager may legitimately use ──
    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Provisions', sortOrder: 1 }, mTok));
    const menuItem = assertOk(await pc.api('POST', '/api/menu/items', {
      categoryId: cat.id, name: 'Atta Dish', basePrice: 10000, isVeg: true, cgstRate: 250, sgstRate: 250,
    }, mTok));
    const menuItemId = menuItem.id;
    const item = assertOk(await pc.api('POST', '/api/inventory/items', {
      name: 'Test Atta', sku: 'A1', category: 'grain', purchaseUnit: 'kg', storageUnit: 'kg', recipeUnit: 'kg',
      purchaseToStorage: 1, storageToRecipe: 1, minStock: 0, lowStockAlert: false, negativeStockPolicy: 'warn',
    }, mTok));
    const itemId = item.id;
    const supp = assertOk(await pc.api('POST', '/api/inventory/suppliers', { name: 'Test Supplier' }, mTok));
    const suppId = supp.id;
    const pur = assertOk(await pc.api('POST', '/api/inventory/purchases', {
      supplierId: suppId, purchaseDate: '2026-01-01', invoiceNo: 'INV-1', totalAmount: 0, status: 'received',
      items: [{ inventoryItemId: itemId, quantity: 10, unit: 'kg', unitCost: 1000 }],
    }, mTok));
    const purchaseId = pur.id;
    const count = assertOk(await pc.api('POST', '/api/inventory/counts', { countDate: '2026-01-01' }, mTok));
    const countId = count.id;
    const recipe = assertOk(await pc.api('POST', '/api/inventory/recipes', {
      menuItemId, deductionMode: 'recipe_wise',
      ingredients: [{ inventoryItemId: itemId, quantity: 1, unit: 'kg', inventoryItemName: 'Test Atta' }],
    }, mTok));
    const recipeId = recipe.id;
    const res = assertOk(await pc.api('POST', '/api/inventory/reserve', {
      inventoryItemId: itemId, quantity: 1, unit: 'kg', referenceType: 't', referenceId: 'x',
    }, mTok));
    const reservationId = res.reservationId;

    /** Every inventory route: [method, path, bodyOrNull]. */
    const ROUTES = [
      ['GET', '/api/inventory/settings', null],
      ['PATCH', '/api/inventory/settings', { inventoryEnabled: true }],
      ['GET', '/api/inventory/items', null],
      ['GET', `/api/inventory/items/${itemId}`, null],
      ['PATCH', `/api/inventory/items/${itemId}`, { name: 'Test Atta v2' }],
      ['GET', '/api/inventory/conversions', null],
      ['POST', '/api/inventory/conversions', { fromUnit: 'kg', toUnit: 'g', factor: 1000 }],
      ['GET', '/api/inventory/suppliers', null],
      ['GET', `/api/inventory/suppliers/${suppId}`, null],
      ['PATCH', `/api/inventory/suppliers/${suppId}`, { name: 'Test Supplier v2' }],
      ['GET', '/api/inventory/purchases', null],
      ['GET', `/api/inventory/purchases/${purchaseId}`, null],
      ['POST', '/api/inventory/purchases', {
        supplierId: suppId, purchaseDate: '2026-01-02', invoiceNo: 'INV-2', totalAmount: 0, status: 'received',
        items: [{ inventoryItemId: itemId, quantity: 5, unit: 'kg', unitCost: 1000 }],
      }],
      ['GET', '/api/inventory/batches', null],
      ['GET', `/api/inventory/stock?item=${itemId}`, null],
      ['GET', '/api/inventory/low-stock', null],
      ['GET', '/api/inventory/movements', null],
      ['POST', '/api/inventory/deduct', { consumptions: [{ itemId, qtyStorage: 1, unit: 'kg' }], referenceType: 'test', referenceId: 'x' }],
      ['POST', '/api/inventory/restore', { consumptions: [{ itemId, qtyStorage: 1, unit: 'kg' }], referenceType: 'test', referenceId: 'x' }],
      ['GET', '/api/inventory/adjustments', null],
      ['POST', '/api/inventory/adjustments', { inventoryItemId: itemId, quantity: 1, unit: 'kg', reason: 't', type: 'add' }],
      ['GET', '/api/inventory/wastage', null],
      ['POST', '/api/inventory/wastage', { inventoryItemId: itemId, quantity: 1, unit: 'kg', reason: 't' }],
      ['GET', '/api/inventory/counts', null],
      ['POST', `/api/inventory/counts/${countId}/items`, { inventoryItemId: itemId, countedQty: 5 }],
      ['GET', '/api/inventory/reports/day?from=2026-01-01&to=2026-01-31', null],
      ['GET', '/api/inventory/recipes', null],
      ['GET', `/api/inventory/recipes/${recipeId}`, null],
      ['PATCH', `/api/inventory/recipes/${recipeId}`, { wastagePct: 5 }],
      ['POST', '/api/inventory/recipes', { menuItemId, deductionMode: 'recipe_wise', ingredients: [{ inventoryItemId: itemId, quantity: 1, unit: 'kg', inventoryItemName: 'Test Atta' }] }],
      ['POST', '/api/inventory/reserve', { inventoryItemId: itemId, quantity: 1, unit: 'kg', referenceType: 't', referenceId: 'x' }],
      ['DELETE', `/api/inventory/reserve/${reservationId}`, null],
    ];

    for (const [method, path, body] of ROUTES) {
      const w = await pc.api(method, path, body, wTok);
      assert.equal(w.status, 403, `waiter ${method} ${path} should be 403, got ${w.status}`);
      const m = await pc.api(method, path, body, mTok);
      assert.ok(m.status >= 200 && m.status < 300, `manager ${method} ${path} should succeed, got ${m.status} ${JSON.stringify(m.body).slice(0, 160)}`);
    }
  });
});
