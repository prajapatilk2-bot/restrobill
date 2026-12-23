import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as QRCode from 'qrcode';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import { SettingsService } from '../settings/settings.service';
import { BillingService } from '../billing/billing.service';
import { OrdersService } from '../orders/orders.service';
import { BillingConfigService } from '../catalog/billing-config.service';
import { BrandingService } from '../catalog/branding.service';
import { activeUpi, upiPayUrl } from '@restrobill/shared';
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
    private readonly config: BillingConfigService,
    private readonly branding: BrandingService,
  ) {}

  // ─── Create payment (pending until cashier confirms) ──────────────────────

  createPayment(
    billId: string,
    method: PaymentMethod,
    amount: number,
    reference?: string,
    byUserId?: string,
  ): Payment {
    const bill = this.billing.getBill(billId);
    if (bill.status === 'void') throw new ConflictException('Bill is voided');
    if (!Number.isInteger(amount) || amount <= 0) throw new BadRequestException('Payment amount must be more than zero');
    const mode = this.config.paymentMode(method);

    // Check we're not over-paying
    const alreadyPaid = bill.payments
      .filter((p) => p.status === 'confirmed')
      .reduce((s, p) => s + p.amount, 0);
    if (alreadyPaid >= bill.grandTotal) {
      throw new ConflictException('Bill is already fully paid');
    }
    if (alreadyPaid + amount > bill.grandTotal) {
      throw new BadRequestException(`That is more than the bill. Only ₹${((bill.grandTotal - alreadyPaid) / 100).toFixed(2)} is left to pay.`);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    this.db.raw
      .prepare(
        `INSERT INTO payments(id,bill_id,method,amount,status,upi_ref,created_at,device_id)
         VALUES(?,?,?,?,'pending',?,?,?)`,
      )
      .run(id, billId, mode.id, amount, reference?.trim() || null, now, this.db.deviceId);

    this.db.raw
      .prepare(`INSERT INTO payment_audit(id,payment_id,action,performed_by,notes,created_at) VALUES(?,?,'created',?,?,?)`)
      .run(crypto.randomUUID(), id, bill.createdBy, `method=${method} amount=${amount}`, now);

    this.events.emit('payment.created', { paymentId: id, billId, method, amount });
    // Modes the owner marked "cashier confirms the money" (UPI, card …) wait for the Confirm button. The rest — cash
    // in hand, normally — are counted at once: the cashier already typed the amount.
    if (!mode.needsConfirmation) return this.confirmPayment(id, byUserId ?? bill.createdBy, reference);
    return this.getPayment(id);
  }

  /**
   * Cashier manually confirms payment after checking bank/UPI app.
   * A QR code alone does NOT confirm payment.
   */
  confirmPayment(paymentId: string, confirmedByUserId: string, upiRef?: string): Payment {
    const cleanRef = upiRef?.trim().slice(0, 60) || undefined;
    const pay = this.db.raw
      .prepare<[string], PaymentRow>('SELECT * FROM payments WHERE id=?')
      .get(paymentId) as PaymentRow | undefined;
    if (!pay) throw new NotFoundException('Payment not found');
    if (pay.status === 'confirmed') return this.getPayment(paymentId);
    // some modes must carry a reference number (the UPI reference, the card slip number); it is known only now
    const mode = this.config.paymentMode(pay.method);
    if (mode.needsReference && !(cleanRef ?? pay.upi_ref)) throw new BadRequestException(`${mode.name} needs a reference number.`);

    const now = new Date().toISOString();
    this.db.raw
      .prepare(`UPDATE payments SET status='confirmed', confirmed_by=?, confirmed_at=?, upi_ref=? WHERE id=?`)
      .run(confirmedByUserId, now, cleanRef ?? pay.upi_ref ?? null, paymentId);

    this.db.raw
      .prepare(`INSERT INTO payment_audit(id,payment_id,action,performed_by,notes,created_at) VALUES(?,?,'confirmed',?,?,?)`)
      .run(crypto.randomUUID(), paymentId, confirmedByUserId, cleanRef ? `ref=${cleanRef}` : null, now);

    this.events.emit('payment.confirmed', {
      paymentId, billId: pay.bill_id,
      method: pay.method, amount: pay.amount, confirmedBy: confirmedByUserId,
    });

    // Fully paid → close EVERY order on this bill (a table bill can cover several orders)
    this.billing.closeOrdersIfFullyPaid(pay.bill_id);

    this.logger.log(`Payment ${paymentId} confirmed by ${confirmedByUserId}`);
    return this.getPayment(paymentId);
  }

  // ─── UPI QR (dynamic, exact amount) ──────────────────────────────────────

  /**
   * The QR the guest scans, for the exact amount. It uses the UPI id that is in use right now — the first one, or the
   * backup if the cashier (or the auto-switch) moved to it.
   *
   * A QR is only a request for money. Without a payment gateway nothing tells RestroBill whether the guest's app
   * worked, so the cashier still has to say "the money came".
   */
  async generateUpiQr(
    billId: string,
    amountPaise: number,
  ): Promise<{ qrDataUrl: string; upiUrl: string; upiId: string; which: 'primary' | 'backup'; autoConfirm: boolean }> {
    const s = this.settings.get();
    const upi = this.branding.upi();
    const active = activeUpi(upi);
    // the old Settings field still works for a shop that never opened the new UPI screen
    const id = active?.id || s.upiId;
    const name = active?.name || s.upiName || s.restaurantName;
    if (!id) throw new ConflictException('No UPI id yet. Add one in Admin → UPI.');

    const bill = this.billing.getBill(billId);
    const upiUrl = upiPayUrl({
      id, name, amountPaise,
      note: `${s.restaurantName} ${bill.billNumber}`.slice(0, 50),
      ref: `RB-${bill.billNumber}-${Date.now()}`,
    });

    const qrDataUrl = await QRCode.toDataURL(upiUrl, {
      errorCorrectionLevel: 'M',
      width: 300,
      margin: 2,
    });

    return {
      qrDataUrl, upiUrl, upiId: id,
      which: active?.which ?? 'primary',
      // true only when a gateway is set up AND the owner asked it to confirm by itself
      autoConfirm: upi.gateway !== 'none' && upi.gatewayAutoConfirm,
    };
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
