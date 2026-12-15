import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { ExchangeRequest, ExchangeResponse } from '@restrobill/shared';
import { DbService } from '../db/db.service';
import { DeviceGuard, type AuthedRequest } from '../guards';
import { ingestExchange, validateExchange } from './ingest';

interface ExportCursor {
  s: 'entities' | 'config';
  a?: string;
  b?: string;
  v?: number;
}

function encodeCursor(c: ExportCursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}
function decodeCursor(raw: string): ExportCursor {
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as ExportCursor;
    if (c.s !== 'entities' && c.s !== 'config') throw new Error('bad');
    return c;
  } catch {
    throw new BadRequestException('Bad cursor');
  }
}

@Controller('api/sync')
@UseGuards(DeviceGuard)
export class SyncController {
  constructor(private readonly db: DbService) {}

  @Post('exchange')
  @HttpCode(200)
  async exchange(@Req() req: AuthedRequest, @Body() body: unknown): Promise<ExchangeResponse> {
    const parsed: ExchangeRequest = validateExchange(body);
    const pendingRaw = (body as { pending?: unknown }).pending;
    const pending = Number.isSafeInteger(pendingRaw) ? (pendingRaw as number) : null;
    return ingestExchange(this.db, req.device!, parsed, pending);
  }

  /**
   * Paged export of this restaurant's cloud copy, for the PC's daily encrypted backup.
   * Secrets (owner password hashes, device token hashes) are deliberately NOT included.
   */
  @Get('export')
  async export(
    @Req() req: AuthedRequest,
    @Query('cursor') cursorRaw?: string,
    @Query('limit') limitRaw?: string,
  ): Promise<{ rows: Record<string, unknown>[]; next: string | null }> {
    const restaurantId = req.device!.restaurantId;
    const limit = Math.min(1000, Math.max(1, parseInt(limitRaw ?? '500', 10) || 500));

    if (!cursorRaw) {
      const r = await this.db.query<{ id: string; name: string; timezone: string; created_at: Date }>(
        'SELECT id, name, timezone, created_at FROM restaurants WHERE id=$1',
        [restaurantId],
      );
      const row = r.rows[0];
      return {
        rows: [{ kind: 'restaurant', id: row.id, name: row.name, timezone: row.timezone, createdAt: row.created_at.toISOString() }],
        next: encodeCursor({ s: 'entities', a: '', b: '' }),
      };
    }

    const cur = decodeCursor(cursorRaw);
    if (cur.s === 'entities') {
      const r = await this.db.query<{
        entity_type: string; entity_id: string; seq: string; data: unknown; deleted: boolean;
        source_changed_at: Date | null; received_at: Date;
      }>(
        `SELECT entity_type, entity_id, seq, data, deleted, source_changed_at, received_at FROM entities
         WHERE restaurant_id=$1 AND (entity_type, entity_id) > ($2, $3)
         ORDER BY entity_type, entity_id LIMIT $4`,
        [restaurantId, cur.a ?? '', cur.b ?? '', limit],
      );
      const rows = r.rows.map((e) => ({
        kind: 'entity',
        type: e.entity_type,
        id: e.entity_id,
        seq: Number(e.seq),
        data: e.data,
        deleted: e.deleted,
        sourceChangedAt: e.source_changed_at ? e.source_changed_at.toISOString() : null,
        receivedAt: e.received_at.toISOString(),
      }));
      if (r.rows.length < limit) return { rows, next: encodeCursor({ s: 'config', v: 0 }) };
      const last = r.rows[r.rows.length - 1];
      return { rows, next: encodeCursor({ s: 'entities', a: last.entity_type, b: last.entity_id }) };
    }

    const r = await this.db.query<{
      version: string; entity: string; entity_id: string; base_seq: string; patch: unknown;
      status: string; reason: string | null; created_at: Date;
    }>(
      `SELECT version, entity, entity_id, base_seq, patch, status, reason, created_at FROM config_changes
       WHERE restaurant_id=$1 AND version > $2 ORDER BY version LIMIT $3`,
      [restaurantId, cur.v ?? 0, limit],
    );
    const rows = r.rows.map((c) => ({
      kind: 'config',
      version: Number(c.version),
      entity: c.entity,
      entityId: c.entity_id,
      baseSeq: Number(c.base_seq),
      patch: c.patch,
      status: c.status,
      reason: c.reason,
      createdAt: c.created_at.toISOString(),
    }));
    if (r.rows.length < limit) return { rows, next: null };
    return { rows, next: encodeCursor({ s: 'config', v: Number(r.rows[r.rows.length - 1].version) }) };
  }
}
