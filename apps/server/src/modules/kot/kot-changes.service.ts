import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../access/audit.service';
import { PermissionsService, type AuthorizedRequest } from '../access/permissions.service';
import { BrandingService } from '../catalog/branding.service';
import type { JwtPayload } from '../auth/auth.service';

export interface KotChangeRequest {
  id: string;
  orderId: string;
  orderItemId: string | null;
  itemName: string;
  tableName: string | null;
  kind: 'cancel' | 'note';
  reason: string;
  note: string | null;
  status: 'pending' | 'done' | 'refused';
  requestedBy: string;
  requestedByName: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
}

interface Row {
  id: string; order_id: string; order_item_id: string | null; kind: string; reason: string; note: string | null;
  status: string; requested_by: string; decided_by: string | null; decided_at: string | null;
  decision_note: string | null; created_at: string;
  item_name: string | null; table_name: string | null; requested_by_name: string | null;
}

/**
 * Taking an item off an order the kitchen already has, or asking for a change to it.
 *
 * Who may do it is the owner's choice (Admin → Kitchen ticket rules):
 *   waiter  – the waiter does it, with their own permission
 *   pos     – the waiter asks, and somebody at the POS says yes
 *   manager – a manager's PIN is needed every time
 * A reason is always required, a CANCEL KOT (or UPDATE KOT) is printed, the kitchen screen shows it, and the audit log
 * keeps who asked, who allowed it and why.
 */
@Injectable()
export class KotChangesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
    private readonly branding: BrandingService,
  ) {}

  /** Is this order already with the kitchen? Only then do the rules below apply. */
  withKitchen(orderId: string): boolean {
    const r = this.db.raw.prepare('SELECT 1 FROM kots WHERE order_id=? AND is_cancel=0 LIMIT 1').get(orderId);
    return !!r;
  }

  /**
   * The check in front of taking items off an order. Throws with a plain message when this person may not do it alone.
   * Returns the reason, cleaned up, for the CANCEL KOT and the audit log.
   */
  async checkCancel(req: AuthorizedRequest, orderId: string, reason: string): Promise<string> {
    const rules = this.branding.kotRules();
    const clean = String(reason ?? '').trim().slice(0, 200);
    if (!this.withKitchen(orderId)) return clean; // the kitchen has not seen it yet: nothing to cancel there

    if (!clean) throw new BadRequestException('Say why this item is being taken off the order. The kitchen needs the reason.');

    if (rules.policy === 'manager') {
      // a manager's PIN, even when this person's own permission would allow it
      await this.perms.authorize(req, 'order.cancelItem', {}, 'pin');
      return clean;
    }
    if (rules.policy === 'pos') {
      const me = this.perms.accessOf(req.user.sub);
      if (me?.isWaiter && !me.isOwner) {
        throw new ForbiddenException({
          code: 'kot_request_needed',
          message: rules.waiterRequests
            ? 'The kitchen already has this order. Send a request and somebody at the billing counter will take it off.'
            : 'The kitchen already has this order. Ask somebody at the billing counter to take it off.',
        });
      }
    }
    return clean;
  }

  /** True for a waiter who is not a manager: they see their own requests only. */
  onlyOwn(userId: string): boolean {
    const me = this.perms.accessOf(userId);
    return !!me?.isWaiter && !me.isOwner && !me.grants['approval.give']?.allow;
  }

  // ─── a waiter's request ────────────────────────────────────────────────────

  create(actor: JwtPayload, input: { orderId: string; orderItemId?: string; kind?: 'cancel' | 'note'; reason: string; note?: string }): KotChangeRequest {
    const rules = this.branding.kotRules();
    if (!rules.waiterRequests) throw new ConflictException('Requests from waiters are switched off. Ask somebody at the billing counter.');
    const reason = String(input.reason ?? '').trim().slice(0, 200);
    if (!reason) throw new BadRequestException('Say why the order should change.');
    const kind = input.kind === 'note' ? 'note' : 'cancel';

    const order = this.db.raw.prepare('SELECT id, waiter_user_id, status FROM orders WHERE id=?').get(input.orderId) as
      { id: string; waiter_user_id: string; status: string } | undefined;
    if (!order) throw new NotFoundException('That order does not exist.');
    if (order.status !== 'placed') throw new ConflictException('This order is finished, so it can not be changed.');

    const me = this.perms.accessOf(actor.sub);
    // a waiter may only ask about their own tables; anybody else with the permission may ask about any order
    if (me?.isWaiter && !me.isOwner && order.waiter_user_id !== actor.sub) {
      throw new ForbiddenException('This is not your order.');
    }
    if (input.orderItemId) {
      const item = this.db.raw.prepare('SELECT 1 FROM order_items WHERE id=? AND order_id=? AND cancelled_at IS NULL').get(input.orderItemId, input.orderId);
      if (!item) throw new BadRequestException('That item is not on this order any more.');
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.audit.with(
      () => this.db.raw
        .prepare(
          `INSERT INTO kot_change_requests(id,order_id,order_item_id,kind,reason,note,status,requested_by,created_at,device_id)
           VALUES(?,?,?,?,?,?,'pending',?,?,?)`,
        )
        .run(id, input.orderId, input.orderItemId ?? null, kind, reason, String(input.note ?? '').trim() || null, actor.sub, now, this.db.deviceId),
      () => ({
        user: actor, action: 'kot.request', entity: 'order', entityId: input.orderId,
        summary: kind === 'cancel' ? 'Asked for an item to be taken off an order' : 'Asked the kitchen for a change',
        after: { kind, orderItemId: input.orderItemId ?? null, note: input.note ?? null },
        reason,
      }),
    );
    return this.get(id);
  }

  /** The POS side: the request was carried out, or refused. Taking the item off is done by the orders screen itself. */
  decide(actor: JwtPayload, id: string, status: 'done' | 'refused', note?: string): KotChangeRequest {
    const r = this.get(id);
    if (r.status !== 'pending') throw new ConflictException('Somebody has already answered this request.');
    const now = new Date().toISOString();
    this.audit.with(
      () => this.db.raw
        .prepare('UPDATE kot_change_requests SET status=?, decided_by=?, decided_at=?, decision_note=? WHERE id=? AND status=\'pending\'')
        .run(status, actor.sub, now, String(note ?? '').trim() || null, id),
      () => ({
        user: actor, action: 'kot.decide', entity: 'order', entityId: r.orderId,
        summary: `${status === 'done' ? 'Carried out' : 'Refused'} ${r.requestedByName}'s request`,
        before: { status: 'pending' }, after: { status, note: note ?? null },
        reason: r.reason,
      }),
    );
    return this.get(id);
  }

  get(id: string): KotChangeRequest {
    const row = this.db.raw.prepare(`${this.selectSql} WHERE r.id = ?`).get(id) as Row | undefined;
    if (!row) throw new NotFoundException('That request does not exist.');
    return this.map(row);
  }

  /** @param onlyRequestedBy a waiter sees only what they asked for themselves. */
  list(status?: 'pending' | 'done' | 'refused', orderId?: string, onlyRequestedBy?: string): KotChangeRequest[] {
    const where: string[] = [];
    const args: string[] = [];
    if (status) { where.push('r.status = ?'); args.push(status); }
    if (orderId) { where.push('r.order_id = ?'); args.push(orderId); }
    if (onlyRequestedBy) { where.push('r.requested_by = ?'); args.push(onlyRequestedBy); }
    const sql = `${this.selectSql}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY r.created_at DESC LIMIT 100`;
    return (this.db.raw.prepare(sql).all(...args) as Row[]).map((r) => this.map(r));
  }

  private get selectSql(): string {
    return `SELECT r.*, oi.menu_item_name item_name, t.name table_name, u.name requested_by_name
              FROM kot_change_requests r
              LEFT JOIN order_items oi ON oi.id = r.order_item_id
              LEFT JOIN orders o ON o.id = r.order_id
              LEFT JOIN restaurant_tables t ON t.id = o.table_id
              LEFT JOIN users u ON u.id = r.requested_by`;
  }

  private map(r: Row): KotChangeRequest {
    return {
      id: r.id, orderId: r.order_id, orderItemId: r.order_item_id,
      itemName: r.item_name ?? 'the whole order', tableName: r.table_name,
      kind: r.kind === 'note' ? 'note' : 'cancel',
      reason: r.reason, note: r.note, status: r.status as KotChangeRequest['status'],
      requestedBy: r.requested_by, requestedByName: r.requested_by_name ?? 'Somebody',
      decidedBy: r.decided_by, decidedAt: r.decided_at, decisionNote: r.decision_note,
      createdAt: r.created_at,
    };
  }
}
