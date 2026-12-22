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
import { billSeries as billSeriesOf } from '../../cloud/series';
import { EventsService } from '../events/events.service';
import { SettingsService } from '../settings/settings.service';
import { PrintingService } from '../printing/printing.service';
import { OrdersService } from '../orders/orders.service';
import { formatMoney } from '../printing/ticket';
import { activeUpi, applyOffers, calculateBill, upiPayUrl, type BillMathResult, type Offer, type OfferResult } from '@restrobill/shared';
import * as QRCode from 'qrcode';
import { BrandingService } from '../catalog/branding.service';
import type { Bill, BillItem, Payment, DiscountType } from '@restrobill/shared';
import { BillingConfigService } from '../catalog/billing-config.service';

// ─── Row types ───────────────────────────────────────────────────────────────

interface BillRow {
  id: string; bill_number: string; order_id: string | null;
  table_id: string | null; table_name: string | null;
  customer_name: string | null; customer_mobile: string | null;
  subtotal: number; cgst_amount: number; sgst_amount: number;
  service_charge_amount: number; discount_amount: number;
  discount_type: string | null; discount_value: number; discount_note: string | null;
  round_off: number; grand_total: number; status: string;
  order_type: string; packaging_amount: number; delivery_amount: number; igst_amount: number;
  offer_discount: number; offer_names: string; complimentary: number; complimentary_amount: number;
  complimentary_reason: string | null; non_tax: number; interstate: number; prices_include_tax: number;
  split_group: string | null; split_part: number; split_of: number; payment_plan: string | null;
  created_by: string; voided_by: string | null; void_reason: string | null;
  voided_at: string | null; reissued_as_bill_id: string | null;
  created_at: string; device_id: string;
}

interface BillItemRow {
  id: string; bill_id: string; order_item_id: string | null;
  igst_amount: number; complimentary: number; portion: number;
  item_name: string; variant_name: string | null; quantity: number;
  unit_price: number; cgst_rate: number; sgst_rate: number;
  cgst_amount: number; sgst_amount: number; line_total: number; device_id: string;
}

interface PaymentRow {
  id: string; bill_id: string; method: string; amount: number; status: string;
  upi_ref: string | null; confirmed_by: string | null; confirmed_at: string | null;
  created_at: string; device_id: string;
}

export interface BillLine {
  orderItemId: string | null; itemName: string; variantName: string | null;
  quantity: number; unitPrice: number; cgstRate: number; sgstRate: number;
  /** which dish and category it is (offers look at these) */
  menuItemId?: string | null; categoryId?: string | null;
  /** the guest pays nothing for this line */
  complimentary?: boolean;
  /** only this much of the quantity is on this bill (splitting by portion) */
  portion?: number;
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
  /** which kind of order this bill is (dine-in, takeaway, delivery …) */
  orderType?: string;
  /** the whole bill is free */
  complimentary?: boolean;
  complimentaryReason?: string;
  /** these order items are free, the rest are paid for */
  complimentaryItemIds?: string[];
  /** a bill with no tax at all, on its own number series */
  nonTax?: boolean;
  /** the guest is in another state: IGST instead of CGST + SGST */
  interstate?: boolean;
  /** offers the cashier chose, and coupon codes the guest gave */
  offerIds?: string[];
  couponCodes?: string[];
  /** only part of the items / quantities (splitting by item) */
  portions?: { orderItemId: string; portion: number }[];
  /** all the parts of one split share this */
  splitGroup?: string;
  splitPart?: number;
  splitOf?: number;
  /** Override items for manual/takeaway bills */
  manualItems?: {
    itemName: string; variantName?: string; quantity: number;
    unitPrice: number; cgstRate: number; sgstRate: number;
  }[];
}

/** Each part of a split names the order items it takes and how many of each. */
export interface SplitByItem { parts: { orderItemId: string; portion: number }[][] }

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly settings: SettingsService,
    private readonly printing: PrintingService,
    private readonly orders: OrdersService,
    private readonly config: BillingConfigService,
    private readonly branding: BrandingService,
  ) {}

  // ─── Create (finalized immediately) ──────────────────────────────────────

  /** Which lines would go on this bill (nothing is written). */
  private collectLines(inputArg: CreateBillInput): { input: CreateBillInput; lines: BillLine[] } {
    let input = inputArg;
    const free = new Set(input.complimentaryItemIds ?? []);
    const portions = new Map((input.portions ?? []).map((p) => [p.orderItemId, p.portion]));
    // when a split names the parts it takes, an item that is not named belongs to another part
    const portionOf = (itemId: string): number | null | undefined => (portions.size ? portions.get(itemId) ?? 0 : undefined);

    // Collect line items
    const lines: BillLine[] = [];

    const pushOrderItems = (order: ReturnType<OrdersService['getOrder']>): boolean => {
      let any = false;
      for (const item of order.items) {
        if (item.cancelledAt) continue;
        if (!portions.size && this.isOnLiveBill(item.id)) continue; // never bill the same item twice
        const addonTotal = item.addons.reduce((sum, a) => sum + a.addonPrice * a.quantity, 0);
        const cat = this.db.raw.prepare('SELECT category_id c FROM menu_items WHERE id=?').get(item.menuItemId) as { c: string } | undefined;
        const portion = portionOf(item.id);
        if (portion === 0) continue;                       // this part of a split does not take this item
        lines.push({
          orderItemId: item.id,
          itemName: item.menuItemName + (item.addons.length ? ` +add-ons` : ''),
          variantName: item.variantName,
          quantity: item.quantity,
          unitPrice: item.unitPrice + addonTotal,
          cgstRate: item.cgstRate,
          sgstRate: item.sgstRate,
          menuItemId: item.menuItemId, categoryId: cat?.c ?? null,
          complimentary: free.has(item.id) || !!(item as { complimentary?: boolean }).complimentary,
          portion: portion ?? undefined,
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
          complimentary: !!input.complimentary,
        });
      }
    }

    if (lines.length === 0) {
      throw new ConflictException(
        input.manualItems ? 'Bill must have at least one item' : 'There is nothing new to bill (everything is already on a bill)',
      );
    }

    return { input, lines };
  }

  /**
   * What this bill would come to, with which offers, without writing anything. The POS shows this before the bill is
   * made, and the permission check uses it to compare a discount with the person's limit.
   */
  quote(inputArg: CreateBillInput): {
    lines: BillLine[]; math: BillMathResult; offers: OfferResult[]; orderTypeName: string; nonTax: boolean; complimentary: boolean;
  } {
    this.validateDiscountShape(inputArg);
    const cfg = this.config.all();
    const typeId = inputArg.orderType ?? 'dine_in';
    const type = this.config.orderType(typeId);
    const { lines } = this.collectLines(inputArg);
    const nonTax = !!inputArg.nonTax && cfg.nonTax.enabled;
    const complimentary = !!inputArg.complimentary && cfg.complimentary.enabled;
    const offers = this.offersFor(inputArg, lines, typeId);
    const math = calculateBill({
      lines: lines.map((l) => ({
        unitPrice: l.unitPrice, quantity: l.quantity, portion: l.portion,
        cgstBps: l.cgstRate, sgstBps: l.sgstRate, complimentary: l.complimentary,
      })),
      discountType: inputArg.discountType ?? null,
      discountValue: inputArg.discountValue ?? 0,
      offerDiscount: offers.reduce((sum, o) => sum + o.discount, 0),
      complimentary,
      noTax: nonTax || type.noTax,
      interstate: !!inputArg.interstate,
      charges: {
        packagingFlat: type.packagingFlat, packagingPerItem: type.packagingPerItem, deliveryFlat: type.deliveryFlat,
        serviceChargeBps: type.serviceChargeBps || cfg.tax.serviceChargeBps,
      },
      tax: cfg.tax,
      defaultSlab: this.config.defaultSlab(),
    });
    return { lines, math, offers, orderTypeName: type.name, nonTax, complimentary };
  }

  /** The offers that fit this bill right now. */
  private offersFor(input: CreateBillInput, lines: BillLine[], orderTypeId: string): OfferResult[] {
    if (input.complimentary) return [];
    const offers: Offer[] = this.config.listOffers().filter((o) => o.enabled);
    if (!offers.length) return [];
    const usage = this.config.usage(input.customerMobile ?? undefined);
    return applyOffers(offers, {
      lines: lines.map((l) => ({
        menuItemId: l.menuItemId ?? '', categoryId: l.categoryId ?? '',
        unitPrice: l.unitPrice, quantity: l.portion ?? l.quantity, complimentary: l.complimentary,
      })),
      orderTypeId, now: new Date(), customerMobile: input.customerMobile ?? undefined,
      couponCodes: input.couponCodes ?? [], ...usage,
    }, input.offerIds ?? []).applied;
  }

  /**
   * How big the discount of this bill is, as a percent and as an amount, so the permission check can compare it with
   * the person's limit before anything is written. Offers count too: they are money off the guest's bill.
   */
  discountFor(inputArg: CreateBillInput): { percentBps: number; amount: number } | null {
    const q = this.quote(inputArg);
    // Only the discount this person typed. An offer is the owner's own rule, already decided in Admin, so it does not
    // eat into anybody's discount limit; an offer marked "a manager must approve it" is checked on its own.
    const amount = q.math.discountAmount;
    if (amount <= 0) return null;
    const of = q.math.subtotal;
    return { percentBps: of > 0 ? Math.ceil((amount * 10000) / of) : 0, amount };
  }

  /** The value a free (complimentary) bill gives away, for the permission limit. */
  complimentaryValueOf(inputArg: CreateBillInput): number {
    return this.quote(inputArg).math.complimentaryAmount;
  }

  createBill(inputArg: CreateBillInput): Bill {
    const cfg = this.config.all();
    const typeId = inputArg.orderType ?? 'dine_in';
    const type = this.config.usableOrderType(typeId);
    if (inputArg.nonTax && !cfg.nonTax.enabled) throw new BadRequestException('Non-tax bills are switched off.');
    if (inputArg.complimentary && !cfg.complimentary.enabled) throw new BadRequestException('Free (complimentary) bills are switched off.');
    if ((inputArg.complimentary || (inputArg.complimentaryItemIds ?? []).length > 0) && !String(inputArg.complimentaryReason ?? '').trim()) {
      throw new BadRequestException('Write why this is free.');
    }
    const q = this.quote(inputArg);
    const lines = q.lines;
    const p = q.math;
    const billId = crypto.randomUUID();
    const now = new Date().toISOString();
    const input = inputArg;
    const billNumber = this.nextBillNumber(now, { orderType: type, nonTax: q.nonTax });

    const tableRow = input.tableId
      ? (this.db.raw.prepare<[string], { name: string }>('SELECT name FROM restaurant_tables WHERE id=?').get(input.tableId) as { name: string } | undefined)
      : undefined;
    // the bill belongs to the newest order of the table when the caller did not name one
    const orderId = input.orderId ?? null;

    this.db.transaction(() => {
      this.db.raw
        .prepare(
          `INSERT INTO bills(id,bill_number,order_id,table_id,table_name,customer_name,customer_mobile,
            subtotal,cgst_amount,sgst_amount,igst_amount,service_charge_amount,packaging_amount,delivery_amount,
            discount_amount,discount_type,discount_value,discount_note,offer_discount,offer_names,
            complimentary,complimentary_amount,complimentary_reason,non_tax,interstate,prices_include_tax,order_type,
            round_off,grand_total,status,created_by,created_at,device_id,split_group,split_part,split_of)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'finalized',?,?,?,?,?,?)`,
        )
        .run(
          billId, billNumber, orderId,
          input.tableId ?? null, tableRow?.name ?? null,
          input.customerName ?? null, input.customerMobile ?? null,
          p.subtotal, p.cgstAmount, p.sgstAmount, p.igstAmount, p.serviceChargeAmount, p.packagingAmount, p.deliveryAmount,
          p.discountAmount, input.discountType ?? null, input.discountValue ?? 0, input.discountNote ?? null,
          p.offerDiscount, q.offers.map((o) => o.offer.name).join(', '),
          q.complimentary ? 1 : 0, p.complimentaryAmount, input.complimentaryReason?.trim() ?? null,
          q.nonTax ? 1 : 0, input.interstate ? 1 : 0, cfg.tax.pricesIncludeTax ? 1 : 0, type.id,
          p.roundOff, p.grandTotal,
          input.createdByUserId, now, this.db.deviceId,
          input.splitGroup ?? null, input.splitPart ?? 0, input.splitOf ?? 0,
        );

      lines.forEach((line, i) => {
        const m = p.lines[i];
        this.db.raw
          .prepare(
            `INSERT INTO bill_items(id,bill_id,order_item_id,menu_item_id,item_name,variant_name,quantity,portion,
              unit_price,cgst_rate,sgst_rate,cgst_amount,sgst_amount,igst_amount,complimentary,line_total,device_id)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            crypto.randomUUID(), billId, line.orderItemId, line.menuItemId ?? null,
            line.itemName, line.variantName, line.quantity, line.portion ?? 0,
            line.unitPrice, line.cgstRate, line.sgstRate,
            m.cgst, m.sgst, m.igst, m.complimentary ? 1 : 0, m.base, this.db.deviceId,
          );
      });

      for (const o of q.offers) {
        this.db.raw
          .prepare('INSERT INTO offer_usages(id,offer_id,offer_name,bill_id,customer_mobile,amount,used_at,device_id) VALUES(?,?,?,?,?,?,?,?)')
          .run(crypto.randomUUID(), o.offer.id, o.offer.name, billId, input.customerMobile ?? null, o.discount, now, this.db.deviceId);
      }

      this.db.raw
        .prepare(`INSERT INTO bill_audit(id,bill_id,action,performed_by,created_at) VALUES(?,?,'created',?,?)`)
        .run(crypto.randomUUID(), billId, input.createdByUserId, now);

      this.events.emit('bill.finalized', {
        billId, orderId, tableId: input.tableId ?? null, grandTotal: p.grandTotal,
      });
    });

    this.logger.log(`Bill created: ${billNumber} (${formatMoney(p.grandTotal, true)})`);
    // a bill that asks for no money (free, or fully taken off by an offer) closes its orders at once
    if (p.grandTotal === 0) this.closeOrdersIfFullyPaid(billId);
    return this.getBill(billId);
  }

  /**
   * Splits one set of items into several bills, each with its own number, paid separately. Nothing is split after the
   * fact: the parts are made together, so no finalized bill is ever changed.
   *
   * This is the "by item" split: each part names the items (and how many of each) it takes, and every portion must be
   * in exactly one part. Sharing one bill by money (equal, percent or a fixed amount) does NOT make new bills — that
   * would change the tax — it writes a payment plan on the one bill, see `setPaymentPlan`.
   */
  createSplitBills(base: CreateBillInput, plan: SplitByItem): Bill[] {
    const cfg = this.config.all();
    if (!cfg.split.enabled) throw new BadRequestException('Splitting bills is switched off.');
    const parts = plan.parts.length;
    if (!Number.isInteger(parts) || parts < 2) throw new BadRequestException('A split needs at least 2 parts.');
    if (parts > cfg.split.maxParts) throw new BadRequestException(`A bill can be split into at most ${cfg.split.maxParts} parts.`);
    const group = crypto.randomUUID();
    const whole = this.quote(base);

    const inputs: CreateBillInput[] = [];
    const seen = new Map<string, number>();
    for (const part of plan.parts) {
      for (const it of part) {
        if (!Number.isInteger(it.portion) || it.portion <= 0) throw new BadRequestException('Each item in a part needs a whole number of portions.');
        seen.set(it.orderItemId, (seen.get(it.orderItemId) ?? 0) + it.portion);
      }
    }
    for (const line of whole.lines) {
      if (!line.orderItemId) throw new BadRequestException('Only a bill made from orders can be split by item.');
      const taken = seen.get(line.orderItemId) ?? 0;
      if (taken !== line.quantity) {
        throw new BadRequestException(`${line.itemName}: the parts add up to ${taken} of ${line.quantity}. Every portion must be in exactly one part.`);
      }
    }
    for (const part of plan.parts) {
      if (!part.length) throw new BadRequestException('A part of the split has no items.');
      inputs.push({ ...base, portions: part });
    }
    return this.db.transaction(() => inputs.map((inp, i) => this.createBill({ ...inp, splitGroup: group, splitPart: i + 1, splitOf: parts })));
  }

  /**
   * How one bill is shared out between guests: equal parts, percents, or fixed amounts (the last part takes the rest).
   * The bill, its tax and its number stay as they are; each share is then paid with its own payment mode.
   */
  setPaymentPlan(billId: string, kind: 'equal' | 'percent' | 'amount', values: number[], count: number): Bill {
    const cfg = this.config.all();
    if (!cfg.split.enabled) throw new BadRequestException('Splitting bills is switched off.');
    const bill = this.getBill(billId);
    if (bill.status === 'void') throw new ConflictException('This bill was cancelled.');
    const paid = bill.payments.filter((p) => p.status === 'confirmed').reduce((s, p) => s + p.amount, 0);
    if (paid > 0) throw new ConflictException('Part of this bill is already paid, so it can not be shared out now.');
    const total = bill.grandTotal;
    let shares: number[];
    if (kind === 'equal') {
      if (!Number.isInteger(count) || count < 2 || count > cfg.split.maxParts) throw new BadRequestException(`Choose between 2 and ${cfg.split.maxParts} parts.`);
      const each = Math.floor(total / count / 100) * 100;
      shares = Array.from({ length: count }, () => each);
      shares[count - 1] = total - each * (count - 1);
    } else if (kind === 'percent') {
      if (Math.abs(values.reduce((a, b) => a + b, 0) - 10000) > 1) throw new BadRequestException('The percents must add up to 100%.');
      shares = values.map((v) => Math.round((total * v) / 10000));
      shares[shares.length - 1] = total - shares.slice(0, -1).reduce((a, b) => a + b, 0);
    } else {
      const named = values.reduce((a, b) => a + b, 0);
      if (named >= total) throw new BadRequestException('The amounts are more than the bill. Leave the last part for the rest.');
      shares = [...values, total - named];
    }
    if (shares.length < 2 || shares.length > cfg.split.maxParts) throw new BadRequestException(`A bill is shared between 2 and ${cfg.split.maxParts} people.`);
    if (shares.some((v) => v <= 0)) throw new BadRequestException('Every part must be more than zero.');
    if (shares.reduce((a, b) => a + b, 0) !== total) throw new BadRequestException('The parts do not add up to the bill.');
    this.db.raw.prepare('UPDATE bills SET payment_plan=? WHERE id=?').run(JSON.stringify(shares), billId);
    return this.getBill(billId);
  }

  clearPaymentPlan(billId: string): Bill {
    this.db.raw.prepare('UPDATE bills SET payment_plan=NULL WHERE id=?').run(billId);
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
    // the mode must be one of the owner's own list, and it decides whether the cashier still has to confirm the money
    const mode = this.config.paymentMode(method);
    const alreadyPaid = bill.payments.filter((p) => p.status === 'confirmed').reduce((s, p) => s + p.amount, 0);
    if (alreadyPaid + amount > bill.grandTotal) {
      throw new BadRequestException(`That is more than the bill. Only ₹${((bill.grandTotal - alreadyPaid) / 100).toFixed(2)} is left to pay.`);
    }
    const payId = crypto.randomUUID();
    const now = new Date().toISOString();
    const deviceId = 'server';
    const status = mode.needsConfirmation ? 'pending' : 'confirmed';
    this.db.transaction(() => {
      this.db.raw.prepare(
        `INSERT INTO payments(id,bill_id,method,amount,status,upi_ref,confirmed_by,confirmed_at,created_at,device_id) VALUES(?,?,?,?,?,?,?,?,?,?)`
      ).run(payId, billId, mode.id, amount, status,
        upiRef?.trim() || null,
        status === 'confirmed' ? userId : null,
        status === 'confirmed' ? now : null,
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
    const shop = this.printing.shop();
    const layout = shop.billLayout;
    const extra = this.printExtra(bill);
    // a QR for exactly this amount, so the guest never types the sum
    const upiQr = await this.billQr(bill);

    const copies: ('customer' | 'internal')[] = layout?.internalEnabled ? ['customer', 'internal'] : ['customer'];
    for (const copy of copies) {
      await this.printing.queueDoc('bill', 'bill', billId, {
        kind: 'bill', shop, bill, reprint: isReprint, copy, upiQr, extra,
      });
    }
  }

  /** What the printed bill says about the order behind it: kind of order, waiter, covers. */
  printExtra(bill: Bill): { orderTypeName?: string; waiterName?: string; waiterCode?: string; covers?: number; offerNames?: string } {
    const row = this.db.raw
      .prepare<[string], { waiter_name: string | null; staff_code: string | null; covers: number }>(
        `SELECT u.name waiter_name, u.staff_code, o.covers
           FROM bill_items bi
           JOIN order_items oi ON oi.id = bi.order_item_id
           JOIN orders o ON o.id = oi.order_id
           LEFT JOIN users u ON u.id = o.waiter_user_id
          WHERE bi.bill_id = ?
          LIMIT 1`,
      )
      .get(bill.id) as { waiter_name: string | null; staff_code: string | null; covers: number } | undefined;
    return {
      orderTypeName: this.config.orderType(bill.orderType)?.name ?? bill.orderType,
      waiterName: row?.waiter_name ?? undefined,
      waiterCode: row?.staff_code ?? undefined,
      covers: row?.covers ?? 0,
      offerNames: bill.offerNames || undefined,
    };
  }

  /** The UPI QR printed on the bill, for the exact amount still to pay. Nothing is printed when UPI is off. */
  private async billQr(bill: Bill): Promise<string | null> {
    const upi = this.branding.upi();
    if (!upi.enabled || !upi.printQr) return null;
    const active = activeUpi(upi);
    if (!active) return null;
    const due = Math.max(0, bill.grandTotal - bill.payments.filter((p) => p.status === 'confirmed').reduce((t, p) => t + p.amount, 0));
    if (due <= 0) return null;
    try {
      const url = upiPayUrl({
        id: active.id, name: active.name || this.printing.shop().restaurantName,
        amountPaise: due, note: `Bill ${bill.billNumber}`, ref: `RB-${bill.billNumber}`,
      });
      return await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', width: 300, margin: 1 });
    } catch (err) {
      this.logger.warn(`The UPI QR could not be made (${(err as Error).message}); the bill prints without it.`);
      return null;
    }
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

  private billSeries(): string {
    return billSeriesOf(this.db);
  }

  /**
   * The next bill number. Three things can put letters in front of it, and they never clash:
   *   the place    - 'C' on the cloud, 'L' on the shop PC during an emergency (so the two can never meet)
   *   the kind     - the letters the owner gave this order type (for example 'D' for delivery)
   *   non-tax      - its own letters and its own counting, so these bills are never mixed with the others
   * Every one of them counts on its own, and starts again each financial year.
   */
  private nextBillNumber(now: string, opts: { orderType?: { prefix: string }; nonTax?: boolean } = {}): string {
    const date = new Date(now);
    const month = date.getMonth() + 1;
    const year = date.getFullYear();
    const fy = month >= 4 ? year : year - 1;
    const bits = [this.billSeries(), opts.nonTax ? this.config.all().nonTax.prefix : opts.orderType?.prefix ?? ''].filter(Boolean);
    const part = bits.length ? `${bits.join('-')}-` : '';
    const fyKey = `bill_${part}FY${fy}-${String(fy + 1).slice(2)}`;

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

    return `INV-${part}${fy}-${String(fy + 1).slice(2)}-${String(next).padStart(4, '0')}`;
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
      igstAmount: i.igst_amount ?? 0, complimentary: (i.complimentary ?? 0) === 1, portion: i.portion || null,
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
      orderType: row.order_type ?? 'dine_in',
      packagingAmount: row.packaging_amount ?? 0, deliveryAmount: row.delivery_amount ?? 0, igstAmount: row.igst_amount ?? 0,
      offerDiscount: row.offer_discount ?? 0, offerNames: row.offer_names ?? '',
      complimentary: (row.complimentary ?? 0) === 1, complimentaryAmount: row.complimentary_amount ?? 0,
      complimentaryReason: row.complimentary_reason ?? null,
      nonTax: (row.non_tax ?? 0) === 1, interstate: (row.interstate ?? 0) === 1, pricesIncludeTax: (row.prices_include_tax ?? 0) === 1,
      splitGroup: row.split_group ?? null, splitPart: row.split_part ?? 0, splitOf: row.split_of ?? 0,
      // counted from the credit notes: a finalized bill is never edited, so nothing is stored on it
      refundedAmount: (this.db.raw.prepare('SELECT COALESCE(SUM(amount),0) v FROM refunds WHERE bill_id=?').get(row.id) as { v: number }).v,
      paymentPlan: row.payment_plan ? (JSON.parse(row.payment_plan) as number[]) : null,
    };
  }
}
