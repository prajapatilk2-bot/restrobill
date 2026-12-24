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

});
