/**
 * Versioned cloud migrations. NEVER edit an applied migration; add a new one.
 * Every table that holds restaurant data carries restaurant_id and every query
 * in the app filters on it (see modules/*). gen_random_uuid() is built in on PG13+.
 */
export interface CloudMigration {
  name: string;
  sql: string;
}

export const MIGRATIONS: CloudMigration[] = [
  {
    name: '001_initial',
    sql: `
      CREATE TABLE restaurants (
        id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name       TEXT NOT NULL,
        timezone   TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE owner_users (
        id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id   UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        username        TEXT NOT NULL,
        password_hash   TEXT NOT NULL,
        failed_attempts INT  NOT NULL DEFAULT 0,
        locked_until    TIMESTAMPTZ,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX owner_users_username ON owner_users (lower(username));

      CREATE TABLE owner_sessions (
        token_hash    TEXT PRIMARY KEY,
        owner_id      UUID NOT NULL REFERENCES owner_users(id) ON DELETE CASCADE,
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at    TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE pairing_codes (
        id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        code_hash     TEXT NOT NULL UNIQUE,
        expires_at    TIMESTAMPTZ NOT NULL,
        used_at       TIMESTAMPTZ,
        created_by    UUID REFERENCES owner_users(id) ON DELETE SET NULL,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      -- One row per paired billing PC. Only a hash of its secret is stored.
      CREATE TABLE devices (
        id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id    UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        device_id        TEXT NOT NULL,
        label            TEXT NOT NULL DEFAULT '',
        token_hash       TEXT NOT NULL UNIQUE,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        revoked_at       TIMESTAMPTZ,
        last_exchange_at TIMESTAMPTZ,
        last_ack_seq     BIGINT NOT NULL DEFAULT 0,
        last_pending     INT
      );
      CREATE INDEX devices_restaurant ON devices (restaurant_id);

      -- Current copy of every synced record (JSON document per record).
      CREATE TABLE entities (
        restaurant_id     UUID   NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        entity_type       TEXT   NOT NULL,
        entity_id         TEXT   NOT NULL,
        seq               BIGINT NOT NULL,
        device_ref        UUID   NOT NULL,
        data              JSONB  NOT NULL,
        deleted           BOOLEAN NOT NULL DEFAULT false,
        source_changed_at TIMESTAMPTZ,
        received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (restaurant_id, entity_type, entity_id)
      );
      CREATE INDEX entities_created ON entities (restaurant_id, entity_type, (data->>'created_at'));
      CREATE INDEX entities_payment_bill ON entities (restaurant_id, (data->>'bill_id')) WHERE entity_type = 'payment';

      -- Audit of received batches (one row per batch id, newest write wins).
      CREATE TABLE sync_batches (
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        batch_id      TEXT NOT NULL,
        device_ref    UUID NOT NULL,
        entity_count  INT  NOT NULL,
        applied       INT  NOT NULL,
        duplicates    INT  NOT NULL,
        rejected      INT  NOT NULL,
        received_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (restaurant_id, batch_id)
      );

      -- Records the cloud refused (for example a finalized bill whose money changed).
      CREATE TABLE sync_conflicts (
        id            BIGSERIAL PRIMARY KEY,
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        entity_type   TEXT NOT NULL,
        entity_id     TEXT NOT NULL,
        seq           BIGINT NOT NULL,
        reason        TEXT NOT NULL,
        incoming      JSONB,
        detected_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX sync_conflicts_restaurant ON sync_conflicts (restaurant_id, detected_at DESC);

      -- Stage 2: owner edits that travel from the cloud to the PC.
      CREATE TABLE config_counters (
        restaurant_id UUID PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
        last_version  BIGINT NOT NULL DEFAULT 0
      );
      CREATE TABLE config_changes (
        restaurant_id UUID   NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        version       BIGINT NOT NULL,
        entity        TEXT   NOT NULL,
        entity_id     TEXT   NOT NULL,
        base_seq      BIGINT NOT NULL,
        patch         JSONB  NOT NULL,
        status        TEXT   NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected')),
        reason        TEXT,
        created_by    UUID REFERENCES owner_users(id) ON DELETE SET NULL,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        resolved_at   TIMESTAMPTZ,
        PRIMARY KEY (restaurant_id, version)
      );
    `,
  },
];
