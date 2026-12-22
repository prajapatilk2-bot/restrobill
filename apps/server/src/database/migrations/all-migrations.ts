/**
 * Database migrations – run in order, each runs once.
 * NEVER modify an existing migration; ADD a new one instead.
 */

export interface Migration {
  name: string;
  sql: string;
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
    name: '006_inventory',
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
    `,
  },
];
