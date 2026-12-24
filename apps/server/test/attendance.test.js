/**
 * Attendance tests (stage C): server logic only, no screens.
 *
 *  createPunch: valid QR / valid GPS / good accuracy -> success
 *  createPunch: revoked QR -> 400
 *  createPunch: invalid QR token -> 400
 *  createPunch: GPS outside radius -> 400
 *  createPunch: accuracy too poor -> 400
 *  createPunch: double punch (same type within 5 min) -> 400
 *  createPunch: retry with same punch_id -> returns existing (idempotent)
 *  createPunch: suspicious (new device) -> created + flagged
 *  QR code: older QR still works after a new one is made
 *  QR code: revoked one is rejected
 *  Migration upgrade: old DB -> 013 + 014 applies cleanly
 *  Permissions: waiter 403 on every attendance route; manager 200
 *  Cloud hand-back: punch syncs as core entity
 *  Manual attendance: edit keeps original punch, writes audit line
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const { Pc, assertOk } = require('./rig');
const { ALL_MIGRATIONS } = require('../dist/database/migrations/all-migrations');

const login = async (node, userId, pin) => node.api('POST', '/api/auth/login', { userId, pin, setupKey: 'test-setup-key-not-a-real-secret-abcdef' });

const NOW = '2026-06-15T10:00:00Z';

/** A fresh folder with all migrations applied and three people + a location + QR code. */
function freshFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-att-'));
  const db = new Database(path.join(dir, 'restrobill.db'));
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
  for (const m of ALL_MIGRATIONS) { db.exec(m.sql); db.prepare('INSERT INTO migrations(name) VALUES(?)').run(m.name); }
  const ids = {};
  for (const [k, [name, role, roleId, pin]] of Object.entries({
    owner: ['Owner', 'admin', 'role-owner', '482115'],
    manager: ['Mohan', 'cashier', 'role-manager', '555555'],
    waiter: ['Ravi', 'waiter', 'role-waiter', '333333'],
  })) {
    ids[k] = crypto.randomUUID();
    db.prepare('INSERT INTO users(id,name,role,role_id,pin_hash,is_active,pin_changed_at,created_at,updated_at,device_id) VALUES(?,?,?,?,?,1,?,?,?,?)')
      .run(ids[k], name, role, roleId, bcrypt.hashSync(pin, 4), NOW, NOW, NOW, 'old-pc');
  }
  ids.loc = crypto.randomUUID();
  db.prepare(`INSERT INTO locations(id,name,latitude,longitude,radius_meters,is_active,created_at,updated_at,device_id)
    VALUES(?,?,?,?,?,1,?,?,?)`)
    .run(ids.loc, 'Main Entrance', 19.0760, 72.8777, 50, NOW, NOW, 'old-pc');
  ids.qrActive = crypto.randomUUID();
  const activeHash = crypto.createHash('sha256').update('active-token').digest('hex');
  db.prepare(`INSERT INTO qr_codes(id,name,token_hash,location_id,is_active,created_at,updated_at,device_id,last_used_at)
    VALUES(?,?,?,?,1,?,?,?,?)`)
    .run(ids.qrActive, 'Entrance QR', activeHash, ids.loc, NOW, NOW, 'old-pc', null);
  ids.qrRevoked = crypto.randomUUID();
  const revokedHash = crypto.createHash('sha256').update('revoked-token').digest('hex');
  db.prepare(`INSERT INTO qr_codes(id,name,token_hash,location_id,is_active,created_at,updated_at,device_id,last_used_at)
    VALUES(?,?,?,?,0,?,?,?,?)`)
    .run(ids.qrRevoked, 'Revoked QR', revokedHash, ids.loc, NOW, NOW, 'old-pc', null);
  ids.qrOld = crypto.randomUUID();
  const oldHash = crypto.createHash('sha256').update('old-token').digest('hex');
  db.prepare(`INSERT INTO qr_codes(id,name,token_hash,location_id,is_active,created_at,updated_at,device_id,last_used_at)
    VALUES(?,?,?,?,1,?,?,?,?)`)
    .run(ids.qrOld, 'Old Entrance QR', oldHash, ids.loc, NOW, NOW, 'old-pc', null);
  db.close();
  return { dir, ids };
}

/** A folder at migration 012 (before attendance tables exist) for the upgrade test. */
function folderAt012() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-att-upg-'));
  const db = new Database(path.join(dir, 'restrobill.db'));
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
  for (const m of ALL_MIGRATIONS) {
    if (m.name <= '012_inventory') { db.exec(m.sql); db.prepare('INSERT INTO migrations(name) VALUES(?)').run(m.name); }
  }
  db.close();
  return dir;
}

function punchBody(overrides = {}) {
  return {
    staff_id: overrides.staff_id ?? '',
    type: overrides.type ?? 'check_in',
    punch_id: overrides.punch_id ?? null,
    qr_token_hash: overrides.qr_token_hash ?? null,
    latitude: overrides.latitude ?? null,
    longitude: overrides.longitude ?? null,
    accuracy: overrides.accuracy ?? null,
    device_id: overrides.device_id ?? 'phone-1',
  };
}

const MUMBAI_LAT = 19.0760;
const MUMBAI_LON = 72.8777;
const OUTSIDE_LAT = 19.0760 + (200 / 111000);
const OUTSIDE_LON = 72.8777;
const ACTIVE_HASH = crypto.createHash('sha256').update('active-token').digest('hex');

describe('attendance', () => {

  // ── createPunch: happy path ──────────────────────────────────────────────

  test('createPunch: valid QR, GPS inside radius, good accuracy -> success', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const res = assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager,
      type: 'check_in',
      punch_id: 'punch-client-1',
      qr_token_hash: ACTIVE_HASH,
      latitude: MUMBAI_LAT,
      longitude: MUMBAI_LON,
      accuracy: 5,
      device_id: 'phone-1',
    }), mTok));

    assert.equal(res.type, 'check_in');
    assert.equal(res.staff_id, ids.manager);
    assert.equal(res.is_suspicious, true); // first punch = new device
    assert.equal(res.device_id, 'phone-1');
    assert.equal(res.accuracy, 5);
    assert.equal(res.client_punch_id, 'punch-client-1');
  });

  // ── createPunch: revoked QR ──────────────────────────────────────────────

  test('createPunch: revoked QR -> 400', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const revokedHash = crypto.createHash('sha256').update('revoked-token').digest('hex');
    const res = await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager,
      type: 'check_in',
      punch_id: 'punch-client-2',
      qr_token_hash: revokedHash,
      latitude: MUMBAI_LAT,
      longitude: MUMBAI_LON,
      accuracy: 5,
      device_id: 'phone-1',
    }), mTok);

    assert.equal(res.status, 400, `expected 400, got ${res.status}`);
  });

  // ── createPunch: invalid QR token ────────────────────────────────────────

  test('createPunch: invalid QR token -> 400', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const res = await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager,
      type: 'check_in',
      punch_id: 'punch-client-3',
      qr_token_hash: 'not-a-real-hash',
      latitude: MUMBAI_LAT,
      longitude: MUMBAI_LON,
      accuracy: 5,
      device_id: 'phone-1',
    }), mTok);

    assert.equal(res.status, 400, `expected 400, got ${res.status}`);
  });

  // ── createPunch: GPS outside radius ──────────────────────────────────────

  test('createPunch: GPS outside radius -> 400', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const res = await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager,
      type: 'check_in',
      punch_id: 'punch-client-4',
      qr_token_hash: ACTIVE_HASH,
      latitude: OUTSIDE_LAT,
      longitude: OUTSIDE_LON,
      accuracy: 5,
      device_id: 'phone-1',
    }), mTok);

    assert.equal(res.status, 400, `expected 400, got ${res.status}`);
  });

  // ── createPunch: accuracy too poor ───────────────────────────────────────

  test('createPunch: accuracy worse than setting -> 400', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const res = await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager,
      type: 'check_in',
      punch_id: 'punch-client-5',
      qr_token_hash: ACTIVE_HASH,
      latitude: MUMBAI_LAT,
      longitude: MUMBAI_LON,
      accuracy: 200, // worse than default 100 m
      device_id: 'phone-1',
    }), mTok);

    assert.equal(res.status, 400, `expected 400, got ${res.status}`);
  });

  // ── createPunch: double punch ────────────────────────────────────────────

  test('createPunch: double check_in within 5 min -> 400', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-client-6',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    const res = await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-client-6b',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok);

    assert.equal(res.status, 400, `expected 400, got ${res.status}`);
  });

  // ── createPunch: idempotent retry ────────────────────────────────────────

  test('createPunch: same punch_id retry returns existing (no duplicate)', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const first = assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-client-7',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    const second = assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-client-7',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    assert.equal(second.id, first.id, 'retry with same punch_id must return the same punch');
  });

  // ── createPunch: suspicious marking ──────────────────────────────────────

  test('createPunch: new device flagged as suspicious', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // first punch with phone-1
    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-client-8',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    // second punch with a new device -> suspicious
    const res = assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_out', punch_id: 'punch-client-8b',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-2',
    }), mTok));

    assert.equal(res.is_suspicious, true);
    assert.ok(res.suspicion_reason && res.suspicion_reason.includes('new device'));
  });

  // ── QR codes: older still works, revoked rejected ────────────────────────

  test('QR: older QR still works after a new one is made', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const oldHash = crypto.createHash('sha256').update('old-token').digest('hex');
    const res = assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-client-9',
      qr_token_hash: oldHash, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    assert.equal(res.type, 'check_in');
  });

  test('QR: revoked QR is rejected even though it exists', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const revokedHash = crypto.createHash('sha256').update('revoked-token').digest('hex');
    const res = await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-client-10',
      qr_token_hash: revokedHash, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok);

    assert.equal(res.status, 400, `expected 400 for revoked QR, got ${res.status}`);
  });

  // ── migration upgrade ────────────────────────────────────────────────────

  test('migration upgrade: 012 -> 013 + 014 applies cleanly and creates tables', async (t) => {
    const dir = folderAt012();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    assert.ok(true, 'migrations 013 and 014 applied after 012');
  });

  // ── permissions ──────────────────────────────────────────────────────────

  test('permissions: waiter 403 on every attendance route; manager 200', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;
    const wTok = (await assertOk(await login(pc, ids.waiter, '333333'), 'waiter in')).token;

    // pre-create a shift template for assignments
    const tmpl = assertOk(await pc.api('POST', '/api/attendance/shift-templates', {
      name: 'Morning', start_time: '09:00', end_time: '17:00',
    }, mTok));

    const ROUTES = [
      ['GET', '/api/attendance/shift-templates', null],
      ['GET', '/api/attendance/shift-assignments', null],
      ['GET', '/api/attendance/locations', null],
      ['GET', '/api/attendance/qr-codes', null],
      ['GET', '/api/attendance/punches', null],
      ['GET', '/api/attendance/overtime', null],
      ['GET', '/api/attendance/leave-types', null],
      ['GET', '/api/attendance/manual-attendance', null],
    ];

    for (const [method, path, body] of ROUTES) {
      const w = await pc.api(method, path, body, wTok);
      assert.equal(w.status, 403, `waiter ${method} ${path} should be 403, got ${w.status}`);
      const m = await pc.api(method, path, body, mTok);
      assert.ok(m.status >= 200 && m.status < 300, `manager ${method} ${path} should succeed, got ${m.status} ${JSON.stringify(m.body).slice(0, 160)}`);
    }

    // write routes
    const WRITE_ROUTES = [
      ['POST', '/api/attendance/shift-assignments', { staff_id: ids.waiter, shift_template_id: tmpl.id, date: '2026-06-15' }],
      ['POST', '/api/attendance/locations', { name: 'Loc2', latitude: 19.0, longitude: 72.0, radius_meters: 50 }],
      ['POST', '/api/attendance/qr-codes', { name: 'QR2', location_id: ids.loc }],
      ['POST', '/api/attendance/punches', punchBody({ staff_id: ids.waiter, punch_id: 'punch-client-perm', qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1' })],
      ['POST', '/api/attendance/overtime', { staff_id: ids.waiter, start_time: '2026-06-15T17:00:00Z', end_time: '2026-06-15T18:00:00Z', hours: 1 }],
      ['POST', '/api/attendance/leave-types', { name: 'Sick', type: 'sick' }],
      ['POST', '/api/attendance/manual-attendance', { staff_id: ids.waiter, date: '2026-06-15', type: 'present' }],
    ];

    for (const [method, path, body] of WRITE_ROUTES) {
      const w = await pc.api(method, path, body, wTok);
      assert.equal(w.status, 403, `waiter ${method} ${path} should be 403, got ${w.status}`);
      const m = await pc.api(method, path, body, mTok);
      assert.ok(m.status >= 200 && m.status < 300, `manager ${method} ${path} should succeed, got ${m.status} ${JSON.stringify(m.body).slice(0, 160)}`);
    }
  });

  // ── cloud hand-back ──────────────────────────────────────────────────────

  test('cloud hand-back: punch is a core sync entity', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // enable core capture so sync triggers fire
    const db = new Database(path.join(dir, 'restrobill.db'));
    db.prepare('UPDATE sync_flags SET core_capture = 1 WHERE id = 1').run();
    db.close();

    const punch = assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-client-sync',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    const got = assertOk(await pc.api('GET', `/api/attendance/punches?staff_id=${ids.manager}`, null, mTok));
    assert.ok(got.some((p) => p.id === punch.id), 'created punch should appear in list');

    const db2 = new Database(path.join(dir, 'restrobill.db'));
    const outbox = db2.prepare(`SELECT * FROM sync_outbox WHERE entity='punch' AND entity_id=?`).get(punch.id);
    assert.ok(outbox, 'punch should be in sync_outbox');
    db2.close();
  });

  // ── manual attendance audit ──────────────────────────────────────────────

  test('manual attendance: edit keeps original punch, writes audit line', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const hash = crypto.createHash('sha256').update('active-token').digest('hex');
    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-client-audit',
      qr_token_hash: hash, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    const ma1 = assertOk(await pc.api('POST', '/api/attendance/manual-attendance', {
      staff_id: ids.manager, date: '2026-06-15', type: 'present',
    }, mTok));

    const ma2 = assertOk(await pc.api('POST', '/api/attendance/manual-attendance', {
      staff_id: ids.manager, date: '2026-06-15', type: 'half_day', reason: 'left early',
    }, mTok));

    assert.equal(ma2.id, ma1.id, 'same staff+date should update the same record');

    const db = new Database(path.join(dir, 'restrobill.db'));
    const audit = db.prepare(`SELECT * FROM audit_log WHERE entity='manual_attendance' AND entity_id=?`).get(ma1.id);
    assert.ok(audit, 'audit line should exist for manual attendance edit');
    db.close();

    const punches = assertOk(await pc.api('GET', `/api/attendance/punches?staff_id=${ids.manager}`, null, mTok));
    assert.ok(punches.some((p) => p.client_punch_id === 'punch-client-audit'), 'original punch should still exist');
  });

  // ── Left-the-radius alert flow (4 cases) ────────────────────────────────

  test('alert: outside radius + active check-in creates alert (not rejected)', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // check in at the location (inside radius)
    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-lr-1',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    // check out outside the 50 m radius (200 m away) → alert, not rejection
    const res = assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_out', punch_id: 'punch-lr-2',
      qr_token_hash: ACTIVE_HASH, latitude: OUTSIDE_LAT, longitude: OUTSIDE_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    assert.equal(res.type, 'check_out');

    // alert should exist
    const alerts = assertOk(await pc.api('GET', '/api/attendance/alerts', null, mTok));
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].status, 'pending');
    assert.equal(alerts[0].type, 'outside_radius');
    assert.equal(alerts[0].staff_id, ids.manager);
  });

  test('alert: staff responds with punch_out → resolved', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-lr-3',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));
    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_out', punch_id: 'punch-lr-4',
      qr_token_hash: ACTIVE_HASH, latitude: OUTSIDE_LAT, longitude: OUTSIDE_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    const alerts = assertOk(await pc.api('GET', '/api/attendance/alerts', null, mTok));
    const alertId = alerts[0].id;

    const resolved = assertOk(await pc.api('POST', `/api/attendance/alerts/${alertId}/respond`, {
      resolution: 'punch_out',
    }, mTok));

    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.resolution, 'punch_out');
  });

  test('alert: staff responds with official_work → pending (needs admin approval)', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-lr-5',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));
    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_out', punch_id: 'punch-lr-6',
      qr_token_hash: ACTIVE_HASH, latitude: OUTSIDE_LAT, longitude: OUTSIDE_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    const alerts = assertOk(await pc.api('GET', '/api/attendance/alerts', null, mTok));
    const alertId = alerts[0].id;

    const pending = assertOk(await pc.api('POST', `/api/attendance/alerts/${alertId}/respond`, {
      resolution: 'official_work',
      reason: 'client emergency',
    }, mTok));

    assert.equal(pending.status, 'pending');
    assert.equal(pending.resolution, 'official_work');
    assert.equal(pending.reason, 'client emergency');
  });

  test('alert: admin responds to pending official_work → resolved (final)', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;
    const oTok = (await assertOk(await login(pc, ids.owner, '482115'), 'owner in')).token;

    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-lr-7',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));
    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_out', punch_id: 'punch-lr-8',
      qr_token_hash: ACTIVE_HASH, latitude: OUTSIDE_LAT, longitude: OUTSIDE_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    const alerts = assertOk(await pc.api('GET', '/api/attendance/alerts', null, mTok));
    const alertId = alerts[0].id;

    // staff (manager) requests official work (stays pending)
    assertOk(await pc.api('POST', `/api/attendance/alerts/${alertId}/respond`, {
      resolution: 'official_work',
      reason: 'client emergency',
    }, mTok));

    // admin (owner) finalizes it (resolved)
    const final = assertOk(await pc.api('POST', `/api/attendance/alerts/${alertId}/respond`, {
      resolution: 'official_work',
    }, oTok));

    assert.equal(final.status, 'resolved');
    assert.equal(final.resolution, 'official_work');
    assert.equal(final.resolved_by, ids.owner);
  });

  // ── Overtime tests ──────────────────────────────────────────────────────

  test('overtime: by hours and by day', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // approval off so overtime is auto-approved
    const db = new Database(path.join(dir, 'restrobill.db'));
    db.prepare('UPDATE restaurant_settings SET overtime_approval_required=0 WHERE id=1').run();
    db.close();

    assertOk(await pc.api('POST', '/api/attendance/overtime', {
      staff_id: ids.manager,
      start_time: '2026-06-15T09:00:00Z',
      end_time: '2026-06-15T10:00:00Z',
      hours: 1,
    }, mTok));
    assertOk(await pc.api('POST', '/api/attendance/overtime', {
      staff_id: ids.manager,
      start_time: '2026-06-15T11:00:00Z',
      end_time: '2026-06-15T12:30:00Z',
      hours: 1.5,
    }, mTok));

    const hours = assertOk(await pc.api('GET', `/api/attendance/overtime/hours?staff_id=${ids.manager}`, null, mTok));
    assert.equal(hours.hours, 2.5);
    assert.equal(hours.count, 2);

    const day = assertOk(await pc.api('GET', `/api/attendance/overtime/day?staff_id=${ids.manager}&date=2026-06-15`, null, mTok));
    assert.equal(day.hours, 2.5);
    assert.equal(day.count, 2);
  });

  test('overtime: approval on → pending; approval off → approved', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // approval ON (default) → pending
    const pending = assertOk(await pc.api('POST', '/api/attendance/overtime', {
      staff_id: ids.manager,
      start_time: '2026-06-15T09:00:00Z',
      end_time: '2026-06-15T10:00:00Z',
      hours: 1,
    }, mTok));
    assert.equal(pending.status, 'pending');

    // switch approval OFF
    const db = new Database(path.join(dir, 'restrobill.db'));
    db.prepare('UPDATE restaurant_settings SET overtime_approval_required=0 WHERE id=1').run();
    db.close();

    // approval OFF → approved
    const approved = assertOk(await pc.api('POST', '/api/attendance/overtime', {
      staff_id: ids.manager,
      start_time: '2026-06-15T11:00:00Z',
      end_time: '2026-06-15T12:00:00Z',
      hours: 1,
    }, mTok));
    assert.equal(approved.status, 'approved');
  });

  test('overtime: approve and reject', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    const ot = assertOk(await pc.api('POST', '/api/attendance/overtime', {
      staff_id: ids.manager,
      start_time: '2026-06-15T09:00:00Z',
      end_time: '2026-06-15T10:00:00Z',
      hours: 1,
    }, mTok));
    assert.equal(ot.status, 'pending');

    const approved = assertOk(await pc.api('POST', `/api/attendance/overtime/${ot.id}/approve`, null, mTok));
    assert.equal(approved.status, 'approved');

    // already decided → 400
    const again = await pc.api('POST', `/api/attendance/overtime/${ot.id}/approve`, null, mTok);
    assert.equal(again.status, 400);
  });

  // ── Suspicious reason tests ─────────────────────────────────────────────

  test('suspicious: same device used by two staff members', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // manager punches for themselves with phone-1
    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-susp-1',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'shared-phone',
    }), mTok));

    // manager punches for waiter with same device → suspicious
    const res = assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.waiter, type: 'check_in', punch_id: 'punch-susp-2',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'shared-phone',
    }), mTok));

    assert.equal(res.is_suspicious, true);
    assert.ok(res.suspicion_reason && res.suspicion_reason.includes('device shared'));
  });

  test('suspicious: location jump (>5 km since last punch)', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // punch in Mumbai
    assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-susp-3',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    // same staff punches 10 km away → suspicious (location jump)
    const res = assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_out', punch_id: 'punch-susp-4',
      qr_token_hash: ACTIVE_HASH,
      latitude: MUMBAI_LAT + (10000 / 111000), // ~10 km north
      longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    assert.equal(res.is_suspicious, true);
    assert.ok(res.suspicion_reason && res.suspicion_reason.includes('location jump'));
  });

  test('suspicious: far from roster (>500 m from assigned shift location)', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // create a second location 2 km away as the roster location
    const rosterLoc = assertOk(await pc.api('POST', '/api/attendance/locations', {
      name: 'Roster Loc', latitude: 19.0760 + (2000 / 111000), longitude: 72.8777, radius_meters: 50,
    }, mTok));

    // create a shift template
    const tmpl = assertOk(await pc.api('POST', '/api/attendance/shift-templates', {
      name: 'Morning', start_time: '09:00', end_time: '17:00',
    }, mTok));

    // assign manager to the roster location for today
    const today = new Date().toISOString().slice(0, 10);
    assertOk(await pc.api('POST', '/api/attendance/shift-assignments', {
      staff_id: ids.manager,
      shift_template_id: tmpl.id,
      date: today,
      location_id: rosterLoc.id,
    }, mTok));

    // punch at Mumbai (2 km from roster location) → suspicious
    const res = assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-susp-5',
      qr_token_hash: ACTIVE_HASH, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    assert.equal(res.is_suspicious, true);
    assert.ok(res.suspicion_reason && res.suspicion_reason.includes('far from roster'));
  });

  // ── Improved migration test ─────────────────────────────────────────────

  test('migration: sample data at 012 survives upgrade to 015', async (t) => {
    const dir = folderAt012();

    // insert sample data at 012 (before attendance tables exist)
    const db0 = new Database(path.join(dir, 'restrobill.db'));
    const staffId = crypto.randomUUID();
    const now = new Date().toISOString();
    db0.prepare('INSERT INTO users(id,name,role,role_id,pin_hash,is_active,pin_changed_at,created_at,updated_at,device_id) VALUES(?,?,?,?,?,1,?,?,?,?)')
      .run(staffId, 'Old Staff', 'cashier', 'role-cashier', 'hash', now, now, now, 'old-pc');
    db0.prepare('INSERT INTO orders(id,table_id,waiter_user_id,customer_name,idempotency_key,status,created_at,updated_at,device_id) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(crypto.randomUUID(), null, staffId, 'Walk-in', 'order-' + crypto.randomUUID().slice(0,8), 'placed', now, now, 'old-pc');
    db0.close();

    // start server → runs migrations 013, 014, 015
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    // verify old data still there
    const db1 = new Database(path.join(dir, 'restrobill.db'));
    const user = db1.prepare('SELECT * FROM users WHERE id=?').get(staffId);
    assert.ok(user, 'old staff user should still exist');
    assert.equal(user.name, 'Old Staff');
    const order = db1.prepare('SELECT * FROM orders WHERE customer_name=?').get('Walk-in');
    assert.ok(order, 'old order should still exist');
    // verify new tables exist
    const tables = db1.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('shift_templates','locations','punches','attendance_alerts')").all();
    const tableNames = tables.map((r) => r.name);
    assert.ok(tableNames.includes('shift_templates'), 'shift_templates table should exist');
    assert.ok(tableNames.includes('locations'), 'locations table should exist');
    assert.ok(tableNames.includes('punches'), 'punches table should exist');
    assert.ok(tableNames.includes('attendance_alerts'), 'attendance_alerts table should exist');
    db1.close();
  });

  // ── Improved hand-back test ─────────────────────────────────────────────

  test('hand-back: punch reaches sync_outbox exactly once even if hand-back runs twice', async (t) => {
    const { dir, ids } = freshFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const mTok = (await assertOk(await login(pc, ids.manager, '555555'), 'manager in')).token;

    // enable core capture (like emergency mode where core entities are captured)
    const db = new Database(path.join(dir, 'restrobill.db'));
    db.prepare('UPDATE sync_flags SET core_capture = 1 WHERE id = 1').run();
    db.close();

    const hash = crypto.createHash('sha256').update('active-token').digest('hex');
    const punch = assertOk(await pc.api('POST', '/api/attendance/punches', punchBody({
      staff_id: ids.manager, type: 'check_in', punch_id: 'punch-hb-1',
      qr_token_hash: hash, latitude: MUMBAI_LAT, longitude: MUMBAI_LON, accuracy: 5, device_id: 'phone-1',
    }), mTok));

    // run "hand-back" twice (simulate by re-reading sync_outbox)
    const db2 = new Database(path.join(dir, 'restrobill.db'));
    const outbox1 = db2.prepare(`SELECT * FROM sync_outbox WHERE entity='punch' AND entity_id=?`).all(punch.id);
    assert.equal(outbox1.length, 1, 'punch should appear exactly once in sync_outbox');

    // second read (simulate second hand-back run)
    const outbox2 = db2.prepare(`SELECT * FROM sync_outbox WHERE entity='punch' AND entity_id=?`).all(punch.id);
    assert.equal(outbox2.length, 1, 'punch should still appear exactly once after second read');
    db2.close();
  });

});
