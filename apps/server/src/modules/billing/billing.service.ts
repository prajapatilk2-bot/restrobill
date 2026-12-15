import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  Logger,
  BadRequestException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import { SettingsService } from '../settings/settings.service';
import { PrintingService } from '../printing/printing.service';
import { OrdersService } from '../orders/orders.service';
import { EscPosBuilder, formatRupees } from '../printing/escpos';
import { calculatePricing } from '@restrobill/shared';
import type { Bill, BillItem, Payment, DiscountType } from '@restrobill/shared';

// ─── Row types ───────────────────────────────────────────────────────────────

interface BillRow {
  id: string; bill_number: string; order_id: string | null;
  table_id: string | null; table_name: string | null;
  customer_name: string | null; customer_mobile: string | null;
  subtotal: number; cgst_amount: number; sgst_amount: number;
  service_charge_amount: number; discount_amount: number;
  discount_type: string | null; discount_value: number; discount_note: string | null;
  round_off: number; grand_total: number; status: string;
  created_by: string; voided_by: string | null; void_reason: string | null;
  voided_at: string | null; reissued_as_bill_id: string | null;
  created_at: string; device_id: string;
}

interface BillItemRow {
  id: string; bill_id: string; order_item_id: string | null;
  item_name: string; variant_name: string | null; quantity: number;
  unit_price: number; cgst_rate: number; sgst_rate: number;
  cgst_amount: number; sgst_amount: number; line_total: number; device_id: string;
}

interface PaymentRow {
  id: string; bill_id: string; method: string; amount: number; status: string;
  upi_ref: string | null; confirmed_by: string | null; confirmed_at: string | null;
  created_at: string; device_id: string;
}

export interface CreateBillInput {
  orderId?: string;
  tableId?: string;
  customerName?: string;
  customerMobile?: string;
  discountType?: DiscountType;
  /** Paise if flat, BasisPoints if percent */
  discountValue?: number;
  discountNote?: string;
  createdByUserId: string;
  /** Role of creator – used to enforce discount limits */
  createdByRole?: 'admin' | 'cashier' | 'waiter';
  /** Bill exactly these order items (used when a bill is re-issued). */
  orderItemIds?: string[];
  /** Override items for manual/takeaway bills */
  manualItems?: {
    itemName: string; variantName?: string; quantity: number;
    unitPrice: number; cgstRate: number; sgstRate: number;
  }[];
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly settings: SettingsService,
    private readonly printing: PrintingService,
    private readonly orders: OrdersService,
  ) {}

  // ─── Create (finalized immediately) ──────────────────────────────────────

  createBill(inputArg: CreateBillInput): Bill {
    let input = inputArg;
    const s = this.settings.get();

    this.validateDiscountShape(input);

    const billId = crypto.randomUUID();
    const now = new Date().toISOString();

    // Collect line items
    const lines: {
      orderItemId: string | null; itemName: string; variantName: string | null;
      quantity: number; unitPrice: number; cgstRate: number; sgstRate: number;
    }[] = [];

    const pushOrderItems = (order: ReturnType<OrdersService['getOrder']>): boolean => {
      let any = false;
      for (const item of order.items) {
        if (item.cancelledAt) continue;
        if (this.isOnLiveBill(item.id)) continue; // never bill the same item twice
        const addonTotal = item.addons.reduce((sum, a) => sum + a.addonPrice * a.quantity, 0);
        lines.push({
          orderItemId: item.id,
          itemName: item.menuItemName + (item.addons.length ? ` +add-ons` : ''),
          variantName: item.variantName,
          quantity: item.quantity,
          unitPrice: item.unitPrice + addonTotal,
          cgstRate: item.cgstRate,
          sgstRate: item.sgstRate,
        });
        any = true;
      }
      return any;
    };

    if (input.orderItemIds && input.orderItemIds.length > 0) {
      // Re-issue: bill exactly the items of the voided bill (works even after the orders were completed)
      const orderIdsSeen: string[] = [];
      for (const itemId of input.orderItemIds) {
        const row = this.db.raw.prepare<[string], { order_id: string }>('SELECT order_id FROM order_items WHERE id=?').get(itemId) as { order_id: string } | undefined;
        if (row && !orderIdsSeen.includes(row.order_id)) orderIdsSeen.push(row.order_id);
      }
      const wanted = new Set(input.orderItemIds);
      for (const oid of orderIdsSeen) {
        const order = this.orders.getOrder(oid);
        pushOrderItems({ ...order, items: order.items.filter((i) => wanted.has(i.id)) });
      }
      if (orderIdsSeen.length > 0) input = { ...input, orderId: orderIdsSeen[orderIdsSeen.length - 1] };
    } else if (!input.orderId && input.tableId && !input.manualItems) {
      // Table bill: every order of the CURRENT sitting (placed/served) that is not billed yet
      const activeOrderRows = this.db.raw.prepare<[string], { id: string }>(
        `SELECT id FROM orders WHERE table_id=? AND status IN ('placed','served') ORDER BY created_at ASC`
      ).all(input.tableId) as { id: string }[];
      let lastContributing: string | null = null;
      for (const row of activeOrderRows) {
        if (pushOrderItems(this.orders.getOrder(row.id))) lastContributing = row.id;
      }
      if (lastContributing) input = { ...input, orderId: lastContributing };
    } else if (input.orderId) {
      pushOrderItems(this.orders.getOrder(input.orderId));
    } else if (input.manualItems) {
      for (const mi of input.manualItems) {
        lines.push({
          orderItemId: null,
          itemName: mi.itemName,
          variantName: mi.variantName ?? null,
          quantity: mi.quantity,
          unitPrice: mi.unitPrice,
          cgstRate: mi.cgstRate,
          sgstRate: mi.sgstRate,
        });
      }
    }

    if (lines.length === 0) {
      throw new ConflictException(
        input.manualItems ? 'Bill must have at least one item' : 'There is nothing new to bill (everything is already on a bill)',
      );
    }

    this.enforceCashierDiscountLimit(input, lines, s.cashierDiscountMaxBps);

    // Pricing (ONLY on server)
    const pricing = calculatePricing({
      lines: lines.map((l) => ({
        unitPrice: l.unitPrice,
        quantity: l.quantity,
        cgstRate: l.cgstRate,
        sgstRate: l.sgstRate,
      })),
      discountType: input.discountType ?? null,
      discountValue: input.discountValue ?? 0,
      serviceChargeRate: s.serviceChargeRate,
    });

    const billNumber = this.nextBillNumber(now);

    // Get table name
    const tableRow = input.tableId
      ? (this.db.raw.prepare<[string], { name: string }>('SELECT name FROM restaurant_tables WHERE id=?').get(input.tableId) as { name: string } | undefined)
      : undefined;

    this.db.transaction(() => {
      this.db.raw
        .prepare(
          `INSERT INTO bills(id,bill_number,order_id,table_id,table_name,customer_name,customer_mobile,
            subtotal,cgst_amount,sgst_amount,service_charge_amount,discount_amount,
            discount_type,discount_value,discount_note,round_off,grand_total,
            status,created_by,created_at,device_id)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'finalized',?,?,?)`,
        )
        .run(
          billId, billNumber, input.orderId ?? null,
          input.tableId ?? null, tableRow?.name ?? null,
          input.customerName ?? null, input.customerMobile ?? null,
          pricing.subtotal, pricing.cgstAmount, pricing.sgstAmount,
          pricing.serviceChargeAmount, pricing.discountAmount,
          input.discountType ?? null, input.discountValue ?? 0, input.discountNote ?? null,
          pricing.roundOff, pricing.grandTotal,
          input.createdByUserId, now, this.db.deviceId,
        );

      // Bill items with per-line tax amounts
      for (const line of lines) {
        const lineSubtotal = line.unitPrice * line.quantity;
        const proportionalDiscount = pricing.subtotal > 0
          ? Math.round((pricing.discountAmount * lineSubtotal) / pricing.subtotal)
          : 0;
        const lineTaxable = lineSubtotal - proportionalDiscount;
        const cgstAmt = Math.round((lineTaxable * line.cgstRate) / 10000);
        const sgstAmt = Math.round((lineTaxable * line.sgstRate) / 10000);

        this.db.raw
          .prepare(
            `INSERT INTO bill_items(id,bill_id,order_item_id,item_name,variant_name,quantity,
              unit_price,cgst_rate,sgst_rate,cgst_amount,sgst_amount,line_total,device_id)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            crypto.randomUUID(), billId, line.orderItemId,
            line.itemName, line.variantName, line.quantity,
            line.unitPrice, line.cgstRate, line.sgstRate,
            cgstAmt, sgstAmt, lineSubtotal, this.db.deviceId,
          );
      }

      // Audit
      this.db.raw
        .prepare(`INSERT INTO bill_audit(id,bill_id,action,performed_by,created_at) VALUES(?,?,'created',?,?)`)
        .run(crypto.randomUUID(), billId, input.createdByUserId, now);

      this.events.emit('bill.finalized', {
        billId,
        orderId: input.orderId ?? null,
        tableId: input.tableId ?? null,
        grandTotal: pricing.grandTotal,
      });
    });

    this.logger.log(`Bill created: ${billNumber} (${formatRupees(pricing.grandTotal)})`);
    return this.getBill(billId);
  }


  // ─── Discount rules ───────────────────────────────────────────────────────

  private validateDiscountShape(input: CreateBillInput): void {
    const v = input.discountValue ?? 0;
    if (input.discountType && input.discountType !== 'percent' && input.discountType !== 'flat') {
      throw new BadRequestException("discountType must be 'percent' or 'flat'");
    }
    if (!Number.isFinite(v) || !Number.isInteger(v) || v < 0) {
      throw new BadRequestException('Discount must be a whole number that is not negative');
    }
    if (input.discountType === 'percent' && v > 10000) {
      throw new BadRequestException('A percent discount cannot be more than 100%');
    }
    if (v > 0 && !input.discountType) {
      throw new BadRequestException('Say whether the discount is percent or flat');
    }
  }

  /** Cashiers have a limit (percent of the bill). It applies to flat rupee discounts too. */
  private enforceCashierDiscountLimit(
    input: CreateBillInput,
    lines: { unitPrice: number; quantity: number }[],
    maxBps: number,
  ): void {
    const v = input.discountValue ?? 0;
    if (input.createdByRole !== 'cashier' || !input.discountType || v <= 0 || maxBps <= 0) return;
    const subtotal = lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0);
    const effectiveBps = input.discountType === 'percent'
      ? v
      : subtotal > 0 ? Math.ceil((Math.min(v, subtotal) * 10000) / subtotal) : 0;
    if (effectiveBps > maxBps) {
      throw new ForbiddenException(
        `Cashier discount limit is ${maxBps / 100}% of the bill. Ask the admin for a larger discount.`,
      );
    }
  }

  // ─── Which orders / items belong to a bill ────────────────────────────────

  /** True if this order item is already on a bill that has not been voided. */
  private isOnLiveBill(orderItemId: string): boolean {
    return !!this.db.raw
      .prepare(
        `SELECT 1 FROM bill_items bi JOIN bills b ON b.id = bi.bill_id
         WHERE bi.order_item_id=? AND b.status <> 'void' LIMIT 1`,
      )
      .get(orderItemId);
  }

  /** Every order whose items are on this bill (a table bill can cover several orders). */
  orderIdsForBill(billId: string): string[] {
    const rows = this.db.raw
      .prepare<[string], { order_id: string }>(
        `SELECT DISTINCT oi.order_id FROM bill_items bi JOIN order_items oi ON oi.id = bi.order_item_id WHERE bi.bill_id=?`,
      )
      .all(billId) as { order_id: string }[];
    const ids = rows.map((r) => r.order_id);
    const head = this.db.raw.prepare<[string], { order_id: string | null }>('SELECT order_id FROM bills WHERE id=?').get(billId) as { order_id: string | null } | undefined;
    if (head?.order_id && !ids.includes(head.order_id)) ids.push(head.order_id);
    return ids;
  }

  /** When a bill is fully paid (confirmed payments >= total) every order on it is closed. */
  closeOrdersIfFullyPaid(billId: string): void {
    const bill = this.getBill(billId);
    if (bill.status === 'void') return;
    const paid = bill.payments.filter((p) => p.status === 'confirmed').reduce((sum, p) => sum + p.amount, 0);
    if (paid < bill.grandTotal) return;
    for (const orderId of this.orderIdsForBill(billId)) {
      try {
        this.orders.completeOrder(orderId);
      } catch (err) {
        this.logger.warn(`Could not complete order ${orderId}: ${(err as Error).message}`);
      }
    }
  }

  // ─── Void + reissue ───────────────────────────────────────────────────────


  addPayment(billId: string, method: string, amount: number, userId: string, upiRef?: string): Payment {
    const bill = this.getBill(billId);
    if (bill.status === 'void') throw new ConflictException('Cannot add payment to a voided bill');
    if (!Number.isInteger(amount) || amount <= 0) throw new BadRequestException('Payment amount must be more than zero');
    const payId = crypto.randomUUID();
    const now = new Date().toISOString();
    const deviceId = 'server';
    const status = method === 'cash' ? 'confirmed' : 'pending';
    this.db.transaction(() => {
      this.db.raw.prepare(
        `INSERT INTO payments(id,bill_id,method,amount,status,upi_ref,confirmed_by,confirmed_at,created_at,device_id) VALUES(?,?,?,?,?,?,?,?,?,?)`
      ).run(payId, billId, method, amount, status,
        upiRef ?? null,
        method === 'cash' ? userId : null,
        method === 'cash' ? now : null,
        now, deviceId);
      this.db.raw.prepare(
        `INSERT INTO payment_audit(id,payment_id,action,performed_by,notes,created_at) VALUES(?,?,?,?,?,?)`
      ).run(crypto.randomUUID(), payId, 'created', userId, `method=${method} amount=${amount}`, now);
      this.events.emit('payment.created', { billId, payId, method, amount });
    });
    if (status === 'confirmed') this.closeOrdersIfFullyPaid(billId);
    const row = this.db.raw.prepare<[string], PaymentRow>('SELECT * FROM payments WHERE id=?').get(payId) as PaymentRow;
    return this.mapPayment(row);
  }

  confirmPayment(billId: string, paymentId: string, userId: string): Payment {
    const pay = this.db.raw.prepare<[string], PaymentRow>('SELECT * FROM payments WHERE id=?').get(paymentId) as PaymentRow | undefined;
    if (!pay) throw new NotFoundException('Payment not found');
    if (pay.bill_id !== billId) throw new NotFoundException('Payment not on this bill');
    if (pay.status === 'confirmed') throw new ConflictException('Payment already confirmed');
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.raw.prepare(
        `UPDATE payments SET status='confirmed', confirmed_by=?, confirmed_at=? WHERE id=?`
      ).run(userId, now, paymentId);
      this.db.raw.prepare(
        `INSERT INTO payment_audit(id,payment_id,action,performed_by,notes,created_at) VALUES(?,?,?,?,?,?)`
      ).run(crypto.randomUUID(), paymentId, 'confirmed', userId, 'manual confirm', now);
      this.events.emit('payment.confirmed', { billId, paymentId, confirmedBy: userId });
    });
    this.closeOrdersIfFullyPaid(billId);
    const row = this.db.raw.prepare<[string], PaymentRow>('SELECT * FROM payments WHERE id=?').get(paymentId) as PaymentRow;
    return this.mapPayment(row);
  }

  private mapPayment(p: PaymentRow): Payment {
    const confirmedByName = p.confirmed_by
      ? (this.db.raw.prepare<[string], { name: string }>('SELECT name FROM users WHERE id=?').get(p.confirmed_by) as { name: string } | undefined)?.name ?? null
      : null;
    return {
      id: p.id, billId: p.bill_id, method: p.method as Payment['method'],
      amount: p.amount, status: p.status as Payment['status'],
      upiRef: p.upi_ref, confirmedBy: p.confirmed_by,
      confirmedByName, confirmedAt: p.confirmed_at, createdAt: p.created_at,
    };
  }

  voidBill(billId: string, reason: string, voidedByUserId: string): Bill {
    const bill = this.getBill(billId);
    if (bill.status === 'void') throw new ConflictException('Bill is already voided');

    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.raw
        .prepare(`UPDATE bills SET status='void', voided_by=?, void_reason=?, voided_at=? WHERE id=?`)
        .run(voidedByUserId, reason, now, billId);
      this.db.raw
        .prepare(`INSERT INTO bill_audit(id,bill_id,action,performed_by,notes,created_at) VALUES(?,?,'voided',?,?,?)`)
        .run(crypto.randomUUID(), billId, voidedByUserId, reason, now);
      this.events.emit('bill.voided', { billId, reason, voidedBy: voidedByUserId });
    });

    return this.getBill(billId);
  }

  reissueBill(originalBillId: string, input: CreateBillInput): Bill {
    // Void the original, create a new one
    const original = this.getBill(originalBillId);
    if (original.status === 'void') throw new ConflictException('Cannot reissue a voided bill');

    this.voidBill(originalBillId, `Reissued`, input.createdByUserId);
    const newBill = this.createBill(input);

    // Link original → new
    this.db.raw
      .prepare(`UPDATE bills SET reissued_as_bill_id=? WHERE id=?`)
      .run(newBill.id, originalBillId);

    return newBill;
  }

  // ─── Print bill ───────────────────────────────────────────────────────────

  async printBill(billId: string, isReprint = false): Promise<void> {
    const bill = this.getBill(billId);
    const s = this.settings.get();
    const bytes = this.buildBillBytes(bill, s, isReprint);
    await this.printing.queueJob('bill', billId, { billId }, bytes);
  }

  // ─── Queries ──────────────────────────────────────────────────────────────

  getBill(id: string): Bill {
    const row = this.db.raw
      .prepare<[string], BillRow>('SELECT * FROM bills WHERE id=?')
      .get(id) as BillRow | undefined;
    if (!row) throw new NotFoundException(`Bill ${id} not found`);
    return this.mapBill(row);
  }

  listBills(limit = 50, tableId?: string, since?: string): Bill[] {
    if (since) {
      return (
        this.db.raw.prepare<[string, number], BillRow>('SELECT * FROM bills WHERE created_at >= ? ORDER BY created_at DESC LIMIT ?')
          .all(since, Math.min(limit, 2000)) as BillRow[]
      ).map(this.mapBill.bind(this));
    }
    if (tableId) {
      return (
        this.db.raw.prepare<[string, number], BillRow>(
          'SELECT * FROM bills WHERE table_id=? ORDER BY created_at DESC LIMIT ?',
        ).all(tableId, limit) as BillRow[]
      ).map(this.mapBill.bind(this));
    }
    return (
      this.db.raw.prepare<[number], BillRow>('SELECT * FROM bills ORDER BY created_at DESC LIMIT ?').all(limit) as BillRow[]
    ).map(this.mapBill.bind(this));
  }

  reissueBillSimple(originalBillId: string, reason: string, userId: string): Bill {
    const original = this.getBill(originalBillId);
    if (original.status === 'void') throw new ConflictException('Cannot reissue a voided bill');
    this.voidBill(originalBillId, reason, userId);
    const input: CreateBillInput = {
      orderId: original.orderId ?? undefined,
      tableId: original.tableId ?? undefined,
      orderItemIds: original.items.map((i) => i.orderItemId).filter((x): x is string => !!x),
      customerName: original.customerName ?? undefined,
      customerMobile: original.customerMobile ?? undefined,
      discountType: original.discountType ?? undefined,
      discountValue: original.discountValue,
      discountNote: original.discountNote ?? undefined,
      createdByUserId: userId,
      manualItems: original.items.some((i) => i.orderItemId) ? undefined : original.items.map((i) => ({
        itemName: i.itemName,
        variantName: i.variantName ?? undefined,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        cgstRate: i.cgstRate,
        sgstRate: i.sgstRate,
      })),
    };
    const newBill = this.createBill(input);
    this.db.raw.prepare('UPDATE bills SET reissued_as_bill_id=? WHERE id=?').run(newBill.id, originalBillId);
    return newBill;
  }

  // ─── Invoice number sequencing ────────────────────────────────────────────

  private nextBillNumber(now: string): string {
    const date = new Date(now);
    const month = date.getMonth() + 1;
    const year = date.getFullYear();
    const fy = month >= 4 ? year : year - 1;
    const fyKey = `bill_FY${fy}-${String(fy + 1).slice(2)}`;

    const seq = this.db.raw
      .prepare<[string], { current_value: number } | undefined>(
        'SELECT current_value FROM sequences WHERE key=?',
      )
      .get(fyKey) as { current_value: number } | undefined;

    let next: number;
    if (!seq) {
      this.db.raw.prepare('INSERT INTO sequences(key,current_value) VALUES(?,1)').run(fyKey);
      next = 1;
    } else {
      next = seq.current_value + 1;
      this.db.raw.prepare('UPDATE sequences SET current_value=? WHERE key=?').run(next, fyKey);
    }

    return `INV-${fy}-${String(fy + 1).slice(2)}-${String(next).padStart(4, '0')}`;
  }

  // ─── ESC/POS bill ─────────────────────────────────────────────────────────

  private buildBillBytes(
    bill: Bill,
    s: ReturnType<SettingsService['get']>,
    isReprint: boolean,
  ): Buffer {
    const b = new EscPosBuilder(s.printerWidth);

    if (isReprint) b.boldCenter('** DUPLICATE **').lf();

    b.bigCenter(s.restaurantName);
    if (s.address) b.center(s.address);
    if (s.phone) b.center(`Ph: ${s.phone}`);
    if (s.gstin) b.center(`GSTIN: ${s.gstin}`);
    b.divider();

    b.twoCol('Bill No:', bill.billNumber);
    b.twoCol('Date:', new Date(bill.createdAt).toLocaleString('en-IN', { timeZone: s.timezone }));
    if (bill.tableName) b.twoCol('Table:', bill.tableName);
    if (bill.customerName) b.twoCol('Customer:', bill.customerName);
    b.divider();

    // Header
    const col = s.printerWidth;
    b.line(`${'Item'.padEnd(col - 14)} ${'Qty'.padEnd(5)} ${'Amt'.padStart(7)}`);
    b.divider();

    for (const item of bill.items) {
      const name = item.variantName ? `${item.itemName} (${item.variantName})` : item.itemName;
      b.itemRow(item.quantity, name, formatRupees(item.lineTotal));
    }

    b.divider();
    b.twoCol('Subtotal:', formatRupees(bill.subtotal));

    if (bill.discountAmount > 0) {
      const discLabel = bill.discountNote ? `Discount (${bill.discountNote}):` : 'Discount:';
      b.twoCol(discLabel, `-${formatRupees(bill.discountAmount)}`);
    }

    b.twoCol(`CGST (${(bill.items[0]?.cgstRate ?? 250) / 100}%):`, formatRupees(bill.cgstAmount));
    b.twoCol(`SGST (${(bill.items[0]?.sgstRate ?? 250) / 100}%):`, formatRupees(bill.sgstAmount));

    if (bill.serviceChargeAmount > 0) {
      b.twoCol('Service Charge:', formatRupees(bill.serviceChargeAmount));
    }
    if (bill.roundOff !== 0) {
      b.twoCol('Round Off:', formatRupees(bill.roundOff));
    }

    b.divider();
    b.raw(require('../printing/escpos').CMD.BOLD_ON);
    b.twoCol('TOTAL:', formatRupees(bill.grandTotal));
    b.raw(require('../printing/escpos').CMD.BOLD_OFF);
    b.divider();

    for (const pay of bill.payments) {
      if (pay.status === 'confirmed') {
        b.twoCol(`Paid (${pay.method.toUpperCase()}):`, formatRupees(pay.amount));
      }
    }

    b.lf();
    b.center('Thank you, visit again!');
    b.lf();

    // UPI QR hint
    if (s.upiId) {
      b.center(`UPI: ${s.upiId}`);
    }

    b.cut();
    return b.get();
  }

  // ─── Mappers ─────────────────────────────────────────────────────────────

  private mapBill(row: BillRow): Bill {
    const items = (
      this.db.raw.prepare<[string], BillItemRow>('SELECT * FROM bill_items WHERE bill_id=?').all(row.id) as BillItemRow[]
    ).map((i): BillItem => ({
      id: i.id, billId: i.bill_id, orderItemId: i.order_item_id,
      itemName: i.item_name, variantName: i.variant_name, quantity: i.quantity,
      unitPrice: i.unit_price, cgstRate: i.cgst_rate, sgstRate: i.sgst_rate,
      cgstAmount: i.cgst_amount, sgstAmount: i.sgst_amount, lineTotal: i.line_total,
    }));

    const payments = (
      this.db.raw.prepare<[string], PaymentRow>('SELECT * FROM payments WHERE bill_id=? ORDER BY created_at').all(row.id) as PaymentRow[]
    ).map((p): Payment => {
      const confirmedByName = p.confirmed_by
        ? (this.db.raw.prepare<[string], { name: string }>('SELECT name FROM users WHERE id=?').get(p.confirmed_by) as { name: string } | undefined)?.name ?? null
        : null;
      return {
        id: p.id, billId: p.bill_id, method: p.method as Payment['method'],
        amount: p.amount, status: p.status as Payment['status'],
        upiRef: p.upi_ref, confirmedBy: p.confirmed_by,
        confirmedByName, confirmedAt: p.confirmed_at, createdAt: p.created_at,
      };
    });

    const createdByName = (
      this.db.raw.prepare<[string], { name: string }>('SELECT name FROM users WHERE id=?').get(row.created_by) as { name: string } | undefined
    )?.name ?? 'Unknown';

    return {
      id: row.id, billNumber: row.bill_number,
      orderId: row.order_id, tableId: row.table_id, tableName: row.table_name,
      customerName: row.customer_name, customerMobile: row.customer_mobile,
      items, subtotal: row.subtotal, cgstAmount: row.cgst_amount, sgstAmount: row.sgst_amount,
      serviceChargeAmount: row.service_charge_amount, discountAmount: row.discount_amount,
      discountType: row.discount_type as DiscountType | null, discountValue: row.discount_value,
      discountNote: row.discount_note, roundOff: row.round_off, grandTotal: row.grand_total,
      status: row.status as Bill['status'], createdBy: row.created_by, createdByName,
      voidedBy: row.voided_by, voidReason: row.void_reason, voidedAt: row.voided_at,
      reissuedAsBillId: row.reissued_as_bill_id, createdAt: row.created_at, payments,
    };
  }
}
