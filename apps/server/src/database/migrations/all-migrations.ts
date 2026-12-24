/**
 * Database migrations – run in order, each runs once.
 * NEVER modify an existing migration; ADD a new one instead.
 */

export interface Migration {
  name: string;
  sql: string;
  /**
   * This migration rebuilds a table (SQLite can not drop a CHECK any other way). Foreign keys are switched off around
   * it — SQLite only allows that outside a transaction — and checked again afterwards, as the SQLite manual says.
   */
  rebuildsTables?: boolean;
}

// ─── Migration 004 helpers ───────────────────────────────────────────────────
// Change capture is done by SQLite triggers so that EVERY write path (including
// ones that never emitted a domain event) lands in sync_outbox inside the same
// transaction as the data change. Triggers only fire while sync_flags.paired = 1,
// so an unpaired PC pays no cost.

interface TriggerSpec {
  table: string;
  entity: string;
  /** SQL expression for the entity id, using NEW. / OLD. */
  id: (row: 'NEW' | 'OLD') => string;
  ops: ('INSERT' | 'UPDATE' | 'DELETE')[];
  /** DELETE of the row is a delete of the entity itself (else the parent is re-sent) */
  deleteIsTombstone?: boolean;
}

const SYNC_TRIGGERS: TriggerSpec[] = [
  { table: 'restaurant_settings', entity: 'settings', id: (r) => `CAST(${r}.id AS TEXT)`, ops: ['INSERT', 'UPDATE'] },
  { table: 'users', entity: 'user', id: (r) => `${r}.id`, ops: ['INSERT', 'UPDATE'] },
  { table: 'restaurant_tables', entity: 'table', id: (r) => `${r}.id`, ops: ['INSERT', 'UPDATE', 'DELETE'], deleteIsTombstone: true },
  { table: 'menu_categories', entity: 'menu_category', id: (r) => `${r}.id`, ops: ['INSERT', 'UPDATE'] },
  { table: 'menu_items', entity: 'menu_item', id: (r) => `${r}.id`, ops: ['INSERT', 'UPDATE'] },
  { table: 'menu_variants', entity: 'menu_item', id: (r) => `${r}.item_id`, ops: ['INSERT', 'UPDATE', 'DELETE'] },
  { table: 'menu_addons', entity: 'menu_item', id: (r) => `${r}.item_id`, ops: ['INSERT', 'UPDATE', 'DELETE'] },
  { table: 'orders', entity: 'order', id: (r) => `${r}.id`, ops: ['INSERT', 'UPDATE'] },
  { table: 'order_items', entity: 'order', id: (r) => `${r}.order_id`, ops: ['INSERT', 'UPDATE'] },
  {
    table: 'order_item_addons', entity: 'order',
    id: (r) => `(SELECT order_id FROM order_items WHERE id = ${r}.order_item_id)`,
    ops: ['INSERT', 'UPDATE'],
  },
  { table: 'kots', entity: 'kot', id: (r) => `${r}.id`, ops: ['INSERT', 'UPDATE'] },
  { table: 'kot_items', entity: 'kot', id: (r) => `${r}.kot_id`, ops: ['INSERT', 'UPDATE'] },
  { table: 'bills', entity: 'bill', id: (r) => `${r}.id`, ops: ['INSERT', 'UPDATE'] },
  { table: 'bill_items', entity: 'bill', id: (r) => `${r}.bill_id`, ops: ['INSERT', 'UPDATE'] },
  { table: 'bill_audit', entity: 'bill', id: (r) => `${r}.bill_id`, ops: ['INSERT'] },
  { table: 'payments', entity: 'payment', id: (r) => `${r}.id`, ops: ['INSERT', 'UPDATE'] },
  { table: 'payment_audit', entity: 'payment', id: (r) => `${r}.payment_id`, ops: ['INSERT'] },
];

/** The change-capture triggers of migration 004 for the given tables (a rebuilt table loses its triggers). */
export function syncTriggersFor(tables: string[]): string {
  return SYNC_TRIGGERS.filter((t) => tables.includes(t.table)).map((t) => t.ops.map((op) => {
    const row = op === 'DELETE' ? 'OLD' : 'NEW';
    const tombstone = op === 'DELETE' && t.deleteIsTombstone;
    return `
    CREATE TRIGGER IF NOT EXISTS trg_sync_${t.table}_${op.toLowerCase()}
    AFTER ${op} ON ${t.table}
    WHEN (SELECT paired FROM sync_flags WHERE id = 1) = 1
    BEGIN
      INSERT INTO sync_outbox (entity, entity_id, op, origin, changed_at)
      VALUES ('${t.entity}', ${t.id(row)}, '${tombstone ? 'delete' : 'upsert'}',
              (SELECT applying_cloud FROM sync_flags WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;`;
  }).join('\n')).join('\n');
}

function buildCloudSyncMigration(): string {
  const parts: string[] = [`
    -- Sync switches. paired=1 turns change capture on. applying_cloud=1 marks
    -- writes made while applying a cloud config change (so they are not mistaken
    -- for local edits when checking conflicts).
    CREATE TABLE IF NOT EXISTS sync_flags (
      id             INTEGER PRIMARY KEY CHECK (id = 1),
      paired         INTEGER NOT NULL DEFAULT 0,
      applying_cloud INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO sync_flags (id) VALUES (1);

    -- Ordered change log. One row = "this entity changed"; the full document is
    -- read from the live tables when sending. seq is never reused (AUTOINCREMENT).
    CREATE TABLE IF NOT EXISTS sync_outbox (
      seq        INTEGER PRIMARY KEY AUTOINCREMENT,
      entity     TEXT    NOT NULL,
      entity_id  TEXT    NOT NULL,
      op         TEXT    NOT NULL DEFAULT 'upsert' CHECK (op IN ('upsert','delete')),
      origin     INTEGER NOT NULL DEFAULT 0,
      changed_at TEXT    NOT NULL,
      status     TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','dead')),
      attempts   INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      sent_at    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sync_outbox_status ON sync_outbox(status, seq);
    CREATE INDEX IF NOT EXISTS idx_sync_outbox_entity ON sync_outbox(entity, entity_id, seq);

    -- Cloud config changes (menu/settings) already handled here, by cloud version.
    CREATE TABLE IF NOT EXISTS cloud_config_applied (
      version    INTEGER PRIMARY KEY,
      entity     TEXT NOT NULL,
      entity_id  TEXT NOT NULL,
      status     TEXT NOT NULL CHECK (status IN ('applied','rejected')),
      reason     TEXT,
      applied_at TEXT NOT NULL,
      reported   INTEGER NOT NULL DEFAULT 0
    );
  `];

  for (const t of SYNC_TRIGGERS) {
    for (const op of t.ops) {
      const row = op === 'DELETE' ? 'OLD' : 'NEW';
      const tombstone = op === 'DELETE' && t.deleteIsTombstone;
      parts.push(`
    CREATE TRIGGER IF NOT EXISTS trg_sync_${t.table}_${op.toLowerCase()}
    AFTER ${op} ON ${t.table}
    WHEN (SELECT paired FROM sync_flags WHERE id = 1) = 1
    BEGIN
      INSERT INTO sync_outbox (entity, entity_id, op, origin, changed_at)
      VALUES ('${t.entity}', ${t.id(row)}, '${tombstone ? 'delete' : 'upsert'}',
              (SELECT applying_cloud FROM sync_flags WHERE id = 1),
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;`);
    }
  }
  return parts.join('\n');
}


/**
 * Tables that exist only so the CLOUD can hand work to the shop PC's agent. They are captured by a SEPARATE switch
 * (sync_flags.cloud_primary, turned on only by the cloud) so a normal billing PC - and a PC paired with the older
 * owner-report cloud - never records or uploads them.
 */
const CLOUD_ONLY_TRIGGERS: { table: string; entity: string; id: (r: string) => string }[] = [
  { table: 'print_jobs', entity: 'print_job', id: (r) => `${r}.id` },
  { table: 'whatsapp_queue', entity: 'whatsapp_message', id: (r) => `${r}.id` },
  { table: 'printer_setup', entity: 'printer_setup', id: (r) => `CAST(${r}.id AS TEXT)` },
];

function buildAgentMigration(): string {
  const parts: string[] = [`
    -- The cloud hands print jobs and WhatsApp messages to the agent on the shop PC. A job is only ever in ONE hand:
    --   waiting  -> nobody has it yet
    --   leased   -> an agent has it but has NOT sent anything (safe to give to someone else if the lease runs out)
    --   printing -> bytes are about to go / are going to the printer (NEVER given out again by itself)
    --   check    -> we cannot be sure it printed: a person must look (never printed twice by itself)
    ALTER TABLE print_jobs ADD COLUMN agent_state TEXT NOT NULL DEFAULT '';
    ALTER TABLE print_jobs ADD COLUMN leased_by   TEXT;
    ALTER TABLE print_jobs ADD COLUMN lease_until TEXT;
    ALTER TABLE whatsapp_queue ADD COLUMN agent_state TEXT NOT NULL DEFAULT '';
    ALTER TABLE whatsapp_queue ADD COLUMN leased_by   TEXT;
    ALTER TABLE whatsapp_queue ADD COLUMN lease_until TEXT;

    -- 1 only on the cloud: capture print jobs, WhatsApp messages and the printer setup so they survive a restart.
    ALTER TABLE sync_flags ADD COLUMN cloud_primary INTEGER NOT NULL DEFAULT 0;

    -- On the shop PC: what the agent has started, written BEFORE any byte is sent, so after a crash it knows
    -- which jobs it cannot be sure about.
    CREATE TABLE IF NOT EXISTS agent_ledger (
      job_id     TEXT PRIMARY KEY,
      kind       TEXT NOT NULL,
      state      TEXT NOT NULL CHECK (state IN ('leased','started','finished','reported')),
      detail     TEXT,
      updated_at TEXT NOT NULL
    );
  `];
  for (const t of CLOUD_ONLY_TRIGGERS) {
    for (const op of ['INSERT', 'UPDATE'] as const) {
      parts.push(`
    CREATE TRIGGER IF NOT EXISTS trg_cloud_${t.table}_${op.toLowerCase()}
    AFTER ${op} ON ${t.table}
    WHEN (SELECT cloud_primary FROM sync_flags WHERE id = 1) = 1
    BEGIN
      INSERT INTO sync_outbox (entity, entity_id, op, origin, changed_at)
      VALUES ('${t.entity}', ${t.id('NEW')}, 'upsert', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;`);
    }
  }
  return parts.join('\n');
}


/**
 * Change capture for tables added after stage D. They are captured only where the full cloud rules apply (the cloud itself
 * and a PC paired as its standby copy: sync_flags.core_capture = 1), never on a PC linked to the older owner-report cloud,
 * which would not know these records.
 */
function coreTriggers(specs: { table: string; entity: string; id?: (r: string) => string }[]): string {
  const parts: string[] = [];
  for (const t of specs) {
    for (const op of ['INSERT', 'UPDATE'] as const) {
      parts.push(`
    CREATE TRIGGER IF NOT EXISTS trg_core_${t.table}_${op.toLowerCase()}
    AFTER ${op} ON ${t.table}
    WHEN (SELECT core_capture FROM sync_flags WHERE id = 1) = 1
    BEGIN
      INSERT INTO sync_outbox (entity, entity_id, op, origin, changed_at)
      VALUES ('${t.entity}', ${t.id ? t.id('NEW') : 'NEW.id'}, 'upsert',
              (SELECT applying_cloud FROM sync_flags WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;`);
    }
  }
  return parts.join('\n');
}

/** Rows that may only ever be added. Copying from the cloud and rebuilding are the only exceptions. */
function appendOnly(table: string): string {
  return (['UPDATE', 'DELETE'] as const).map((op) => `
    CREATE TRIGGER IF NOT EXISTS trg_keep_${table}_${op.toLowerCase()}
    BEFORE ${op} ON ${table}
    WHEN (SELECT applying_cloud + maintenance FROM sync_flags WHERE id = 1) = 0
    BEGIN SELECT RAISE(ABORT, 'the audit log can not be changed'); END;`).join('\n');
}

export const ALL_MIGRATIONS: Migration[] = [
  {
    name: '001_initial_schema',
    sql: `
      -- Tracks which migrations have been applied
      CREATE TABLE IF NOT EXISTS migrations (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT    NOT NULL UNIQUE,
        applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      -- Singleton: device identity
      CREATE TABLE IF NOT EXISTS device_config (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      -- Singleton: restaurant settings
      CREATE TABLE IF NOT EXISTS restaurant_settings (
        id                   INTEGER PRIMARY KEY CHECK (id = 1),
        restaurant_name      TEXT    NOT NULL DEFAULT 'My Restaurant',
        address              TEXT    NOT NULL DEFAULT '',
        phone                TEXT    NOT NULL DEFAULT '',
        gstin                TEXT    NOT NULL DEFAULT '',
        cgst_rate            INTEGER NOT NULL DEFAULT 250,
        sgst_rate            INTEGER NOT NULL DEFAULT 250,
        service_charge_rate  INTEGER NOT NULL DEFAULT 0,
        upi_id               TEXT    NOT NULL DEFAULT '',
        upi_name             TEXT    NOT NULL DEFAULT '',
        currency             TEXT    NOT NULL DEFAULT 'INR',
        timezone             TEXT    NOT NULL DEFAULT 'Asia/Kolkata',
        financial_year_start TEXT    NOT NULL DEFAULT '04-01',
        printer_type         TEXT    NOT NULL DEFAULT 'network',
        printer_host         TEXT    NOT NULL DEFAULT '',
        printer_port         INTEGER NOT NULL DEFAULT 9100,
        printer_width        INTEGER NOT NULL DEFAULT 48,
        updated_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
      INSERT OR IGNORE INTO restaurant_settings (id) VALUES (1);

      -- Sequences for sequential numbers (e.g. invoice numbers per FY)
      CREATE TABLE IF NOT EXISTS sequences (
        key           TEXT    PRIMARY KEY,
        current_value INTEGER NOT NULL DEFAULT 0
      );

      -- Staff users with PIN authentication
      CREATE TABLE IF NOT EXISTS users (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        role       TEXT NOT NULL CHECK (role IN ('admin','cashier','waiter')),
        pin_hash   TEXT NOT NULL,
        is_active  INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id  TEXT NOT NULL DEFAULT ''
      );

      -- Restaurant floor tables
      CREATE TABLE IF NOT EXISTS restaurant_tables (
        id               TEXT PRIMARY KEY,
        name             TEXT NOT NULL UNIQUE,
        capacity         INTEGER NOT NULL DEFAULT 4,
        status           TEXT NOT NULL DEFAULT 'free'
                           CHECK (status IN ('free','occupied','cleaning')),
        current_order_id TEXT,
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );

      -- Menu categories
      CREATE TABLE IF NOT EXISTS menu_categories (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active  INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id  TEXT NOT NULL DEFAULT ''
      );

      -- Menu items (archive via archived_at, never hard delete)
      CREATE TABLE IF NOT EXISTS menu_items (
        id          TEXT PRIMARY KEY,
        category_id TEXT    NOT NULL REFERENCES menu_categories(id),
        name        TEXT    NOT NULL,
        description TEXT,
        base_price  INTEGER NOT NULL DEFAULT 0,
        is_veg      INTEGER NOT NULL DEFAULT 1,
        is_available INTEGER NOT NULL DEFAULT 1,
        has_variants INTEGER NOT NULL DEFAULT 0,
        cgst_rate   INTEGER NOT NULL DEFAULT 250,
        sgst_rate   INTEGER NOT NULL DEFAULT 250,
        sort_order  INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id   TEXT NOT NULL DEFAULT ''
      );

      -- Item variants (e.g. Small/Medium/Large)
      CREATE TABLE IF NOT EXISTS menu_variants (
        id          TEXT PRIMARY KEY,
        item_id     TEXT NOT NULL REFERENCES menu_items(id),
        name        TEXT NOT NULL,
        price_delta INTEGER NOT NULL DEFAULT 0,
        device_id   TEXT NOT NULL DEFAULT ''
      );

      -- Item add-ons (e.g. Extra Cheese)
      CREATE TABLE IF NOT EXISTS menu_addons (
        id        TEXT PRIMARY KEY,
        item_id   TEXT NOT NULL REFERENCES menu_items(id),
        name      TEXT NOT NULL,
        price     INTEGER NOT NULL DEFAULT 0,
        device_id TEXT NOT NULL DEFAULT ''
      );

      -- Orders (dine-in or takeaway)
      CREATE TABLE IF NOT EXISTS orders (
        id               TEXT PRIMARY KEY,
        table_id         TEXT REFERENCES restaurant_tables(id),
        order_type       TEXT NOT NULL DEFAULT 'dine_in'
                           CHECK (order_type IN ('dine_in','takeaway')),
        status           TEXT NOT NULL DEFAULT 'placed'
                           CHECK (status IN ('placed','completed','cancelled')),
        waiter_user_id   TEXT NOT NULL REFERENCES users(id),
        customer_name    TEXT,
        customer_mobile  TEXT,
        idempotency_key  TEXT NOT NULL UNIQUE,
        notes            TEXT,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );

      -- Order line items (name/price/tax are SNAPSHOTS at time of order)
      CREATE TABLE IF NOT EXISTS order_items (
        id                 TEXT PRIMARY KEY,
        order_id           TEXT NOT NULL REFERENCES orders(id),
        menu_item_id       TEXT NOT NULL,
        menu_item_name     TEXT NOT NULL,
        menu_item_price    INTEGER NOT NULL,
        variant_id         TEXT,
        variant_name       TEXT,
        variant_price_delta INTEGER NOT NULL DEFAULT 0,
        quantity           INTEGER NOT NULL DEFAULT 1,
        instructions       TEXT,
        cgst_rate          INTEGER NOT NULL DEFAULT 250,
        sgst_rate          INTEGER NOT NULL DEFAULT 250,
        cancelled_at       TEXT,
        created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id          TEXT NOT NULL DEFAULT ''
      );

      -- Add-ons attached to an order item
      CREATE TABLE IF NOT EXISTS order_item_addons (
        id            TEXT PRIMARY KEY,
        order_item_id TEXT NOT NULL REFERENCES order_items(id),
        addon_id      TEXT NOT NULL,
        addon_name    TEXT NOT NULL,
        addon_price   INTEGER NOT NULL,
        quantity      INTEGER NOT NULL DEFAULT 1,
        device_id     TEXT NOT NULL DEFAULT ''
      );

      -- Kitchen Order Tickets
      CREATE TABLE IF NOT EXISTS kots (
        id          TEXT PRIMARY KEY,
        order_id    TEXT NOT NULL REFERENCES orders(id),
        table_id    TEXT REFERENCES restaurant_tables(id),
        table_name  TEXT,
        waiter_name TEXT NOT NULL,
        kot_number  INTEGER NOT NULL,
        is_cancel   INTEGER NOT NULL DEFAULT 0,
        is_reprint  INTEGER NOT NULL DEFAULT 0,
        printed_at  TEXT,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id   TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS kot_items (
        id            TEXT PRIMARY KEY,
        kot_id        TEXT NOT NULL REFERENCES kots(id),
        order_item_id TEXT NOT NULL REFERENCES order_items(id),
        item_name     TEXT NOT NULL,
        variant_name  TEXT,
        quantity      INTEGER NOT NULL,
        instructions  TEXT,
        device_id     TEXT NOT NULL DEFAULT ''
      );

      -- Durable print job queue
      CREATE TABLE IF NOT EXISTS print_jobs (
        id           TEXT PRIMARY KEY,
        type         TEXT NOT NULL CHECK (type IN ('kot','bill','test')),
        reference_id TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued','printing','done','failed')),
        payload      TEXT NOT NULL,
        attempts     INTEGER NOT NULL DEFAULT 0,
        last_error   TEXT,
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        completed_at TEXT,
        device_id    TEXT NOT NULL DEFAULT ''
      );

      -- Bills / invoices
      CREATE TABLE IF NOT EXISTS bills (
        id                     TEXT PRIMARY KEY,
        bill_number            TEXT NOT NULL UNIQUE,
        order_id               TEXT REFERENCES orders(id),
        table_id               TEXT REFERENCES restaurant_tables(id),
        table_name             TEXT,
        customer_name          TEXT,
        customer_mobile        TEXT,
        subtotal               INTEGER NOT NULL DEFAULT 0,
        cgst_amount            INTEGER NOT NULL DEFAULT 0,
        sgst_amount            INTEGER NOT NULL DEFAULT 0,
        service_charge_amount  INTEGER NOT NULL DEFAULT 0,
        discount_amount        INTEGER NOT NULL DEFAULT 0,
        discount_type          TEXT CHECK (discount_type IN ('flat','percent')),
        discount_value         INTEGER NOT NULL DEFAULT 0,
        discount_note          TEXT,
        round_off              INTEGER NOT NULL DEFAULT 0,
        grand_total            INTEGER NOT NULL DEFAULT 0,
        status                 TEXT NOT NULL DEFAULT 'finalized'
                                 CHECK (status IN ('finalized','void')),
        created_by             TEXT NOT NULL REFERENCES users(id),
        voided_by              TEXT REFERENCES users(id),
        void_reason            TEXT,
        voided_at              TEXT,
        reissued_as_bill_id    TEXT REFERENCES bills(id),
        created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id              TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS bill_items (
        id            TEXT PRIMARY KEY,
        bill_id       TEXT NOT NULL REFERENCES bills(id),
        order_item_id TEXT,
        item_name     TEXT NOT NULL,
        variant_name  TEXT,
        quantity      INTEGER NOT NULL,
        unit_price    INTEGER NOT NULL,
        cgst_rate     INTEGER NOT NULL DEFAULT 250,
        sgst_rate     INTEGER NOT NULL DEFAULT 250,
        cgst_amount   INTEGER NOT NULL DEFAULT 0,
        sgst_amount   INTEGER NOT NULL DEFAULT 0,
        line_total    INTEGER NOT NULL DEFAULT 0,
        device_id     TEXT NOT NULL DEFAULT ''
      );

      -- Payments
      CREATE TABLE IF NOT EXISTS payments (
        id           TEXT PRIMARY KEY,
        bill_id      TEXT NOT NULL REFERENCES bills(id),
        method       TEXT NOT NULL CHECK (method IN ('cash','upi','split')),
        amount       INTEGER NOT NULL,
        status       TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','confirmed')),
        upi_ref      TEXT,
        confirmed_by TEXT REFERENCES users(id),
        confirmed_at TEXT,
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id    TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS payment_audit (
        id           TEXT PRIMARY KEY,
        payment_id   TEXT NOT NULL REFERENCES payments(id),
        action       TEXT NOT NULL,
        performed_by TEXT NOT NULL REFERENCES users(id),
        notes        TEXT,
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS bill_audit (
        id           TEXT PRIMARY KEY,
        bill_id      TEXT NOT NULL REFERENCES bills(id),
        action       TEXT NOT NULL,
        performed_by TEXT NOT NULL REFERENCES users(id),
        notes        TEXT,
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      -- WhatsApp outbound queue
      CREATE TABLE IF NOT EXISTS whatsapp_queue (
        id         TEXT PRIMARY KEY,
        bill_id    TEXT NOT NULL REFERENCES bills(id),
        mobile     TEXT NOT NULL,
        type       TEXT NOT NULL CHECK (type IN ('bill','receipt')),
        status     TEXT NOT NULL DEFAULT 'queued'
                     CHECK (status IN ('queued','sent','failed')),
        attempts   INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        sent_at    TEXT,
        device_id  TEXT NOT NULL DEFAULT ''
      );

      -- Outbox for future cloud sync (written in same txn as every state change)
      CREATE TABLE IF NOT EXISTS outbox (
        id           TEXT PRIMARY KEY,
        event_name   TEXT NOT NULL,
        payload      TEXT NOT NULL,
        device_id    TEXT NOT NULL DEFAULT '',
        occurred_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        published_at TEXT
      );

      -- Useful indexes
      CREATE INDEX IF NOT EXISTS idx_orders_table        ON orders(table_id);
      CREATE INDEX IF NOT EXISTS idx_orders_status       ON orders(status);
      CREATE INDEX IF NOT EXISTS idx_order_items_order   ON order_items(order_id);
      CREATE INDEX IF NOT EXISTS idx_kots_order          ON kots(order_id);
      CREATE INDEX IF NOT EXISTS idx_print_jobs_status   ON print_jobs(status);
      CREATE INDEX IF NOT EXISTS idx_bills_order         ON bills(order_id);
      CREATE INDEX IF NOT EXISTS idx_payments_bill       ON payments(bill_id);
      CREATE INDEX IF NOT EXISTS idx_outbox_published    ON outbox(published_at);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_status     ON whatsapp_queue(status);
    `,
  },
  {
    name: '002_pin_rate_limit_and_cashier_limit',
    sql: `
      -- PIN attempt rate-limiting (in-process table; cleared on restart – that's fine)
      CREATE TABLE IF NOT EXISTS pin_attempts (
        user_id    TEXT    PRIMARY KEY,
        attempts   INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT
      );

      -- Track whether a user has ever changed their PIN from default
      ALTER TABLE users ADD COLUMN pin_changed_at TEXT;

      -- Cashier-level discount cap in basis points (0 = no cap set)
      ALTER TABLE restaurant_settings ADD COLUMN cashier_discount_max_bps INTEGER NOT NULL DEFAULT 2000;
    `,
  },
  {
    name: '003_printer_name',
    sql: `
      -- Windows USB printer name (as shown in Devices and Printers, e.g. "EPSON TM-T82")
      ALTER TABLE restaurant_settings ADD COLUMN printer_name TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    name: '004_cloud_sync',
    sql: buildCloudSyncMigration(),
  },
  {
    name: '005_printer_setup',
    sql: `
      -- Printer setup (kitchen / bill / stations). One JSON row, local to this PC (never synced).
      CREATE TABLE IF NOT EXISTS printer_setup (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        config     TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Print jobs remember where they go, so a ticket can be re-sent to a different printer
      ALTER TABLE print_jobs ADD COLUMN slot TEXT;
      ALTER TABLE print_jobs ADD COLUMN label TEXT;
      ALTER TABLE print_jobs ADD COLUMN browser INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE print_jobs ADD COLUMN claimed_at TEXT;

      -- Kitchen screen: the kitchen presses "Ready"
      ALTER TABLE kots ADD COLUMN ready_at TEXT;
    `,
  },
  {
    name: '006_agent',
    sql: buildAgentMigration(),
  },
  {
    name: '007_kot_series',
    sql: `
      -- 'L' on a standby PC that is paired with the cloud, so a ticket it makes is "KOT #L3" and can never be mistaken for the
      -- cloud's "KOT #3". Empty everywhere else: numbering carries on exactly as before.
      ALTER TABLE kots ADD COLUMN kot_series TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    name: '008_permissions',
    sql: `
      ALTER TABLE sync_flags ADD COLUMN core_capture INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sync_flags ADD COLUMN maintenance  INTEGER NOT NULL DEFAULT 0;
      -- a PC that is already paired as the cloud's standby copy starts capturing the new records at once
      UPDATE sync_flags SET core_capture = 1 WHERE EXISTS (SELECT 1 FROM device_config WHERE key = 'standby_token');

      -- Role templates. grants = JSON { "bill.discount": { "allow": true, "maxPercentBps": 2000 } }
      CREATE TABLE IF NOT EXISTS roles (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        base       TEXT NOT NULL CHECK (base IN ('admin','cashier','waiter')),
        is_system  INTEGER NOT NULL DEFAULT 0,
        is_waiter  INTEGER NOT NULL DEFAULT 0,
        is_active  INTEGER NOT NULL DEFAULT 1,
        grants     TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL,
        device_id  TEXT NOT NULL DEFAULT ''
      );

      -- Staff: phone, role template, own exceptions, the "Is a waiter" switch. Existing people keep taking orders as before.
      ALTER TABLE users ADD COLUMN phone     TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN role_id   TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN is_waiter INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE users ADD COLUMN overrides TEXT NOT NULL DEFAULT '{}';
      UPDATE users SET role_id = CASE role WHEN 'admin' THEN 'role-owner' WHEN 'cashier' THEN 'role-cashier' ELSE 'role-waiter' END;

      -- Salary lives apart from the staff record, so nothing that lists staff can leak it.
      CREATE TABLE IF NOT EXISTS staff_salaries (
        id         TEXT PRIMARY KEY,
        amount     INTEGER NOT NULL CHECK (amount >= 0),
        type       TEXT NOT NULL CHECK (type IN ('monthly','daily','hourly')),
        updated_at TEXT NOT NULL,
        device_id  TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS salary_requests (
        id           TEXT PRIMARY KEY,
        user_id      TEXT NOT NULL,
        old_amount   INTEGER,
        old_type     TEXT,
        new_amount   INTEGER NOT NULL CHECK (new_amount >= 0),
        new_type     TEXT NOT NULL CHECK (new_type IN ('monthly','daily','hourly')),
        reason       TEXT NOT NULL DEFAULT '',
        status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
        requested_by TEXT NOT NULL,
        requested_at TEXT NOT NULL,
        decided_by   TEXT,
        decided_at   TEXT,
        note         TEXT,
        device_id    TEXT NOT NULL DEFAULT ''
      );

      -- "Please approve this": used when an action is set to need approval from another person.
      CREATE TABLE IF NOT EXISTS approvals (
        id           TEXT PRIMARY KEY,
        action       TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        summary      TEXT NOT NULL,
        reason       TEXT NOT NULL DEFAULT '',
        status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
        requested_by TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        decided_by   TEXT,
        decided_at   TEXT,
        note         TEXT,
        used_at      TEXT,
        device_id    TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at);

      -- Who changed what, when, before, after and why. Rows are only ever added.
      CREATE TABLE IF NOT EXISTS audit_log (
        id          TEXT PRIMARY KEY,
        at          TEXT NOT NULL,
        user_id     TEXT,
        action      TEXT NOT NULL,
        entity      TEXT NOT NULL,
        entity_id   TEXT NOT NULL DEFAULT '',
        summary     TEXT NOT NULL,
        before_json TEXT,
        after_json  TEXT,
        reason      TEXT,
        approved_by TEXT,
        device_id   TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
      ${appendOnly('audit_log')}

      -- Settings that are lists or rules (approval rules, PIN rule, later: payment modes, offers...). One JSON per key.
      CREATE TABLE IF NOT EXISTS app_config (
        id         TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        device_id  TEXT NOT NULL DEFAULT ''
      );
      ${coreTriggers([
        { table: 'roles', entity: 'role' },
        { table: 'staff_salaries', entity: 'salary' },
        { table: 'salary_requests', entity: 'salary_request' },
        { table: 'approvals', entity: 'approval' },
        { table: 'audit_log', entity: 'audit' },
        { table: 'app_config', entity: 'app_config' },
      ])}
    `,
  },
  {
    name: '009_billing_core',
    rebuildsTables: true,
    sql: `
      -- Bills: what kind of order, which rules were used, and the money that phase 2 adds. Old bills keep working:
      -- every column has a default that means "as before".
      ALTER TABLE bills ADD COLUMN order_type      TEXT    NOT NULL DEFAULT 'dine_in';
      ALTER TABLE bills ADD COLUMN packaging_amount INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bills ADD COLUMN delivery_amount  INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bills ADD COLUMN igst_amount      INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bills ADD COLUMN offer_discount   INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bills ADD COLUMN offer_names      TEXT    NOT NULL DEFAULT '';
      ALTER TABLE bills ADD COLUMN complimentary    INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bills ADD COLUMN complimentary_amount INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bills ADD COLUMN complimentary_reason TEXT;
      ALTER TABLE bills ADD COLUMN non_tax          INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bills ADD COLUMN interstate       INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bills ADD COLUMN prices_include_tax INTEGER NOT NULL DEFAULT 0;
      -- a bill that is one part of a split: all parts of one split share the same group
      ALTER TABLE bills ADD COLUMN split_group    TEXT;
      ALTER TABLE bills ADD COLUMN split_part     INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bills ADD COLUMN split_of       INTEGER NOT NULL DEFAULT 0;
      -- how one bill is shared between guests: a list of amounts in paise
      ALTER TABLE bills ADD COLUMN payment_plan   TEXT;
      ALTER TABLE bill_items ADD COLUMN igst_amount   INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bill_items ADD COLUMN complimentary INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bill_items ADD COLUMN portion       INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bill_items ADD COLUMN menu_item_id  TEXT;
      -- payments: the mode is now the owner's own list, so the old CHECK (cash/upi/split) has to go. SQLite can not
      -- drop a CHECK, so the table is rebuilt with the same rows.
      CREATE TABLE payments_new (
        id           TEXT PRIMARY KEY,
        bill_id      TEXT NOT NULL REFERENCES bills(id),
        method       TEXT NOT NULL,
        amount       INTEGER NOT NULL,
        status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed')),
        upi_ref      TEXT,
        confirmed_by TEXT REFERENCES users(id),
        confirmed_at TEXT,
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id    TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO payments_new SELECT id,bill_id,method,amount,status,upi_ref,confirmed_by,confirmed_at,created_at,device_id FROM payments;
      DROP TABLE payments;
      ALTER TABLE payments_new RENAME TO payments;

      -- Orders: takeaway and delivery are not the only kinds any more; the old CHECK is rebuilt the same way.
      CREATE TABLE orders_new (
        id               TEXT PRIMARY KEY,
        table_id         TEXT REFERENCES restaurant_tables(id),
        order_type       TEXT NOT NULL DEFAULT 'dine_in',
        status           TEXT NOT NULL DEFAULT 'placed' CHECK (status IN ('placed','completed','cancelled')),
        waiter_user_id   TEXT NOT NULL REFERENCES users(id),
        customer_name    TEXT,
        customer_mobile  TEXT,
        idempotency_key  TEXT NOT NULL UNIQUE,
        notes            TEXT,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO orders_new SELECT id,table_id,order_type,status,waiter_user_id,customer_name,customer_mobile,idempotency_key,notes,created_at,updated_at,device_id FROM orders;
      DROP TABLE orders;
      ALTER TABLE orders_new RENAME TO orders;
      ALTER TABLE order_items ADD COLUMN complimentary INTEGER NOT NULL DEFAULT 0;

      -- Money given back. The original bill is never changed: this is a credit note of its own.
      CREATE TABLE IF NOT EXISTS refunds (
        id            TEXT PRIMARY KEY,
        refund_number TEXT NOT NULL UNIQUE,
        bill_id       TEXT NOT NULL REFERENCES bills(id),
        amount        INTEGER NOT NULL CHECK (amount > 0),
        mode          TEXT NOT NULL,
        reason        TEXT NOT NULL,
        is_full       INTEGER NOT NULL DEFAULT 0,
        created_by    TEXT NOT NULL REFERENCES users(id),
        approved_by   TEXT REFERENCES users(id),
        created_at    TEXT NOT NULL,
        device_id     TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS refund_items (
        id           TEXT PRIMARY KEY,
        refund_id    TEXT NOT NULL REFERENCES refunds(id),
        bill_item_id TEXT NOT NULL,
        item_name    TEXT NOT NULL,
        quantity     INTEGER NOT NULL,
        amount       INTEGER NOT NULL,
        device_id    TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_refunds_bill ON refunds(bill_id);

      -- Offers, and one row for each time an offer was used (for the limits and the reports).
      CREATE TABLE IF NOT EXISTS offers (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        data       TEXT NOT NULL,
        is_active  INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        device_id  TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS offer_usages (
        id              TEXT PRIMARY KEY,
        offer_id        TEXT NOT NULL,
        offer_name      TEXT NOT NULL,
        bill_id         TEXT NOT NULL,
        customer_mobile TEXT,
        amount          INTEGER NOT NULL,
        used_at         TEXT NOT NULL,
        device_id       TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_offer_usage ON offer_usages(offer_id, used_at);

      -- Day end: the cash the day started with, what was counted, and the difference.
      CREATE TABLE IF NOT EXISTS cash_days (
        id            TEXT PRIMARY KEY,
        opening       INTEGER NOT NULL DEFAULT 0,
        counted       TEXT NOT NULL DEFAULT '{}',
        note          TEXT,
        closed_at     TEXT,
        closed_by     TEXT REFERENCES users(id),
        opened_by     TEXT REFERENCES users(id),
        updated_at    TEXT NOT NULL,
        device_id     TEXT NOT NULL DEFAULT ''
      );
      ${syncTriggersFor(['payments', 'orders'])}
      ${coreTriggers([
        { table: 'refunds', entity: 'refund' },
        { table: 'refund_items', entity: 'refund', id: (r) => `${r}.refund_id` },
        { table: 'offers', entity: 'offer' },
        { table: 'offer_usages', entity: 'offer_usage' },
        { table: 'cash_days', entity: 'cash_day' },
      ])}
    `,
  },

  // ── Phase 3: branding, bill design, KOT and UPI ───────────────────────────────────────────────────────────────────
  {
    name: '010_branding_kot',
    sql: `
      -- The kitchen ticket as kitchens expect it: whose order, for how many people, which course, and whether the
      -- ticket adds items or takes them away. Old rows get sensible values, so nothing breaks.
      ALTER TABLE orders      ADD COLUMN covers       INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE order_items ADD COLUMN course       INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE order_items ADD COLUMN priority     INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE kots        ADD COLUMN is_update    INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE kots        ADD COLUMN reason       TEXT;
      ALTER TABLE kot_items   ADD COLUMN course       INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE kot_items   ADD COLUMN priority     INTEGER NOT NULL DEFAULT 0;
      -- a short code for each person, printed on the KOT ("R1" for Ravi)
      ALTER TABLE users       ADD COLUMN staff_code   TEXT NOT NULL DEFAULT '';

      -- A waiter asking for a change to an order the kitchen already has.
      CREATE TABLE IF NOT EXISTS kot_change_requests (
        id            TEXT PRIMARY KEY,
        order_id      TEXT NOT NULL REFERENCES orders(id),
        order_item_id TEXT REFERENCES order_items(id),
        kind          TEXT NOT NULL,                 -- 'cancel' or 'note'
        reason        TEXT NOT NULL,
        note          TEXT,
        status        TEXT NOT NULL DEFAULT 'pending', -- pending | done | refused
        requested_by  TEXT NOT NULL REFERENCES users(id),
        decided_by    TEXT REFERENCES users(id),
        decided_at    TEXT,
        decision_note TEXT,
        created_at    TEXT NOT NULL,
        device_id     TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_kcr_status ON kot_change_requests(status, created_at);

      -- How many UPI payments in a row did not come, so the POS can offer the backup id.
      INSERT OR IGNORE INTO app_config(id, value, updated_at, device_id)
        VALUES('upi.failures', '0', datetime('now'), '');

      ${coreTriggers([
        { table: 'kot_change_requests', entity: 'kot_change_request' },
      ])}
    `,
  },

  // ── Phase 4: tables and sections, holds, expenses ─────────────────────────────────────────────────────────────────
  {
    name: '011_tables_expenses',
    sql: `
      -- Sections ("Garden", "AC hall") and a way to remove a table without losing the bills that were made on it.
      ALTER TABLE restaurant_tables ADD COLUMN section    TEXT    NOT NULL DEFAULT '';
      ALTER TABLE restaurant_tables ADD COLUMN is_active  INTEGER NOT NULL DEFAULT 1;

      -- Holding a table (no orders taken) or a whole service (takeaway, delivery, Swiggy, Zomato).
      CREATE TABLE IF NOT EXISTS holds (
        id           TEXT PRIMARY KEY,
        kind         TEXT NOT NULL,                 -- 'table' or 'service'
        target_id    TEXT NOT NULL,
        target_name  TEXT NOT NULL,
        reason       TEXT NOT NULL DEFAULT '',
        held_by      TEXT NOT NULL REFERENCES users(id),
        held_at      TEXT NOT NULL,
        release_at   TEXT,                          -- lifts by itself at this time (NULL = when somebody lifts it)
        status       TEXT NOT NULL DEFAULT 'active', -- active | released
        released_by  TEXT REFERENCES users(id),
        released_at  TEXT,
        release_note TEXT,
        device_id    TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_holds_target ON holds(kind, target_id, status);

      -- Money spent. A row is never edited and never deleted: a mistake is cancelled with expense_voids.
      CREATE TABLE IF NOT EXISTS expenses (
        id            TEXT PRIMARY KEY,
        day           TEXT NOT NULL,                -- 2026-04-01, in the shop's own time
        category_id   TEXT NOT NULL,
        category_name TEXT NOT NULL,
        vendor_id     TEXT,
        vendor_name   TEXT,
        amount        INTEGER NOT NULL CHECK (amount > 0),
        mode          TEXT NOT NULL,
        note          TEXT NOT NULL DEFAULT '',
        photo         TEXT NOT NULL DEFAULT '',
        status        TEXT NOT NULL DEFAULT 'approved', -- approved | pending | rejected
        created_by    TEXT NOT NULL REFERENCES users(id),
        created_at    TEXT NOT NULL,
        decided_by    TEXT REFERENCES users(id),
        decided_at    TEXT,
        decision_note TEXT,
        recurring_id  TEXT,
        device_id     TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_expenses_day ON expenses(day);

      CREATE TABLE IF NOT EXISTS expense_voids (
        id          TEXT PRIMARY KEY,               -- the id of the expense that was cancelled
        reason      TEXT NOT NULL,
        voided_by   TEXT NOT NULL REFERENCES users(id),
        voided_at   TEXT NOT NULL,
        device_id   TEXT NOT NULL DEFAULT ''
      );

      -- Rent, salary, gas: an expense that repeats. The expenses it makes have fixed ids, so two machines can never
      -- make the same one twice.
      CREATE TABLE IF NOT EXISTS expense_recurring (
        id            TEXT PRIMARY KEY,
        category_id   TEXT NOT NULL,
        category_name TEXT NOT NULL,
        vendor_id     TEXT,
        vendor_name   TEXT,
        amount        INTEGER NOT NULL CHECK (amount > 0),
        mode          TEXT NOT NULL,
        note          TEXT NOT NULL DEFAULT '',
        every         TEXT NOT NULL,                -- daily | weekly | monthly
        start_day     TEXT NOT NULL,
        status        TEXT NOT NULL DEFAULT 'active', -- active | stopped
        created_by    TEXT NOT NULL REFERENCES users(id),
        created_at    TEXT NOT NULL,
        stopped_by    TEXT REFERENCES users(id),
        stopped_at    TEXT,
        device_id     TEXT NOT NULL DEFAULT ''
      );

      ${coreTriggers([
        { table: 'holds', entity: 'hold' },
        { table: 'expenses', entity: 'expense' },
        { table: 'expense_voids', entity: 'expense_void' },
        { table: 'expense_recurring', entity: 'expense_recurring' },
      ])}
    `,
  },

  // ── Phase 5: inventory ───────────────────────────────────────────────────────────────
  {
    name: '012_inventory',
    sql: `
      -- Stock items (ingredients / provisions)
      CREATE TABLE IF NOT EXISTS inventory_items (
        id               TEXT PRIMARY KEY,
        name             TEXT NOT NULL,
        sku              TEXT,
        category         TEXT,
        purchase_unit    TEXT NOT NULL DEFAULT 'piece' CHECK (purchase_unit IN ('kg','g','l','ml','piece','pack')),
        storage_unit     TEXT NOT NULL DEFAULT 'piece' CHECK (storage_unit IN ('kg','g','l','ml','piece','pack')),
        recipe_unit      TEXT NOT NULL DEFAULT 'piece' CHECK (recipe_unit IN ('kg','g','l','ml','piece','pack')),
        purchase_to_storage REAL NOT NULL DEFAULT 1,
        storage_to_recipe  REAL NOT NULL DEFAULT 1,
        min_stock        REAL NOT NULL DEFAULT 0,
        low_stock_alert  INTEGER NOT NULL DEFAULT 0,
        negative_stock_policy TEXT NOT NULL DEFAULT 'warn' CHECK (negative_stock_policy IN ('block','warn','allow')),
        is_active        INTEGER NOT NULL DEFAULT 1,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_inventory_items_active ON inventory_items(is_active);
      CREATE INDEX IF NOT EXISTS idx_inventory_items_low_stock ON inventory_items(low_stock_alert, min_stock);

      -- Unit conversion factors (to_unit per 1 from_unit)
      CREATE TABLE IF NOT EXISTS unit_conversions (
        id          TEXT PRIMARY KEY,
        from_unit   TEXT NOT NULL CHECK (from_unit IN ('kg','g','l','ml','piece','pack')),
        to_unit     TEXT NOT NULL CHECK (to_unit IN ('kg','g','l','ml','piece','pack')),
        factor      REAL NOT NULL DEFAULT 1,
        device_id   TEXT NOT NULL DEFAULT ''
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_unit_conversions_unique ON unit_conversions(from_unit, to_unit);

      -- Suppliers
      CREATE TABLE IF NOT EXISTS suppliers (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        phone      TEXT,
        email      TEXT,
        gstin      TEXT,
        address    TEXT,
        is_active  INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id  TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_suppliers_active ON suppliers(is_active);

      -- Purchases / goods received notes (GRN)
      CREATE TABLE IF NOT EXISTS purchases (
        id             TEXT PRIMARY KEY,
        supplier_id    TEXT REFERENCES suppliers(id),
        purchase_date  TEXT NOT NULL,
        invoice_no     TEXT,
        total_amount   INTEGER NOT NULL DEFAULT 0,
        status         TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('ordered','received','partial')),
        received_by    TEXT REFERENCES users(id),
        notes          TEXT,
        created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id      TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_purchases_date ON purchases(purchase_date);
      CREATE INDEX IF NOT EXISTS idx_purchases_status ON purchases(status);

      -- Purchase line items (purchase units)
      CREATE TABLE IF NOT EXISTS purchase_items (
        id                TEXT PRIMARY KEY,
        purchase_id       TEXT NOT NULL REFERENCES purchases(id),
        inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id),
        inventory_item_name TEXT NOT NULL,
        quantity          REAL NOT NULL DEFAULT 0,
        unit              TEXT NOT NULL CHECK (unit IN ('kg','g','l','ml','piece','pack')),
        unit_cost         INTEGER NOT NULL DEFAULT 0,
        batch_no          TEXT,
        mfg_date          TEXT,
        expiry_date       TEXT,
        device_id         TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase ON purchase_items(purchase_id);
      CREATE INDEX IF NOT EXISTS idx_purchase_items_item ON purchase_items(inventory_item_id);

      -- Stock batches (FIFO / FEFO costing)
      CREATE TABLE IF NOT EXISTS stock_batches (
        id               TEXT PRIMARY KEY,
        inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id),
        quantity         REAL NOT NULL DEFAULT 0,
        unit             TEXT NOT NULL CHECK (unit IN ('kg','g','l','ml','piece','pack')),
        cost_per_unit    INTEGER NOT NULL DEFAULT 0,
        batch_no         TEXT,
        mfg_date         TEXT,
        expiry_date      TEXT,
        received_date    TEXT,
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_stock_batches_item ON stock_batches(inventory_item_id);
      CREATE INDEX IF NOT EXISTS idx_stock_batches_expiry ON stock_batches(expiry_date);

      -- Stock movement ledger (one row per stock change, signed quantity in storage units)
      CREATE TABLE IF NOT EXISTS stock_movements (
        id               TEXT PRIMARY KEY,
        inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id),
        type             TEXT NOT NULL CHECK (type IN ('purchase','usage','adjustment','wastage','return')),
        quantity         REAL NOT NULL DEFAULT 0,
        unit             TEXT NOT NULL CHECK (unit IN ('kg','g','l','ml','piece','pack')),
        reason           TEXT,
        reference_type   TEXT,
        reference_id     TEXT,
        created_by       TEXT NOT NULL REFERENCES users(id),
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_stock_movements_item ON stock_movements(inventory_item_id);
      CREATE INDEX IF NOT EXISTS idx_stock_movements_date ON stock_movements(created_at);
      CREATE INDEX IF NOT EXISTS idx_stock_movements_ref ON stock_movements(reference_type, reference_id);

      -- Physical stock counts
      CREATE TABLE IF NOT EXISTS stock_counts (
        id           TEXT PRIMARY KEY,
        count_date   TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','counted','approved')),
        created_by   TEXT NOT NULL REFERENCES users(id),
        approved_by  TEXT REFERENCES users(id),
        notes        TEXT,
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id    TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_stock_counts_status ON stock_counts(status);
      CREATE INDEX IF NOT EXISTS idx_stock_counts_date ON stock_counts(count_date);

      CREATE TABLE IF NOT EXISTS stock_count_items (
        id                TEXT PRIMARY KEY,
        stock_count_id    TEXT NOT NULL REFERENCES stock_counts(id),
        inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id),
        inventory_item_name TEXT NOT NULL,
        expected_qty      REAL NOT NULL DEFAULT 0,
        counted_qty       REAL,
        variance_qty      REAL,
        device_id         TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_stock_count_items_count ON stock_count_items(stock_count_id);

      -- Manual stock adjustments (add / reduce)
      CREATE TABLE IF NOT EXISTS adjustments (
        id               TEXT PRIMARY KEY,
        inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id),
        quantity         REAL NOT NULL DEFAULT 0,
        unit             TEXT NOT NULL CHECK (unit IN ('kg','g','l','ml','piece','pack')),
        reason           TEXT,
        type             TEXT NOT NULL DEFAULT 'add' CHECK (type IN ('add','reduce')),
        created_by       TEXT NOT NULL REFERENCES users(id),
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_adjustments_item ON adjustments(inventory_item_id);

      -- Wastage records
      CREATE TABLE IF NOT EXISTS wastage_records (
        id               TEXT PRIMARY KEY,
        inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id),
        quantity         REAL NOT NULL DEFAULT 0,
        unit             TEXT NOT NULL CHECK (unit IN ('kg','g','l','ml','piece','pack')),
        reason           TEXT,
        cost_per_unit    INTEGER NOT NULL DEFAULT 0,
        total_cost       INTEGER NOT NULL DEFAULT 0,
        created_by       TEXT NOT NULL REFERENCES users(id),
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_wastage_records_item ON wastage_records(inventory_item_id);
      CREATE INDEX IF NOT EXISTS idx_wastage_records_date ON wastage_records(created_at);

      -- Recipes (ingredients per menu item / variant / addon)
      CREATE TABLE IF NOT EXISTS recipes (
        id             TEXT PRIMARY KEY,
        menu_item_id   TEXT NOT NULL REFERENCES menu_items(id),
        variant_id     TEXT REFERENCES menu_variants(id),
        addon_id       TEXT REFERENCES menu_addons(id),
        deduction_mode TEXT NOT NULL DEFAULT 'recipe_wise' CHECK (deduction_mode IN ('recipe_wise','item_wise')),
        yield_qty      REAL NOT NULL DEFAULT 1,
        yield_unit     TEXT NOT NULL DEFAULT 'piece' CHECK (yield_unit IN ('kg','g','l','ml','piece','pack')),
        wastage_pct    REAL NOT NULL DEFAULT 0,
        is_active      INTEGER NOT NULL DEFAULT 1,
        created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id      TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_recipes_menu_item ON recipes(menu_item_id);

      CREATE TABLE IF NOT EXISTS recipe_ingredients (
        id               TEXT PRIMARY KEY,
        recipe_id        TEXT NOT NULL REFERENCES recipes(id),
        inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id),
        inventory_item_name TEXT NOT NULL,
        quantity         REAL NOT NULL DEFAULT 0,
        unit             TEXT NOT NULL CHECK (unit IN ('kg','g','l','ml','piece','pack')),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_recipe_ingredients_recipe ON recipe_ingredients(recipe_id);

      -- Inventory settings (singleton)
      ALTER TABLE restaurant_settings ADD COLUMN inventory_enabled INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE restaurant_settings ADD COLUMN low_stock_alerts_enabled INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE restaurant_settings ADD COLUMN stock_deduction_timing TEXT NOT NULL DEFAULT 'at_kot' CHECK (stock_deduction_timing IN ('at_kot','at_bill'));
      ALTER TABLE restaurant_settings ADD COLUMN negative_stock_policy TEXT NOT NULL DEFAULT 'warn' CHECK (negative_stock_policy IN ('block','warn','allow'));
      ALTER TABLE restaurant_settings ADD COLUMN default_deduction_mode TEXT NOT NULL DEFAULT 'recipe_wise' CHECK (default_deduction_mode IN ('recipe_wise','item_wise'));

      -- Stock reservations (prevent overselling under concurrent orders)
      CREATE TABLE IF NOT EXISTS stock_reservations (
        id               TEXT PRIMARY KEY,
        inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id),
        quantity         REAL NOT NULL DEFAULT 0,
        unit             TEXT NOT NULL CHECK (unit IN ('kg','g','l','ml','piece','pack')),
        reference_type   TEXT NOT NULL,
        reference_id     TEXT NOT NULL,
        expires_at       TEXT NOT NULL,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_stock_reservations_item ON stock_reservations(inventory_item_id);
      CREATE INDEX IF NOT EXISTS idx_stock_reservations_ref ON stock_reservations(reference_type, reference_id);
      CREATE INDEX IF NOT EXISTS idx_stock_reservations_expires ON stock_reservations(expires_at);

      ${coreTriggers([
        { table: 'inventory_items', entity: 'inventory_item' },
        { table: 'suppliers', entity: 'supplier' },
        { table: 'purchases', entity: 'purchase' },
        { table: 'purchase_items', entity: 'purchase_item' },
        { table: 'stock_batches', entity: 'stock_batch' },
        { table: 'stock_movements', entity: 'stock_movement' },
        { table: 'stock_counts', entity: 'stock_count' },
        { table: 'stock_count_items', entity: 'stock_count_item' },
        { table: 'adjustments', entity: 'adjustment' },
        { table: 'wastage_records', entity: 'wastage_record' },
        { table: 'recipes', entity: 'recipe' },
        { table: 'recipe_ingredients', entity: 'recipe_ingredient' },
        { table: 'stock_reservations', entity: 'stock_reservation' },
      ])}
    `,
  },

  // ── Phase 6: staff shifts and attendance ─────────────────────────────────────
  {
    name: '013_staff_shifts',
    sql: `
      -- Shift templates (template for shifts)
      CREATE TABLE IF NOT EXISTS shift_templates (
        id               TEXT PRIMARY KEY,
        name             TEXT NOT NULL,
        start_time       TEXT NOT NULL,
        end_time         TEXT NOT NULL,
        break_minutes    INTEGER NOT NULL DEFAULT 0,
        late_grace_minutes INTEGER NOT NULL DEFAULT 0,
        early_exit_grace_minutes INTEGER NOT NULL DEFAULT 0,
        overnight_allowed INTEGER NOT NULL DEFAULT 0,
        is_active        INTEGER NOT NULL DEFAULT 1,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );

      -- Shift assignments (assign a shift template to a staff member for a date)
      CREATE TABLE IF NOT EXISTS shift_assignments (
        id               TEXT PRIMARY KEY,
        staff_id         TEXT NOT NULL REFERENCES users(id),
        shift_template_id TEXT NOT NULL REFERENCES shift_templates(id),
        date             TEXT NOT NULL,
        start_override   TEXT,
        end_override     TEXT,
        is_week_off      INTEGER NOT NULL DEFAULT 0,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_shift_assignments_staff ON shift_assignments(staff_id);
      CREATE INDEX IF NOT EXISTS idx_shift_assignments_date ON shift_assignments(date);

      -- Locations (GPS-based check-in locations)
      CREATE TABLE IF NOT EXISTS locations (
        id               TEXT PRIMARY KEY,
        name             TEXT NOT NULL,
        latitude         REAL NOT NULL,
        longitude        REAL NOT NULL,
        radius_meters    INTEGER NOT NULL DEFAULT 100,
        is_active        INTEGER NOT NULL DEFAULT 1,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );

      -- QR codes (for check-in/check-out)
      CREATE TABLE IF NOT EXISTS qr_codes (
        id               TEXT PRIMARY KEY,
        name             TEXT NOT NULL,
        token_hash       TEXT NOT NULL,
        location_id      TEXT REFERENCES locations(id),
        is_active        INTEGER NOT NULL DEFAULT 1,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT '',
        last_used_at     TEXT
      );

      -- Punches (clock in/out records)
      CREATE TABLE IF NOT EXISTS punches (
        id               TEXT PRIMARY KEY,
        staff_id         TEXT NOT NULL REFERENCES users(id),
        type             TEXT NOT NULL CHECK (type IN ('check_in','check_out')),
        qr_token_hash    TEXT,
        latitude         REAL,
        longitude        REAL,
        accuracy         REAL,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT '',
        is_suspicious    INTEGER NOT NULL DEFAULT 0,
        suspicion_reason TEXT
      );

      -- Overtime
      CREATE TABLE IF NOT EXISTS overtime (
        id               TEXT PRIMARY KEY,
        staff_id         TEXT NOT NULL REFERENCES users(id),
        start_time       TEXT NOT NULL,
        end_time         TEXT NOT NULL,
        hours            REAL NOT NULL DEFAULT 0,
        rate_multiplier  REAL NOT NULL DEFAULT 1.0,
        amount           INTEGER NOT NULL DEFAULT 0,
        status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
        approver_id      TEXT REFERENCES users(id),
        decided_at       TEXT,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );

      -- Leave types
      CREATE TABLE IF NOT EXISTS leave_types (
        id               TEXT PRIMARY KEY,
        name             TEXT NOT NULL,
        type             TEXT NOT NULL CHECK (type IN ('paid','unpaid','sick','custom')),
        is_active        INTEGER NOT NULL DEFAULT 1,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );

      -- Manual attendance
      CREATE TABLE IF NOT EXISTS manual_attendance (
        id               TEXT PRIMARY KEY,
        staff_id         TEXT NOT NULL REFERENCES users(id),
        date             TEXT NOT NULL,
        type             TEXT NOT NULL CHECK (type IN ('present','half_day','full_day','absent','leave')),
        leave_type_id    TEXT REFERENCES leave_types(id),
        reason           TEXT,
        created_by       TEXT NOT NULL REFERENCES users(id),
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );

      ${coreTriggers([
        { table: 'shift_templates', entity: 'shift_template' },
        { table: 'shift_assignments', entity: 'shift_assignment' },
        { table: 'locations', entity: 'location' },
        { table: 'qr_codes', entity: 'qr_code' },
        { table: 'punches', entity: 'punch' },
        { table: 'overtime', entity: 'overtime' },
        { table: 'leave_types', entity: 'leave_type' },
        { table: 'manual_attendance', entity: 'manual_attendance' },
      ])}
    `,
  },

  // ── Phase 6b: attendance settings ─────────────────────────────────────────
  {
    name: '014_attendance_settings',
    sql: `
      -- Client-generated stable punch id (idempotent retries, emergency hand-back)
      ALTER TABLE punches ADD COLUMN client_punch_id TEXT;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_punches_client_punch_id ON punches(client_punch_id) WHERE client_punch_id IS NOT NULL;

      -- Attendance settings
      ALTER TABLE restaurant_settings ADD COLUMN attendance_accuracy_meters INTEGER NOT NULL DEFAULT 100;
      ALTER TABLE restaurant_settings ADD COLUMN attendance_gps_required INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE restaurant_settings ADD COLUMN overtime_approval_required INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE restaurant_settings ADD COLUMN whatsapp_on_shift_change INTEGER NOT NULL DEFAULT 0;
    `,
  },

  // ── Phase 6c: attendance alerts ───────────────────────────────────────────
  {
    name: '015_attendance_alerts',
    sql: `
      -- Alerts raised when a punched-in staff member's next check-in is outside the radius
      CREATE TABLE IF NOT EXISTS attendance_alerts (
        id               TEXT PRIMARY KEY,
        staff_id         TEXT NOT NULL REFERENCES users(id),
        punch_id         TEXT NOT NULL REFERENCES punches(id),
        type             TEXT NOT NULL DEFAULT 'outside_radius' CHECK (type IN ('outside_radius')),
        status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','resolved')),
        resolution       TEXT CHECK (resolution IN ('punch_out','official_work')),
        reason           TEXT,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        resolved_at      TEXT,
        resolved_by      TEXT REFERENCES users(id),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_attendance_alerts_staff ON attendance_alerts(staff_id);
      CREATE INDEX IF NOT EXISTS idx_attendance_alerts_status ON attendance_alerts(status);

      -- Location for shift assignments (roster location)
      ALTER TABLE shift_assignments ADD COLUMN location_id TEXT REFERENCES locations(id);

      -- WhatsApp message text for shift changes and other non-bill messages
      ALTER TABLE whatsapp_queue ADD COLUMN message TEXT;
    `,
  },

  // ── Phase 7: Swiggy & Zomato aggregator channels ─────────────────────────
  {
    name: '016_swiggy_zomato',
    sql: `
      -- Aggregator channels: Swiggy, Zomato config per restaurant
      CREATE TABLE IF NOT EXISTS aggregator_channels (
        id               TEXT PRIMARY KEY,
        channel          TEXT NOT NULL CHECK (channel IN ('swiggy','zomato')),
        name             TEXT NOT NULL,
        api_key          TEXT NOT NULL DEFAULT '',
        api_secret       TEXT NOT NULL DEFAULT '',
        webhook_url      TEXT NOT NULL DEFAULT '',
        is_active        INTEGER NOT NULL DEFAULT 1,
        direct_to_kitchen INTEGER NOT NULL DEFAULT 0,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_aggregator_channels_channel ON aggregator_channels(channel);
      CREATE INDEX IF NOT EXISTS idx_aggregator_channels_active ON aggregator_channels(is_active);

      -- Aggregator orders: orders received from Swiggy / Zomato
      CREATE TABLE IF NOT EXISTS aggregator_orders (
        id               TEXT PRIMARY KEY,
        channel_order_id TEXT NOT NULL,
        channel          TEXT NOT NULL CHECK (channel IN ('swiggy','zomato')),
        customer_name    TEXT NOT NULL DEFAULT '',
        customer_mobile  TEXT NOT NULL DEFAULT '',
        delivery_address TEXT NOT NULL DEFAULT '',
        delivery_person  TEXT NOT NULL DEFAULT '',
        pickup_destination TEXT NOT NULL DEFAULT '',
        source           TEXT NOT NULL DEFAULT 'aggregator',
        status           TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received','accepted','preparing','ready','out_for_delivery','delivered','cancelled')),
        assigned_kitchen_section TEXT NOT NULL DEFAULT '',
        total_amount     INTEGER NOT NULL DEFAULT 0,
        channel_order_data TEXT NOT NULL DEFAULT '{}',  -- raw JSON from channel webhook
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_aggregator_orders_channel_order ON aggregator_orders(channel, channel_order_id);
      CREATE INDEX IF NOT EXISTS idx_aggregator_orders_channel ON aggregator_orders(channel);
      CREATE INDEX IF NOT EXISTS idx_aggregator_orders_status ON aggregator_orders(status);

      -- Integration events: webhook events received from aggregator channels
      CREATE TABLE IF NOT EXISTS integration_events (
        id               TEXT PRIMARY KEY,
        channel          TEXT NOT NULL CHECK (channel IN ('swiggy','zomato')),
        event_type       TEXT NOT NULL,  -- order_received, order_acknowledged, order_cancelled, order_status_updated
        channel_order_id TEXT NOT NULL,
        payload          TEXT NOT NULL DEFAULT '{}',  -- raw JSON from webhook
        processed        INTEGER NOT NULL DEFAULT 0,
        created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id        TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_integration_events_channel ON integration_events(channel);
      CREATE INDEX IF NOT EXISTS idx_integration_events_processed ON integration_events(processed);
      CREATE INDEX IF NOT EXISTS idx_integration_events_channel_order ON integration_events(channel, channel_order_id);
    `,
  },

  // ── Phase 7b: Menu channel availability overrides ────────────────────────
  {
    name: '017_menu_channel_availability',
    sql: `
      -- Menu item availability per aggregator channel
      -- Allows hiding items on Swiggy but keeping them on Zomato/Dine-in
      CREATE TABLE IF NOT EXISTS menu_channel_availability (
        menu_item_id   TEXT NOT NULL REFERENCES menu_items(id),
        channel        TEXT NOT NULL CHECK (channel IN ('swiggy','zomato')),
        is_available   INTEGER NOT NULL DEFAULT 1,
        updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        device_id      TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (menu_item_id, channel)
      );
      CREATE INDEX IF NOT EXISTS idx_menu_channel_availability_channel ON menu_channel_availability(channel);
    `,
  },
];
