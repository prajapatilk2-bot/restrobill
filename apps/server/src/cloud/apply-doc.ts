import type Database from 'better-sqlite3';
import type { SyncEntityType } from '@restrobill/shared';
import { CORE_ENTITIES, CORE_CHILDREN } from '../modules/sync/core-entities';

type Db = Database.Database;
type Doc = Record<string, unknown>;

/**
 * The inverse of DOC_BUILDERS: writes one cloud document back into the local
 * tables. Used to rebuild the cloud's working copy from PostgreSQL on start.
 *
 * The documents are plain `SELECT *` rows plus nested arrays, so the column
 * names in the document already match the table. Anything in the document that
 * is not a real column is ignored, so an older document cannot break a newer
 * schema.
 */
interface Nested {
  /** Key in the document that holds the child rows. */
  key: string;
  table: string;
  /** Column in the child table pointing back at the parent. */
  fk: string;
}
export interface EntitySpec {
  table: string;
  idColumn: string;
  nested?: Nested[];
  /** Child rows that hang off a child row (order item addons). */
  grandchildren?: { parentKey: string; key: string; table: string; fk: string }[];
}

const BASE_SPECS: Record<SyncEntityType, EntitySpec> = {
  settings: { table: 'restaurant_settings', idColumn: 'id' },
  user: { table: 'users', idColumn: 'id' },
  table: { table: 'restaurant_tables', idColumn: 'id' },
  menu_category: { table: 'menu_categories', idColumn: 'id' },
  menu_item: {
    table: 'menu_items',
    idColumn: 'id',
    nested: [
      { key: 'variants', table: 'menu_variants', fk: 'item_id' },
      { key: 'addons', table: 'menu_addons', fk: 'item_id' },
    ],
  },
  order: {
    table: 'orders',
    idColumn: 'id',
    nested: [{ key: 'items', table: 'order_items', fk: 'order_id' }],
    grandchildren: [{ parentKey: 'items', key: 'addons', table: 'order_item_addons', fk: 'order_item_id' }],
  },
  kot: {
    table: 'kots',
    idColumn: 'id',
    nested: [{ key: 'items', table: 'kot_items', fk: 'kot_id' }],
  },
  bill: {
    table: 'bills',
    idColumn: 'id',
    nested: [
      { key: 'items', table: 'bill_items', fk: 'bill_id' },
      { key: 'audit', table: 'bill_audit', fk: 'bill_id' },
    ],
  },
  payment: {
    table: 'payments',
    idColumn: 'id',
    nested: [{ key: 'audit', table: 'payment_audit', fk: 'payment_id' }],
  },
  // inventory
  inventory_item: { table: 'inventory_items', idColumn: 'id' },
  unit_conversion: { table: 'unit_conversions', idColumn: 'id' },
  supplier: { table: 'suppliers', idColumn: 'id' },
  purchase: { table: 'purchases', idColumn: 'id' },
  purchase_item: { table: 'purchase_items', idColumn: 'id' },
  stock_batch: { table: 'stock_batches', idColumn: 'id' },
  stock_movement: { table: 'stock_movements', idColumn: 'id' },
  stock_count: { table: 'stock_counts', idColumn: 'id' },
  stock_count_item: { table: 'stock_count_items', idColumn: 'id' },
  adjustment: { table: 'adjustments', idColumn: 'id' },
  wastage_record: { table: 'wastage_records', idColumn: 'id' },
  recipe: { table: 'recipes', idColumn: 'id' },
  recipe_ingredient: { table: 'recipe_ingredients', idColumn: 'id' },
  stock_reservation: { table: 'stock_reservations', idColumn: 'id' },
  // shift/attendance
  shift_template: { table: 'shift_templates', idColumn: 'id' },
  shift_assignment: { table: 'shift_assignments', idColumn: 'id' },
  location: { table: 'locations', idColumn: 'id' },
  qr_code: { table: 'qr_codes', idColumn: 'id' },
  punch: { table: 'punches', idColumn: 'id' },
  overtime: { table: 'overtime', idColumn: 'id' },
  leave_type: { table: 'leave_types', idColumn: 'id' },
  manual_attendance: { table: 'manual_attendance', idColumn: 'id' },
  attendance_alert: { table: 'attendance_alerts', idColumn: 'id' },
  // aggregator channels
  aggregator_channel: { table: 'aggregator_channels', idColumn: 'id' },
  aggregator_order: { table: 'aggregator_orders', idColumn: 'id' },
  integration_event: { table: 'integration_events', idColumn: 'id' },
};

export const ENTITY_SPECS: Record<string, EntitySpec> = {
  ...BASE_SPECS,
  ...Object.fromEntries(CORE_ENTITIES.map((e) => [e.type, {
    table: e.table, idColumn: 'id',
    nested: (CORE_CHILDREN[e.type] ?? []).map((c) => ({ key: c.table, table: c.table, fk: c.parent })),
  }])),
};

const columnCache = new Map<string, Set<string>>();

function columnsOf(db: Db, table: string): Set<string> {
  const hit = columnCache.get(table);
  if (hit) return hit;
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  const set = new Set(rows.map((r) => r.name));
  columnCache.set(table, set);
  return set;
}

/** Forget cached table shapes (tests that rebuild a database in one process). */
export function resetColumnCache(): void {
  columnCache.clear();
}

function pkOf(db: Db, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; pk: number }[];
  return rows.filter((r) => r.pk > 0).sort((a, b) => a.pk - b.pk).map((r) => r.name);
}

/**
 * How a document row is written.
 *   replace - the whole row is thrown away and rewritten (used when the table was just emptied: the cloud's rebuild)
 *   upsert  - only the columns the document carries are changed; every other column keeps what this PC has
 *             (used by the standby PC, whose rows hold things the cloud document does not, like pin_changed_at)
 */
export type WriteMode = 'replace' | 'upsert' | 'ignore';

function writeRow(db: Db, table: string, row: Doc, mode: WriteMode = 'replace'): void {
  const cols = columnsOf(db, table);
  const keys = Object.keys(row).filter((k) => cols.has(k) && !Array.isArray(row[k]));
  if (keys.length === 0) return;
  const values = keys.map((k) => {
    const v = row[k];
    if (v === null || v === undefined) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'object') return JSON.stringify(v);
    return v as string | number;
  });
  const marks = keys.map(() => '?').join(',');
  if (mode === 'ignore') {
    // only add the row if nobody has it yet; never change a row that exists
    db.prepare(`INSERT OR IGNORE INTO ${table} (${keys.join(',')}) VALUES (${marks})`).run(...values);
    return;
  }
  if (mode === 'replace') {
    db.prepare(`INSERT OR REPLACE INTO ${table} (${keys.join(',')}) VALUES (${marks})`).run(...values);
    return;
  }
  const pk = pkOf(db, table);
  const sets = keys.filter((k) => !pk.includes(k)).map((k) => `${k}=excluded.${k}`);
  db.prepare(
    `INSERT INTO ${table} (${keys.join(',')}) VALUES (${marks}) ON CONFLICT(${pk.join(',')}) ` +
      (sets.length ? `DO UPDATE SET ${sets.join(', ')}` : 'DO NOTHING'),
  ).run(...values);
}

function childRows(doc: Doc, key: string): Doc[] {
  const v = doc[key];
  return Array.isArray(v) ? (v as Doc[]) : [];
}

/**
 * Writes the document for one entity. Child rows are replaced wholesale so a
 * removed item cannot survive the rebuild.
 */
export function applyDoc(db: Db, type: string, id: string, doc: Doc, specs: Record<string, EntitySpec> = ENTITY_SPECS, mode: WriteMode = 'replace'): void {
  const spec = specs[type];
  if (!spec) throw new Error(`No table is known for entity "${type}".`);

  writeRow(db, spec.table, doc, mode);

  for (const n of spec.nested ?? []) {
    db.prepare(`DELETE FROM ${n.table} WHERE ${n.fk} = ?`).run(id);
    for (const child of childRows(doc, n.key)) {
      writeRow(db, n.table, { ...child, [n.fk]: child[n.fk] ?? id }, mode);
    }
  }

  for (const g of spec.grandchildren ?? []) {
    for (const child of childRows(doc, g.parentKey)) {
      const childId = child.id as string | undefined;
      if (!childId) continue;
      db.prepare(`DELETE FROM ${g.table} WHERE ${g.fk} = ?`).run(childId);
      for (const row of childRows(child, g.key)) {
        writeRow(db, g.table, { ...row, [g.fk]: row[g.fk] ?? childId }, mode);
      }
    }
  }
}

/** Removes an entity and its children (a tombstone from the safe store). */
export function deleteDoc(db: Db, type: string, id: string, specs: Record<string, EntitySpec> = ENTITY_SPECS): void {
  const spec = specs[type];
  if (!spec) return;
  for (const g of spec.grandchildren ?? []) {
    const parent = spec.nested?.find((n) => n.key === g.parentKey);
    if (parent) {
      db.prepare(
        `DELETE FROM ${g.table} WHERE ${g.fk} IN (SELECT id FROM ${parent.table} WHERE ${parent.fk} = ?)`,
      ).run(id);
    }
  }
  for (const n of spec.nested ?? []) {
    db.prepare(`DELETE FROM ${n.table} WHERE ${n.fk} = ?`).run(id);
  }
  db.prepare(`DELETE FROM ${spec.table} WHERE ${spec.idColumn} = ?`).run(id);
}

/** Adds one row only if it is not there yet (used when merging the two sides' records). */
export function insertIfMissing(db: Db, table: string, row: Doc): void {
  writeRow(db, table, row, 'ignore');
}
