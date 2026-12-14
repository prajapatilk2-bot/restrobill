/**
 * Database migrations – run in order, each runs once.
 * NEVER modify an existing migration; ADD a new one instead.
 */

export interface Migration {
  name: string;
  sql: string;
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
];
