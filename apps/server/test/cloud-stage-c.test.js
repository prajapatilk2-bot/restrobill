/**
 * Stage C: the PC is the standby copy, and its agent prints for the cloud.
 *
 * Three real parts: the cloud (this server, PostgreSQL), the shop PC (this server, SQLite) and a fake network printer.
 * Needs TEST_DATABASE_URL (a database these tests may fill). Without it the whole file is skipped.
 *
 * Honest limit: local PostgreSQL and local processes - not Neon, not Render. And a fake printer: no real paper, no real
 * Windows spooler, no real WhatsApp. Those are NOT tested here.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Cloud, Pc, FakePrinter, PEPPER, sleep, assertOk, waitFor, psql } = require('./rig');

const describeIf = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const SERVER_DIR = path.join(__dirname, '..');

/** A running cloud with an admin PIN set and one menu item. */
async function cloudWithMenu(t, env = {}) {
  const cloud = new Cloud({ env });
  t.after(() => cloud.stop());
  await cloud.start();
  const first = await cloud.adminToken('0000');
  assertOk(await cloud.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, first.token), 'change the admin PIN');
  const { token } = await cloud.adminToken('482115');
  const cat = assertOk(await cloud.api('POST', '/api/menu/categories', { name: 'Breads' }, token), 'add a category');
  const item = assertOk(await cloud.api('POST', '/api/menu/items', {
    categoryId: cat.id, name: 'Butter Naan', basePrice: 60, isVeg: true, cgstRate: 2.5, sgstRate: 2.5,
  }, token), 'add a menu item');
  return { cloud, token, item };
}

async function makeCode(cloud, token) {
  return assertOk(await cloud.api('POST', '/api/standby/pairing-codes', null, token), 'make a pairing code').code;
}

/** Pairs a shop PC by the same steps the owner follows on its Admin screen. */
async function pairPc(cloud, cloudToken, pc, extra = {}) {
  const code = await makeCode(cloud, cloudToken);
  const { token } = await pc.adminToken('0000');
  return pc.api('POST', '/api/standby-pc/pair', {
    cloudUrl: `http://127.0.0.1:${cloud.port}`, code, secret: PEPPER, label: 'Counter PC', ...extra,
  }, token);
}

/** Once the copy has arrived the staff PIN of the cloud works on the PC. */
async function pcAdmin(pc, pin = '482115') {
  return waitFor(async () => {
    const users = await pc.api('GET', '/api/auth/users');
    const admin = users.body.find((u) => u.role === 'admin');
    const r = await pc.api('POST', '/api/auth/login', { userId: admin.id, pin });
    return r.status < 300 ? { token: r.body.token, requirePinChange: r.body.requirePinChange, adminId: admin.id } : null;
  }, `the PC to accept the cloud's admin PIN ${pin}`, 30_000);
}

/** Sets the PC's kitchen printer to the fake printer. */
async function setPcPrinter(pc, token, printer) {
  const slot = { connection: 'network', host: '127.0.0.1', port: printer.port, windowsPrinter: '', comPort: '', baudRate: 9600, paper: '80', autoBrowserPrint: false, printStyle: 'text', rupeeAsRs: true, codePage: 0 };
  return assertOk(await pc.api('PUT', '/api/print/setup', { sameForBoth: true, kitchen: slot, bill: { ...slot }, stations: [] }, token), 'save the PC printer setup');
}

async function placeOrder(cloud, token, item, qty = 2) {
  return assertOk(await cloud.api('POST', '/api/orders', {
    idempotencyKey: crypto.randomUUID(), orderType: 'takeaway', items: [{ menuItemId: item.id, qty }],
  }, token), 'place an order');
}

const cloudJobs = async (cloud, token) => assertOk(await cloud.api('GET', '/api/print/jobs', null, token), 'list print jobs');

/** A device that talks to the agent endpoints directly (what the PC's agent does, but under the test's control). */
async function rawDevice(cloud, cloudToken, label = 'Test device') {
  const code = await makeCode(cloud, cloudToken);
  const r = assertOk(await fetch(cloud.url('/api/standby/pair'), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, label }),
  }).then(async (x) => ({ status: x.status, body: await x.json() })), 'pair a device');
  const call = async (p, body) => {
    const res = await fetch(cloud.url(p), {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${r.token}` }, body: JSON.stringify(body ?? {}),
    });
    let json = null; try { json = await res.json(); } catch { /* none */ }
    return { status: res.status, body: json };
  };
  return { token: r.token, deviceRef: r.deviceRef, call, lease: (kinds) => call('/api/agent/lease', { kinds }) };
}

describeIf('stage C: standby copy and print agent', () => {
  // ── 1+2. the copy, and logging in on the PC with no internet ───────────────
  test('the PC copies the cloud, picks up a menu change, and staff can log in on it with the cloud switched off', async (t) => {
    const { cloud, token, item } = await cloudWithMenu(t);
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();

    const paired = await pairPc(cloud, token, pc);
    assertOk(paired, 'pair the PC');
    assert.equal(paired.body.standby.paired, true);

    // the cloud's menu arrives on the PC
    const pcTok = await pcAdmin(pc);
    assert.equal(pcTok.requirePinChange, false, 'the PC asked the admin to change a PIN that was already changed on the cloud');
    const menu = await waitFor(async () => {
      const m = await pc.api('GET', '/api/menu/items', null, pcTok.token);
      return m.body?.some((i) => i.name === 'Butter Naan') ? m.body : null;
    }, 'the cloud menu to appear on the PC');
    assert.equal(menu.find((i) => i.name === 'Butter Naan').basePrice, 60);

    // a change made on the cloud later appears on the PC by itself
    assertOk(await cloud.api('PATCH', `/api/menu/items/${item.id}`, { basePrice: 75 }, token), 'change the price on the cloud');
    await waitFor(async () => {
      const m = await pc.api('GET', '/api/menu/items', null, pcTok.token);
      return m.body?.find((i) => i.name === 'Butter Naan')?.basePrice === 75;
    }, 'the new price to reach the PC');

    // the first-run wizard does not come back on the PC for a PIN that was already set on the cloud
    assert.equal((await pc.api('GET', '/api/setup/info')).body.needsSetup, false);

    // ── the internet / the cloud disappears ──
    await cloud.stop();

    const wrong = await pc.api('POST', '/api/auth/login', { userId: pcTok.adminId, pin: '111111' });
    assert.ok(wrong.status >= 400, 'a wrong PIN was accepted on the PC');
    const dflt = await pc.api('POST', '/api/auth/login', { userId: pcTok.adminId, pin: '0000' });
    assert.ok(dflt.status >= 400, 'the default PIN works on the PC again');
    const ok = await pc.api('POST', '/api/auth/login', { userId: pcTok.adminId, pin: '482115' });
    assert.equal(ok.status, 200, 'the real PIN does not work on the PC with the cloud off');
    assert.equal((await pc.api('GET', '/api/menu/items', null, ok.body.token)).body.length, 1, 'the PC lost the menu with the cloud off');

    // and the PC says so plainly instead of pretending
    const st = await waitFor(async () => {
      const s = await pc.api('GET', '/api/standby-pc', null, ok.body.token);
      return s.body?.standby?.lastError ? s.body : null;
    }, 'the PC to notice the cloud is gone');
    assert.match(st.standby.lastError, /Cannot reach the cloud/);
  });

  // ── 3. the wrong secret is refused before anything changes ─────────────────
  test('pairing with the wrong secret is refused and changes nothing on the PC', async (t) => {
    const { cloud, token } = await cloudWithMenu(t);
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();

    const r = await pairPc(cloud, token, pc, { secret: 'a-different-secret-that-is-long-enough' });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(String(r.body.message), /does not match/i);

    const { token: t0 } = await pc.adminToken('0000'); // the PC's own admin is untouched
    const s = await pc.api('GET', '/api/standby-pc', null, t0);
    assert.equal(s.body.standby.paired, false);

    // a code can only be used once
    const code = await makeCode(cloud, token);
    const pairOnce = () => fetch(cloud.url('/api/standby/pair'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, label: 'x' }) });
    assert.equal((await pairOnce()).status, 200);
    assert.equal((await pairOnce()).status, 400, 'a pairing code worked twice');
  });

  // ── 4. a PC that already has its own data must be told ─────────────────────
  test('a PC with its own menu is only replaced after the owner confirms, and a backup is made first', async (t) => {
    const { cloud, token } = await cloudWithMenu(t);
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();
    const { token: t0 } = await pc.adminToken('0000');
    assertOk(await pc.api('POST', '/api/menu/categories', { name: 'Only On This PC' }, t0), 'add a category on the PC');

    const refused = await pairPc(cloud, token, pc);
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.match(String(refused.body.message), /replaces them/i);

    const ok = await pairPc(cloud, token, pc, { confirmReplace: true });
    assertOk(ok, 'pair with confirmation');
    const backups = fs.readdirSync(path.join(pc.dataDir, 'backups')).filter((n) => n.endsWith('-manual.db'));
    assert.ok(backups.length >= 1, 'no backup was made before the PC data was replaced');

    const tok = await pcAdmin(pc);
    await waitFor(async () => {
      const cats = await pc.api('GET', '/api/menu/categories', null, tok.token);
      return cats.body.some((c) => c.name === 'Breads') && !cats.body.some((c) => c.name === 'Only On This PC');
    }, "the cloud's menu to replace the PC's own");
  });

  // ── 5. a ticket comes out once, through the agent ──────────────────────────
  test('an order made on the cloud prints ONE ticket on the shop printer, through the PC agent', async (t) => {
    const printer = await new FakePrinter().start();
    t.after(() => printer.stop());
    const { cloud, token, item } = await cloudWithMenu(t);
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();
    assertOk(await pairPc(cloud, token, pc), 'pair the PC');
    const pcTok = await pcAdmin(pc);
    await setPcPrinter(pc, pcTok.token, printer);

    const order = await placeOrder(cloud, token, item, 2);

    await waitFor(async () => (await printer.jobs()).length >= 1, 'the kitchen ticket on the printer');
    await sleep(4000); // time for a second copy to appear, if there were going to be one
    const jobs = await printer.jobs();
    assert.equal(jobs.length, 1, `expected ONE ticket, the printer got ${jobs.length}`);
    assert.match(jobs[0].text, /Butter Naan/, 'the ticket does not show the dish');

    const list = await cloudJobs(cloud, token);
    const mine = list.filter((j) => j.referenceId && j.type === 'kot');
    assert.equal(mine.length, 1);
    assert.equal(mine[0].status, 'done', `the cloud still thinks the ticket is "${mine[0].status}"`);
    void order;
  });

  // ── 6. two agents can never share a job ────────────────────────────────────
  test('two agents asking at the same moment: one gets the ticket, the other cannot send it', async (t) => {
    const { cloud, token, item } = await cloudWithMenu(t);
    const a = await rawDevice(cloud, token, 'A');
    const b = await rawDevice(cloud, token, 'B');
    await placeOrder(cloud, token, item);

    const [la, lb] = await Promise.all([a.lease(['print']), b.lease(['print'])]);
    assertOk(la, 'A asks'); assertOk(lb, 'B asks');
    const got = [la.body.job, lb.body.job].filter(Boolean);
    assert.equal(got.length, 1, `both or neither agent got the ticket: ${JSON.stringify([la.body, lb.body])}`);
    const [winner, loser] = la.body.job ? [a, b] : [b, a];
    const id = got[0].id;

    assert.equal((await loser.call(`/api/agent/jobs/print/${id}/start`)).status, 409, 'the agent without the ticket was allowed to start it');
    assert.equal((await winner.call(`/api/agent/jobs/print/${id}/start`)).status, 200);
    assert.equal((await winner.call(`/api/agent/jobs/print/${id}/done`)).status, 200);
    assert.equal((await winner.call(`/api/agent/jobs/print/${id}/done`)).status, 200, 'telling the cloud twice must be harmless');
    assert.equal((await loser.lease(['print'])).body.job, null, 'a finished ticket was handed out again');
  });

  // ── 7. nobody answers after "I am about to send" -> a person must look ─────
  test('an agent that goes quiet after starting makes the ticket "check this one" - it is never printed again by itself', async (t) => {
    const printer = await new FakePrinter().start();
    t.after(() => printer.stop());
    const { cloud, token, item } = await cloudWithMenu(t, { AGENT_PRINTING_MS: '1500', AGENT_SWEEP_MS: '300' });
    const a = await rawDevice(cloud, token, 'Crashes');
    await placeOrder(cloud, token, item);

    const got = (await a.lease(['print'])).body.job;
    assert.ok(got, 'the agent was not given the ticket');
    assert.equal((await a.call(`/api/agent/jobs/print/${got.id}/start`)).status, 200);
    // ...and the agent is never heard from again

    const job = await waitFor(async () => {
      const j = (await cloudJobs(cloud, token)).find((x) => x.id === got.id);
      return j && /CHECK THIS ONE/.test(j.lastError ?? '') ? j : null;
    }, 'the ticket to be marked "check this one"');
    assert.equal(job.status, 'failed');

    // the red banner on the screens shows it
    const health = assertOk(await cloud.api('GET', '/api/print/health', null, token), 'read print health');
    assert.ok(health.problems.length >= 1, 'the screens show no problem for a ticket nobody can vouch for');

    // a healthy PC agent comes online: it must NOT print this ticket by itself
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();
    assertOk(await pairPc(cloud, token, pc), 'pair the PC');
    await setPcPrinter(pc, (await pcAdmin(pc)).token, printer);
    await sleep(4000);
    assert.equal((await printer.history()).length, 0, 'a ticket that was "check this one" was printed by itself');

    // a person looks, then presses Print again: now it prints, once
    assertOk(await cloud.api('POST', `/api/print/jobs/${got.id}/retry`, {}, token), 'press Print again');
    await waitFor(async () => (await printer.history()).length >= 1, 'the ticket after a person pressed Print again');
    await sleep(3000);
    assert.equal((await printer.history()).length, 1, 'the ticket came out more than once');
  });

  // ── 8. the PC dies in the middle ──────────────────────────────────────────
  test('a shop PC that is switched off in the middle of a ticket reports "check this one" when it comes back', async (t) => {
    const printer = await new FakePrinter().start();
    t.after(() => printer.stop());
    const { cloud, token, item } = await cloudWithMenu(t, { AGENT_PRINTING_MS: '600000' }); // only the PC itself can flag it
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();
    assertOk(await pairPc(cloud, token, pc), 'pair the PC');
    await setPcPrinter(pc, (await pcAdmin(pc)).token, printer);
    await pc.stop();

    // The PC had leased the ticket and said "I am about to send"... then lost power.
    const Database = require(require.resolve('better-sqlite3', { paths: [SERVER_DIR] }));
    const db = new Database(path.join(pc.dataDir, 'restrobill.db'));
    const pcToken = db.prepare("SELECT value FROM device_config WHERE key='standby_token'").get().value;
    await placeOrder(cloud, token, item);
    const lease = await fetch(cloud.url('/api/agent/lease'), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${pcToken}` }, body: JSON.stringify({ kinds: ['print'] }) }).then((r) => r.json());
    assert.ok(lease.job, 'the PC was not given the ticket');
    const start = await fetch(cloud.url(`/api/agent/jobs/print/${lease.job.id}/start`), { method: 'POST', headers: { authorization: `Bearer ${pcToken}` } });
    assert.equal(start.status, 200);
    db.prepare("INSERT INTO agent_ledger(job_id,kind,state,updated_at) VALUES(?,?,?,?)").run(lease.job.id, 'print', 'started', new Date().toISOString());
    db.close();

    // power comes back
    await pc.start();
    const job = await waitFor(async () => {
      const j = (await cloudJobs(cloud, token)).find((x) => x.id === lease.job.id);
      return j && /CHECK THIS ONE/.test(j.lastError ?? '') ? j : null;
    }, 'the restarted PC to report "check this one"');
    assert.equal(job.status, 'failed');
    await sleep(3000);
    assert.equal((await printer.history()).length, 0, 'the restarted PC printed a ticket it could not vouch for');
  });

  // ── 9. a printer that is off: nothing was sent, so it is safe to try again ─
  test('a switched-off printer is retried by itself and the ticket still comes out exactly once', async (t) => {
    const printer = await new FakePrinter().start();
    t.after(() => printer.stop());
    const { cloud, token, item } = await cloudWithMenu(t, { AGENT_RETRY_AFTER_MS: '500' });
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();
    assertOk(await pairPc(cloud, token, pc), 'pair the PC');
    await setPcPrinter(pc, (await pcAdmin(pc)).token, printer);

    await printer.offline();
    await placeOrder(cloud, token, item);
    const failing = await waitFor(async () => {
      const j = (await cloudJobs(cloud, token)).find((x) => x.type === 'kot');
      return j && j.status === 'failed' && /refused|did not answer|reach/i.test(j.lastError ?? '') ? j : null;
    }, 'the cloud to show why the ticket is waiting');
    assert.doesNotMatch(failing.lastError, /CHECK THIS ONE/, 'a refused connection was treated as "maybe printed"');
    assert.equal((await printer.history()).length, 0);

    await printer.online();
    await waitFor(async () => (await printer.history()).length >= 1, 'the ticket after the printer came back');
    await sleep(3000);
    assert.equal((await printer.history()).length, 1, 'the ticket came out more than once');
    await waitFor(async () => (await cloudJobs(cloud, token)).find((x) => x.type === 'kot')?.status === 'done', 'the cloud to show the ticket as done');
  });

  // ── 10. the cloud is replaced while a ticket is waiting ────────────────────
  test('a ticket waiting for the shop PC survives the cloud being replaced', async (t) => {
    const printer = await new FakePrinter().start();
    t.after(() => printer.stop());
    const restaurantId = crypto.randomUUID();
    const first = new Cloud({ restaurantId });
    t.after(() => first.stop());
    await first.start();
    const a0 = await first.adminToken('0000');
    assertOk(await first.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a0.token), 'change the admin PIN');
    const token1 = (await first.adminToken('482115')).token;
    const cat = assertOk(await first.api('POST', '/api/menu/categories', { name: 'Breads' }, token1), 'add a category');
    const item = assertOk(await first.api('POST', '/api/menu/items', { categoryId: cat.id, name: 'Butter Naan', basePrice: 60, isVeg: true, cgstRate: 2.5, sgstRate: 2.5 }, token1), 'add an item');
    await placeOrder(first, token1, item);
    await first.stop();                            // the container is replaced; the ticket was never collected

    const second = new Cloud({ restaurantId });    // empty working copy, same PostgreSQL
    t.after(() => second.stop());
    await second.start();
    const token2 = (await second.adminToken('482115')).token;
    const waiting = (await cloudJobs(second, token2)).filter((j) => j.type === 'kot');
    assert.equal(waiting.length, 1, 'the waiting ticket was lost when the cloud was replaced');
    assert.equal(waiting[0].status, 'queued');

    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();
    assertOk(await pairPc(second, token2, pc), 'pair the PC');
    await setPcPrinter(pc, (await pcAdmin(pc)).token, printer);
    await waitFor(async () => (await printer.history()).length >= 1, 'the waiting ticket after the PC came online');
    await sleep(3000);
    assert.equal((await printer.history()).length, 1);
  });

  // ── 11. WhatsApp: the cloud queues, the agent sends once ───────────────────
  test('a WhatsApp message is queued by the cloud and handed to one agent once (the real sending is NOT tested here)', async (t) => {
    const { cloud, token, item } = await cloudWithMenu(t);
    const dev = await rawDevice(cloud, token, 'WhatsApp PC');
    const order = await placeOrder(cloud, token, item);
    const bill = assertOk(await cloud.api('POST', '/api/bills', { orderId: order.id, customerMobile: '9876543210' }, token), 'make the bill');

    const lease = assertOk(await dev.lease(['whatsapp']), 'ask for a message');
    assert.ok(lease.job, 'no WhatsApp message was queued for the bill');
    assert.equal(lease.job.kind, 'whatsapp');
    assert.match(lease.job.text, new RegExp(bill.billNumber), 'the message does not show the bill number');
    assert.equal(lease.job.mobile, '9876543210');
    assert.equal((await dev.lease(['whatsapp'])).body.job, null, 'the same message was offered twice');

    assert.equal((await dev.call(`/api/agent/jobs/whatsapp/${lease.job.id}/start`)).status, 200);
    assert.equal((await dev.call(`/api/agent/jobs/whatsapp/${lease.job.id}/done`)).status, 200);
    const row = await waitFor(async () => {
      const r = await psql(`SELECT data FROM entities WHERE entity_type='whatsapp_message' AND entity_id='${lease.job.id}'`);
      return r.rows[0]?.data?.status === 'sent' ? r.rows[0].data : null;
    }, 'PostgreSQL to show the message as sent');
    assert.equal(row.agent_state, '');
  });

  // ── 12. owner controls ─────────────────────────────────────────────────────
  test('only an admin can make a pairing code, and a removed PC stops working at once', async (t) => {
    const { cloud, token } = await cloudWithMenu(t);
    // a waiter cannot make codes
    const waiter = assertOk(await cloud.api('POST', '/api/auth/users', { name: 'Ravi', role: 'waiter', pin: '246810' }, token), 'add a waiter');
    const w = await cloud.api('POST', '/api/auth/login', { userId: waiter.id, pin: '246810' });
    assertOk(w, 'log in as the waiter');
    assert.equal((await cloud.api('POST', '/api/standby/pairing-codes', null, w.body.token)).status, 403);
    assert.equal((await cloud.api('POST', '/api/standby/pairing-codes')).status, 401);

    const dev = await rawDevice(cloud, token, 'Will be removed');
    assert.equal((await fetch(cloud.url('/api/standby/ping'), { headers: { authorization: `Bearer ${dev.token}` } })).status, 200);
    const list = assertOk(await cloud.api('GET', '/api/standby/devices', null, token), 'list the PCs');
    assert.equal(list.filter((d) => !d.revoked).length, 1);
    assertOk(await cloud.api('DELETE', `/api/standby/devices/${dev.deviceRef}`, null, token), 'remove the PC');
    assert.equal((await fetch(cloud.url('/api/standby/ping'), { headers: { authorization: `Bearer ${dev.token}` } })).status, 401, 'a removed PC can still talk to the cloud');
    assert.equal((await dev.lease(['print'])).status, 401);

    // the PC's own routes do not exist on the cloud
    assert.equal((await cloud.api('GET', '/api/standby-pc', null, token)).status, 404);
  });
});
