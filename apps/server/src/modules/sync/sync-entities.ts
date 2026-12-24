import type Database from 'better-sqlite3';
import type { SyncEntityType } from '@restrobill/shared';
import { CORE_ENTITIES, CORE_CHILDREN } from './core-entities';

type Doc = Record<string, unknown>;
type Db = Database.Database;

function one(db: Db, sql: string, ...params: unknown[]): Doc | undefined {
  return db.prepare(sql).get(...params) as Doc | undefined;
}
function many(db: Db, sql: string, ...params: unknown[]): Doc[] {
  return db.prepare(sql).all(...params) as Doc[];
}

/**
 * Builds the full cloud document for one entity from the live tables.
 * Returns null when the entity no longer exists (deleted).
 *
 * NEVER include: users.pin_hash, device_config, pin_attempts, print_jobs
 * (raw printer bytes), whatsapp_queue, or anything under data/whatsapp-auth.
 */
const BASE_BUILDERS: Record<SyncEntityType, (db: Db, id: string) => Doc | null> = {
  settings: (db) => one(db, 'SELECT * FROM restaurant_settings WHERE id = 1') ?? null,

  user: (db, id) =>
    one(db, 'SELECT id, name, role, is_active, phone, role_id, is_waiter, staff_code, overrides, created_at, updated_at, device_id FROM users WHERE id = ?', id) ?? null,

  table: (db, id) => one(db, 'SELECT * FROM restaurant_tables WHERE id = ?', id) ?? null,

  menu_category: (db, id) => one(db, 'SELECT * FROM menu_categories WHERE id = ?', id) ?? null,

  menu_item: (db, id) => {
    const row = one(db, 'SELECT * FROM menu_items WHERE id = ?', id);
    if (!row) return null;
    return {
      ...row,
      variants: many(db, 'SELECT * FROM menu_variants WHERE item_id = ? ORDER BY name', id),
      addons: many(db, 'SELECT * FROM menu_addons WHERE item_id = ? ORDER BY name', id),
    };
  },

  order: (db, id) => {
    const row = one(db, 'SELECT * FROM orders WHERE id = ?', id);
    if (!row) return null;
    const items = many(db, 'SELECT * FROM order_items WHERE order_id = ? ORDER BY created_at, id', id).map((it) => ({
      ...it,
      addons: many(db, 'SELECT * FROM order_item_addons WHERE order_item_id = ? ORDER BY id', it.id as string),
    }));
    return { ...row, items };
  },

  kot: (db, id) => {
    const row = one(db, 'SELECT * FROM kots WHERE id = ?', id);
    if (!row) return null;
    return { ...row, items: many(db, 'SELECT * FROM kot_items WHERE kot_id = ? ORDER BY id', id) };
  },

  bill: (db, id) => {
    const row = one(db, 'SELECT * FROM bills WHERE id = ?', id);
    if (!row) return null;
    return {
      ...row,
      items: many(db, 'SELECT * FROM bill_items WHERE bill_id = ? ORDER BY id', id),
      audit: many(db, 'SELECT * FROM bill_audit WHERE bill_id = ? ORDER BY created_at, id', id),
    };
  },

  payment: (db, id) => {
    const row = one(db, 'SELECT * FROM payments WHERE id = ?', id);
    if (!row) return null;
    return { ...row, audit: many(db, 'SELECT * FROM payment_audit WHERE payment_id = ? ORDER BY created_at, id', id) };
  },
  // inventory: plain SELECT * builders (each table is captured and rebuilt on its own)
  inventory_item: (db, id) => one(db, 'SELECT * FROM inventory_items WHERE id = ?', id) ?? null,
  unit_conversion: (db, id) => one(db, 'SELECT * FROM unit_conversions WHERE id = ?', id) ?? null,
  supplier: (db, id) => one(db, 'SELECT * FROM suppliers WHERE id = ?', id) ?? null,
  purchase: (db, id) => one(db, 'SELECT * FROM purchases WHERE id = ?', id) ?? null,
  purchase_item: (db, id) => one(db, 'SELECT * FROM purchase_items WHERE id = ?', id) ?? null,
  stock_batch: (db, id) => one(db, 'SELECT * FROM stock_batches WHERE id = ?', id) ?? null,
  stock_movement: (db, id) => one(db, 'SELECT * FROM stock_movements WHERE id = ?', id) ?? null,
  stock_count: (db, id) => one(db, 'SELECT * FROM stock_counts WHERE id = ?', id) ?? null,
  stock_count_item: (db, id) => one(db, 'SELECT * FROM stock_count_items WHERE id = ?', id) ?? null,
  adjustment: (db, id) => one(db, 'SELECT * FROM adjustments WHERE id = ?', id) ?? null,
  wastage_record: (db, id) => one(db, 'SELECT * FROM wastage_records WHERE id = ?', id) ?? null,
  recipe: (db, id) => one(db, 'SELECT * FROM recipes WHERE id = ?', id) ?? null,
  recipe_ingredient: (db, id) => one(db, 'SELECT * FROM recipe_ingredients WHERE id = ?', id) ?? null,
  stock_reservation: (db, id) => one(db, 'SELECT * FROM stock_reservations WHERE id = ?', id) ?? null,
  shift_template: (db, id) => one(db, 'SELECT * FROM shift_templates WHERE id = ?', id) ?? null,
  shift_assignment: (db, id) => one(db, 'SELECT * FROM shift_assignments WHERE id = ?', id) ?? null,
  location: (db, id) => one(db, 'SELECT * FROM locations WHERE id = ?', id) ?? null,
  qr_code: (db, id) => one(db, 'SELECT * FROM qr_codes WHERE id = ?', id) ?? null,
  punch: (db, id) => one(db, 'SELECT * FROM punches WHERE id = ?', id) ?? null,
  overtime: (db, id) => one(db, 'SELECT * FROM overtime WHERE id = ?', id) ?? null,
  leave_type: (db, id) => one(db, 'SELECT * FROM leave_types WHERE id = ?', id) ?? null,
  manual_attendance: (db, id) => one(db, 'SELECT * FROM manual_attendance WHERE id = ?', id) ?? null,
  attendance_alert: (db, id) => one(db, 'SELECT * FROM attendance_alerts WHERE id = ?', id) ?? null,
  aggregator_channel: (db, id) => one(db, 'SELECT * FROM aggregator_channels WHERE id = ?', id) ?? null,
  aggregator_order: (db, id) => one(db, 'SELECT * FROM aggregator_orders WHERE id = ?', id) ?? null,
  integration_event: (db, id) => one(db, 'SELECT * FROM integration_events WHERE id = ?', id) ?? null,
};

export const DOC_BUILDERS: Record<string, (db: Db, id: string) => Doc | null> = {
  ...BASE_BUILDERS,
  ...Object.fromEntries(CORE_ENTITIES.map((e) => [e.type, (db: Db, id: string) => {
    const head = one(db, `SELECT * FROM ${e.table} WHERE id = ?`, id);
    if (!head) return null;
    for (const c of CORE_CHILDREN[e.type] ?? []) head[c.table] = many(db, `SELECT * FROM ${c.table} WHERE ${c.parent} = ?`, id);
    return head;
  }])),
};

/** Table + id column used to enqueue everything that already exists when pairing. */
const BACKFILL_SOURCES: { entity: SyncEntityType; table: string; idExpr: string }[] = [
  { entity: 'settings', table: 'restaurant_settings', idExpr: 'CAST(id AS TEXT)' },
  { entity: 'user', table: 'users', idExpr: 'id' },
  { entity: 'table', table: 'restaurant_tables', idExpr: 'id' },
  { entity: 'menu_category', table: 'menu_categories', idExpr: 'id' },
  { entity: 'menu_item', table: 'menu_items', idExpr: 'id' },
  { entity: 'order', table: 'orders', idExpr: 'id' },
  { entity: 'kot', table: 'kots', idExpr: 'id' },
  { entity: 'bill', table: 'bills', idExpr: 'id' },
  { entity: 'payment', table: 'payments', idExpr: 'id' },
  { entity: 'shift_template', table: 'shift_templates', idExpr: 'id' },
  { entity: 'shift_assignment', table: 'shift_assignments', idExpr: 'id' },
  { entity: 'location', table: 'locations', idExpr: 'id' },
  { entity: 'qr_code', table: 'qr_codes', idExpr: 'id' },
  { entity: 'punch', table: 'punches', idExpr: 'id' },
  { entity: 'overtime', table: 'overtime', idExpr: 'id' },
  { entity: 'leave_type', table: 'leave_types', idExpr: 'id' },
  { entity: 'manual_attendance', table: 'manual_attendance', idExpr: 'id' },
  { entity: 'attendance_alert', table: 'attendance_alerts', idExpr: 'id' },
  { entity: 'aggregator_channel', table: 'aggregator_channels', idExpr: 'id' },
  { entity: 'aggregator_order', table: 'aggregator_orders', idExpr: 'id' },
  { entity: 'integration_event', table: 'integration_events', idExpr: 'id' },
];

/** Enqueues every existing entity. Caller runs this inside a transaction. */
export function enqueueBackfill(db: Db): number {
  let total = 0;
  for (const s of BACKFILL_SOURCES) {
    const r = db
      .prepare(
        `INSERT INTO sync_outbox (entity, entity_id, op, origin, changed_at)
         SELECT ?, ${s.idExpr}, 'upsert', 0, strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM ${s.table}
         ORDER BY rowid`,
      )
      .run(s.entity);
    total += r.changes;
  }
  return total;
}
