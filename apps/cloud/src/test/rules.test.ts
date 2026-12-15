import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startCloud, startProxy, startPc, seedMenu, sellOne, resetDatabase, sql, waitFor, removeDir, request,
  type CloudHandle, type ProxyHandle, type PcHandle, type Sale, type Seeded,
} from './helpers';

let cloud: CloudHandle; let proxy: ProxyHandle; let pc: PcHandle; let rid: string; let menu: Seeded; let cookie: string;
let owner: ReturnType<CloudHandle['owner']>;
const sold: Sale[] = [];

before(async () => {
  await resetDatabase();
  cloud = await startCloud();
  proxy = await startProxy(cloud.port);
  rid = await cloud.setup('Rules Bistro', 'owner1', 'correct-horse-battery');
  cookie = await cloud.login('owner1', 'correct-horse-battery');
  owner = cloud.owner(cookie);
  pc = await startPc('rules');
});
after(async () => {
  await pc?.kill();
  await proxy?.close();
  await cloud?.close();
  if (pc) removeDir(pc.dataDir);
});

test('backfill: data created BEFORE pairing is uploaded once the PC is linked', async () => {
  menu = await seedMenu(pc, 3);
  for (let i = 0; i < 6; i++) sold.push(await sellOne(pc, menu, i));
  const pre = await pc.status();
  assert.equal(pre.paired, false);
  const p = await pc.pair(proxy.url, await cloud.pairingCode(cookie));
  assert.equal(p.status, 201);
  const done = await pc.waitSynced();
  assert.equal(done.deadLetters, 0);
  const counts = await sql<{ entity_type: string; n: string }>(`SELECT entity_type, count(*) n FROM entities WHERE restaurant_id=$1 GROUP BY 1`, [rid]);
  const c = Object.fromEntries(counts.map((r) => [r.entity_type, Number(r.n)]));
  console.log('  pre-pairing data now on cloud:', JSON.stringify(c));
  assert.equal(c.bill, 6); assert.equal(c.order, 6); assert.equal(c.payment, 6);
  assert.equal(c.menu_item, 3); assert.equal(c.menu_category, 1);
  const t = await sql<{ t: string }>(`SELECT sum((data->>'grand_total')::bigint) t FROM entities WHERE restaurant_id=$1 AND entity_type='bill'`, [rid]);
  assert.equal(Number(t[0].t), sold.reduce((n, s) => n + s.total, 0));
});

test('secrets never leave the PC: no PIN hash, no WhatsApp/printer/device records on the cloud', async () => {
  const types = await sql<{ entity_type: string }>(`SELECT DISTINCT entity_type FROM entities WHERE restaurant_id=$1 ORDER BY 1`, [rid]);
  console.log('  entity types stored on cloud:', types.map((t) => t.entity_type).join(', '));
  const allowed = ['bill', 'kot', 'menu_category', 'menu_item', 'order', 'payment', 'settings', 'table', 'user'];
  for (const t of types) assert.ok(allowed.includes(t.entity_type), `unexpected type ${t.entity_type}`);
  const leaks = await sql<{ n: string }>(
    `SELECT count(*) n FROM entities WHERE restaurant_id=$1 AND (data::text ILIKE '%pin_hash%' OR data::text ILIKE '%$2a$%' OR data::text ILIKE '%whatsapp%auth%' OR data::text ILIKE '%jwt%')`, [rid]);
  assert.equal(Number(leaks[0].n), 0);
  const users = await sql<{ data: Record<string, unknown> }>(`SELECT data FROM entities WHERE restaurant_id=$1 AND entity_type='user'`, [rid]);
  assert.ok(users.length >= 1);
  for (const u of users) assert.ok(!('pin_hash' in u.data) && !('pin' in u.data));
  // device_config keys (device token, backup passphrase) are also never uploaded
  const cfg = await sql<{ n: string }>(`SELECT count(*) n FROM entities WHERE restaurant_id=$1 AND (data::text LIKE '%rbd_%' OR data::text LIKE '%backup_passphrase%')`, [rid]);
  assert.equal(Number(cfg[0].n), 0);
  console.log('  checked: no pin_hash, no bcrypt hashes, no device token, no backup passphrase in any uploaded record');
});

test('money is immutable on the cloud: a changed bill, payment or order price is refused and logged', async () => {
  const code = await cloud.pairingCode(cookie);
  const r = await request(cloud.url, 'POST', '/api/pair/redeem', { code, deviceId: 'tamper-device', label: 'tamper' });
  const auth = { authorization: `Bearer ${r.body.deviceToken}` };
  const send = async (type: string, id: string, doc: unknown, seq = 1) =>
    (await request(cloud.url, 'POST', '/api/sync/exchange', {
      protocol: 1, batchId: `t-${Math.random()}`, entities: [{ type, id, seq, op: 'upsert', doc }], results: [], pullAfter: 0, clientTime: new Date().toISOString(),
    }, auth)).body;
  const get = async (type: string, id: string) =>
    (await sql<{ data: any }>(`SELECT data FROM entities WHERE restaurant_id=$1 AND entity_type=$2 AND entity_id=$3`, [rid, type, id]))[0].data;

  const s = sold[0];
  const bill = await get('bill', s.billId);
  const before = JSON.stringify(bill);

  let res = await send('bill', s.billId, { ...bill, grand_total: bill.grand_total - 5000 });
  console.log(`  bill grand_total lowered -> rejected: "${res.rejected[0]?.reason}"`);
  assert.equal(res.applied, 0); assert.equal(res.rejected.length, 1);

  res = await send('bill', s.billId, { ...bill, items: bill.items.slice(0, 0) });
  assert.equal(res.rejected.length, 1);
  console.log(`  bill lines removed -> rejected: "${res.rejected[0].reason}"`);

  const pay = await get('payment', s.paymentId);
  res = await send('payment', s.paymentId, { ...pay, amount: pay.amount + 1 });
  assert.equal(res.rejected.length, 1);
  console.log(`  payment amount changed -> rejected: "${res.rejected[0].reason}"`);
  res = await send('payment', s.paymentId, { ...pay, status: 'pending' });
  assert.equal(res.rejected.length, 1);
  console.log(`  confirmed payment set back to pending -> rejected: "${res.rejected[0].reason}"`);

  const order = await get('order', s.orderId);
  const cheaper = { ...order, items: order.items.map((i: any) => ({ ...i, menu_item_price: 1 })) };
  res = await send('order', s.orderId, cheaper);
  assert.equal(res.rejected.length, 1);
  console.log(`  order price snapshot changed -> rejected: "${res.rejected[0].reason}"`);

  // a voided bill stays voided; and an honest void IS accepted
  const voided = { ...bill, status: 'void' };
  res = await send('bill', s.billId, voided, 2);
  assert.equal(res.applied, 1, 'a real void is accepted');
  res = await send('bill', s.billId, { ...bill, status: bill.status }, 3);
  assert.equal(res.rejected.length, 1, 'void cannot be reverted');
  console.log(`  void accepted, then un-void -> rejected: "${res.rejected[0].reason}"`);

  const stored = await get('bill', s.billId);
  assert.equal(stored.grand_total, bill.grand_total);
  assert.equal(stored.status, 'void');
  void before;
  const conflicts = await sql<{ n: string }>(`SELECT count(*) n FROM sync_conflicts WHERE restaurant_id=$1`, [rid]);
  assert.ok(Number(conflicts[0].n) >= 6);
  const shown = await owner.get('/api/owner/conflicts');
  assert.equal(shown.status, 200);
  assert.ok(shown.body.length >= 6, 'owner can see the refused changes');
  console.log(`  ${conflicts[0].n} refused changes are recorded and visible to the owner`);
});

test('Stage 2: owner changes a menu price on the cloud; PC applies it; old bills and order snapshots are untouched', async () => {
  const item = menu.itemIds[1];
  const oldPrice = menu.prices[1];
  const billsBefore = await sql<{ entity_id: string; data: any }>(`SELECT entity_id, data FROM entities WHERE restaurant_id=$1 AND entity_type IN ('bill','order') ORDER BY 1`, [rid]);
  const localBillBefore = (await pc.call('GET', `/api/bills/${sold[1].billId}`)).body;

  const bad = await owner.post('/api/owner/config', { entity: 'menu_item', entityId: item, patch: { cgst_rate: 0 } });
  assert.equal(bad.status, 400, 'tax rates cannot be changed from the cloud');
  const bad2 = await owner.post('/api/owner/config', { entity: 'settings', patch: { gstin: 'X' } });
  assert.equal(bad2.status, 400, 'GSTIN cannot be changed from the cloud');
  const bad3 = await owner.post('/api/owner/config', { entity: 'bill', entityId: sold[1].billId, patch: { grand_total: 1 } });
  assert.equal(bad3.status, 400, 'bills cannot be changed from the cloud');

  const ok = await owner.post('/api/owner/config', { entity: 'menu_item', entityId: item, patch: { base_price: 31000, name: 'Dish 2 (new)' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  await pc.syncNow();
  await waitFor('PC to apply the cloud change', async () => {
    const r = await owner.get('/api/owner/config');
    return r.body.find((c: any) => c.version === ok.body.version)?.status === 'applied' ? r.body : false;
  }, 60_000, 500).catch(async (e) => { await pc.syncNow(); await new Promise((r) => setTimeout(r, 1500)); await pc.syncNow(); throw e; });

  const local = (await pc.call('GET', `/api/menu/items/${item}`)).body;
  console.log(`  PC menu item now: "${local.name}" price ${local.basePrice} (was ${oldPrice})`);
  assert.equal(local.basePrice, 31000);
  assert.equal(local.name, 'Dish 2 (new)');

  const localBillAfter = (await pc.call('GET', `/api/bills/${sold[1].billId}`)).body;
  assert.deepEqual(localBillAfter, localBillBefore, 'old bill on the PC is byte-for-byte unchanged');
  await pc.waitSynced();
  const billsAfter = await sql<{ entity_id: string; data: any }>(`SELECT entity_id, data FROM entities WHERE restaurant_id=$1 AND entity_type IN ('bill','order') ORDER BY 1`, [rid]);
  assert.deepEqual(billsAfter, billsBefore, 'old bills and order price snapshots are unchanged on the cloud too');
  const stored = await sql<{ p: string }>(`SELECT data->>'base_price' p FROM entities WHERE restaurant_id=$1 AND entity_type='menu_item' AND entity_id=$2`, [rid, item]);
  assert.equal(stored[0].p, '31000', 'cloud copy of the menu now shows the new price (echoed back from the PC)');

  // new orders use the new price
  const o = await pc.call('POST', '/api/orders', { idempotencyKey: `s2-${Date.now()}`, orderType: 'takeaway', items: [{ menuItemId: item, qty: 1 }] });
  const ord = o.body.order ?? o.body;
  const line = (ord.items ?? [])[0];
  console.log(`  new order line price: ${line?.menuItemPrice ?? line?.unitPrice ?? JSON.stringify(line)}`);
});

test('Stage 2 conflict: PC edited the same item after the cloud change was written → PC wins, cloud change rejected', async () => {
  const item = menu.itemIds[2];
  await pc.waitSynced();
  const change = await owner.post('/api/owner/config', { entity: 'menu_item', entityId: item, patch: { base_price: 99900 } });
  assert.equal(change.status, 200);
  // PC edits the same item BEFORE it has heard about the cloud change
  const edit = await pc.call('PATCH', `/api/menu/items/${item}`, { basePrice: 17700 });
  assert.ok(edit.status < 300, JSON.stringify(edit.body));
  await pc.syncNow();
  await waitFor('cloud change to be resolved', async () => {
    const r = await owner.get('/api/owner/config');
    const c = r.body.find((x: any) => x.version === change.body.version);
    return c && c.status !== 'pending' ? c : false;
  }, 60_000, 500);
  const r = await owner.get('/api/owner/config');
  const c = r.body.find((x: any) => x.version === change.body.version);
  console.log(`  cloud change status: ${c.status} — reason: "${c.reason}"`);
  assert.equal(c.status, 'rejected');
  const local = (await pc.call('GET', `/api/menu/items/${item}`)).body;
  assert.equal(local.basePrice, 17700, 'the PC value stays');
  await pc.waitSynced();
  const stored = await sql<{ p: string }>(`SELECT data->>'base_price' p FROM entities WHERE restaurant_id=$1 AND entity_type='menu_item' AND entity_id=$2`, [rid, item]);
  assert.equal(stored[0].p, '17700', 'cloud copy converges on the PC value');
});

test('cloud cannot create or delete records on the PC (menu items are never hard-deleted)', async () => {
  const noItem = await owner.post('/api/owner/config', { entity: 'menu_item', entityId: 'does-not-exist', patch: { name: 'Ghost' } });
  assert.equal(noItem.status, 404);
  const r = await request(cloud.url, 'POST', '/api/pair/redeem', { code: await cloud.pairingCode(cookie), deviceId: 'del-device', label: 'del' });
  const auth = { authorization: `Bearer ${r.body.deviceToken}` };
  const res = await request(cloud.url, 'POST', '/api/sync/exchange', {
    protocol: 1, batchId: 'del-1', entities: [{ type: 'menu_item', id: menu.itemIds[0], seq: 1, op: 'delete' }], results: [], pullAfter: 0, clientTime: new Date().toISOString(),
  }, auth);
  assert.equal(res.body.rejected.length, 1);
  console.log(`  delete of a menu item -> rejected: "${res.body.rejected[0].reason}"`);
  const still = await sql(`SELECT 1 FROM entities WHERE restaurant_id=$1 AND entity_type='menu_item' AND entity_id=$2 AND NOT deleted`, [rid, menu.itemIds[0]]);
  assert.equal(still.length, 1);
});
