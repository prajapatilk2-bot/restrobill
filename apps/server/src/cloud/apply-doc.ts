import type Database from 'better-sqlite3';
import type { SyncEntityType } from '@restrobill/shared';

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
interface EntitySpec {
  table: string;
  idColumn: string;
  nested?: Nested[];
  /** Child rows that hang off a child row (order item addons). */
  grandchildren?: { parentKey: string; key: string; table: string; fk: string }[];
}

export const ENTITY_SPECS: Record<SyncEntityType, EntitySpec> = {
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

function writeRow(db: Db, table: string, row: Doc): void {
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
  db.prepare(
    `INSERT OR REPLACE INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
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
export function applyDoc(db: Db, type: SyncEntityType, id: string, doc: Doc): void {
  const spec = ENTITY_SPECS[type];
  if (!spec) throw new Error(`No table is known for entity "${type}".`);

  writeRow(db, spec.table, doc);

  for (const n of spec.nested ?? []) {
    db.prepare(`DELETE FROM ${n.table} WHERE ${n.fk} = ?`).run(id);
    for (const child of childRows(doc, n.key)) {
      writeRow(db, n.table, { ...child, [n.fk]: child[n.fk] ?? id });
    }
  }

  for (const g of spec.grandchildren ?? []) {
    for (const child of childRows(doc, g.parentKey)) {
      const childId = child.id as string | undefined;
      if (!childId) continue;
      db.prepare(`DELETE FROM ${g.table} WHERE ${g.fk} = ?`).run(childId);
      for (const row of childRows(child, g.key)) {
        writeRow(db, g.table, { ...row, [g.fk]: row[g.fk] ?? childId });
      }
    }
  }
}

/** Removes an entity and its children (a tombstone from the safe store). */
export function deleteDoc(db: Db, type: SyncEntityType, id: string): void {
  const spec = ENTITY_SPECS[type];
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
