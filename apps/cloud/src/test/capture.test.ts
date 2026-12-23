import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startCloud, startProxy, startPc, seedMenu, sellOne, resetDatabase, sql, removeDir,
  type CloudHandle, type ProxyHandle, type PcHandle,
} from './helpers';

let cloud: CloudHandle; let proxy: ProxyHandle; let pc: PcHandle; let rid: string;

before(async () => {
  await resetDatabase();
  cloud = await startCloud();
  proxy = await startProxy(cloud.port);
  rid = await cloud.setup('Capture Cafe', 'owner1', 'correct-horse-battery');
  const cookie = await cloud.login('owner1', 'correct-horse-battery');
  pc = await startPc('capture');
  await pc.pair(proxy.url, await cloud.pairingCode(cookie));
});
after(async () => {
  await pc?.kill(); await proxy?.close(); await cloud?.close();
  if (pc) removeDir(pc.dataDir);
});

const doc = async (type: string, id: string): Promise<any> =>
  (await sql<{ data: any }>(`SELECT data FROM entities WHERE restaurant_id=$1 AND entity_type=$2 AND entity_id=$3`, [rid, type, id]))[0]?.data;

test('every kind of change on the PC is captured and reaches the cloud (tables, users, settings, menu, orders, KOT, bills, voids, payments)', async () => {
  const ok = (r: { status: number; body: unknown }, what: string) => assert.ok(r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.body)}`);

  const t = await pc.call('POST', '/api/tables', { name: 'T1', capacity: 4 }); ok(t, 'table');
  const u = await pc.call('POST', '/api/auth/users', { name: 'Waiter Ravi', role: 'waiter', pin: '739251' }); ok(u, 'user');
  const st = await pc.call('PATCH', '/api/settings', { restaurantName: 'Capture Cafe Renamed', address: '12 Market Road' }); ok(st, 'settings');
  const menu = await seedMenu(pc, 2);
  const arch = await pc.call('DELETE', `/api/menu/items/${menu.itemIds[1]}`); ok(arch, 'archive item');

  const dine = await pc.call('POST', '/api/orders', {
    idempotencyKey: `cap-${Date.now()}`, tableId: t.body.id, orderType: 'dine_in', items: [{ menuItemId: menu.itemIds[0], qty: 2 }],
  }); ok(dine, 'dine-in order');
  const sale = await sellOne(pc, menu, 0);
  const v = await pc.call('POST', `/api/bills/${sale.billId}/void`, { reason: 'test void' }); ok(v, 'void');
  const upd = await pc.call('PATCH', `/api/tables/${t.body.id}`, { name: 'T1 renamed', capacity: 6 }); ok(upd, 'table rename');
  await pc.waitSynced();

  // table + rename
  assert.equal((await doc('table', t.body.id)).name, 'T1 renamed');
  // user is there but without PIN data
  const userDoc = await doc('user', u.body.id);
  assert.equal(userDoc.name, 'Waiter Ravi');
  assert.ok(!('pin_hash' in userDoc));
  // settings
  const setting = (await sql<{ data: any }>(`SELECT data FROM entities WHERE restaurant_id=$1 AND entity_type='settings'`, [rid]))[0].data;
  assert.equal(setting.restaurant_name, 'Capture Cafe Renamed');
  // menu item archived (not deleted)
  const archived = await doc('menu_item', menu.itemIds[1]);
  assert.ok(archived.archived_at, 'archived item still exists on the cloud, flagged archived');
  // dine-in order + its KOT
  const dineOrder = await doc('order', (dine.body.order ?? dine.body).id);
  assert.equal(dineOrder.table_id, t.body.id);
  const kots = await sql(`SELECT 1 FROM entities WHERE restaurant_id=$1 AND entity_type='kot' AND data->>'order_id'=$2`, [rid, (dine.body.order ?? dine.body).id]);
  assert.ok(kots.length >= 1, 'KOT reached the cloud');
  // void
  const bill = await doc('bill', sale.billId);
  assert.equal(bill.status, 'void');
  assert.equal(bill.grand_total, sale.total, 'voided bill keeps its original amounts');
  const pays = await sql<{ data: any }>(`SELECT data FROM entities WHERE restaurant_id=$1 AND entity_type='payment' AND data->>'bill_id'=$2`, [rid, sale.billId]);
  assert.equal(pays.length, 1);
  const types = await sql<{ entity_type: string; n: string }>(`SELECT entity_type, count(*) n FROM entities WHERE restaurant_id=$1 GROUP BY 1 ORDER BY 1`, [rid]);
  console.log('  cloud now holds:', types.map((r) => `${r.entity_type}=${r.n}`).join(' '));
  // owner page: voided bill is shown as void, not as sales
  const cookie = await cloud.login('owner1', 'correct-horse-battery');
  const sum = await cloud.owner(cookie).get('/api/owner/summary');
  assert.equal(sum.body.sales.voidedCount, 1);
  assert.equal(sum.body.sales.billCount, 0);
  assert.equal(sum.body.payments.confirmedTotal, 0, 'payments of a voided bill are not counted as collected');
});
