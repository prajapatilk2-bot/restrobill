import {
  Injectable,
  NotFoundException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as QRCode from 'qrcode';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import { SettingsService } from '../settings/settings.service';
import { BillingService } from '../billing/billing.service';
import { OrdersService } from '../orders/orders.service';
import type { Payment, PaymentMethod } from '@restrobill/shared';

interface PaymentRow {
  id: string; bill_id: string; method: string; amount: number; status: string;
  upi_ref: string | null; confirmed_by: string | null; confirmed_at: string | null;
  created_at: string; device_id: string;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly settings: SettingsService,
    private readonly billing: BillingService,
    private readonly orders: OrdersService,
  ) {}

  // ─── Create payment (pending until cashier confirms) ──────────────────────

  createPayment(
    billId: string,
    method: PaymentMethod,
    amount: number,
  ): Payment {
    const bill = this.billing.getBill(billId);
    if (bill.status === 'void') throw new ConflictException('Bill is voided');

    // Check we're not over-paying
    const alreadyPaid = bill.payments
      .filter((p) => p.status === 'confirmed')
      .reduce((s, p) => s + p.amount, 0);
    if (alreadyPaid >= bill.grandTotal) {
      throw new ConflictException('Bill is already fully paid');
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    this.db.raw
      .prepare(
        `INSERT INTO payments(id,bill_id,method,amount,status,created_at,device_id)
         VALUES(?,?,?,?,'pending',?,?)`,
      )
      .run(id, billId, method, amount, now, this.db.deviceId);

    this.db.raw
      .prepare(`INSERT INTO payment_audit(id,payment_id,action,performed_by,notes,created_at) VALUES(?,?,'created',?,?,?)`)
      .run(crypto.randomUUID(), id, bill.createdBy, `method=${method} amount=${amount}`, now);

    this.events.emit('payment.created', { paymentId: id, billId, method, amount });
    return this.getPayment(id);
  }

  /**
   * Cashier manually confirms payment after checking bank/UPI app.
   * A QR code alone does NOT confirm payment.
   */
  confirmPayment(paymentId: string, confirmedByUserId: string, upiRef?: string): Payment {
    const pay = this.db.raw
      .prepare<[string], PaymentRow>('SELECT * FROM payments WHERE id=?')
      .get(paymentId) as PaymentRow | undefined;
    if (!pay) throw new NotFoundException('Payment not found');
    if (pay.status === 'confirmed') return this.getPayment(paymentId);

    const now = new Date().toISOString();
    this.db.raw
      .prepare(`UPDATE payments SET status='confirmed', confirmed_by=?, confirmed_at=?, upi_ref=? WHERE id=?`)
      .run(confirmedByUserId, now, upiRef ?? null, paymentId);

    this.db.raw
      .prepare(`INSERT INTO payment_audit(id,payment_id,action,performed_by,notes,created_at) VALUES(?,?,'confirmed',?,?,?)`)
      .run(crypto.randomUUID(), paymentId, confirmedByUserId, upiRef ? `ref=${upiRef}` : null, now);

    this.events.emit('payment.confirmed', {
      paymentId, billId: pay.bill_id,
      method: pay.method, amount: pay.amount, confirmedBy: confirmedByUserId,
    });

    // Check if bill is fully paid → mark order complete
    const bill = this.billing.getBill(pay.bill_id);
    const totalPaid = bill.payments
      .filter((p) => p.status === 'confirmed')
      .reduce((s, p) => s + p.amount, 0)
      + (bill.payments.find((p) => p.id === paymentId)?.status === 'confirmed' ? 0 : pay.amount);

    if (totalPaid >= bill.grandTotal && bill.orderId) {
      try { this.orders.completeOrder(bill.orderId); } catch { /* already completed */ }
    }

    this.logger.log(`Payment ${paymentId} confirmed by ${confirmedByUserId}`);
    return this.getPayment(paymentId);
  }

  // ─── UPI QR (dynamic, exact amount) ──────────────────────────────────────

  async generateUpiQr(
    billId: string,
    amountPaise: number,
  ): Promise<{ qrDataUrl: string; upiUrl: string }> {
    const s = this.settings.get();
    if (!s.upiId) throw new ConflictException('UPI ID not configured in settings');

    const bill = this.billing.getBill(billId);
    const amountRupees = amountPaise / 100;
    const tr = `RB-${bill.billNumber}-${Date.now()}`;
    const tn = encodeURIComponent(`${s.restaurantName} ${bill.billNumber}`);

    // UPI URL per NPCI spec
    const upiUrl =
      `upi://pay?pa=${encodeURIComponent(s.upiId)}&pn=${encodeURIComponent(s.upiName || s.restaurantName)}` +
      `&am=${amountRupees.toFixed(2)}&cu=INR&tn=${tn}&tr=${encodeURIComponent(tr)}`;

    const qrDataUrl = await QRCode.toDataURL(upiUrl, {
      errorCorrectionLevel: 'M',
      width: 300,
      margin: 2,
    });

    return { qrDataUrl, upiUrl };
  }

  // ─── Waiter URL QR (for POS screen) ──────────────────────────────────────

  async generateWaiterUrlQr(waiterUrl: string): Promise<string> {
    return QRCode.toDataURL(waiterUrl, {
      errorCorrectionLevel: 'M',
      width: 300,
      margin: 2,
    });
  }

  // ─── Queries ──────────────────────────────────────────────────────────────

  getPayment(id: string): Payment {
    const row = this.db.raw
      .prepare<[string], PaymentRow>('SELECT * FROM payments WHERE id=?')
      .get(id) as PaymentRow | undefined;
    if (!row) throw new NotFoundException(`Payment ${id} not found`);
    return this.mapPayment(row);
  }

  listForBill(billId: string): Payment[] {
    return (
      this.db.raw.prepare<[string], PaymentRow>('SELECT * FROM payments WHERE bill_id=? ORDER BY created_at').all(billId) as PaymentRow[]
    ).map(this.mapPayment.bind(this));
  }

  private mapPayment(row: PaymentRow): Payment {
    const confirmedByName = row.confirmed_by
      ? (this.db.raw.prepare<[string], { name: string }>('SELECT name FROM users WHERE id=?').get(row.confirmed_by) as { name: string } | undefined)?.name ?? null
      : null;
    return {
      id: row.id, billId: row.bill_id, method: row.method as PaymentMethod,
      amount: row.amount, status: row.status as Payment['status'],
      upiRef: row.upi_ref, confirmedBy: row.confirmed_by,
      confirmedByName, confirmedAt: row.confirmed_at, createdAt: row.created_at,
    };
  }
}
