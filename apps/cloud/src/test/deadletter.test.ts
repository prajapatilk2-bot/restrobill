import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startCloud, startProxy, startPc, seedMenu, sellOne, resetDatabase, sql, removeDir, request,
  type CloudHandle, type ProxyHandle, type PcHandle,
} from './helpers';

let cloud: CloudHandle; let proxy: ProxyHandle; let pc: PcHandle; let rid: string; let cookie: string;

before(async () => {
  await resetDatabase();
  cloud = await startCloud();
  proxy = await startProxy(cloud.port);
  rid = await cloud.setup('Dead Letter Diner', 'owner1', 'correct-horse-battery');
  cookie = await cloud.login('owner1', 'correct-horse-battery');
  pc = await startPc('dead');
  await pc.pair(proxy.url, await cloud.pairingCode(cookie));
});
after(async () => {
  await pc?.kill(); await proxy?.close(); await cloud?.close();
  if (pc) removeDir(pc.dataDir);
});

test('a record the cloud refuses is parked in the dead-letter list; everything else keeps flowing', async () => {
  const menu = await seedMenu(pc, 2);
  await pc.waitSynced();
  proxy.mode = 'down';
  const a = await sellOne(pc, menu, 0);
  const b = await sellOne(pc, menu, 1);
  // Somebody (a bug, an old copy) already put a DIFFERENT version of bill A on the cloud.
  const dev = await request(cloud.url, 'POST', '/api/pair/redeem', { code: await cloud.pairingCode(cookie), deviceId: 'old-copy', label: 'old' });
  const bad = {
    id: a.billId, bill_number: 'X-1', order_id: a.orderId, subtotal: 1, cgst_amount: 0, sgst_amount: 0, service_charge_amount: 0,
    discount_amount: 0, round_off: 0, grand_total: 1, status: 'final', created_at: new Date().toISOString(), items: [],
  };
  const put = await request(cloud.url, 'POST', '/api/sync/exchange',
    { protocol: 1, batchId: 'seed-bad', entities: [{ type: 'bill', id: a.billId, seq: 1, op: 'upsert', doc: bad }], results: [], pullAfter: 0, clientTime: new Date().toISOString() },
    { authorization: `Bearer ${dev.body.deviceToken}` });
  assert.equal(put.body.applied, 1);

  proxy.mode = 'pass';
  await pc.syncNow();
  const s = await (async () => { for (let i = 0; i < 80; i++) { const st = await pc.status(); if (st.pendingChanges === 0 && st.state !== 'syncing') return st; await new Promise((r) => setTimeout(r, 250)); } throw new Error('no sync'); })();
  console.log(`  PC status: state=${s.state} pending=${s.pendingChanges} deadLetters=${s.deadLetters}`);
  assert.ok(s.deadLetters >= 1);
  const list = (await pc.call('GET', '/api/sync/dead-letters')).body as Array<{ entity: string; entityId: string; reason: string | null }>;
  console.log('  dead-letter list:', JSON.stringify(list.map((d) => ({ entity: d.entity, id: d.entityId.slice(0, 8), reason: d.reason }))));
  assert.ok(list.some((d) => d.entity === 'bill' && d.entityId === a.billId));
  // the other sale still arrived
  const other = await sql(`SELECT 1 FROM entities WHERE restaurant_id=$1 AND entity_type='bill' AND entity_id=$2`, [rid, b.billId]);
  assert.equal(other.length, 1);
  const stored = await sql<{ t: string }>(`SELECT data->>'grand_total' t FROM entities WHERE restaurant_id=$1 AND entity_type='bill' AND entity_id=$2`, [rid, a.billId]);
  assert.equal(stored[0].t, '1', 'cloud copy was not overwritten by the PC either');
  const conf = await cloud.owner(cookie).get('/api/owner/conflicts');
  assert.ok(conf.body.length >= 1, 'owner sees the problem on the cloud page too');
  // Retrying puts it back in the queue (and it is refused again, not silently dropped)
  const retry = await pc.call('POST', '/api/sync/dead-letters/retry');
  assert.equal(retry.body.requeued >= 1, true);
  await pc.syncNow();
  await new Promise((r) => setTimeout(r, 2000));
  const s2 = await pc.status();
  assert.ok(s2.deadLetters >= 1, 'still refused, still listed');
  console.log(`  after retry: still listed (${s2.deadLetters}) — never silently dropped`);
});
