import 'reflect-metadata';
import * as fs from 'fs';
import { Pool } from 'pg';
import { decryptBackup, sha256Hex, type BackupManifest } from '@restrobill/shared/dist/backup-crypto';
import { poolConfig } from '../db/db.service';
import { hashPassword } from '../security';
import { runMigrations } from './migrate';

const RESTORED_DEVICE_REF = '00000000-0000-0000-0000-000000000000';

export interface RestoreResult {
  restaurantId: string;
  restaurantName: string;
  counts: Record<string, number>;
}

/**
 * Loads a backup file into an EMPTY database. Refuses if any restaurant already exists
 * so a restore can never overwrite live data. Devices must be linked again afterwards.
 */
export async function restoreBackup(
  file: string,
  passphrase: string,
  databaseUrl: string,
  owner?: { username: string; password: string },
): Promise<RestoreResult> {
  const text = decryptBackup(fs.readFileSync(file), passphrase).toString('utf8');
  const lines = text.split('\n');
  const manifest = JSON.parse(lines[lines.length - 1]) as BackupManifest;
  const data = lines.slice(0, -1);
  if (manifest.kind !== 'manifest' || manifest.format !== 1) throw new Error('Unknown backup format');
  if (sha256Hex(data.join('\n')) !== manifest.dataSha256) throw new Error('Backup is damaged (checksum mismatch)');

  await runMigrations(databaseUrl);
  const pool = new Pool(poolConfig(databaseUrl));
  const c = await pool.connect();
  const counts: Record<string, number> = {};
  try {
    await c.query('BEGIN');
    await c.query('LOCK TABLE restaurants IN EXCLUSIVE MODE');
    const existing = await c.query<{ n: string }>('SELECT count(*) n FROM restaurants');
    if (Number(existing.rows[0].n) > 0) throw new Error('Database is not empty. Restore only into a new, empty database.');

    const rows = data.map((l) => JSON.parse(l) as Record<string, unknown> & { kind: string });
    const rest = rows.find((r) => r.kind === 'restaurant');
    if (!rest) throw new Error('Backup has no restaurant record');
    const restaurantId = String(rest.id);
    await c.query('INSERT INTO restaurants(id, name, timezone, created_at) VALUES($1,$2,$3,$4)', [
      restaurantId, rest.name, rest.timezone, rest.createdAt,
    ]);
    counts.restaurant = 1;

    const ents = rows.filter((r) => r.kind === 'entity');
    for (let i = 0; i < ents.length; i += 500) {
      const part = ents.slice(i, i + 500);
      await c.query(
        `INSERT INTO entities(restaurant_id, entity_type, entity_id, seq, device_ref, data, deleted, source_changed_at, received_at)
         SELECT $1, t.type, t.id, t.seq, $2, t.data::jsonb, t.deleted, t.changed, t.received
         FROM unnest($3::text[], $4::text[], $5::bigint[], $6::text[], $7::boolean[], $8::timestamptz[], $9::timestamptz[])
           AS t(type, id, seq, data, deleted, changed, received)`,
        [
          restaurantId, RESTORED_DEVICE_REF,
          part.map((e) => e.type), part.map((e) => e.id), part.map((e) => e.seq),
          part.map((e) => JSON.stringify(e.data)), part.map((e) => e.deleted),
          part.map((e) => e.sourceChangedAt ?? null), part.map((e) => e.receivedAt),
        ],
      );
    }
    counts.entity = ents.length;

    const cfgs = rows.filter((r) => r.kind === 'config');
    for (const cf of cfgs) {
      await c.query(
        `INSERT INTO config_changes(restaurant_id, version, entity, entity_id, base_seq, patch, status, reason, created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [restaurantId, cf.version, cf.entity, cf.entityId, cf.baseSeq, JSON.stringify(cf.patch), cf.status, cf.reason, cf.createdAt],
      );
    }
    if (cfgs.length) {
      await c.query('INSERT INTO config_counters(restaurant_id,last_version) VALUES($1,$2)', [
        restaurantId, Math.max(...cfgs.map((x) => Number(x.version))),
      ]);
    }
    counts.config = cfgs.length;

    if (owner) {
      await c.query('INSERT INTO owner_users(restaurant_id, username, password_hash) VALUES($1,$2,$3)', [
        restaurantId, owner.username, hashPassword(owner.password),
      ]);
    }
    await c.query('COMMIT');
    return { restaurantId, restaurantName: String(rest.name), counts };
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
    await pool.end();
  }
}

if (require.main === module) {
  const file = process.argv[2];
  const passphrase = process.env.BACKUP_PASSPHRASE;
  const url = process.env.DATABASE_URL;
  if (!file || !passphrase || !url) {
    console.error('Usage: BACKUP_PASSPHRASE=... DATABASE_URL=... [OWNER_USERNAME=... OWNER_PASSWORD=...] node dist/cli/restore.js <backup-file>');
    process.exit(1);
  }
  const owner = process.env.OWNER_USERNAME && process.env.OWNER_PASSWORD
    ? { username: process.env.OWNER_USERNAME, password: process.env.OWNER_PASSWORD } : undefined;
  restoreBackup(file, passphrase, url, owner)
    .then((r) => {
      console.log(`Restored "${r.restaurantName}" (${r.restaurantId}): ${JSON.stringify(r.counts)}`);
      console.log('Next: make a new pairing code and link the billing PC again.');
    })
    .catch((e: Error) => {
      console.error(`Restore failed: ${e.message}`);
      process.exit(1);
    });
}
