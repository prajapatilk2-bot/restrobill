import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import type { AuditEntry } from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import type { JwtPayload } from '../auth/auth.service';

export interface AuditInput {
  user: JwtPayload | null;
  action: string;
  entity: string;
  entityId?: string;
  /** one plain sentence, without salary amounts */
  summary: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

/** Who changed what, when, before, after, why, and who approved it. Rows are only ever added (the database refuses edits). */
@Injectable()
export class AuditService {
  constructor(private readonly db: DatabaseService) {}

  record(e: AuditInput): void {
    const j = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v));
    this.db.raw
      .prepare(
        `INSERT INTO audit_log(id,at,user_id,action,entity,entity_id,summary,before_json,after_json,reason,approved_by,device_id)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        crypto.randomUUID(), new Date().toISOString(), e.user?.sub ?? null, e.action, e.entity, e.entityId ?? '', e.summary,
        j(e.before), j(e.after), e.reason ?? null, e.user?.approvedBy ?? null, this.db.deviceId,
      );
  }

  /** Does the work and writes the audit row together: either both are kept or neither. */
  with<T>(work: () => T, entry: (result: T) => AuditInput | null): T {
    return this.db.transaction(() => {
      const r = work();
      const e = entry(r);
      if (e) this.record(e);
      return r;
    });
  }

  list(q: { from?: string; to?: string; userId?: string; action?: string; limit?: number }, showSalary: boolean): AuditEntry[] {
    const where: string[] = []; const p: unknown[] = [];
    if (q.from) { where.push('a.at >= ?'); p.push(q.from); }
    if (q.to) { where.push('a.at < ?'); p.push(q.to); }
    if (q.userId) { where.push('a.user_id = ?'); p.push(q.userId); }
    if (q.action) { where.push('a.action LIKE ?'); p.push(`${q.action}%`); }
    const rows = this.db.raw
      .prepare(
        `SELECT a.*, u.name AS user_name, b.name AS approver_name FROM audit_log a
           LEFT JOIN users u ON u.id = a.user_id LEFT JOIN users b ON b.id = a.approved_by
          ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY a.at DESC, a.rowid DESC LIMIT ?`,
      )
      .all(...p, Math.min(Math.max(q.limit ?? 200, 1), 1000)) as Record<string, string | null>[];
    return rows.map((r) => {
      const hide = r.entity === 'salary' && !showSalary;
      return {
        id: r.id!, at: r.at!, userId: r.user_id, userName: r.user_name ?? 'System', action: r.action!, entity: r.entity!, entityId: r.entity_id!,
        summary: r.summary!, before: hide || !r.before_json ? null : JSON.parse(r.before_json), after: hide || !r.after_json ? null : JSON.parse(r.after_json),
        reason: r.reason, approvedByName: r.approver_name,
      };
    });
  }
}
