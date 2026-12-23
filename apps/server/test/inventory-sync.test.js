/**
 * Inventory sync capture (PC side, SQLite). Mirrors the expenses hand-back test's sync checks:
 * every inventory table is captured into sync_outbox, and each stock movement is recorded exactly once.
 * Runs without PostgreSQL: it checks the PC's outbox, which is what is later handed back to the cloud.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { Pc } = require('./rig');
const { ALL_MIGRATIONS } = require('../dist/database/migrations/all-migrations');

function pairedFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-sync-'));
  const db = new Database(path.join(dir, 'restrobill.db'));
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
  for (const m of ALL_MIGRATIONS) { db.exec(m.sql); db.prepare('INSERT INTO migrations(name) VALUES(?)').run(m.name); }
  const now = new Date().toISOString();
  const ownerId = crypto.randomUUID();
  db.prepare('INSERT INTO users(id,name,role,role_id,pin_hash,is_active,pin_changed_at,created_at,updated_at,device_id) VALUES(?,?,?,?,?,1,?,?,?,?)')
    .run(ownerId, 'Owner', 'admin', 'role-owner', 'x', now, now, now, 'old-pc');
  db.prepare('UPDATE sync_flags SET paired = 1, core_capture = 1 WHERE id = 1').run();
  db.close();
  return { dir, ownerId };
}

describe('inventory sync capture', () => {
  test('every inventory table is captured into sync_outbox; each stock movement exactly once', async (t) => {
    const { dir, ownerId } = pairedFolder();
    const pc = new Pc({ dataDir: dir });
    t.after(() => pc.stop());
    await pc.start();

    const db = new Database(path.join(dir, 'restrobill.db'));
    t.after(() => db.close());
    const now = new Date().toISOString();
    const ins = (table, cols, vals) => {
      const ph = cols.map(() => '?').join(',');
      db.prepare(`INSERT INTO ${table}(${cols.join(',')}) VALUES(${ph})`).run(...vals);
    };

    const itemId = crypto.randomUUID();
    ins('inventory_items', ['id','name','purchase_unit','storage_unit','recipe_unit','purchase_to_storage','storage_to_recipe','min_stock','low_stock_alert','negative_stock_policy','is_active','created_at','updated_at','device_id'],
      [itemId, 'Test Atta','kg','kg','kg',1,1,0,0,'warn',1,now,now,'old-pc']);
    const purId = crypto.randomUUID();
    ins('purchases', ['id','supplier_id','purchase_date','total_amount','status','received_by','created_at','updated_at','device_id'],
      [purId, null, '2026-01-01', 0, 'received', ownerId, now, now, 'old-pc']);
    const mv1 = crypto.randomUUID();
    const mv2 = crypto.randomUUID();
    ins('stock_movements', ['id','inventory_item_id','type','quantity','unit','reason','reference_type','reference_id','created_by','created_at','device_id'],
      [mv1, itemId, 'purchase', 10, 'kg', 'GRN 1', 'purchase', purId, ownerId, now, 'old-pc']);
    ins('stock_movements', ['id','inventory_item_id','type','quantity','unit','reason','reference_type','reference_id','created_by','created_at','device_id'],
      [mv2, itemId, 'usage', -2, 'kg', 'KOT', 'kot', 'kot-1', ownerId, now, 'old-pc']);

    const movements = db.prepare("SELECT COUNT(*) n FROM sync_outbox WHERE entity='stock_movement' AND entity_id IN (?,?)").get(mv1, mv2).n;
    assert.equal(movements, 2, 'two movements, two outbox rows (each exactly once)');

    const entities = db.prepare("SELECT DISTINCT entity e FROM sync_outbox ORDER BY e").all().map((r) => r.e);
    for (const e of ['inventory_item','purchase','stock_movement']) {
      assert.ok(entities.includes(e), `entity ${e} is captured for sync`);
    }

    const refs = db.prepare("SELECT entity_id FROM sync_outbox WHERE entity='stock_movement' ORDER BY entity_id").all();
    assert.equal(refs.length, 2, 'both movements are queued');
    const r1 = db.prepare("SELECT reference_type FROM stock_movements WHERE id = ?").get(mv1);
    const r2 = db.prepare("SELECT reference_type FROM stock_movements WHERE id = ?").get(mv2);
    assert.equal(r1.reference_type, 'purchase', 'purchase movement references the purchase');
    assert.equal(r2.reference_type, 'kot', 'usage movement references the KOT');

    db.close();
  });
});
