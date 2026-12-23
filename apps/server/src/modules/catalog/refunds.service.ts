import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { billSeries } from '../../cloud/series';
import { EventsService } from '../events/events.service';
import { AuditService } from '../access/audit.service';
import { BillingService } from '../billing/billing.service';
import { BillingConfigService } from './billing-config.service';
import type { JwtPayload } from '../auth/auth.service';
import type { BillRefundedPayload } from '@restrobill/shared';

export interface RefundInput {
  /** whole bill, or just these items */
  items?: { billItemId: string; quantity: number }[];
  /** only with no items: give back this much money */
  amount?: number;
  mode: string;
  reason: string;
}

export interface RefundRecord {
  id: string; refundNumber: string; billId: string; billNumber: string; amount: number; mode: string; modeName: string;
  reason: string; isFull: boolean; createdBy: string; createdByName: string; approvedByName: string | null; createdAt: string;
  items: { billItemId: string; itemName: string; quantity: number; amount: number }[];
}

/**
 * Money given back to a guest. The original bill is never changed: a refund is a credit note with its own number, and
 * the bill only remembers how much has been given back, so a second refund can not go over the total.
 */
@Injectable()
export class RefundsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly config: BillingConfigService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  /** What this refund would give back, without writing anything (used by the permission limit). */
  amountOf(billId: string, input: RefundInput): number {
    const bill = this.billing.getBill(billId);
    if (input.items?.length) {
      let sum = 0;
      for (const want of input.items) {
        const item = bill.items.find((i) => i.id === want.billItemId);
        if (!item) throw new NotFoundException('That item is not on this bill.');
        const have = item.portion || item.quantity;
        if (!Number.isInteger(want.quantity) || want.quantity < 1 || want.quantity > have) {
          throw new BadRequestException(`${item.itemName}: choose between 1 and ${have}.`);
        }
        const already = this.refundedQty(billId, want.billItemId);
        if (already + want.quantity > have) throw new BadRequestException(`${item.itemName}: ${already} of ${have} were already given back.`);
        // the share of the bill this item really carried: its line plus its tax, less its share of the discount
        const lineWithTax = item.lineTotal - this.shareOfDiscount(bill.discountAmount + bill.offerDiscount, item.lineTotal, bill.subtotal)
          + (item.cgstAmount + item.sgstAmount + (item.igstAmount ?? 0));
        sum += Math.round((lineWithTax * want.quantity) / Math.max(have, 1));
      }
      return sum;
    }
    const amount = input.amount ?? bill.grandTotal - bill.refundedAmount;
    if (!Number.isInteger(amount) || amount <= 0) throw new BadRequestException('Type how much to give back.');
    return amount;
  }

  private shareOfDiscount(discount: number, lineTotal: number, subtotal: number): number {
    return subtotal > 0 ? Math.round((discount * lineTotal) / subtotal) : 0;
  }

  private refundedQty(billId: string, billItemId: string): number {
    const r = this.db.raw
      .prepare('SELECT COALESCE(SUM(ri.quantity),0) n FROM refund_items ri JOIN refunds r ON r.id=ri.refund_id WHERE r.bill_id=? AND ri.bill_item_id=?')
      .get(billId, billItemId) as { n: number };
    return r.n;
  }

  create(actor: JwtPayload, billId: string, input: RefundInput): RefundRecord {
    const cfg = this.config.all();
    if (!cfg.refund.enabled) throw new BadRequestException('Refunds are switched off.');
    const bill = this.billing.getBill(billId);
    if (bill.status === 'void') throw new ConflictException('This bill was cancelled, so there is nothing to give back.');
    if (bill.complimentary) throw new ConflictException('This bill was free, so there is nothing to give back.');
    const mode = this.config.paymentMode(input.mode);
    const reason = String(input.reason ?? '').trim();
    if (!reason) throw new BadRequestException('Write why the money is going back.');
    const paid = bill.payments.filter((p) => p.status === 'confirmed').reduce((s, p) => s + p.amount, 0);
    if (paid <= 0) throw new ConflictException('Nothing was paid on this bill yet. Cancel (void) the bill instead.');

    const amount = this.amountOf(billId, input);
    const left = Math.min(paid, bill.grandTotal) - bill.refundedAmount;
    if (amount > left) throw new BadRequestException(`Only ₹${(left / 100).toFixed(2)} can still be given back on this bill.`);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const refundNumber = this.nextNumber(now, cfg.refund.prefix);
    const isFull = amount === left && bill.refundedAmount === 0;

    this.db.transaction(() => {
      this.db.raw
        .prepare('INSERT INTO refunds(id,refund_number,bill_id,amount,mode,reason,is_full,created_by,approved_by,created_at,device_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, refundNumber, billId, amount, mode.id, reason, isFull ? 1 : 0, actor.sub, actor.approvedBy ?? null, now, this.db.deviceId);
      for (const want of input.items ?? []) {
        const item = bill.items.find((i) => i.id === want.billItemId)!;
        const have = item.portion || item.quantity;
        const lineWithTax = item.lineTotal - this.shareOfDiscount(bill.discountAmount + bill.offerDiscount, item.lineTotal, bill.subtotal)
          + (item.cgstAmount + item.sgstAmount + (item.igstAmount ?? 0));
        this.db.raw
          .prepare('INSERT INTO refund_items(id,refund_id,bill_item_id,item_name,quantity,amount,device_id) VALUES(?,?,?,?,?,?,?)')
          .run(crypto.randomUUID(), id, want.billItemId, item.itemName, want.quantity, Math.round((lineWithTax * want.quantity) / Math.max(have, 1)), this.db.deviceId);
      }
      this.db.raw
        .prepare(`INSERT INTO bill_audit(id,bill_id,action,performed_by,notes,created_at) VALUES(?,?,'refund',?,?,?)`)
        .run(crypto.randomUUID(), billId, actor.sub, `${refundNumber} ₹${(amount / 100).toFixed(2)} ${reason}`, now);
    });

    this.audit.record({
      user: actor, action: 'bill.refund', entity: 'bill', entityId: billId,
      summary: `Gave back ₹${(amount / 100).toFixed(2)} on ${bill.billNumber} by ${mode.name} (${refundNumber})`,
      before: { refundedAmount: bill.refundedAmount, grandTotal: bill.grandTotal },
      after: { refundedAmount: bill.refundedAmount + amount }, reason,
    });
    const orderId = bill.orderId ?? null;
    this.events.emit('bill.refunded', { billId, orderId, amount } as BillRefundedPayload);
    return this.get(id);
  }

  get(id: string): RefundRecord {
    const r = this.db.raw
      .prepare(`SELECT r.*, b.bill_number, u.name created_name, a.name approver_name FROM refunds r
                  JOIN bills b ON b.id=r.bill_id LEFT JOIN users u ON u.id=r.created_by LEFT JOIN users a ON a.id=r.approved_by
                 WHERE r.id=?`)
      .get(id) as Record<string, string | number | null> | undefined;
    if (!r) throw new NotFoundException('No such refund.');
    const items = this.db.raw.prepare('SELECT * FROM refund_items WHERE refund_id=?').all(id) as { bill_item_id: string; item_name: string; quantity: number; amount: number }[];
    const modes = this.config.all().paymentModes;
    return {
      id: String(r.id), refundNumber: String(r.refund_number), billId: String(r.bill_id), billNumber: String(r.bill_number),
      amount: Number(r.amount), mode: String(r.mode), modeName: modes.find((m) => m.id === r.mode)?.name ?? String(r.mode),
      reason: String(r.reason), isFull: Number(r.is_full) === 1, createdBy: String(r.created_by),
      createdByName: String(r.created_name ?? '?'), approvedByName: r.approver_name ? String(r.approver_name) : null,
      createdAt: String(r.created_at),
      items: items.map((i) => ({ billItemId: i.bill_item_id, itemName: i.item_name, quantity: i.quantity, amount: i.amount })),
    };
  }

  listForBill(billId: string): RefundRecord[] {
    const rows = this.db.raw.prepare('SELECT id FROM refunds WHERE bill_id=? ORDER BY created_at').all(billId) as { id: string }[];
    return rows.map((r) => this.get(r.id));
  }

  list(from?: string, to?: string): RefundRecord[] {
    const rows = this.db.raw
      .prepare(`SELECT id FROM refunds WHERE (? IS NULL OR created_at >= ?) AND (? IS NULL OR created_at < ?) ORDER BY created_at DESC LIMIT 500`)
      .all(from ?? null, from ?? null, to ?? null, to ?? null) as { id: string }[];
    return rows.map((r) => this.get(r.id));
  }

  /** Credit notes count on their own, with the same C / L letter as bills so the cloud and the shop PC never clash. */
  private nextNumber(now: string, prefix: string): string {
    const d = new Date(now);
    const fy = d.getMonth() + 1 >= 4 ? d.getFullYear() : d.getFullYear() - 1;
    const bits = [billSeries(this.db), prefix || 'CN'].filter(Boolean);
    const key = `refund_${bits.join('-')}_FY${fy}`;
    const row = this.db.raw.prepare('SELECT current_value FROM sequences WHERE key=?').get(key) as { current_value: number } | undefined;
    const next = row ? row.current_value + 1 : 1;
    if (row) this.db.raw.prepare('UPDATE sequences SET current_value=? WHERE key=?').run(next, key);
    else this.db.raw.prepare('INSERT INTO sequences(key,current_value) VALUES(?,1)').run(key);
    return `${bits.join('-')}-${fy}-${String(fy + 1).slice(2)}-${String(next).padStart(4, '0')}`;
  }
}
