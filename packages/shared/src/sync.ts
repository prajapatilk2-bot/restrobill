/**
 * Cloud sync protocol shared by the billing PC (apps/server) and the cloud (apps/cloud).
 * No Node-only imports here: this file is also bundled into the web apps.
 */

export const SYNC_PROTOCOL = 1;

export type SyncEntityType =
  | 'settings'
  | 'user'
  | 'table'
  | 'menu_category'
  | 'menu_item'
  | 'order'
  | 'kot'
  | 'bill'
  | 'payment'
  // Inventory
  | 'inventory_item'
  | 'unit_conversion'
  | 'supplier'
  | 'purchase'
  | 'purchase_item'
  | 'stock_batch'
  | 'stock_movement'
  | 'stock_count'
  | 'stock_count_item'
  | 'adjustment'
  | 'wastage_record'
  | 'recipe'
  | 'recipe_ingredient'
  | 'stock_reservation'
  // Shift/attendance
  | 'shift_template'
  | 'shift_assignment'
  | 'location'
  | 'qr_code'
  | 'punch'
  | 'overtime'
  | 'leave_type'
  | 'manual_attendance'
  | 'attendance_alert'
  // Aggregator channels
  | 'aggregator_channel'
  | 'aggregator_order'
  | 'integration_event';

export const SYNC_ENTITY_TYPES: readonly SyncEntityType[] = [
  'settings', 'user', 'table', 'menu_category', 'menu_item', 'order', 'kot', 'bill', 'payment',
  'inventory_item', 'unit_conversion', 'supplier', 'purchase', 'purchase_item', 'stock_batch',
  'stock_movement', 'stock_count', 'stock_count_item', 'adjustment', 'wastage_record', 'recipe',
  'recipe_ingredient', 'stock_reservation',
  'shift_template', 'shift_assignment', 'location', 'qr_code', 'punch', 'overtime', 'leave_type', 'manual_attendance', 'attendance_alert',
  'aggregator_channel', 'aggregator_order', 'integration_event',
];

/** One changed entity. `doc` is the full current row(s); null for deletes. */
export interface SyncEntityIn {
  type: SyncEntityType;
  id: string;
  /** PC-local change sequence (monotonic, never reused). Cloud keeps the highest. */
  seq: number;
  op: 'upsert' | 'delete';
  changedAt: string;
  doc: Record<string, unknown> | null;
}

export interface ConfigResult {
  version: number;
  status: 'applied' | 'rejected';
  reason?: string;
}

export interface ExchangeRequest {
  protocol: number;
  batchId: string;
  entities: SyncEntityIn[];
  /** Outcomes of cloud config changes the PC handled since the last exchange */
  results: ConfigResult[];
  /** Highest cloud config version the PC has already handled */
  pullAfter: number;
  clientTime: string;
  /** Records still waiting to be sent on the PC (shown to the owner as freshness info) */
  pending?: number;
}

export interface SyncRejection {
  type: SyncEntityType;
  id: string;
  seq: number;
  reason: string;
}

export type ConfigEntity = 'menu_item' | 'menu_category' | 'settings';

export interface CloudConfigChange {
  version: number;
  entity: ConfigEntity;
  entityId: string;
  /** The PC change sequence of the copy the owner edited. Local edits after this win. */
  baseSeq: number;
  patch: Record<string, unknown>;
  createdAt: string;
}

export interface ExchangeResponse {
  ok: true;
  /** Highest seq in the request, echoed once every entity was processed */
  ackSeq: number;
  applied: number;
  /** Already known (same or older seq): safe to treat as done */
  duplicates: number;
  rejected: SyncRejection[];
  config: CloudConfigChange[];
  configLatest: number;
  serverTime: string;
}

// ─── Stage 2: which fields the cloud may change on the PC ────────────────────
//
// Deliberately small. Money-affecting and hardware fields (tax rates, service
// charge, UPI id, GSTIN, printer) are PC-only. Past bills and order price
// snapshots are never touched: only the live menu row changes.

type FieldRule =
  | { kind: 'string'; min: number; max: number; nullable?: boolean }
  | { kind: 'int'; min: number; max: number }
  | { kind: 'bool' };

export const CONFIG_FIELD_RULES: Record<ConfigEntity, Record<string, FieldRule>> = {
  menu_item: {
    name: { kind: 'string', min: 1, max: 120 },
    description: { kind: 'string', min: 0, max: 500, nullable: true },
    /** paise */
    base_price: { kind: 'int', min: 0, max: 10_000_000 },
    is_veg: { kind: 'bool' },
    is_available: { kind: 'bool' },
    /** true archives the item, false restores it. Items are never deleted. */
    archived: { kind: 'bool' },
    sort_order: { kind: 'int', min: 0, max: 100_000 },
  },
  menu_category: {
    name: { kind: 'string', min: 1, max: 120 },
    sort_order: { kind: 'int', min: 0, max: 100_000 },
    is_active: { kind: 'bool' },
  },
  settings: {
    restaurant_name: { kind: 'string', min: 1, max: 120 },
    address: { kind: 'string', min: 0, max: 300 },
    phone: { kind: 'string', min: 0, max: 30 },
  },
};

export type PatchValidation =
  | { ok: true; patch: Record<string, string | number | boolean | null> }
  | { ok: false; reason: string };

/** Validates a config patch against the allowlist. Used by BOTH cloud and PC. */
export function validateConfigPatch(entity: string, raw: unknown): PatchValidation {
  const rules = (CONFIG_FIELD_RULES as Record<string, Record<string, FieldRule>>)[entity];
  if (!rules) return { ok: false, reason: `Cannot change '${entity}' from the cloud` };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'Change must be an object' };
  }
  const out: Record<string, string | number | boolean | null> = {};
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length === 0) return { ok: false, reason: 'Change is empty' };
  for (const [key, val] of entries) {
    const rule = rules[key];
    if (!rule) return { ok: false, reason: `Field '${key}' cannot be changed from the cloud` };
    if (rule.kind === 'string') {
      if (val === null && rule.nullable) { out[key] = null; continue; }
      if (typeof val !== 'string') return { ok: false, reason: `'${key}' must be text` };
      const v = val.trim();
      if (v.length < rule.min || v.length > rule.max) {
        return { ok: false, reason: `'${key}' must be ${rule.min}-${rule.max} characters` };
      }
      out[key] = v;
    } else if (rule.kind === 'int') {
      if (typeof val !== 'number' || !Number.isInteger(val) || val < rule.min || val > rule.max) {
        return { ok: false, reason: `'${key}' must be a whole number ${rule.min}-${rule.max}` };
      }
      out[key] = val;
    } else {
      if (typeof val !== 'boolean') return { ok: false, reason: `'${key}' must be true or false` };
      out[key] = val;
    }
  }
  return { ok: true, patch: out };
}
