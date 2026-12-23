/**
 * Stage B: the cloud is PRIMARY.
 *
 * These run the REAL built server as a child process, in cloud mode, against a
 * REAL PostgreSQL. Set TEST_DATABASE_URL to a database this test may wipe.
 * Without it the whole file is skipped, so the normal unit-test run is unaffected.
 *
 * Honest limit, repeated in the report: this is a local PostgreSQL, not Neon,
 * and a local process, not Render. Sleep/wake, TLS and pooler behaviour of the
 * real services are only proved in stage E, with the owner.
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');

const DB_URL = process.env.TEST_DATABASE_URL;
const SERVER = path.join(__dirname, '..', 'dist', 'main.js');
const PEPPER = 'test-pepper-not-a-real-secret-0123456789';
const SETUP_KEY = 'test-setup-key-not-a-real-secret-abcdef';

const describeIf = DB_URL ? describe : describe.skip;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Accepts any success code: the app answers 200 for some writes and 201 for others. */
function assertOk(res, what) {
  assert.ok(
    res.status >= 200 && res.status < 300,
    `could not ${what}: HTTP ${res.status} ${JSON.stringify(res.body)}`,
  );
  return res.body;
}

/** One running cloud: its own working copy, its own port, shared PostgreSQL. */
class Cloud {
  constructor(opts) {
    this.restaurantId = opts.restaurantId;
    this.dataDir = opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'rb-cloud-'));
    this.databaseUrl = opts.databaseUrl ?? DB_URL;
    this.proc = null;
    this.log = [];
  }

  async start() {
    this.port = await freePort();
    this.proc = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        RESTROBILL_ROLE: 'cloud',
        DATABASE_URL: this.databaseUrl,
        RESTAURANT_ID: this.restaurantId,
        PIN_PEPPER: PEPPER,
        SETUP_KEY,
        DATA_DIR: this.dataDir,
        PORT: String(this.port),
        JWT_SECRET: crypto.randomBytes(32).toString('hex'),
        NODE_ENV: 'test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const grab = (b) => this.log.push(b.toString());
    this.proc.stdout.on('data', grab);
    this.proc.stderr.on('data', grab);

    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (this.proc.exitCode !== null) {
        throw new Error(`The cloud exited with code ${this.proc.exitCode}:\n${this.log.join('')}`);
      }
      try {
        const r = await fetch(`http://127.0.0.1:${this.port}/api/status`);
        if (r.ok) return this;
      } catch { /* not up yet */ }
      await sleep(250);
    }
    throw new Error(`The cloud did not start in time:\n${this.log.join('')}`);
  }

  /** Stops the process the way a container replacement would. */
  async stop() {
    // A process killed by a signal has exitCode === null but signalCode set, so
    // both must be checked or a second stop() waits for an 'exit' that already
    // happened and the test hangs for ever.
    if (!this.proc || this.proc.exitCode !== null || this.proc.signalCode !== null) return;
    const ended = new Promise((r) => this.proc.once('exit', r));
    this.proc.kill('SIGKILL');
    await ended;
  }

  url(p) { return `http://127.0.0.1:${this.port}${p}`; }

  async api(method, p, body, token) {
    const res = await fetch(this.url(p), {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    const text = await res.text();
    if (text) { try { json = JSON.parse(text); } catch { json = { raw: text }; } }
    return { status: res.status, body: json };
  }

  async adminToken(pin) {
    const users = await this.api('GET', '/api/auth/users');
    const admin = users.body.find((u) => u.role === 'admin');
    const r = await this.api('POST', '/api/auth/login', { userId: admin.id, pin, setupKey: SETUP_KEY });
    assertOk(r, 'log in as the admin');
    return { token: r.body.token, adminId: admin.id };
  }
}

async function psql(sql, url = DB_URL) {
  const { Client } = require(require.resolve('pg', { paths: [path.join(__dirname, '..')] }));
  const c = new Client({ connectionString: url });
  await c.connect();
  try { return await c.query(sql); } finally { await c.end(); }
}

describeIf('stage B: the cloud is primary', () => {
  let restaurantId;

  before(async () => {
    assert.ok(fs.existsSync(SERVER), 'build the server first (pnpm --filter @restrobill/server build)');
    restaurantId = crypto.randomUUID();
  });

  // ── 1. a normal day, and everything is in PostgreSQL ──────────────────────
  test('a normal day of work is durable in PostgreSQL, not just in the container', async (t) => {
    const cloud = new Cloud({ restaurantId });
    t.after(() => cloud.stop());
    await cloud.start();

    const { token, adminId } = await cloud.adminToken('0000');

    // The owner changes the admin PIN away from the default, as the wizard forces.
    const pinChange = await cloud.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, token);
    assert.equal(pinChange.status, 200, JSON.stringify(pinChange.body));

    const cat = await cloud.api('POST', '/api/menu/categories', { name: 'Breads' }, token);
    assertOk(cat, 'write to the cloud');

    const item = await cloud.api('POST', '/api/menu/items', {
      categoryId: cat.body.id, name: 'Butter Naan', basePrice: 60, isVeg: true, cgstRate: 2.5, sgstRate: 2.5,
    }, token);
    assertOk(item, 'write to the cloud');

    // Everything above answered 2xx, so PostgreSQL must already hold it.
    const rows = await psql(
      `SELECT entity_type, data->>'name' AS name FROM entities
        WHERE restaurant_id = '${restaurantId}' AND deleted = false
        ORDER BY entity_type`,
    );
    const types = rows.rows.map((r) => r.entity_type);
    assert.ok(types.includes('menu_category'), `menu_category missing from PostgreSQL: ${types}`);
    assert.ok(types.includes('menu_item'), `menu_item missing from PostgreSQL: ${types}`);
    assert.ok(
      rows.rows.some((r) => r.name === 'Butter Naan'),
      'the item the cloud answered 201 for is not in PostgreSQL',
    );

    // The staff PIN is stored too - encrypted, never in the clear.
    const pins = await psql(
      `SELECT user_id, sealed FROM staff_pin_verifiers WHERE restaurant_id = '${restaurantId}'`,
    );
    assert.ok(pins.rows.length >= 1, 'no staff PIN was stored');
    const sealed = pins.rows.find((r) => r.user_id === adminId).sealed;
    assert.match(sealed, /^v1\./, 'the stored PIN is not in the sealed format');
    assert.ok(!sealed.includes('$2'), 'the bcrypt hash was stored in the clear');
  });

  // ── 2. the container is replaced and nothing is lost ──────────────────────
  test('a cloud restart with an empty working copy loses nothing', async (t) => {
    // Its own restaurant, so this test stands on its own.
    const id = crypto.randomUUID();
    const first = new Cloud({ restaurantId: id });
    t.after(() => first.stop());
    await first.start();
    const { token } = await first.adminToken('0000');
    assertOk(await first.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, token), 'change the admin PIN');

    const tok = (await first.adminToken('482115')).token;
    const cat = assertOk(await first.api('POST', '/api/menu/categories', { name: 'Breads' }, tok), 'add a category');
    const item = assertOk(await first.api('POST', '/api/menu/items', {
      categoryId: cat.id, name: 'Butter Naan', basePrice: 60, isVeg: true, cgstRate: 2.5, sgstRate: 2.5,
    }, tok), 'add a menu item');
    const table = assertOk(await first.api('POST', '/api/tables', { name: 'T1', capacity: 4 }, tok), 'add a table');

    const order = assertOk(await first.api('POST', '/api/orders', {
      idempotencyKey: crypto.randomUUID(),
      orderType: 'dine_in',
      tableId: table.id,
      items: [{ menuItemId: item.id, qty: 2 }],
    }, tok), 'place an order');

    const bill = assertOk(await first.api('POST', '/api/bills', { orderId: order.id }, tok), 'make the bill');
    const billNumber = bill.billNumber;

    // Bill numbers carry the cloud's series letter so the standby PC can never
    // produce the same number.
    assert.match(billNumber, /^INV-C-/, `expected a C series bill number, got ${billNumber}`);

    // The container is replaced: process killed, working copy thrown away.
    await first.stop();
    const second = new Cloud({ restaurantId: id });
    t.after(() => second.stop());
    await second.start();

    // The PIN set before the restart still works. This is what proves the
    // encrypted PIN made the trip - and that the admin was NOT reset to 0000.
    const users = await second.api('GET', '/api/auth/users');
    const admin = users.body.find((u) => u.role === 'admin');
    const stillDefault = await second.api('POST', '/api/auth/login', { userId: admin.id, pin: '0000' });
    assert.ok(stillDefault.status >= 400, 'the admin PIN was reset to the default by the restart');

    // The admin already changed the default PIN, so the first-run wizard and the "change your PIN" screen must not come back.
    const info = await second.api('GET', '/api/setup/info');
    assert.equal(info.body.needsSetup, false, 'the first-run wizard came back after the restart');
    const relogin = await second.api('POST', '/api/auth/login', { userId: admin.id, pin: '482115' });
    assert.equal(relogin.body.requirePinChange, false, 'the admin was asked to change the PIN again after the restart');

    const tok2 = (await second.adminToken('482115')).token;

    const bills = await second.api('GET', '/api/bills', null, tok2);
    assert.ok(
      bills.body.some((b) => b.billNumber === billNumber),
      `the bill made before the restart is gone: ${JSON.stringify(bills.body)}`,
    );

    const tables2 = await second.api('GET', '/api/tables', null, tok2);
    assert.ok(tables2.body.some((x) => x.name === 'T1'), 'the table is gone after the restart');

    const menu2 = await second.api('GET', '/api/menu/items', null, tok2);
    assert.ok(menu2.body.some((i) => i.name === 'Butter Naan'), 'the menu item is gone after the restart');

    // The order and its two naans came back, not just the bill total.
    const orders2 = await second.api('GET', `/api/orders/${order.id}`, null, tok2);
    assert.equal(orders2.status, 200, `the order is gone after the restart: ${JSON.stringify(orders2.body)}`);
    assert.equal(orders2.body.items.length, 1, 'the order lost its items');
    assert.equal(orders2.body.items[0].quantity, 2, 'the order item lost its quantity');
  });

  // ── 3. PostgreSQL unreachable: refused, never silently "saved" ────────────
  test('a cloud whose safe store is unreachable refuses to start', async (t) => {
    // Port 1 is privileged and outside the range freePort() hands out, so no
    // other cloud in this suite can ever bind it: the connection is always
    // refused, which is the point of this test.
    const deadPort = 1;
    const cloudId = crypto.randomUUID();

    // First bring one up properly so there is an admin to log in with.
    const warm = new Cloud({ restaurantId: cloudId });
    t.after(() => warm.stop());
    await warm.start();
    const { token } = await warm.adminToken('0000');
    const dataDir = warm.dataDir;
    await warm.stop();

    // Same working copy, but the safe store is now unreachable.
    const broken = new Cloud({
      restaurantId: cloudId,
      dataDir,
      databaseUrl: `postgres://rb@127.0.0.1:${deadPort}/nothing`,
    });
    t.after(() => broken.stop());

    // A cloud that cannot reach its safe store must refuse to come up at all,
    // rather than start taking orders it has no way to keep.
    let startError = null;
    try { await broken.start(); } catch (e) { startError = e; }
    assert.ok(startError, 'the cloud started even though its safe store was unreachable');
    assert.match(
      broken.log.join(''),
      /safe store|PostgreSQL|ECONNREFUSED/i,
      `the log should say the safe store was the problem:\n${broken.log.join('').slice(-800)}`,
    );
    void token;
  });

  // ── 3b. PostgreSQL disappears WHILE the cloud is running ──────────────────
  test('when PostgreSQL goes away mid-service the order is refused (503), never reported as saved, and a retry makes exactly one', async (t) => {
    const id = crypto.randomUUID();
    const cloud = new Cloud({ restaurantId: id });
    t.after(() => cloud.stop());
    await cloud.start();
    const { token } = await cloud.adminToken('0000');

    const cat = assertOk(await cloud.api('POST', '/api/menu/categories', { name: 'Curries' }, token), 'add a category');
    const item = assertOk(await cloud.api('POST', '/api/menu/items', {
      categoryId: cat.id, name: 'Dal Tadka', basePrice: 180, isVeg: true, cgstRate: 2.5, sgstRate: 2.5,
    }, token), 'add a menu item');

    // Cut the database off the way a network failure or a Neon outage would:
    // refuse new connections and drop the ones the cloud already holds.
    const u = new URL(DB_URL);
    const dbName = decodeURIComponent(u.pathname.slice(1));
    u.pathname = '/postgres';
    const adminUrl = u.toString();
    const cut = async () => {
      await psql(`ALTER DATABASE "${dbName}" WITH ALLOW_CONNECTIONS false`, adminUrl);
      await psql(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`,
        adminUrl,
      );
    };
    const restore = () => psql(`ALTER DATABASE "${dbName}" WITH ALLOW_CONNECTIONS true`, adminUrl);

    const payload = {
      idempotencyKey: crypto.randomUUID(),
      orderType: 'takeaway',
      items: [{ menuItemId: item.id, qty: 1 }],
    };

    await cut();
    let during;
    try {
      during = await cloud.api('POST', '/api/orders', payload, token);
    } finally {
      await restore();
    }

    // THE guarantee: the cashier is not told "saved".
    assert.equal(during.status, 503, `expected 503 "not saved", got ${during.status} ${JSON.stringify(during.body)}`);
    assert.equal(during.body.error, 'not_saved', JSON.stringify(during.body));
    assert.match(during.body.message, /NOT saved/, 'the message must say plainly that it was not saved');

    // The cashier presses "Send Order" again with the same idempotency key.
    const retry = await cloud.api('POST', '/api/orders', payload, token);
    assertOk(retry, 'place the order again after the connection came back');

    const n = await psql(
      `SELECT count(*)::int AS n FROM entities
        WHERE restaurant_id = '${id}' AND entity_type = 'order' AND deleted = false`,
    );
    assert.equal(n.rows[0].n, 1, 'the retry did not end in exactly one order in PostgreSQL');

    // And it is really the order the cashier sent, with its items.
    const orderRow = await psql(
      `SELECT data FROM entities WHERE restaurant_id = '${id}' AND entity_type = 'order'`,
    );
    assert.equal(orderRow.rows[0].data.items.length, 1, 'the stored order lost its items');
  });

  // ── 4. one restaurant can never see another's rows ────────────────────────
  test('a second restaurant on the same PostgreSQL sees only its own data', async (t) => {
    const otherId = crypto.randomUUID();
    const other = new Cloud({ restaurantId: otherId });
    t.after(() => other.stop());
    await other.start();

    const { token } = await other.adminToken('0000');
    const menu = await other.api('GET', '/api/menu/items', null, token);
    assert.deepEqual(menu.body, [], 'the new restaurant can see the first restaurant\'s menu');

    const cat = await other.api('POST', '/api/menu/categories', { name: 'Other Shop Only' }, token);
    assertOk(cat, 'write to the cloud');

    const mine = await psql(
      `SELECT count(*)::int AS n FROM entities
        WHERE restaurant_id = '${restaurantId}' AND data->>'name' = 'Other Shop Only'`,
    );
    assert.equal(mine.rows[0].n, 0, 'the second restaurant wrote into the first restaurant\'s rows');

    const theirs = await psql(
      `SELECT count(*)::int AS n FROM entities
        WHERE restaurant_id = '${otherId}' AND data->>'name' = 'Other Shop Only'`,
    );
    assert.equal(theirs.rows[0].n, 1, 'the second restaurant\'s own row is missing');
  });

  // ── 4b. a file restore would be silently undone, so it is refused ─────────
  test('a file restore is refused on the cloud (it would be undone at the next start)', async (t) => {
    const cloud = new Cloud({ restaurantId: crypto.randomUUID() });
    t.after(() => cloud.stop());
    await cloud.start();
    const { token } = await cloud.adminToken('0000');

    const made = assertOk(await cloud.api('POST', '/api/system/backups', {}, token), 'make a backup');
    const name = made.name ?? made.backup?.name;
    assert.ok(name, `no backup name came back: ${JSON.stringify(made)}`);

    const r = await cloud.api('POST', '/api/system/backups/restore', { name }, token);
    assert.equal(r.status, 400, `expected a refusal, got ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(String(r.body.message), /cloud database/i, 'the refusal must say why, in plain words');
    assert.match(String(r.body.message), /Nothing was changed/i);
    // And the cloud is still up and answering.
    assert.equal((await cloud.api('GET', '/api/status')).status, 200);
  });

  // ── 5. the same order sent twice stays one order ──────────────────────────
  test('sending the same order twice creates it once', async (t) => {
    const id = crypto.randomUUID();
    const cloud = new Cloud({ restaurantId: id });
    t.after(() => cloud.stop());
    await cloud.start();
    const { token } = await cloud.adminToken('0000');

    const cat = await cloud.api('POST', '/api/menu/categories', { name: 'Rice' }, token);
    const item = await cloud.api('POST', '/api/menu/items', {
      categoryId: cat.body.id, name: 'Jeera Rice', basePrice: 120, isVeg: true, cgstRate: 2.5, sgstRate: 2.5,
    }, token);
    const payload = {
      idempotencyKey: crypto.randomUUID(),
      orderType: 'takeaway',
      items: [{ menuItemId: item.body.id, qty: 1 }],
    };
    const a = await cloud.api('POST', '/api/orders', payload, token);
    const b = await cloud.api('POST', '/api/orders', payload, token);
    assertOk(a, 'write to the cloud');
    assert.equal(a.body.id, b.body.id, 'the retry created a second order');

    const n = await psql(
      `SELECT count(*)::int AS n FROM entities
        WHERE restaurant_id = '${id}' AND entity_type = 'order' AND deleted = false`,
    );
    assert.equal(n.rows[0].n, 1, 'PostgreSQL holds more than one order for one idempotency key');
  });
});
