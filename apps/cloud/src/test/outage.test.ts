import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startCloud, startProxy, startPc, seedMenu, sellOne, resetDatabase, sql, sleep, waitFor, removeDir,
  type CloudHandle, type ProxyHandle, type PcHandle,
} from './helpers';

let cloud: CloudHandle; let proxy: ProxyHandle; let pc: PcHandle; let rid: string;
const sold: Array<{ billId: string; orderId: string; total: number; paymentId: string }> = [];

before(async () => {
  await resetDatabase();
  cloud = await startCloud();
  proxy = await startProxy(cloud.port);
  rid = await cloud.setup('Outage Cafe', 'owner1', 'correct-horse-battery');
  pc = await startPc('outage');
});
after(async () => {
  await pc?.kill();
  await proxy?.close();
  await cloud?.close();
  if (pc) removeDir(pc.dataDir);
});

async function cloudCounts(): Promise<Record<string, number>> {
  const rows = await sql<{ entity_type: string; n: string }>(
    `SELECT entity_type, count(*) n FROM entities WHERE restaurant_id=$1 AND NOT deleted GROUP BY 1`, [rid]);
  return Object.fromEntries(rows.map((r) => [r.entity_type, Number(r.n)]));
}

test('cloud OFF: 20 orders+bills+payments are taken normally, then cloud ON: all arrive exactly once and totals match', async () => {
  const cookie = await cloud.login('owner1', 'correct-horse-battery');
  const code = await cloud.pairingCode(cookie);
  const paired = await pc.pair(proxy.url, code);
  assert.equal(paired.status, 201 === paired.status ? 201 : 200, JSON.stringify(paired.body));
  await pc.waitSynced();

  const menu = await seedMenu(pc, 3);
  await pc.waitSynced();

  // Cloud goes OFF (connection refused / reset for every request)
  proxy.mode = 'down';
  const t0 = Date.now();
  for (let i = 0; i < 20; i++) sold.push(await sellOne(pc, menu, i));
  const tookMs = Date.now() - t0;
  console.log(`  20 sales (order+bill+payment) while cloud is OFF took ${tookMs} ms`);
  await pc.syncNow();
  await sleep(1500);
  const during = await pc.status();
  console.log(`  while off: pending=${during.pendingChanges} state=${during.state} lastError=${during.lastError}`);
  assert.ok(during.pendingChanges >= 60, 'changes must wait on the PC');
  assert.equal((await cloudCounts()).bill ?? 0, 0, 'nothing may be on the cloud yet');

  // Cloud comes back
  proxy.mode = 'pass';
  await pc.syncNow();
  const done = await pc.waitSynced();
  console.log(`  after cloud back: pending=${done.pendingChanges} dead=${done.deadLetters} lastSuccess=${done.lastSuccessAt}`);
  assert.equal(done.deadLetters, 0);

  const counts = await cloudCounts();
  console.log('  cloud entity counts:', JSON.stringify(counts));
  assert.equal(counts.bill, 20, 'bills');
  assert.equal(counts.payment, 20, 'payments');
  assert.equal(counts.order, 20, 'orders');
  assert.equal(counts.kot >= 20, true, 'kots');

  const sum = await sql<{ t: string }>(`SELECT sum((data->>'grand_total')::bigint) t FROM entities WHERE restaurant_id=$1 AND entity_type='bill'`, [rid]);
  const expected = sold.reduce((n, s) => n + s.total, 0);
  console.log(`  PC billed total = ${expected}, cloud bill total = ${sum[0].t}`);
  assert.equal(Number(sum[0].t), expected);
  const paid = await sql<{ t: string }>(`SELECT sum((data->>'amount')::bigint) t FROM entities WHERE restaurant_id=$1 AND entity_type='payment'`, [rid]);
  assert.equal(Number(paid[0].t), expected);

  // every individual bill present exactly once
  for (const s of sold) {
    const r = await sql(`SELECT 1 FROM entities WHERE restaurant_id=$1 AND entity_type='bill' AND entity_id=$2`, [rid, s.billId]);
    assert.equal(r.length, 1);
  }
  // owner page agrees
  const sum2 = await cloud.owner(cookie).get('/api/owner/summary');
  assert.equal(sum2.body.sales.billedTotal, expected);
  assert.equal(sum2.body.sales.billCount, 20);
  assert.equal(sum2.body.payments.confirmedTotal, expected);
});

test('same event sent twice: second copy is counted as a duplicate and changes nothing', async () => {
  const cookie = await cloud.login('owner1', 'correct-horse-battery');
  const before = await sql(`SELECT entity_type, entity_id, seq, received_at FROM entities WHERE restaurant_id=$1 ORDER BY 1,2`, [rid]);
  // Hand-craft an exchange with a real device credential: pair a second PC credential via a code
  const code = await cloud.pairingCode(cookie);
  const redeem = await (await import('./helpers')).request(cloud.url, 'POST', '/api/pair/redeem', { code, deviceId: 'dup-test-device', label: 'dup' });
  assert.equal(redeem.status, 200);
  const auth = { authorization: `Bearer ${redeem.body.deviceToken}` };
  const { request } = await import('./helpers');
  const ent = { type: 'table', id: 'T-dup', seq: 5, op: 'upsert', doc: { id: 'T-dup', name: 'Dup table', created_at: '2025-01-01T00:00:00.000Z' } };
  const body = { protocol: 1, batchId: 'b-1', entities: [ent], results: [], pullAfter: 0, clientTime: new Date().toISOString() };
  const r1 = await request(cloud.url, 'POST', '/api/sync/exchange', body, auth);
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.applied, 1);
  const r2 = await request(cloud.url, 'POST', '/api/sync/exchange', body, auth);
  assert.equal(r2.status, 200);
  assert.equal(r2.body.applied, 0);
  assert.equal(r2.body.duplicates, 1);
  assert.equal(r2.body.ackSeq, 5, 'duplicate is still acknowledged so the PC can move on');
  // a stale (lower seq) version of the same record must not overwrite the newer one
  const stale = { ...body, batchId: 'b-2', entities: [{ ...ent, seq: 3, doc: { ...ent.doc, name: 'OLD NAME' } }] };
  const r3 = await request(cloud.url, 'POST', '/api/sync/exchange', stale, auth);
  assert.equal(r3.body.applied, 0);
  const row = await sql<{ n: string }>(`SELECT data->>'name' n FROM entities WHERE restaurant_id=$1 AND entity_type='table' AND entity_id='T-dup'`, [rid]);
  assert.equal(row[0].n, 'Dup table');
  const afterRows = await sql(`SELECT entity_type, entity_id, seq, received_at FROM entities WHERE restaurant_id=$1 AND entity_id<>'T-dup' ORDER BY 1,2`, [rid]);
  assert.deepEqual(afterRows.map((r) => [r.entity_type, r.entity_id, r.seq]), before.map((r) => [r.entity_type, r.entity_id, r.seq]).filter((r) => r[1] !== 'T-dup'));
  console.log('  duplicate exchange: applied=0 duplicates=1, stale version ignored, other rows untouched');
});
