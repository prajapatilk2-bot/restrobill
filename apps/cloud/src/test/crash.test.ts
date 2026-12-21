import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startCloud, startProxy, startPc, seedMenu, sellOne, resetDatabase, sql, sleep, waitFor, removeDir,
  type CloudHandle, type ProxyHandle, type PcHandle, type Sale, type Seeded,
} from './helpers';

let cloud: CloudHandle; let proxy: ProxyHandle; let pc: PcHandle; let rid: string; let menu: Seeded;
const sold: Sale[] = [];

before(async () => {
  await resetDatabase();
  cloud = await startCloud();
  proxy = await startProxy(cloud.port);
  rid = await cloud.setup('Crash Diner', 'owner1', 'correct-horse-battery');
  pc = await startPc('crash');
  const cookie = await cloud.login('owner1', 'correct-horse-battery');
  const p = await pc.pair(proxy.url, await cloud.pairingCode(cookie));
  assert.equal(p.status, 201);
  menu = await seedMenu(pc, 3);
  await pc.waitSynced();
});
after(async () => {
  await pc?.kill();
  await proxy?.close();
  await cloud?.close();
  if (pc) removeDir(pc.dataDir);
});

const median = (a: number[]): number => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function assertCloudMatchesPc(label: string): Promise<void> {
  const rows = await sql<{ entity_type: string; entity_id: string }>(
    `SELECT entity_type, entity_id FROM entities WHERE restaurant_id=$1 AND NOT deleted AND entity_type IN ('bill','payment','order')`, [rid]);
  const have = (t: string): string[] => rows.filter((r) => r.entity_type === t).map((r) => r.entity_id).sort();
  assert.deepEqual(have('bill'), sold.map((s) => s.billId).sort(), `${label}: bills`);
  assert.deepEqual(have('order'), sold.map((s) => s.orderId).sort(), `${label}: orders`);
  assert.equal(have('payment').length, sold.length, `${label}: payments`);
  const t = await sql<{ t: string }>(`SELECT sum((data->>'grand_total')::bigint) t FROM entities WHERE restaurant_id=$1 AND entity_type='bill'`, [rid]);
  assert.equal(Number(t[0].t), sold.reduce((n, s) => n + s.total, 0), `${label}: billed total`);
  const pt = await sql<{ t: string }>(`SELECT sum((data->>'amount')::bigint) t FROM entities WHERE restaurant_id=$1 AND entity_type='payment'`, [rid]);
  assert.equal(Number(pt[0].t), sold.reduce((n, s) => n + s.total, 0), `${label}: paid total`);
  console.log(`  ${label}: ${sold.length} bills/orders/payments, billed total ${sold.reduce((n, s) => n + s.total, 0)} — cloud matches PC exactly`);
}

test('reply lost + PC killed (kill -9) mid-sync: after restart nothing is lost or doubled', async () => {
  proxy.mode = 'down';
  for (let i = 0; i < 25; i++) sold.push(await sellOne(pc, menu, i));
  // The cloud will receive and COMMIT the batch, but the PC never hears the answer.
  proxy.mode = 'drop-reply';
  const fwd0 = proxy.forwarded;
  await pc.syncNow();
  await waitFor('cloud to receive a batch', () => proxy.forwarded > fwd0, 30_000, 100);
  const mid = await pc.status();
  const onCloud = await sql<{ n: string }>(`SELECT count(*) n FROM entities WHERE restaurant_id=$1 AND entity_type='bill'`, [rid]);
  console.log(`  reply dropped: cloud already holds ${onCloud[0].n} bills but PC still shows pending=${mid.pendingChanges}`);
  assert.ok(mid.pendingChanges > 0, 'PC must NOT mark data as sent without the cloud acknowledgement');
  assert.ok(Number(onCloud[0].n) > 0);

  await pc.kill('SIGKILL');
  proxy.mode = 'pass';
  await pc.restart();
  const resumed = await pc.status();
  console.log(`  after kill -9 and restart: pending=${resumed.pendingChanges} (checkpoint survived on disk)`);
  assert.ok(resumed.pendingChanges > 0);
  const done = await pc.waitSynced();
  assert.equal(done.deadLetters, 0);
  await assertCloudMatchesPc('after PC crash');
  const dup = await sql<{ n: string }>(`SELECT count(*) n FROM sync_batches WHERE restaurant_id=$1`, [rid]);
  console.log(`  cloud batch ledger rows: ${dup[0].n}`);
});

test('cloud killed during sync, then restarted: nothing lost or doubled', async () => {
  proxy.mode = 'down';
  for (let i = 25; i < 45; i++) sold.push(await sellOne(pc, menu, i));
  // Request is "in flight" (held by the slow proxy) when the cloud dies.
  proxy.mode = 'slow';
  await pc.syncNow();
  await sleep(1200);
  await cloud.close();
  console.log('  cloud process stopped while a batch was in flight');
  await sleep(5000);
  const stuck = await pc.status();
  assert.ok(stuck.pendingChanges > 0);
  assert.ok(stuck.lastError, 'PC records why it could not sync');
  console.log(`  PC while cloud dead: pending=${stuck.pendingChanges} lastError="${stuck.lastError}"`);

  cloud = await startCloud();           // same database, brand new process
  proxy.setTarget(cloud.port);
  proxy.mode = 'pass';
  const done = await pc.waitSynced();
  assert.equal(done.deadLetters, 0);
  await assertCloudMatchesPc('after cloud restart');
});

test('a batch with one invalid record is all-or-nothing: nothing from it is stored', async () => {
  // A batch is applied in ONE transaction. Prove it by making the transaction fail halfway
  // (an entity the cloud refuses) and checking that the good records before it are not half-applied.
  const cookie = await cloud.login('owner1', 'correct-horse-battery');
  const { request } = await import('./helpers');
  const redeem = await request(cloud.url, 'POST', '/api/pair/redeem', { code: await cloud.pairingCode(cookie), deviceId: 'atomic-device', label: 'atomic' });
  const auth = { authorization: `Bearer ${redeem.body.deviceToken}` };
  const good = { type: 'table', id: 'T-atomic', seq: 1, op: 'upsert', doc: { id: 'T-atomic', name: 'x', created_at: '2025-01-01T00:00:00.000Z' } };
  const bad = { type: 'not_a_real_type', id: 'x', seq: 2, op: 'upsert', doc: {} };
  const r = await request(cloud.url, 'POST', '/api/sync/exchange', { protocol: 1, batchId: 'atomic-1', entities: [good, bad], results: [], pullAfter: 0, clientTime: new Date().toISOString() }, auth);
  assert.equal(r.status, 400);
  const rows = await sql(`SELECT 1 FROM entities WHERE restaurant_id=$1 AND entity_id='T-atomic'`, [rid]);
  assert.equal(rows.length, 0, 'a rejected batch leaves nothing behind');
  console.log('  invalid batch -> HTTP 400, none of its records stored');
});

test('slow / hanging cloud: order, KOT and bill speed on the PC is unaffected', async () => {
  const timings = async (n0: number, n: number): Promise<{ order: number[]; bill: number[]; pay: number[] }> => {
    const t = { order: [] as number[], bill: [] as number[], pay: [] as number[] };
    for (let i = 0; i < n; i++) {
      const s = await sellOne(pc, menu, n0 + i);
      sold.push(s);
      t.order.push(s.ms.order); t.bill.push(s.ms.bill); t.pay.push(s.ms.pay);
    }
    return t;
  };
  proxy.mode = 'pass';
  await pc.waitSynced();
  const base = await timings(100, 20);

  proxy.mode = 'hang';
  // Wait until the worker really is stuck on the hanging cloud. A fixed 500 ms was a race: the PC's own automatic sync
  // after the last sale could still be finishing, so the new one had not started yet ("pending" instead of "syncing").
  const hung = await waitFor('the sync worker to be stuck waiting for the cloud', async () => {
    await pc.syncNow();
    const s = await pc.status();
    return s.state === 'syncing' ? s : false;
  }, 15_000, 300);
  assert.equal(hung.state, 'syncing', 'worker is stuck waiting for the cloud');
  const during = await timings(200, 20);
  const stillHung = await pc.status();
  assert.equal(stillHung.state, 'syncing');

  const line = (n: string, a: number[], b: number[]): void =>
    console.log(`  ${n.padEnd(12)} median normal ${median(a)} ms | max ${Math.max(...a)} ms     median cloud-HANGING ${median(b)} ms | max ${Math.max(...b)} ms`);
  line('order+KOT', base.order, during.order);
  line('bill', base.bill, during.bill);
  line('payment', base.pay, during.pay);
  for (const k of ['order', 'bill', 'pay'] as const) {
    assert.ok(median(during[k]) <= Math.max(3 * median(base[k]), median(base[k]) + 25), `${k} slowed down while cloud hangs`);
    assert.ok(Math.max(...during[k]) < 500, `${k} had a long pause while cloud hangs`);
  }

  // release the hung request; everything made meanwhile still arrives
  proxy.mode = 'pass';
  proxy.dropConnections();
  const done = await pc.waitSynced(120_000);
  assert.equal(done.deadLetters, 0);
  await assertCloudMatchesPc('after hang released');
});
