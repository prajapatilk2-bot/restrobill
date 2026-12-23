/**
 * Stage E: what a real deployment needs - the setup key, a lost PIN secret, the settings render.yaml asks for.
 * The server tests need TEST_DATABASE_URL (a PostgreSQL these tests may fill); the render.yaml and address tests do not.
 * Honest limit: this proves the SERVER side. Real Render and Neon are NOT touched here.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Cloud, Pc, SETUP_KEY, PEPPER, assertOk, psql } = require('./rig');

const describeDb = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const ROOT = path.join(__dirname, '..', '..', '..');

// ── render.yaml: the settings the owner will be asked for ──────────────────────
describe('render.yaml', () => {
  // Windows checks files out with \r\n line endings; the reader below must not care
  const text = fs.readFileSync(path.join(ROOT, 'render.yaml'), 'utf8').replace(/\r\n/g, '\n');
  // tiny reader for the "- key: NAME" blocks
  const vars = {};
  for (const m of text.matchAll(/- key: (\w+)\n\s+(sync: false|generateValue: true|value: ([^\n]+))/g)) {
    vars[m[1]] = m[2].startsWith('sync') ? 'ask' : m[2].startsWith('generate') ? 'generated' : m[3].replace(/^"|"$/g, '').trim();
  }

  test('deploys the FULL app (apps/server) as the cloud, not only the old owner-view copy', () => {
    assert.match(text, /apps\/server\/dist\/main\.js/, 'the start command must run apps/server');
    assert.match(text, /@restrobill\/web.*build|--filter @restrobill\/web build/s, 'the screens must be built');
    assert.doesNotMatch(text, /apps\/cloud\/dist\/main\.js/, 'the old owner-view program must not be what runs');
    assert.equal(vars.RESTROBILL_ROLE, 'cloud');
    assert.match(text, /healthCheckPath: \/api\/healthz/);
    assert.match(text, /region: singapore/);
    assert.match(text, /autoDeploy: false/, 'a live restaurant must not redeploy by itself on every change');
  });

  test('the owner types DATABASE_URL and PIN_PEPPER; Render makes JWT_SECRET and SETUP_KEY; nothing secret is written in the file', () => {
    assert.equal(vars.DATABASE_URL, 'ask');
    assert.equal(vars.PIN_PEPPER, 'ask');
    assert.equal(vars.JWT_SECRET, 'generated');
    assert.equal(vars.SETUP_KEY, 'generated');
    for (const [k, v] of Object.entries(vars)) {
      if (['ask', 'generated'].includes(v)) continue;
      assert.doesNotMatch(k, /SECRET|KEY|PEPPER|PASSWORD|TOKEN|URL/i, `${k} looks secret but has a value written in render.yaml`);
    }
    assert.doesNotMatch(text, /postgres(ql)?:\/\//i, 'a database address must never be written in the file');
  });

  test('the guide names every setting that render.yaml asks for', () => {
    const guide = fs.readFileSync(path.join(ROOT, 'docs', 'DEPLOY_CLOUD.md'), 'utf8').replace(/\r\n/g, '\n');
    for (const k of ['DATABASE_URL', 'JWT_SECRET', 'PIN_PEPPER', 'SETUP_KEY', 'RESET_STAFF_PINS']) {
      assert.ok(guide.includes(k), `docs/DEPLOY_CLOUD.md does not mention ${k}`);
    }
  });
});

describe('the Neon address', () => {
  const { cleanConnectionString } = require('../dist/cloud/safe-store');
  test('channel_binding (which the driver cannot do) is removed, encryption stays', () => {
    const out = cleanConnectionString('postgresql://u:p@ep-x-pooler.ap-southeast-1.aws.neon.tech/db?sslmode=require&channel_binding=require');
    assert.doesNotMatch(out, /channel_binding/);
    assert.match(out, /sslmode=require/);
    assert.match(out, /u:p@ep-x-pooler/);
  });
  test('a plain local address is left alone', () => {
    assert.equal(cleanConnectionString('postgres://rb@127.0.0.1:5432/rb'), 'postgres://rb@127.0.0.1:5432/rb');
  });
});

describeDb('stage E: the first login on the cloud', () => {
  const login = (node, userId, pin, setupKey) => node.api('POST', '/api/auth/login', setupKey ? { userId, pin, setupKey } : { userId, pin });

  test('the default PIN alone is not enough on the internet: the setup key is needed, once', async (t) => {
    const cloud = new Cloud({});
    t.after(() => cloud.stop());
    await cloud.start();
    const users = (await cloud.api('GET', '/api/auth/users')).body;
    const admin = users.find((u) => u.role === 'admin');

    assert.equal((await cloud.api('GET', '/api/setup/info')).body.setupKeyRequired, true, 'the login screen is not told to ask for the key');
    const none = await login(cloud, admin.id, '0000');
    assert.equal(none.status, 401, `0000 without the key got in: ${JSON.stringify(none.body)}`);
    assert.match(none.body.message, /setup key/i);
    assert.equal((await login(cloud, admin.id, '0000', 'wrong-key-wrong-key-wrong-key-12')).status, 401);
    const ok = await login(cloud, admin.id, '0000', SETUP_KEY);
    assertOk(ok, 'log in with the setup key');
    assert.equal(ok.body.requirePinChange, true);

    // after the owner has chosen a PIN the key is never asked again
    assertOk(await cloud.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, ok.body.token), 'change the PIN');
    assert.equal((await cloud.api('GET', '/api/setup/info')).body.setupKeyRequired, false);
    assertOk(await login(cloud, admin.id, '482115'), 'log in without the key');
    assert.ok((await login(cloud, admin.id, '0000', SETUP_KEY)).status >= 400, 'the default PIN works again after it was changed');

    // staff made by the admin log in normally (their PIN was set by the admin, no key)
    const token = (await login(cloud, admin.id, '482115')).body.token;
    const w = assertOk(await cloud.api('POST', '/api/auth/users', { name: 'Ravi', role: 'waiter', pin: '111111' }, token), 'add a waiter');
    assertOk(await login(cloud, w.id, '111111'), 'the new waiter logs in without a key');
  });

  test('a cloud started WITHOUT a setup key refuses the default PIN and says what to do', async (t) => {
    const cloud = new Cloud({ env: { SETUP_KEY: '' } });
    t.after(() => cloud.stop());
    await cloud.start();
    const admin = (await cloud.api('GET', '/api/auth/users')).body.find((u) => u.role === 'admin');
    const r = await login(cloud, admin.id, '0000', 'anything-at-all-anything-at-all-1');
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.match(r.body.message, /SETUP_KEY/);
  });

  test('a billing PC is not affected: the default PIN still works there with no key', async (t) => {
    const pc = new Pc();
    t.after(() => pc.stop());
    await pc.start();
    const admin = (await pc.api('GET', '/api/auth/users')).body.find((u) => u.role === 'admin');
    assertOk(await login(pc, admin.id, '0000'), 'log in on the PC');
    assert.equal((await pc.api('GET', '/api/setup/info')).body.setupKeyRequired, false);
  });
});

describeDb('stage E: starting the cloud safely', () => {
  test('a weak login secret is refused', async (t) => {
    const cloud = new Cloud({ env: { JWT_SECRET: 'too-short' } });
    t.after(() => cloud.stop());
    let err = null;
    try { await cloud.start(); } catch (e) { err = e; }
    assert.ok(err, 'the cloud started with a 9-character login secret');
    assert.match(cloud.log.join(''), /JWT_SECRET/);
  });

  test('RESTAURANT_ID can be left out: one cloud serves one restaurant', async (t) => {
    const cloud = new Cloud({ restaurantId: '' });
    t.after(() => cloud.stop());
    await cloud.start();
    const a = await cloud.adminToken('0000');
    assertOk(await cloud.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a.token), 'change the PIN');
    assertOk(await cloud.api('POST', '/api/menu/categories', { name: 'Default id' }, (await cloud.adminToken('482115')).token), 'add a category');
    const r = await psql("SELECT count(*)::int n FROM entities WHERE restaurant_id='00000000-0000-4000-8000-000000000001' AND data->>'name'='Default id'");
    assert.equal(r.rows[0].n, 1);
  });
});

describeDb('stage E: the PIN secret is lost', () => {
  test('the cloud will NOT start with a different secret, says why, and offers the way out', async (t) => {
    const id = require('crypto').randomUUID();
    const a = new Cloud({ restaurantId: id });
    t.after(() => a.stop());
    await a.start();
    const adm = await a.adminToken('0000');
    assertOk(await a.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, adm.token), 'change the PIN');
    await a.stop();

    const wrong = new Cloud({ restaurantId: id, env: { PIN_PEPPER: 'a-completely-different-secret-1234567890' } });
    t.after(() => wrong.stop());
    let err = null;
    try { await wrong.start(); } catch (e) { err = e; }
    assert.ok(err, 'the cloud started with a secret that cannot open the stored PINs');
    const log = wrong.log.join('');
    assert.match(log, /PIN_PEPPER/);
    assert.match(log, /RESET_STAFF_PINS/, 'the message does not tell the owner the way out');
  });

  test('RESET_STAFF_PINS=yes with a NEW secret: data is kept, every PIN is reset, the admin is back to 0000 behind the setup key', async (t) => {
    const id = require('crypto').randomUUID();
    const NEW = 'my-brand-new-pin-secret-9876543210';
    const a = new Cloud({ restaurantId: id });
    t.after(() => a.stop());
    await a.start();
    const adm = await a.adminToken('0000');
    assertOk(await a.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, adm.token), 'change the PIN');
    const tok = (await a.adminToken('482115')).token;
    assertOk(await a.api('POST', '/api/menu/categories', { name: 'Kept After Reset' }, tok), 'add a category');
    const waiter = assertOk(await a.api('POST', '/api/auth/users', { name: 'Ravi', role: 'waiter', pin: '111111' }, tok), 'add a waiter');
    await a.stop();

    const b = new Cloud({ restaurantId: id, env: { PIN_PEPPER: NEW, RESET_STAFF_PINS: 'yes' } });
    t.after(() => b.stop());
    await b.start();
    const login = (n, userId, pin, k) => n.api('POST', '/api/auth/login', k ? { userId, pin, setupKey: k } : { userId, pin });
    assert.ok((await login(b, adm.adminId, '482115')).status >= 400, 'the old admin PIN still works after a reset');
    assert.ok((await login(b, waiter.id, '111111')).status >= 400, 'the old waiter PIN still works after a reset');
    assert.ok((await login(b, adm.adminId, '0000')).status >= 400, '0000 works WITHOUT the setup key after a reset');
    const back = await login(b, adm.adminId, '0000', SETUP_KEY);
    assertOk(back, 'log in with 0000 + setup key');
    assert.equal(back.body.requirePinChange, true);
    // the restaurant's data is untouched
    assert.ok(assertOk(await b.api('GET', '/api/menu/categories', null, back.body.token), 'read the menu').some((c) => c.name === 'Kept After Reset'));
    // the owner sets a new admin PIN and a new PIN for the waiter
    assertOk(await b.api('PATCH', '/api/auth/me/pin', { newPin: '555555' }, back.body.token), 'set a new admin PIN');
    const t2 = (await login(b, adm.adminId, '555555')).body.token;
    assertOk(await b.api('PATCH', `/api/auth/users/${waiter.id}/pin`, { newPin: '222222' }, t2), 'give the waiter a new PIN');
    await b.stop();

    // later restarts: the flag is still on, but the secret is the right one now, so nothing is reset again
    const c = new Cloud({ restaurantId: id, env: { PIN_PEPPER: NEW, RESET_STAFF_PINS: 'yes' } });
    t.after(() => c.stop());
    await c.start();
    assertOk(await login(c, adm.adminId, '555555'), 'the new admin PIN did not survive a restart');
    assertOk(await login(c, waiter.id, '222222'), 'the waiter new PIN did not survive a restart');
  });
});
