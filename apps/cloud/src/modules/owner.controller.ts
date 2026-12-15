import {
  BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Query, Req, UseGuards, HttpCode,
} from '@nestjs/common';
import { validateConfigPatch } from '@restrobill/shared';
import { DbService } from '../db/db.service';
import { OwnerGuard, type AuthedRequest } from '../guards';
import { formatCode, newPairingCode, sha256 } from '../security';

const ISO_MS = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

@Controller('api/owner')
@UseGuards(OwnerGuard)
export class OwnerController {
  constructor(private readonly db: DbService) {}

  private rid(req: AuthedRequest): string {
    return req.owner!.restaurantId;
  }

  @Get('me')
  async me(@Req() req: AuthedRequest) {
    const r = await this.db.query<{ name: string }>('SELECT name FROM restaurants WHERE id=$1', [this.rid(req)]);
    return { restaurantName: r.rows[0].name };
  }

  /** Sales for one day, payments, and how fresh the data is. */
  @Get('summary')
  async summary(@Req() req: AuthedRequest, @Query('date') dateRaw?: string) {
    const rid = this.rid(req);
    if (dateRaw !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) throw new BadRequestException('Date must look like 2025-04-01');

    const rest = await this.db.query<{ name: string; timezone: string }>('SELECT name, timezone FROM restaurants WHERE id=$1', [rid]);
    const settings = await this.db.query<{ tz: string | null }>(
      `SELECT data->>'timezone' tz FROM entities WHERE restaurant_id=$1 AND entity_type='settings' AND entity_id='1'`, [rid]);
    let tz = settings.rows[0]?.tz || rest.rows[0].timezone;
    const tzOk = await this.db.query<{ ok: boolean }>('SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name=$1) ok', [tz]);
    if (!tzOk.rows[0].ok) tz = 'Asia/Kolkata';

    const b = await this.db.query<{ day: string; s: string; e: string }>(
      `WITH d AS (SELECT COALESCE($2::date, (now() AT TIME ZONE $1)::date) AS day)
       SELECT d.day::text AS day,
              to_char((d.day::timestamp AT TIME ZONE $1) AT TIME ZONE 'UTC', ${ISO_MS}) AS s,
              to_char(((d.day + 1)::timestamp AT TIME ZONE $1) AT TIME ZONE 'UTC', ${ISO_MS}) AS e
       FROM d`,
      [tz, dateRaw ?? null],
    );
    const { day, s, e } = b.rows[0];

    const sales = await this.db.query<{ bills: string; billed: string | null; voided: string; voided_total: string | null }>(
      `SELECT count(*) FILTER (WHERE data->>'status' <> 'void') AS bills,
              sum((data->>'grand_total')::bigint) FILTER (WHERE data->>'status' <> 'void') AS billed,
              count(*) FILTER (WHERE data->>'status' = 'void') AS voided,
              sum((data->>'grand_total')::bigint) FILTER (WHERE data->>'status' = 'void') AS voided_total
       FROM entities WHERE restaurant_id=$1 AND entity_type='bill' AND NOT deleted
         AND data->>'created_at' >= $2 AND data->>'created_at' < $3`,
      [rid, s, e],
    );
    const pays = await this.db.query<{ method: string; status: string; bill_status: string | null; n: string; total: string }>(
      `SELECT p.data->>'method' AS method, p.data->>'status' AS status, b.data->>'status' AS bill_status,
              count(*) AS n, sum((p.data->>'amount')::bigint) AS total
       FROM entities p
       LEFT JOIN entities b ON b.restaurant_id=p.restaurant_id AND b.entity_type='bill' AND b.entity_id=p.data->>'bill_id'
       WHERE p.restaurant_id=$1 AND p.entity_type='payment' AND NOT p.deleted
         AND p.data->>'created_at' >= $2 AND p.data->>'created_at' < $3
       GROUP BY 1,2,3 ORDER BY 1,2`,
      [rid, s, e],
    );
    const recent = await this.db.query<Record<string, unknown>>(
      `SELECT b.entity_id AS id, b.data->>'bill_number' AS bill_number, b.data->>'table_name' AS table_name,
              (b.data->>'grand_total')::bigint AS grand_total, b.data->>'status' AS status, b.data->>'created_at' AS created_at,
              COALESCE((SELECT sum((p.data->>'amount')::bigint) FROM entities p
                        WHERE p.restaurant_id=b.restaurant_id AND p.entity_type='payment' AND p.data->>'bill_id'=b.entity_id
                          AND p.data->>'status'='confirmed'), 0) AS paid
       FROM entities b
       WHERE b.restaurant_id=$1 AND b.entity_type='bill' AND NOT b.deleted
         AND b.data->>'created_at' >= $2 AND b.data->>'created_at' < $3
       ORDER BY b.data->>'created_at' DESC LIMIT 100`,
      [rid, s, e],
    );
    const fresh = await this.db.query<{ last_received: Date | null }>(
      'SELECT max(received_at) AS last_received FROM entities WHERE restaurant_id=$1', [rid]);
    const devices = await this.db.query<{ id: string; label: string; last_exchange_at: Date | null; last_pending: number | null }>(
      `SELECT id, label, last_exchange_at, last_pending FROM devices WHERE restaurant_id=$1 AND revoked_at IS NULL ORDER BY created_at`, [rid]);

    const collected = pays.rows
      .filter((p) => p.status === 'confirmed' && p.bill_status !== 'void')
      .reduce((n, p) => n + Number(p.total), 0);
    const pendingPay = pays.rows
      .filter((p) => p.status === 'pending' && p.bill_status !== 'void')
      .reduce((n, p) => n + Number(p.total), 0);
    return {
      restaurantName: rest.rows[0].name,
      timezone: tz,
      date: day,
      serverTime: new Date().toISOString(),
      lastUpdatedAt: fresh.rows[0].last_received ? fresh.rows[0].last_received.toISOString() : null,
      devices: devices.rows.map((d) => ({
        id: d.id, label: d.label, lastExchangeAt: d.last_exchange_at ? d.last_exchange_at.toISOString() : null, pendingOnPc: d.last_pending,
      })),
      sales: {
        billCount: Number(sales.rows[0].bills),
        billedTotal: Number(sales.rows[0].billed ?? 0),
        voidedCount: Number(sales.rows[0].voided),
        voidedTotal: Number(sales.rows[0].voided_total ?? 0),
      },
      payments: {
        confirmedTotal: collected,
        pendingTotal: pendingPay,
        rows: pays.rows.map((p) => ({ method: p.method, status: p.status, billVoided: p.bill_status === 'void', count: Number(p.n), total: Number(p.total) })),
      },
      bills: recent.rows.map((r) => ({ ...r, grand_total: Number(r.grand_total), paid: Number(r.paid) })),
    };
  }

  // ── Pairing codes and devices ──────────────────────────────────────────

  @Post('pairing-codes')
  @HttpCode(200)
  async newCode(@Req() req: AuthedRequest) {
    const rid = this.rid(req);
    const active = await this.db.query<{ n: string }>(
      `SELECT count(*) n FROM pairing_codes WHERE restaurant_id=$1 AND used_at IS NULL AND expires_at > now()`, [rid]);
    if (Number(active.rows[0].n) >= 5) throw new BadRequestException('Too many unused codes. Wait for them to expire.');
    const code = newPairingCode();
    const r = await this.db.query<{ expires_at: Date }>(
      `INSERT INTO pairing_codes(restaurant_id, code_hash, expires_at, created_by)
       VALUES($1,$2, now() + interval '15 minutes', $3) RETURNING expires_at`,
      [rid, sha256(code), req.owner!.ownerId],
    );
    return { code: formatCode(code), expiresAt: r.rows[0].expires_at.toISOString() };
  }

  @Get('devices')
  async devices(@Req() req: AuthedRequest) {
    const r = await this.db.query(
      `SELECT id, label, created_at, revoked_at, last_exchange_at, last_pending FROM devices WHERE restaurant_id=$1 ORDER BY created_at DESC LIMIT 50`,
      [this.rid(req)]);
    return r.rows;
  }

  @Post('devices/:id/revoke')
  @HttpCode(200)
  async revoke(@Req() req: AuthedRequest, @Param('id') id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('Bad id');
    const r = await this.db.query(
      `UPDATE devices SET revoked_at=now() WHERE id=$1 AND restaurant_id=$2 AND revoked_at IS NULL`, [id, this.rid(req)]);
    if (r.rowCount === 0) throw new NotFoundException('Device not found');
    return { ok: true };
  }

  @Get('conflicts')
  async conflicts(@Req() req: AuthedRequest) {
    const r = await this.db.query(
      `SELECT id, entity_type, entity_id, reason, detected_at FROM sync_conflicts WHERE restaurant_id=$1 ORDER BY detected_at DESC LIMIT 50`,
      [this.rid(req)]);
    return r.rows;
  }

  // ── Stage 2: edit menu / basic settings from the cloud ────────────────

  @Get('menu')
  async menu(@Req() req: AuthedRequest) {
    const rid = this.rid(req);
    const items = await this.db.query(
      `SELECT entity_id AS id, seq, data->>'name' AS name, (data->>'base_price')::bigint AS base_price,
              (data->>'is_available')::int AS is_available, (data->>'is_veg')::int AS is_veg,
              data->>'archived_at' AS archived_at, data->>'category_id' AS category_id
       FROM entities WHERE restaurant_id=$1 AND entity_type='menu_item' AND NOT deleted ORDER BY data->>'name' LIMIT 1000`, [rid]);
    const cats = await this.db.query(
      `SELECT entity_id AS id, seq, data->>'name' AS name, (data->>'is_active')::int AS is_active
       FROM entities WHERE restaurant_id=$1 AND entity_type='menu_category' AND NOT deleted ORDER BY data->>'name'`, [rid]);
    const settings = await this.db.query(
      `SELECT seq, data->>'restaurant_name' AS restaurant_name, data->>'address' AS address, data->>'phone' AS phone
       FROM entities WHERE restaurant_id=$1 AND entity_type='settings' AND entity_id='1'`, [rid]);
    return { items: items.rows, categories: cats.rows, settings: settings.rows[0] ?? null };
  }

  @Post('config')
  @HttpCode(200)
  async createChange(@Req() req: AuthedRequest, @Body() body: { entity?: string; entityId?: string; patch?: unknown }) {
    const rid = this.rid(req);
    const entity = String(body?.entity ?? '');
    const check = validateConfigPatch(entity, body?.patch);
    if (!check.ok) throw new BadRequestException(check.reason);
    const typeOf: Record<string, string> = { menu_item: 'menu_item', menu_category: 'menu_category', settings: 'settings' };
    const entityId = entity === 'settings' ? '1' : String(body?.entityId ?? '');
    return this.db.tx(async (c) => {
      const doc = await c.query<{ seq: string }>(
        `SELECT seq FROM entities WHERE restaurant_id=$1 AND entity_type=$2 AND entity_id=$3 AND NOT deleted`,
        [rid, typeOf[entity], entityId]);
      if (doc.rows.length === 0) throw new NotFoundException('That record has not been uploaded from the PC yet');
      const v = await c.query<{ last_version: string }>(
        `INSERT INTO config_counters(restaurant_id, last_version) VALUES($1,1)
         ON CONFLICT (restaurant_id) DO UPDATE SET last_version = config_counters.last_version + 1 RETURNING last_version`, [rid]);
      const version = Number(v.rows[0].last_version);
      await c.query(
        `INSERT INTO config_changes(restaurant_id, version, entity, entity_id, base_seq, patch, created_by) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [rid, version, entity, entityId, doc.rows[0].seq, JSON.stringify(check.patch), req.owner!.ownerId]);
      return { version, status: 'pending' };
    });
  }

  @Get('config')
  async listChanges(@Req() req: AuthedRequest) {
    const r = await this.db.query(
      `SELECT version, entity, entity_id, patch, status, reason, created_at, resolved_at
       FROM config_changes WHERE restaurant_id=$1 ORDER BY version DESC LIMIT 50`, [this.rid(req)]);
    return r.rows.map((c) => ({ ...c, version: Number(c.version) }));
  }
}
