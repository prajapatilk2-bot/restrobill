import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import {
  startCloud, startProxy, startPc, seedMenu, sellOne, resetDatabase, sql, removeDir, request,
  PG_RESTORE_URL, type CloudHandle, type ProxyHandle, type PcHandle, type Sale,
} from './helpers';
import { restoreBackup } from '../cli/restore';

let cloud: CloudHandle; let proxy: ProxyHandle; let pc: PcHandle; let rid: string; let file: string;
const sold: Sale[] = [];
const PASS = 'a-long-backup-passphrase';

before(async () => {
  await resetDatabase();
  cloud = await startCloud();
  proxy = await startProxy(cloud.port);
  rid = await cloud.setup('Backup Bakery', 'owner1', 'correct-horse-battery');
  const cookie = await cloud.login('owner1', 'correct-horse-battery');
  pc = await startPc('backup');
  await pc.pair(proxy.url, await cloud.pairingCode(cookie));
  const menu = await seedMenu(pc, 3);
  for (let i = 0; i < 12; i++) sold.push(await sellOne(pc, menu, i));
  await pc.waitSynced();
});
after(async () => {
  await pc?.kill(); await proxy?.close(); await cloud?.close();
  if (pc) removeDir(pc.dataDir);
});

test('PC downloads the cloud copy into an encrypted file; password is never returned by the API', async () => {
  const noPass = await pc.call('POST', '/api/sync/backup/now');
  assert.equal(noPass.status, 400, 'refuses without a password');
  const short = await pc.call('PUT', '/api/sync/backup/password', { password: 'short' });
  assert.equal(short.status, 400);
  const set = await pc.call('PUT', '/api/sync/backup/password', { password: PASS });
  assert.equal(set.status, 200);
  assert.ok(!JSON.stringify(set.body).includes(PASS), 'password must not be echoed');

  const r = await pc.call('POST', '/api/sync/backup/now');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.lastBackupOk, true);
  assert.equal(r.body.files.length, 1);
  file = path.join(pc.dataDir, 'cloud-backups', r.body.files[0].name);
  const bytes = fs.readFileSync(file);
  console.log(`  backup file: ${r.body.files[0].name} (${bytes.length} bytes)`);
  assert.equal(bytes.subarray(0, 5).toString(), 'RBCB1');
  assert.ok(!bytes.includes('Backup Bakery'), 'file is encrypted: restaurant name not readable');
  assert.ok(!bytes.includes('grand_total'), 'file is encrypted: no readable fields');
  const st = await pc.call('GET', '/api/sync/status');
  assert.ok(!JSON.stringify(st.body).includes(PASS));
});

test('restore the backup into an EMPTY database: everything comes back, totals match', async () => {
  await resetDatabase(PG_RESTORE_URL);
  const res = await restoreBackup(file, PASS, PG_RESTORE_URL, { username: 'owner2', password: 'another-long-password' });
  console.log('  restored:', res.restaurantName, JSON.stringify(res.counts));
  const q = (t: string, extra = '') => sql<{ n: string }>(`SELECT ${t} n FROM entities WHERE entity_type=$1 ${extra}`, [], PG_RESTORE_URL);
  void q;
  const src = await sql<{ entity_type: string; entity_id: string; seq: string; data: unknown }>(
    `SELECT entity_type, entity_id, seq, data FROM entities WHERE restaurant_id=$1 ORDER BY 1,2`, [rid]);
  const dst = await sql<{ entity_type: string; entity_id: string; seq: string; data: unknown }>(
    `SELECT entity_type, entity_id, seq, data FROM entities ORDER BY 1,2`, [], PG_RESTORE_URL);
  assert.equal(dst.length, src.length);
  assert.deepEqual(dst.map((r) => [r.entity_type, r.entity_id, r.data]), src.map((r) => [r.entity_type, r.entity_id, r.data]));
  const t = await sql<{ t: string; n: string }>(`SELECT sum((data->>'grand_total')::bigint) t, count(*) n FROM entities WHERE entity_type='bill'`, [], PG_RESTORE_URL);
  const expected = sold.reduce((n, s) => n + s.total, 0);
  console.log(`  restored bills: ${t[0].n}, total ${t[0].t} (PC billed ${expected})`);
  assert.equal(Number(t[0].t), expected);
  assert.equal(Number(t[0].n), 12);

  // the restored database can be served: owner logs in and sees the same day's numbers
  const prev = { ...process.env };
  void prev;
  const restored = await startCloud({ databaseUrl: PG_RESTORE_URL });
  try {
    const cookie = await restored.login('owner2', 'another-long-password');
    const s = await restored.owner(cookie).get('/api/owner/summary');
    assert.equal(s.body.restaurantName, 'Backup Bakery');
    assert.equal(s.body.sales.billedTotal, expected);
    console.log(`  restored cloud serves owner page: ${s.body.sales.billCount} bills, ${s.body.sales.billedTotal}`);
    // old device credentials do not survive a restore: PCs must be linked again
    const d = await sql<{ n: string }>(`SELECT count(*) n FROM devices`, [], PG_RESTORE_URL);
    assert.equal(Number(d[0].n), 0);
    const bad = await request(restored.url, 'POST', '/api/sync/exchange', { protocol: 1 }, { authorization: 'Bearer rbd_' + 'a'.repeat(30) });
    assert.equal(bad.status, 401);
  } finally {
    await restored.close();
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://rb@127.0.0.1:54329/rb_test';
  }
});

test('restore refuses a non-empty database, a wrong password and a damaged file', async () => {
  await assert.rejects(() => restoreBackup(file, PASS, PG_RESTORE_URL), /not empty|already/i);
  console.log('  non-empty database: refused');
  await assert.rejects(() => restoreBackup(file, 'wrong-passphrase-123', PG_RESTORE_URL));
  console.log('  wrong password: refused');
  const damaged = path.join(pc.dataDir, 'damaged.rbcb');
  const bytes = Buffer.from(fs.readFileSync(file));
  bytes[bytes.length - 40] ^= 0xff;
  fs.writeFileSync(damaged, bytes);
  await resetDatabase(PG_RESTORE_URL);
  await assert.rejects(() => restoreBackup(damaged, PASS, PG_RESTORE_URL));
  const n = await sql<{ n: string }>(`SELECT count(*) n FROM information_schema.tables WHERE table_name='restaurants'`, [], PG_RESTORE_URL);
  console.log(`  damaged file: refused (restaurant tables created: ${n[0].n})`);
});
