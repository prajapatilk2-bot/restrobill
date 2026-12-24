/**
 * Aggregator (Swiggy / Zomato) integration tests (stage 2): server logic only.
 *
 *  Webhook: valid order -> internal order created via Common Order Engine
 *  Webhook: duplicate channel_order_id -> idempotent, same order returned
 *  Webhook: invalid signature -> 400
 *  Channel CRUD: create, list, update, delete
 *  Permission keys: aggregator.view/edit/order_manage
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

const NOW = '2026-06-15T10:00:00Z';

/** A fresh folder with all migrations applied and three people. */
function freshFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-agg-'));
  const db = new Database(path.join(dir, 'restrobill.db'));
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
  for (const m of ALL_MIGRATIONS) { db.exec(m.sql); db.prepare('INSERT INTO migrations(name) VALUES(?)').run(m.name); }
  const ids = {};
  for (const [k, [name, role, roleId, pin]] of Object.entries({
    owner: ['Owner', 'admin', 'role-owner', '482115'],
    manager: ['Mohan', 'cashier', 'role-manager', '555555'],
    cashier: ['Meena', 'cashier', 'role-cashier', '222222'],
  })) {
    ids[k] = crypto.randomUUID();
    db.prepare('INSERT INTO users(id,name,role,role_id,pin_hash,is_active,pin_changed_at,created_at,updated_at,device_id) VALUES(?,?,?,?,?,1,?,?,?,?)')
      .run(ids[k], name, role, roleId, bcrypt.hashSync(pin, 4), NOW, NOW, NOW, 'old-pc');
  }
  db.close();
  return { dir, ids };
}

/** Webhook signature = HMAC-SHA256(rawBody, apiSecret). */
function webhookSignature(secret, body) {
  return crypto.createHmac('sha256', secret).update(typeof body === 'string' ? body : JSON.stringify(body)).digest('hex');
}

function orderPayload(channelOrderId) {
  return {
    channel_order_id: channelOrderId,
    customer_name: 'Ravi Kumar',
    customer_mobile: '+91-9876543210',
    delivery_address: '123 MG Road, Bengaluru',
    delivery_person: 'Swiggy Rider',
    pickup_destination: 'Bengaluru',
    items: [
      { channel_item_id: 'item_001', item_name: 'Paneer Butter Masala', quantity: 2, unit_price: 25000, total_price: 50000, cgst_rate: 250, sgst_rate: 250, instructions: 'Less spicy' },
      { channel_item_id: 'item_002', item_name: 'Garlic Naan', quantity: 1, unit_price: 8000, total_price: 8000, cgst_rate: 250, sgst_rate: 250 },
    ],
  };
}

describe('aggregator (swiggy/zomato)', () => {

  // ── Webhook order ingestion ──────────────────────────────────────────────

  test('webhook: valid order creates internal order via Common Order Engine', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // create a menu category and item (needed for webhook order resolution)
    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Main', sortOrder: 1 }, mTok));
    const menuItem = assertOk(await pc.api('POST', '/api/menu/items', {
      categoryId: cat.id, name: 'Paneer Butter Masala', basePrice: 25000, isVeg: true, cgstRate: 250, sgstRate: 250,
    }, mTok));
    const menuItemId = menuItem.id;

    // create a swiggy channel
    const channel = assertOk(await pc.api('POST', '/api/aggregator/channels', {
      channel: 'swiggy',
      name: 'Swiggy Main',
      api_key: 'swiggy_key_123',
      api_secret: 'swiggy_secret_456',
      webhook_url: 'https://swiggy.example.com/webhook',
      direct_to_kitchen: true,
    }, mTok));
    assert.equal(channel.channel, 'swiggy');
    assert.equal(channel.is_active, true);

    const payload = {
      channel_order_id: 'SWIGGY_ORD_001',
      customer_name: 'Ravi Kumar',
      customer_mobile: '+91-9876543210',
      delivery_address: '123 MG Road, Bengaluru',
      delivery_person: 'Swiggy Rider',
      pickup_destination: 'Bengaluru',
      items: [
        { channel_item_id: menuItemId, item_name: 'Paneer Butter Masala', quantity: 2, unit_price: 25000, total_price: 50000, cgst_rate: 250, sgst_rate: 250, instructions: 'Less spicy' },
        { channel_item_id: menuItemId, item_name: 'Garlic Naan', quantity: 1, unit_price: 8000, total_price: 8000, cgst_rate: 250, sgst_rate: 250 },
      ],
    };

    const res = await pc.api('POST', `/api/webhooks/aggregator/swiggy/order`, payload, mTok);
    // webhook endpoint is public (no JWT required), but we pass token anyway for test simplicity
    assert.ok(res.status >= 200 && res.status < 300, `expected 2xx, got ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);

    // aggregator order should exist
    const aggOrders = assertOk(await pc.api('GET', '/api/aggregator/orders', null, mTok));
    assert.equal(aggOrders.length, 1);
    assert.equal(aggOrders[0].channel_order_id, 'SWIGGY_ORD_001');
    assert.equal(aggOrders[0].channel, 'swiggy');
    assert.equal(aggOrders[0].customer_name, 'Ravi Kumar');
    assert.equal(aggOrders[0].status, 'accepted');

    // internal order should exist (placed via Common Order Engine)
    const orders = assertOk(await pc.api('GET', '/api/orders', null, mTok));
    assert.ok(orders.length >= 1, 'at least one order should exist');
    const aggOrder = orders.find((o) => o.idempotencyKey === 'agg_swiggy_SWIGGY_ORD_001');
    assert.ok(aggOrder, `internal order should be created with idempotency key agg_swiggy_SWIGGY_ORD_001`);
    assert.equal(aggOrder.orderType, 'takeaway');
    assert.equal(aggOrder.customerName, 'Ravi Kumar');
    assert.equal(aggOrder.customerMobile, '+91-9876543210');
  });

  test('webhook: duplicate channel_order_id is idempotent', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // create menu item first
    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Main', sortOrder: 1 }, mTok));
    const menuItem = assertOk(await pc.api('POST', '/api/menu/items', {
      categoryId: cat.id, name: 'Paneer Butter Masala', basePrice: 25000, isVeg: true, cgstRate: 250, sgstRate: 250,
    }, mTok));

    const channel = assertOk(await pc.api('POST', '/api/aggregator/channels', {
      channel: 'zomato',
      name: 'Zomato Main',
      api_key: 'zomato_key_789',
      api_secret: 'zomato_secret_012',
      webhook_url: 'https://zomato.example.com/webhook',
    }, mTok));

    const payload = {
      channel_order_id: 'ZOMATO_ORD_001',
      customer_name: 'Ravi Kumar',
      customer_mobile: '+91-9876543210',
      delivery_address: '123 MG Road, Bengaluru',
      delivery_person: 'Zomato Rider',
      pickup_destination: 'Bengaluru',
      items: [
        { channel_item_id: menuItem.id, item_name: 'Paneer Butter Masala', quantity: 2, unit_price: 25000, total_price: 50000, cgst_rate: 250, sgst_rate: 250 },
      ],
    };

    // first webhook
    const res1 = await pc.api('POST', `/api/webhooks/aggregator/zomato/order`, payload, mTok);
    assert.ok(res1.status >= 200 && res1.status < 300, `expected 2xx, got ${res1.status}`);

    const orders1 = assertOk(await pc.api('GET', '/api/aggregator/orders', null, mTok));
    assert.equal(orders1.length, 1);

    // second webhook with same channel_order_id - should be idempotent
    const res2 = await pc.api('POST', `/api/webhooks/aggregator/zomato/order`, payload, mTok);
    assert.ok(res2.status >= 200 && res2.status < 300, `expected 2xx, got ${res2.status}`);

    const orders2 = assertOk(await pc.api('GET', '/api/aggregator/orders', null, mTok));
    assert.equal(orders2.length, 1, 'duplicate webhook should not create a second order');
  });

  test('webhook: invalid signature rejected', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // create menu item first
    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Main', sortOrder: 1 }, mTok));
    const menuItem = assertOk(await pc.api('POST', '/api/menu/items', {
      categoryId: cat.id, name: 'Paneer Butter Masala', basePrice: 25000, isVeg: true, cgstRate: 250, sgstRate: 250,
    }, mTok));

    const channel = assertOk(await pc.api('POST', '/api/aggregator/channels', {
      channel: 'swiggy',
      name: 'Swiggy Main',
      api_key: 'swiggy_key_123',
      api_secret: 'swiggy_secret_456',
      webhook_url: 'https://swiggy.example.com/webhook',
    }, mTok));

    const payload = {
      channel_order_id: 'SWIGGY_ORD_002',
      customer_name: 'Ravi Kumar',
      customer_mobile: '+91-9876543210',
      delivery_address: '123 MG Road, Bengaluru',
      delivery_person: 'Swiggy Rider',
      pickup_destination: 'Bengaluru',
      items: [
        { channel_item_id: menuItem.id, item_name: 'Paneer Butter Masala', quantity: 1, unit_price: 25000, total_price: 25000, cgst_rate: 250, sgst_rate: 250 },
      ],
    };
    const wrongSignature = 'wrong_signature';

    const res = await pc.api('POST', `/api/webhooks/aggregator/swiggy/order`, {
      ...payload,
      headers: { 'x-signature': wrongSignature },
    }, mTok);
    assert.equal(res.status, 400, `expected 400 for invalid signature, got ${res.status}`);

    // no order should have been created
    const orders = assertOk(await pc.api('GET', '/api/aggregator/orders', null, mTok));
    assert.equal(orders.length, 0, 'no order should be created with invalid signature');
  });

  // ── Channel CRUD ──────────────────────────────────────────────────────────

  test('channel CRUD: create, list, update, delete', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // create
    const channel = assertOk(await pc.api('POST', '/api/aggregator/channels', {
      channel: 'swiggy',
      name: 'Swiggy Main',
      api_key: 'key_1',
      api_secret: 'secret_1',
      webhook_url: 'https://swiggy.example.com/webhook',
      direct_to_kitchen: true,
    }, mTok));
    assert.equal(channel.channel, 'swiggy');
    assert.equal(channel.name, 'Swiggy Main');
    assert.equal(channel.direct_to_kitchen, true);

    // list
    const list = assertOk(await pc.api('GET', '/api/aggregator/channels', null, mTok));
    assert.equal(list.length, 1);

    // get
    const got = assertOk(await pc.api('GET', `/api/aggregator/channels/${channel.id}`, null, mTok));
    assert.equal(got.id, channel.id);

    // update
    const updated = assertOk(await pc.api('PATCH', `/api/aggregator/channels/${channel.id}`, {
      name: 'Swiggy Main Updated',
      direct_to_kitchen: false,
    }, mTok));
    assert.equal(updated.name, 'Swiggy Main Updated');
    assert.equal(updated.direct_to_kitchen, false);

    // delete
    const del = await pc.api('DELETE', `/api/aggregator/channels/${channel.id}`, null, mTok);
    assert.equal(del.status, 200, `expected 200, got ${del.status}`);

    const list2 = assertOk(await pc.api('GET', '/api/aggregator/channels', null, mTok));
    assert.equal(list2.length, 0);
  });

  // ── Permissions ───────────────────────────────────────────────────────────

  test('permissions: waiter 403 on aggregator routes; manager 200', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;
    const cTok = (await assertOk(await login(pc, ids.cashier, '222222'), 'cashier in')).token;

    // manager can create channel
    const ch = assertOk(await pc.api('POST', '/api/aggregator/channels', {
      channel: 'swiggy',
      name: 'Test Channel',
      api_key: 'key',
      api_secret: 'secret',
      webhook_url: 'https://example.com/webhook',
    }, mTok));
    assert.ok(ch.id);

    // cashier (no aggregator.edit) gets 403 on create
    const c = await pc.api('POST', '/api/aggregator/channels', {
      channel: 'zomato',
      name: 'Zomato Test',
      api_key: 'key2',
      api_secret: 'secret2',
      webhook_url: 'https://example.com/webhook2',
    }, cTok);
    assert.equal(c.status, 403, `cashier should get 403 on aggregator.edit, got ${c.status}`);

    // cashier can view (aggregator.view)
    const v = await pc.api('GET', '/api/aggregator/channels', null, cTok);
    assert.equal(v.status, 200, `cashier should get 200 on aggregator.view, got ${v.status}`);

    // manager can view orders
    const o = await pc.api('GET', '/api/aggregator/orders', null, mTok);
    assert.equal(o.status, 200);
  });

  // ── Menu channel availability ─────────────────────────────────────────────

  test('menu channel availability: set and get availability per channel', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // create a menu item first
    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Main', sortOrder: 1 }, mTok));
    const menuItem = assertOk(await pc.api('POST', '/api/menu/items', {
      categoryId: cat.id, name: 'Paneer Butter Masala', basePrice: 25000, isVeg: true, cgstRate: 250, sgstRate: 250,
    }, mTok));

    // set availability for swiggy
    const swiggyAvail = assertOk(await pc.api('POST', '/api/aggregator/menu-availability', {
      menu_item_id: menuItem.id,
      channel: 'swiggy',
      is_available: true,
    }, mTok));
    assert.equal(swiggyAvail.menu_item_id, menuItem.id);
    assert.equal(swiggyAvail.channel, 'swiggy');
    assert.equal(swiggyAvail.is_available, true);

    // set availability for zomato (unavailable)
    const zomatoAvail = assertOk(await pc.api('POST', '/api/aggregator/menu-availability', {
      menu_item_id: menuItem.id,
      channel: 'zomato',
      is_available: false,
    }, mTok));
    assert.equal(zomatoAvail.menu_item_id, menuItem.id);
    assert.equal(zomatoAvail.channel, 'zomato');
    assert.equal(zomatoAvail.is_available, false);

    // list all availability for this menu item
    const all = assertOk(await pc.api('GET', '/api/aggregator/menu-availability?menu_item_id=' + menuItem.id, null, mTok));
    assert.equal(all.length, 2);
    assert.equal(all.find(a => a.channel === 'swiggy').is_available, true);
    assert.equal(all.find(a => a.channel === 'zomato').is_available, false);
  });

  // ── Kitchen section assignment ────────────────────────────────────────────

  test('kitchen section assignment: assign and retrieve kitchen section', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // create channel
    const channel = assertOk(await pc.api('POST', '/api/aggregator/channels', {
      channel: 'swiggy',
      name: 'Swiggy Main',
      api_key: 'key',
      api_secret: 'secret',
      webhook_url: 'https://example.com/webhook',
    }, mTok));

    // create menu item and order via webhook
    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Main', sortOrder: 1 }, mTok));
    const menuItem = assertOk(await pc.api('POST', '/api/menu/items', {
      categoryId: cat.id, name: 'Paneer Butter Masala', basePrice: 25000, isVeg: true, cgstRate: 250, sgstRate: 250,
    }, mTok));

    const payload = {
      channel_order_id: 'SWIGGY_KITCHEN_001',
      customer_name: 'Test Customer',
      customer_mobile: '+91-9999999999',
      delivery_address: 'Test Address',
      delivery_person: 'Rider',
      items: [
        { channel_item_id: menuItem.id, item_name: 'Paneer Butter Masala', quantity: 1, unit_price: 25000, total_price: 25000, cgst_rate: 250, sgst_rate: 250 },
      ],
    };
    const sig = crypto.createHmac('sha256', channel.api_secret).update(JSON.stringify(payload)).digest('hex');

    assertOk(await pc.api('POST', `/api/webhooks/aggregator/swiggy/order`, payload, mTok, { 'x-signature': sig }));

    // assign kitchen section
    const aggOrders = assertOk(await pc.api('GET', '/api/aggregator/orders', null, mTok));
    const aggOrderId = aggOrders[0].id;

    const assigned = assertOk(await pc.api('POST', `/api/aggregator/orders/${aggOrderId}/kitchen-section`, {
      section: 'Main Kitchen',
    }, mTok));
    assert.equal(assigned.assigned_kitchen_section, 'Main Kitchen');

    // verify retrieval
    const got = assertOk(await pc.api('GET', `/api/aggregator/orders/${aggOrderId}`, null, mTok));
    assert.equal(got.assigned_kitchen_section, 'Main Kitchen');
  });

  // ── Order status sync ──────────────────────────────────────────────────────

  test('order status sync: accept → preparing → ready → delivered lifecycle', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // create channel and order
    const channel = assertOk(await pc.api('POST', '/api/aggregator/channels', {
      channel: 'zomato',
      name: 'Zomato Main',
      api_key: 'key',
      api_secret: 'secret',
      webhook_url: 'https://zomato.example.com/webhook',
    }, mTok));

    const cat = assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Main', sortOrder: 1 }, mTok));
    const menuItem = assertOk(await pc.api('POST', '/api/menu/items', {
      categoryId: cat.id, name: 'Butter Naan', basePrice: 8000, isVeg: true, cgstRate: 250, sgstRate: 250,
    }, mTok));

    const payload = {
      channel_order_id: 'ZOMATO_KITCHEN_001',
      customer_name: 'Test Customer',
      customer_mobile: '+91-8888888888',
      delivery_address: 'Test Address',
      items: [
        { channel_item_id: menuItem.id, item_name: 'Butter Naan', quantity: 2, unit_price: 8000, total_price: 16000, cgst_rate: 250, sgst_rate: 250 },
      ],
    };
    const sig = crypto.createHmac('sha256', channel.api_secret).update(JSON.stringify(payload)).digest('hex');
    assertOk(await pc.api('POST', '/api/webhooks/aggregator/zomato/order', payload, mTok, { 'x-signature': sig }));

    const aggOrders = assertOk(await pc.api('GET', '/api/aggregator/orders', null, mTok));
    const aggOrderId = aggOrders[0].id;

    // accept
    const accepted = assertOk(await pc.api('POST', `/api/aggregator/orders/${aggOrderId}/status`, {
      status: 'accepted',
    }, mTok));
    assert.equal(accepted.status, 'accepted');

    // prepare
    const preparing = assertOk(await pc.api('POST', `/api/aggregator/orders/${aggOrderId}/status`, {
      status: 'preparing',
    }, mTok));
    assert.equal(preparing.status, 'preparing');

    // ready
    const ready = assertOk(await pc.api('POST', `/api/aggregator/orders/${aggOrderId}/status`, {
      status: 'ready',
    }, mTok));
    assert.equal(ready.status, 'ready');

    // delivered
    const delivered = assertOk(await pc.api('POST', `/api/aggregator/orders/${aggOrderId}/status`, {
      status: 'delivered',
    }, mTok));
    assert.equal(delivered.status, 'delivered');

    // verify final state
    const final = assertOk(await pc.api('GET', `/api/aggregator/orders/${aggOrderId}`, null, mTok));
    assert.equal(final.status, 'delivered');
  });

});
