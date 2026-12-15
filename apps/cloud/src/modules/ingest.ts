import { BadRequestException } from '@nestjs/common';
import {
  SYNC_ENTITY_TYPES,
  SYNC_PROTOCOL,
  type CloudConfigChange,
  type ExchangeRequest,
  type ExchangeResponse,
  type SyncEntityIn,
  type SyncRejection,
} from '@restrobill/shared';
import { DbService } from '../db/db.service';
import type { DeviceAuth } from '../guards';
import { immutabilityViolation } from './immutability';

const MAX_ENTITIES = 500;
const MAX_DOC_BYTES = 512 * 1024;

export function validateExchange(body: unknown): ExchangeRequest {
  const b = body as Partial<ExchangeRequest> | null;
  if (!b || typeof b !== 'object') throw new BadRequestException('Body must be JSON');
  if (b.protocol !== SYNC_PROTOCOL) throw new BadRequestException(`Unsupported sync protocol (expected ${SYNC_PROTOCOL})`);
  if (typeof b.batchId !== 'string' || b.batchId.length < 1 || b.batchId.length > 120) throw new BadRequestException('Bad batchId');
  if (!Array.isArray(b.entities) || b.entities.length > MAX_ENTITIES) throw new BadRequestException(`Send at most ${MAX_ENTITIES} records per request`);
  if (!Number.isSafeInteger(b.pullAfter) || (b.pullAfter as number) < 0) throw new BadRequestException('Bad pullAfter');
  const results = Array.isArray(b.results) ? b.results : [];
  for (const e of b.entities as SyncEntityIn[]) {
    if (!e || !SYNC_ENTITY_TYPES.includes(e.type)) throw new BadRequestException(`Unknown record type '${String(e?.type)}'`);
    if (typeof e.id !== 'string' || e.id.length < 1 || e.id.length > 100) throw new BadRequestException('Bad record id');
    if (!Number.isSafeInteger(e.seq) || e.seq < 1) throw new BadRequestException('Bad seq');
    if (e.op !== 'upsert' && e.op !== 'delete') throw new BadRequestException('Bad op');
    if (e.op === 'upsert') {
      if (!e.doc || typeof e.doc !== 'object' || Array.isArray(e.doc)) throw new BadRequestException('Record has no document');
      if (JSON.stringify(e.doc).length > MAX_DOC_BYTES) throw new BadRequestException('Record too large');
    }
  }
  for (const r of results) {
    if (!r || !Number.isSafeInteger(r.version) || (r.status !== 'applied' && r.status !== 'rejected')) {
      throw new BadRequestException('Bad config result');
    }
  }
  return { ...(b as ExchangeRequest), results };
}

interface Existing {
  entity_type: string;
  entity_id: string;
  seq: string; // bigint comes back as string
  device_ref: string;
  data: Record<string, unknown>;
}

/**
 * One batch = one transaction. Safe to receive twice: a record is applied only when its
 * seq is higher than what we hold (or it comes from a newly paired credential), so
 * duplicates change nothing and are acknowledged again.
 */
export async function ingestExchange(
  db: DbService,
  device: DeviceAuth,
  reqIn: ExchangeRequest,
  pending: number | null,
): Promise<ExchangeResponse> {
  const restaurantId = device.restaurantId;

  // Keep only the highest seq per record inside the batch.
  const latest = new Map<string, SyncEntityIn>();
  for (const e of reqIn.entities) {
    const k = `${e.type}\u0000${e.id}`;
    const cur = latest.get(k);
    if (!cur || e.seq > cur.seq) latest.set(k, e);
  }
  const entities = [...latest.values()];
  const maxSeq = reqIn.entities.reduce((m, e) => Math.max(m, e.seq), 0);

  return db.tx(async (c) => {
    const existing = new Map<string, Existing>();
    if (entities.length) {
      const r = await c.query<Existing>(
        `SELECT entity_type, entity_id, seq, device_ref, data FROM entities
         WHERE restaurant_id=$1 AND (entity_type, entity_id) IN
           (SELECT * FROM unnest($2::text[], $3::text[]))
         FOR UPDATE`,
        [restaurantId, entities.map((e) => e.type), entities.map((e) => e.id)],
      );
      for (const row of r.rows) existing.set(`${row.entity_type}\u0000${row.entity_id}`, row);
    }

    const apply: { e: SyncEntityIn; data: Record<string, unknown>; deleted: boolean }[] = [];
    const rejected: SyncRejection[] = [];
    const conflicts: { e: SyncEntityIn; reason: string }[] = [];
    let duplicates = 0;

    for (const e of entities) {
      const old = existing.get(`${e.type}\u0000${e.id}`);
      if (old && old.device_ref === device.id && Number(old.seq) >= e.seq) {
        duplicates++;
        continue;
      }
      if (e.op === 'delete') {
        if (e.type !== 'table') {
          const reason = `Deleting a ${e.type} is not allowed`;
          rejected.push({ type: e.type, id: e.id, seq: e.seq, reason });
          conflicts.push({ e, reason });
          continue;
        }
        apply.push({ e, data: old?.data ?? {}, deleted: true });
        continue;
      }
      const doc = e.doc as Record<string, unknown>;
      if (old) {
        const why = immutabilityViolation(e.type, old.data, doc);
        if (why) {
          rejected.push({ type: e.type, id: e.id, seq: e.seq, reason: why });
          conflicts.push({ e, reason: why });
          continue;
        }
      }
      apply.push({ e, data: doc, deleted: false });
    }

    if (apply.length) {
      await c.query(
        `INSERT INTO entities (restaurant_id, entity_type, entity_id, seq, device_ref, data, deleted, source_changed_at, received_at)
         SELECT $1, t.type, t.id, t.seq, $2, t.data::jsonb, t.deleted, t.changed_at, now()
         FROM unnest($3::text[], $4::text[], $5::bigint[], $6::text[], $7::boolean[], $8::timestamptz[])
              AS t(type, id, seq, data, deleted, changed_at)
         ON CONFLICT (restaurant_id, entity_type, entity_id) DO UPDATE SET
           seq = EXCLUDED.seq, device_ref = EXCLUDED.device_ref, data = EXCLUDED.data,
           deleted = EXCLUDED.deleted, source_changed_at = EXCLUDED.source_changed_at, received_at = now()`,
        [
          restaurantId,
          device.id,
          apply.map((a) => a.e.type),
          apply.map((a) => a.e.id),
          apply.map((a) => a.e.seq),
          apply.map((a) => JSON.stringify(a.data)),
          apply.map((a) => a.deleted),
          apply.map((a) => (Number.isFinite(Date.parse(a.e.changedAt)) ? a.e.changedAt : new Date().toISOString())),
        ],
      );
    }
    for (const cf of conflicts) {
      await c.query(
        `INSERT INTO sync_conflicts (restaurant_id, entity_type, entity_id, seq, reason, incoming) VALUES ($1,$2,$3,$4,$5,$6)`,
        [restaurantId, cf.e.type, cf.e.id, cf.e.seq, cf.reason, cf.e.doc ? JSON.stringify(cf.e.doc) : null],
      );
    }

    await c.query(
      `UPDATE devices SET last_exchange_at=now(), last_ack_seq=GREATEST(last_ack_seq,$3), last_pending=$4
       WHERE id=$1 AND restaurant_id=$2`,
      [device.id, restaurantId, maxSeq, pending],
    );
    if (reqIn.entities.length) {
      await c.query(
        `INSERT INTO sync_batches (restaurant_id, batch_id, device_ref, entity_count, applied, duplicates, rejected)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (restaurant_id, batch_id) DO UPDATE SET
           entity_count=EXCLUDED.entity_count, applied=EXCLUDED.applied, duplicates=EXCLUDED.duplicates,
           rejected=EXCLUDED.rejected, received_at=now()`,
        [restaurantId, reqIn.batchId, device.id, reqIn.entities.length, apply.length, duplicates, rejected.length],
      );
      // Keep the audit table small on the free database.
      await c.query(`DELETE FROM sync_batches WHERE restaurant_id=$1 AND received_at < now() - interval '30 days'`, [restaurantId]);
    }

    for (const r of reqIn.results) {
      await c.query(
        `UPDATE config_changes SET status=$3, reason=$4, resolved_at=now()
         WHERE restaurant_id=$1 AND version=$2 AND status='pending'`,
        [restaurantId, r.version, r.status, r.reason ? String(r.reason).slice(0, 300) : null],
      );
    }

    const cfg = await c.query<{
      version: string; entity: string; entity_id: string; base_seq: string; patch: Record<string, unknown>; created_at: Date;
    }>(
      `SELECT version, entity, entity_id, base_seq, patch, created_at FROM config_changes
       WHERE restaurant_id=$1 AND version > $2 AND status='pending' ORDER BY version LIMIT 50`,
      [restaurantId, reqIn.pullAfter],
    );
    const latestVer = await c.query<{ last_version: string }>(
      `SELECT last_version FROM config_counters WHERE restaurant_id=$1`,
      [restaurantId],
    );
    const config: CloudConfigChange[] = cfg.rows.map((r) => ({
      version: Number(r.version),
      entity: r.entity as CloudConfigChange['entity'],
      entityId: r.entity_id,
      baseSeq: Number(r.base_seq),
      patch: r.patch,
      createdAt: r.created_at.toISOString(),
    }));

    return {
      ok: true as const,
      ackSeq: maxSeq,
      applied: apply.length,
      duplicates,
      rejected,
      config,
      configLatest: latestVer.rows[0] ? Number(latestVer.rows[0].last_version) : 0,
      serverTime: new Date().toISOString(),
    };
  });
}
