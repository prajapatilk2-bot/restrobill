import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startCloud, startProxy, startPc, seedMenu, sellOne, resetDatabase, sql, waitFor, removeDir, request, SETUP_KEY,
  type CloudHandle, type ProxyHandle, type PcHandle,
} from './helpers';

let cloud: CloudHandle; let proxy: ProxyHandle; let pc: PcHandle;
let ridA: string; let ridB: string; let cookieA: string; let cookieB: string;

before(async () => {
  await resetDatabase();
  cloud = await startCloud();
  proxy = await startProxy(cloud.port);
  ridA = await cloud.setup('Alpha Cafe', 'alpha', 'alpha-password-123');
  ridB = await cloud.setup('Beta Bistro', 'beta', 'beta-password-123');
  cookieA = await cloud.login('alpha', 'alpha-password-123');
  cookieB = await cloud.login('beta', 'beta-password-123');
  pc = await startPc('sec');
});
after(async () => {
  await pc?.kill(); await proxy?.close(); await cloud?.close();
  if (pc) removeDir(pc.dataDir);
});

const redeem = (code: string, deviceId: string) => request(cloud.url, 'POST', '/api/pair/redeem', { code, deviceId, label: deviceId });
const exchange = (token: string, entities: unknown[], batchId = `b-${Math.random()}`) =>
  request(cloud.url, 'POST', '/api/sync/exchange',
    { protocol: 1, batchId, entities, results: [], pullAfter: 0, clientTime: new Date().toISOString() }, { authorization: `Bearer ${token}` });

test('second restaurant cannot read or touch the first one\'s data', async () => {
  // Alpha: real PC with real sales
  const menu = await seedMenu(pc, 3);
  const p = await pc.pair(proxy.url, await cloud.pairingCode(cookieA));
  assert.equal(p.status, 201);
  for (let i = 0; i < 5; i++) await sellOne(pc, menu, i);
  await pc.waitSynced();
  const alpha = await sql<{ entity_type: string; entity_id: string }>(`SELECT entity_type, entity_id FROM entities WHERE restaurant_id=$1`, [ridA]);
  const alphaBill = alpha.find((r) => r.entity_type === 'bill')!.entity_id;
  const alphaItem = alpha.find((r) => r.entity_type === 'menu_item')!.entity_id;
  const alphaDevice = (await cloud.owner(cookieA).get('/api/owner/devices')).body[0].id;
  assert.ok(alpha.length > 20);

  // Beta's owner page shows nothing of Alpha's
  const beta = cloud.owner(cookieB);
  const sum = await beta.get('/api/owner/summary');
  assert.equal(sum.status, 200);
  assert.equal(sum.body.restaurantName, 'Beta Bistro');
  assert.equal(sum.body.sales.billCount, 0);
  assert.equal(sum.body.bills.length, 0);
  assert.equal(sum.body.lastUpdatedAt, null);
  assert.equal((await beta.get('/api/owner/menu')).body.items.length, 0);
  assert.equal((await beta.get('/api/owner/devices')).body.length, 0);
  assert.equal((await beta.get('/api/owner/conflicts')).body.length, 0);
  console.log('  Beta owner page: 0 bills, 0 menu items, 0 devices, last-updated = never');

  // trying to ask for Alpha explicitly changes nothing: the restaurant comes only from the login session
  const sneaky = await request(cloud.url, 'GET', `/api/owner/summary?restaurantId=${ridA}`, undefined, { cookie: cookieB, 'x-restaurant-id': ridA });
  assert.equal(sneaky.body.restaurantName, 'Beta Bistro');
  assert.equal(sneaky.body.sales.billCount, 0);
  const sneakyPost = await request(cloud.url, 'POST', '/api/owner/config', { restaurantId: ridA, entity: 'menu_item', entityId: alphaItem, patch: { base_price: 1 } }, { cookie: cookieB });
  assert.equal(sneakyPost.status, 404, 'Beta cannot queue a change for an Alpha menu item');
  const revoke = await beta.post(`/api/owner/devices/${alphaDevice}/revoke`);
  assert.equal(revoke.status, 404, 'Beta cannot revoke Alpha\'s PC');
  assert.equal(((await sql(`SELECT revoked_at FROM devices WHERE id=$1`, [alphaDevice])) as any[])[0].revoked_at, null);
  console.log('  explicit restaurantId in query/body/header ignored; cross-restaurant change and revoke → refused');

  // Beta's PC uploads records using the SAME ids as Alpha's: they become Beta's own rows, Alpha's stay untouched
  const betaDev = await redeem(await cloud.pairingCode(cookieB), 'beta-pc');
  assert.equal(betaDev.status, 200);
  const alphaBefore = JSON.stringify(await sql(`SELECT entity_type, entity_id, seq, data FROM entities WHERE restaurant_id=$1 ORDER BY 1,2`, [ridA]));
  const r = await exchange(betaDev.body.deviceToken, [
    { type: 'bill', id: alphaBill, seq: 1, op: 'upsert', doc: { id: alphaBill, bill_number: 'B-1', grand_total: 12345, status: 'final', created_at: new Date().toISOString(), items: [] } },
    { type: 'menu_item', id: alphaItem, seq: 2, op: 'upsert', doc: { id: alphaItem, name: 'Beta dish', base_price: 100 } },
  ]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.applied, 2);
  const alphaAfter = JSON.stringify(await sql(`SELECT entity_type, entity_id, seq, data FROM entities WHERE restaurant_id=$1 ORDER BY 1,2`, [ridA]));
  assert.equal(alphaAfter, alphaBefore, 'Alpha rows byte-identical after Beta uploaded colliding ids');
  const betaSum = await beta.get('/api/owner/summary');
  assert.equal(betaSum.body.sales.billedTotal, 12345);
  assert.equal(betaSum.body.bills.length, 1, 'Beta sees only its own single bill');
  const alphaSum = await cloud.owner(cookieA).get('/api/owner/summary');
  assert.equal(alphaSum.body.sales.billCount, 5);
  assert.notEqual(alphaSum.body.sales.billedTotal, 12345);
  console.log(`  same ids in both restaurants stay separate: Alpha ${alphaSum.body.sales.billCount} bills, Beta ${betaSum.body.bills.length} bill`);

  // Beta's device export holds only Beta rows
  const exp = await request(cloud.url, 'GET', '/api/sync/export?limit=500', undefined, { authorization: `Bearer ${betaDev.body.deviceToken}` });
  assert.equal(exp.status, 200);
  const blob = JSON.stringify(exp.body);
  assert.ok(!blob.includes('Alpha Cafe'));
  assert.ok(!blob.includes('Dish 1'));
  console.log('  Beta device export contains no Alpha data');

  // credentials of one kind never work for the other kind
  assert.equal((await request(cloud.url, 'GET', '/api/owner/summary', undefined, { authorization: `Bearer ${betaDev.body.deviceToken}` })).status, 401);
  assert.equal((await request(cloud.url, 'POST', '/api/sync/exchange', {}, { cookie: cookieA })).status, 401);
  assert.equal((await request(cloud.url, 'GET', '/api/owner/summary')).status, 401);
});

test('pairing codes: one use only, expire, wrong codes fail; revoked PC is locked out and says so', async () => {
  const code = await cloud.pairingCode(cookieA);
  assert.match(code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  const first = await redeem(code, 'pc-one');
  assert.equal(first.status, 200);
  const again = await redeem(code, 'pc-two');
  assert.equal(again.status, 400, 'a code can be used only once');
  const wrong = await redeem('AAAAA-BBBBB', 'pc-x');
  assert.equal(wrong.status, 400);
  const expiring = await cloud.pairingCode(cookieA);
  await sql(`UPDATE pairing_codes SET expires_at = now() - interval '1 minute' WHERE used_at IS NULL`);
  assert.equal((await redeem(expiring, 'pc-late')).status, 400, 'expired code refused');
  // codes are stored hashed
  const stored = await sql<{ code_hash: string }>(`SELECT code_hash FROM pairing_codes`);
  for (const s of stored) assert.ok(!code.replace('-', '').includes(s.code_hash) && s.code_hash.length === 64);
  // device token is stored hashed
  const dev = await sql<{ token_hash: string }>(`SELECT token_hash FROM devices WHERE device_id='pc-one'`);
  assert.ok(!first.body.deviceToken.includes(dev[0].token_hash) && dev[0].token_hash.length === 64);
  console.log('  single-use, expiry, wrong code, hashed storage: OK');

  // Revoking the real PC (already paired with Alpha) from the owner page
  const devs = (await cloud.owner(cookieA).get('/api/owner/devices')).body as Array<{ id: string; label: string; revoked_at: string | null }>;
  const real = devs.find((d) => d.revoked_at === null && d.label !== 'pc-one')!;
  const rv = await cloud.owner(cookieA).post(`/api/owner/devices/${real.id}/revoke`);
  assert.equal(rv.status, 200);
  const menu = await seedMenu(pc, 1);
  await sellOne(pc, menu, 1);
  await pc.syncNow();
  const st = await waitFor('PC to notice it was revoked', async () => {
    const s = await pc.status();
    return s.state === 'blocked' ? s : false;
  }, 30_000, 300);
  console.log(`  revoked PC state: ${st.state} — "${st.lastError}"`);
  assert.ok(st.pendingChanges > 0, 'its data stays safe on the PC');
  // the old token no longer works at all
  const cnt = await sql<{ n: string }>(`SELECT count(*) n FROM entities WHERE restaurant_id=$1`, [ridA]);
  await pc.syncNow();
  await new Promise((r) => setTimeout(r, 1500));
  const cnt2 = await sql<{ n: string }>(`SELECT count(*) n FROM entities WHERE restaurant_id=$1`, [ridA]);
  assert.equal(cnt2[0].n, cnt[0].n, 'revoked PC cannot add anything');
  // re-linking with a new code resumes and delivers what was waiting
  const p = await pc.pair(proxy.url, await cloud.pairingCode(cookieA));
  assert.equal(p.status, 201);
  const done = await pc.waitSynced();
  assert.equal(done.deadLetters, 0);
  const after = await sql<{ n: string }>(`SELECT count(*) n FROM entities WHERE restaurant_id=$1`, [ridA]);
  assert.ok(Number(after[0].n) > Number(cnt[0].n));
  console.log('  re-linked with a fresh code: waiting data delivered');
});

test('owner login: wrong password locks the account, other restaurant unaffected; setup needs the secret key', async () => {
  const bad = (u: string) => request(cloud.url, 'POST', '/api/owner/login', { username: u, password: 'nope-nope-nope' });
  for (let i = 0; i < 5; i++) assert.equal((await bad('beta')).status, 401);
  const locked = await request(cloud.url, 'POST', '/api/owner/login', { username: 'beta', password: 'beta-password-123' });
  assert.equal(locked.status, 429, 'correct password is refused while locked');
  console.log('  after 5 wrong passwords even the right one is refused for 15 minutes');
  await sql(`UPDATE owner_users SET locked_until = now() - interval '1 second' WHERE username='beta'`);
  const ok = await request(cloud.url, 'POST', '/api/owner/login', { username: 'beta', password: 'beta-password-123' });
  assert.equal(ok.status, 200);
  const cookie = ([] as string[]).concat(ok.headers['set-cookie'] ?? [])[0];
  assert.match(cookie, /HttpOnly/i); assert.match(cookie, /SameSite=Strict/i);

  // setup: wrong key refused, password rules enforced
  const s1 = await request(cloud.url, 'POST', '/api/setup/restaurant', { setupKey: 'wrong-key-wrong-key-1', restaurantName: 'X Cafe', username: 'xx1', password: 'long-enough-pass' });
  assert.equal(s1.status, 401);
  const s2 = await request(cloud.url, 'POST', '/api/setup/restaurant', { setupKey: SETUP_KEY, restaurantName: 'X Cafe', username: 'xx1', password: 'short' });
  assert.equal(s2.status, 400);
  // browser-style cross-site POST (form content type) is refused
  const csrf = await request(cloud.url, 'POST', '/api/owner/pairing-codes', undefined, { cookie: cookieA.split(';')[0], 'content-type': 'text/plain' });
  assert.equal(csrf.status, 403);
  const origin = await request(cloud.url, 'POST', '/api/owner/pairing-codes', {}, { cookie: cookieA, origin: 'https://evil.example' });
  assert.equal(origin.status, 403);
  console.log('  wrong setup key / weak password / non-JSON POST / foreign Origin: all refused');
  // health check does not need the database
  const h = await request(cloud.url, 'GET', '/healthz');
  assert.deepEqual(h.body, { ok: true });
  void ridB;
});
