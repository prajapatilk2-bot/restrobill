/**
 * Stage D: the cloud is out of reach, the shop PC takes over, and afterwards everything it did is handed back with no
 * duplicates and nothing merged silently.
 *
 * Three real parts: the cloud (PostgreSQL), the shop PC (SQLite), a fake network printer. Needs TEST_DATABASE_URL.
 * Honest limit: local processes and a local PostgreSQL, not Render and Neon; a fake printer, not real paper.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { Cloud, Pc, FakePrinter, PEPPER, sleep, assertOk, waitFor, psql } = require('./rig');

const describeIf = process.env.TEST_DATABASE_URL ? describe : describe.skip;

/** cloud with admin PIN 482115, a waiter (PIN 111111), a table T1 and one dish; a paired PC printing on the fake printer */
async function shop(t) {
  const printer = await new FakePrinter().start();
  t.after(() => printer.stop());
  const cloud = new Cloud({ env: { AGENT_SWEEP_MS: '500' } });
  t.after(() => cloud.stop());
  await cloud.start();
  const a0 = await cloud.adminToken('0000');
  assertOk(await cloud.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a0.token), 'change the admin PIN');
  const token = (await cloud.adminToken('482115')).token;
  const waiter = assertOk(await cloud.api('POST', '/api/auth/users', { name: 'Ravi', role: 'waiter', pin: '111111' }, token), 'add a waiter');
  const table = assertOk(await cloud.api('POST', '/api/tables', { name: 'T1', capacity: 4 }, token), 'add a table');
  const cat = assertOk(await cloud.api('POST', '/api/menu/categories', { name: 'Breads' }, token), 'add a category');
  const item = assertOk(await cloud.api('POST', '/api/menu/items', { categoryId: cat.id, name: 'Butter Naan', basePrice: 60, isVeg: true, cgstRate: 2.5, sgstRate: 2.5 }, token), 'add a dish');

  const pc = new Pc({ env: { STANDBY_LOCAL_URL: 'http://192.168.1.20:3000', STANDBY_MAX_BACKOFF_MS: '1000' } });
  t.after(() => pc.stop());
  await pc.start();
  const code = assertOk(await cloud.api('POST', '/api/standby/pairing-codes', null, token), 'make a code').code;
  const pcAdmin0 = await pc.adminToken('0000');
  assertOk(await pc.api('POST', '/api/standby-pc/pair', { cloudUrl: `http://127.0.0.1:${cloud.port}`, code, secret: PEPPER, label: 'Counter PC' }, pcAdmin0.token), 'pair the PC');

  const login = async (node, userId, pin) => {
    const r = await waitFor(async () => { const x = await node.api('POST', '/api/auth/login', { userId, pin }); return x.status < 300 ? x : null; }, `log in on ${node instanceof Cloud ? 'the cloud' : 'the PC'}`, 30_000);
    return r.body.token;
  };
  const pcAdmin = await login(pc, a0.adminId, '482115');
  const slot = { connection: 'network', host: '127.0.0.1', port: printer.port, windowsPrinter: '', comPort: '', baudRate: 9600, paper: '80', autoBrowserPrint: false, printStyle: 'text', rupeeAsRs: true, codePage: 0 };
  assertOk(await pc.api('PUT', '/api/print/setup', { sameForBoth: true, kitchen: slot, bill: { ...slot }, stations: [] }, pcAdmin), 'set the PC printer');
  await waitFor(async () => (await pc.api('GET', '/api/menu/items', null, pcAdmin)).body?.some?.((i) => i.name === 'Butter Naan'), 'the copy on the PC');
  return { printer, cloud, token, pc, pcAdmin, waiter, table, item, adminId: a0.adminId, login };
}

const local = async (pc) => (await pc.api('GET', '/api/failover/local')).body;

describeIf('stage D: emergency on the shop PC, then back to the cloud', () => {
  test('cloud out of reach: the PC takes orders with L numbers; when the cloud is back everything is handed over once', async (t) => {
    const s = await shop(t);
    // the PC told the cloud where the screens can find it
    await waitFor(async () => (await s.cloud.api('GET', '/api/failover/target')).body.localUrl === 'http://192.168.1.20:3000', 'the PC address on the cloud');

    // ── the cloud goes away ──
    await s.cloud.stop();
    await waitFor(async () => (await local(s.pc)).cloudReachable === false, 'the PC to notice the cloud is gone');

    // the waiter logs in ON THE PC with the PIN that was set on the cloud, and orders
    const wTok = await s.login(s.pc, s.waiter.id, '111111');
    const key = crypto.randomUUID();
    const order = assertOk(await s.pc.api('POST', '/api/orders', { idempotencyKey: key, orderType: 'dine_in', tableId: s.table.id, items: [{ menuItemId: s.item.id, qty: 3 }] }, wTok), 'order on the PC');

    // the PC prints its own ticket, with an L number that can never look like the cloud's
    const kot = await waitFor(async () => (await s.printer.jobs()).find((j) => /KOT #L1\b/.test(j.text)), 'KOT #L1 on the printer');
    assert.match(kot.text, /3x Butter Naan/);

    // a bill and a payment, still with the cloud gone
    const bill = assertOk(await s.pc.api('POST', '/api/bills', { orderId: order.id }, s.pcAdmin), 'bill on the PC');
    assert.match(bill.billNumber, /^INV-L-/, `expected an L series bill, got ${bill.billNumber}`);
    assertOk(await s.pc.api('POST', `/api/payments/bill/${bill.id}`, { method: 'cash', amount: bill.grandTotal }, s.pcAdmin), 'pay on the PC');
    assert.ok((await local(s.pc)).pendingUpload >= 3, 'the PC does not know it has work to hand back');

    // ── the cloud comes back ──
    await s.cloud.start();
    await waitFor(async () => (await local(s.pc)).pendingUpload === 0 && (await local(s.pc)).cloudReachable, 'everything handed back', 40_000);

    const tok = (await s.cloud.adminToken('482115')).token;
    const orders = assertOk(await s.cloud.api('GET', '/api/orders', null, tok), 'list orders on the cloud');
    assert.equal(orders.filter((o) => o.idempotencyKey === key).length, 1, 'the PC order is missing on the cloud or is there twice');
    const bills = assertOk(await s.cloud.api('GET', '/api/bills', null, tok), 'list bills on the cloud');
    const b = bills.find((x) => x.billNumber === bill.billNumber);
    assert.ok(b, 'the INV-L bill is missing on the cloud');
    assert.equal(b.grandTotal, bill.grandTotal, 'the bill amount changed on the way');
    const pg = await psql(`SELECT entity_type, count(*)::int n FROM entities WHERE restaurant_id='${s.cloud.restaurantId}' AND entity_type IN ('order','kot','bill','payment') GROUP BY 1`);
    const n = Object.fromEntries(pg.rows.map((r) => [r.entity_type, r.n]));
    assert.deepEqual(n, { order: 1, kot: 1, bill: 1, payment: 1 }, `PostgreSQL holds ${JSON.stringify(n)}`);
    const kotDoc = (await psql(`SELECT data FROM entities WHERE restaurant_id='${s.cloud.restaurantId}' AND entity_type='kot'`)).rows[0].data;
    assert.equal(kotDoc.kot_series, 'L');

    // nothing was a conflict, and the outage was recorded for the "Free or paid?" page
    assert.equal(assertOk(await s.cloud.api('GET', '/api/conflicts', null, tok), 'list conflicts').length, 0);
    const stats = await waitFor(async () => { const r = (await s.cloud.api('GET', '/api/failover/stats', null, tok)).body; return r?.last7?.count >= 1 ? r : null; }, 'the outage on the cloud');
    assert.ok(stats.last7.totalSeconds >= 1);

    // the cloud printed nothing twice: the PC's own ticket is not handed to the agent again
    await sleep(3000);
    assert.equal((await s.printer.history()).filter((j) => /KOT/.test(j.text)).length, 1, 'the kitchen got a second copy of the ticket');
  });

  test('the same order sent to both sides (the answer was lost) is kept ONCE and the owner is told', async (t) => {
    const s = await shop(t);
    const key = crypto.randomUUID();
    const wCloud = await s.login(s.cloud, s.waiter.id, '111111');
    // the cloud saves it...
    assertOk(await s.cloud.api('POST', '/api/orders', { idempotencyKey: key, orderType: 'takeaway', items: [{ menuItemId: s.item.id, qty: 1 }] }, wCloud), 'order on the cloud');
    // ...but the phone never heard, the cloud dropped out, and the phone sent the same order to the PC
    await s.pc.api('POST', '/api/standby-pc/pause', { paused: true }, s.pcAdmin);   // the PC has not copied it yet
    await s.cloud.stop();
    const wPc = await s.login(s.pc, s.waiter.id, '111111');
    const pcOrder = assertOk(await s.pc.api('POST', '/api/orders', { idempotencyKey: key, orderType: 'takeaway', items: [{ menuItemId: s.item.id, qty: 1 }] }, wPc), 'same order on the PC');
    await s.cloud.start();
    await s.pc.api('POST', '/api/standby-pc/pause', { paused: false }, s.pcAdmin);
    await waitFor(async () => (await local(s.pc)).pendingUpload === 0 && (await local(s.pc)).cloudReachable, 'handed back', 40_000);

    const tok = (await s.cloud.adminToken('482115')).token;
    const orders = assertOk(await s.cloud.api('GET', '/api/orders', null, tok), 'list orders');
    assert.equal(orders.filter((o) => o.idempotencyKey === key).length, 1, 'the order is on the cloud twice');
    const conflicts = assertOk(await s.cloud.api('GET', '/api/conflicts', null, tok), 'list conflicts');
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].kind, 'duplicate');
    assert.match(conflicts[0].summary, /kept/);
    // the PC drops its copy and keeps the cloud's
    await waitFor(async () => {
      const list = (await s.pc.api('GET', '/api/orders', null, s.pcAdmin)).body;
      return list.filter((o) => o.idempotencyKey === key).length === 1 && !list.some((o) => o.id === pcOrder.id);
    }, "the PC to keep only the cloud's copy");
  });

  test('a price changed on the PC is never merged silently: the owner chooses, and both sides follow the choice', async (t) => {
    const s = await shop(t);
    await s.cloud.stop();
    await waitFor(async () => (await local(s.pc)).cloudReachable === false, 'the PC to notice');
    assertOk(await s.pc.api('PATCH', `/api/menu/items/${s.item.id}`, { basePrice: 90 }, s.pcAdmin), 'change the price on the PC');
    await s.cloud.start();
    await waitFor(async () => (await local(s.pc)).pendingUpload === 0 && (await local(s.pc)).cloudReachable, 'handed back', 40_000);

    const tok = (await s.cloud.adminToken('482115')).token;
    const price = async (node, tk) => (await node.api('GET', '/api/menu/items', null, tk)).body.find((i) => i.id === s.item.id).basePrice;
    assert.equal(await price(s.cloud, tok), 60, 'the cloud price changed without the owner choosing');
    const [c] = assertOk(await s.cloud.api('GET', '/api/conflicts', null, tok), 'list conflicts');
    assert.equal(c.kind, 'edit');
    assert.equal(c.pcDoc.base_price, 90);
    assert.equal(c.cloudDoc.base_price, 60);
    assert.equal((await s.cloud.api('GET', '/api/conflicts/count', null, tok)).body.open, 1);
    // while the owner decides, the PC goes back to the cloud's price
    await waitFor(async () => (await price(s.pc, s.pcAdmin)) === 60, "the PC back on the cloud's price");

    // the owner chooses the PC's version: the cloud changes, and the PC follows
    assertOk(await s.cloud.api('POST', `/api/conflicts/${c.id}/resolve`, { choice: 'pc' }, tok), 'use the PC version');
    assert.equal(await price(s.cloud, tok), 90);
    await waitFor(async () => (await price(s.pc, s.pcAdmin)) === 90, 'the chosen price on the PC');
    assert.equal((await s.cloud.api('GET', '/api/conflicts/count', null, tok)).body.open, 0);
  });

  test("a table freed on the PC while the cloud still has an open order on it keeps the cloud's state", async (t) => {
    const s = await shop(t);
    const wCloud = await s.login(s.cloud, s.waiter.id, '111111');
    assertOk(await s.cloud.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'dine_in', tableId: s.table.id, items: [{ menuItemId: s.item.id, qty: 1 }] }, wCloud), 'order on T1 on the cloud');
    await waitFor(async () => (await s.pc.api('GET', `/api/tables/${s.table.id}`, null, s.pcAdmin)).body?.status === 'occupied', 'T1 occupied on the PC');
    await s.cloud.stop();
    await waitFor(async () => (await local(s.pc)).cloudReachable === false, 'the PC to notice');
    // someone frees the table on the PC by hand
    // ("Mark Free" frees the table without closing its order - exactly the clash this rule is for)
    assertOk(await s.pc.api('PATCH', `/api/orders/table/${s.table.id}/release`, {}, s.pcAdmin), 'free T1 on the PC');
    await s.cloud.start();
    await waitFor(async () => (await local(s.pc)).pendingUpload === 0 && (await local(s.pc)).cloudReachable, 'handed back', 40_000);

    const tok = (await s.cloud.adminToken('482115')).token;
    assert.equal((await s.cloud.api('GET', `/api/tables/${s.table.id}`, null, tok)).body.status, 'occupied', 'the cloud lost its open table');
    const [c] = assertOk(await s.cloud.api('GET', '/api/conflicts', null, tok), 'list conflicts');
    assert.equal(c.kind, 'table');
    await waitFor(async () => (await s.pc.api('GET', `/api/tables/${s.table.id}`, null, s.pcAdmin)).body?.status === 'occupied', 'T1 occupied again on the PC');
  });

  test('records are only added: a finished bill on the cloud is never changed by the PC (only a void passes)', async (t) => {
    const s = await shop(t);
    const wCloud = await s.login(s.cloud, s.waiter.id, '111111');
    const order = assertOk(await s.cloud.api('POST', '/api/orders', { idempotencyKey: crypto.randomUUID(), orderType: 'takeaway', items: [{ menuItemId: s.item.id, qty: 2 }] }, wCloud), 'order');
    const bill = assertOk(await s.cloud.api('POST', '/api/bills', { orderId: order.id }, s.token), 'bill on the cloud');
    // a PC that sends a tampered copy of that bill
    const dev = assertOk(await s.cloud.api('POST', '/api/standby/pairing-codes', null, s.token), 'code');
    const paired = await fetch(s.cloud.url('/api/standby/pair'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: dev.code, label: 'x' }) }).then((r) => r.json());
    const doc = (await psql(`SELECT data FROM entities WHERE restaurant_id='${s.cloud.restaurantId}' AND entity_type='bill'`)).rows[0].data;
    const send = (d) => fetch(s.cloud.url('/api/standby/upload'), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${paired.token}` }, body: JSON.stringify({ docs: [{ type: 'bill', id: bill.id, op: 'upsert', changedAt: new Date().toISOString(), doc: d }] }) }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const r1 = await send({ ...doc, grand_total: 1, discount_amount: 99999 });
    assert.equal(r1.status, 200);
    const after = assertOk(await s.cloud.api('GET', `/api/bills/${bill.id}`, null, s.token), 'read the bill');
    assert.equal(after.grandTotal, bill.grandTotal, 'the PC changed the money on a finished bill');
    // a void is a one-way switch and does pass
    await send({ ...doc, status: 'void', voided_by: s.adminId, void_reason: 'wrong table', voided_at: new Date().toISOString() });
    assert.equal(assertOk(await s.cloud.api('GET', `/api/bills/${bill.id}`, null, s.token), 'read').status, 'void');
    // and sending the same thing again changes nothing
    const r3 = await send({ ...doc, status: 'void', voided_by: s.adminId, void_reason: 'wrong table', voided_at: new Date().toISOString() });
    assert.equal(r3.body.applied, 0);
  });
});
