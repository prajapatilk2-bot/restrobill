import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  BILLING_CONFIG_KEYS, DEFAULT_BILLING_CONFIG, emptyOffer,
  type BillingConfig, type Offer, type OrderTypeConfig, type PaymentModeConfig, type TaxSlab,
} from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../access/audit.service';
import { HoldsService } from './holds.service';
import { PermissionsService } from '../access/permissions.service';
import type { JwtPayload } from '../auth/auth.service';

const num = (v: unknown, max: number, what: string): number => {
  if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > max) throw new BadRequestException(`${what} is not a sensible number.`);
  return v as number;
};
const text = (v: unknown, max: number, what: string, required = false): string => {
  const s = String(v ?? '').trim();
  if (required && s.length < 1) throw new BadRequestException(`${what} can not be empty.`);
  if (s.length > max) throw new BadRequestException(`${what} is too long.`);
  return s;
};
const slug = (name: string): string => `${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 20) || 'item'}_${crypto.randomUUID().slice(0, 4)}`;

/**
 * The lists and rules of the billing side (order types, tax slabs, payment modes, the non-tax / free-bill / refund
 * switches) and the offers. Everything is stored as plain settings, so it follows the cloud and shop-PC rules by itself.
 */
@Injectable()
export class BillingConfigService {
  constructor(
    private readonly db: DatabaseService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
    private readonly holds: HoldsService,
  ) {}

  all(): BillingConfig {
    return {
      orderTypes: this.perms.config(BILLING_CONFIG_KEYS.orderTypes, DEFAULT_BILLING_CONFIG.orderTypes),
      taxSlabs: this.perms.config(BILLING_CONFIG_KEYS.taxSlabs, DEFAULT_BILLING_CONFIG.taxSlabs),
      tax: { ...DEFAULT_BILLING_CONFIG.tax, ...this.perms.config(BILLING_CONFIG_KEYS.tax, {}) },
      paymentModes: this.perms.config(BILLING_CONFIG_KEYS.paymentModes, DEFAULT_BILLING_CONFIG.paymentModes),
      nonTax: { ...DEFAULT_BILLING_CONFIG.nonTax, ...this.perms.config(BILLING_CONFIG_KEYS.nonTax, {}) },
      complimentary: { ...DEFAULT_BILLING_CONFIG.complimentary, ...this.perms.config(BILLING_CONFIG_KEYS.complimentary, {}) },
      refund: { ...DEFAULT_BILLING_CONFIG.refund, ...this.perms.config(BILLING_CONFIG_KEYS.refund, {}) },
      split: { ...DEFAULT_BILLING_CONFIG.split, ...this.perms.config(BILLING_CONFIG_KEYS.split, {}) },
    };
  }

  orderType(id: string): OrderTypeConfig {
    const t = this.all().orderTypes.find((x) => x.id === id);
    if (!t) throw new BadRequestException(`"${id}" is not one of your order types.`);
    return t;
  }

  /** The order type to use, with the plain reason when it can not be used now. */
  usableOrderType(id: string): OrderTypeConfig {
    const t = this.orderType(id);
    if (!t.enabled) throw new ConflictException(`${t.name} is switched off.`);
    if (t.onHold) throw new ConflictException(`${t.name} is on hold${t.holdReason ? `: ${t.holdReason}` : ''}. No new orders are taken.`);
    // a hold put on from the POS (it can lift itself at a set time)
    const hold = this.holds.active('service', id);
    if (hold) throw new ConflictException(`${t.name} is on hold${hold.reason ? `: ${hold.reason}` : ''}. No new orders are taken.`);
    return t;
  }

  paymentMode(id: string): PaymentModeConfig {
    const m = this.all().paymentModes.find((x) => x.id === id && x.enabled);
    if (!m) throw new BadRequestException(`"${id}" is not one of your payment modes.`);
    return m;
  }

  defaultSlab(): TaxSlab {
    const slabs = this.all().taxSlabs;
    return slabs.find((s) => s.isDefault) ?? slabs[0] ?? DEFAULT_BILLING_CONFIG.taxSlabs[0];
  }

  // ─── saving ────────────────────────────────────────────────────────────────

  save(actor: JwtPayload, part: keyof BillingConfig, value: unknown): BillingConfig {
    const before = this.all();
    const cleaned = this.clean(part, value, before);
    this.audit.with(
      () => this.perms.setConfig(BILLING_CONFIG_KEYS[part], cleaned),
      () => ({ user: actor, action: 'settings.billing', entity: 'settings', entityId: part, summary: `Changed ${LABELS[part]}`, before: before[part], after: cleaned }),
    );
    return this.all();
  }

  private clean(part: keyof BillingConfig, value: unknown, before: BillingConfig): unknown {
    switch (part) {
      case 'orderTypes': return this.cleanOrderTypes(value, before);
      case 'taxSlabs': return this.cleanSlabs(value);
      case 'paymentModes': return this.cleanModes(value, before);
      case 'tax': {
        const v = value as Record<string, unknown>;
        if (!['nearest', 'up', 'down', 'none'].includes(String(v.roundOff))) throw new BadRequestException('Choose how to round off the total.');
        return {
          pricesIncludeTax: !!v.pricesIncludeTax, igstEnabled: !!v.igstEnabled,
          serviceChargeBps: num(v.serviceChargeBps, 10000, 'The service charge'),
          serviceChargeTaxable: !!v.serviceChargeTaxable, chargesTaxable: !!v.chargesTaxable, roundOff: v.roundOff,
        };
      }
      case 'nonTax': {
        const v = value as Record<string, unknown>;
        return { enabled: !!v.enabled, prefix: text(v.prefix, 6, 'The letters in front of the number').toUpperCase(), label: text(v.label, 40, 'The name on the bill') || 'Non-tax bill' };
      }
      case 'complimentary': {
        const v = value as Record<string, unknown>;
        return { enabled: !!v.enabled, label: text(v.label, 40, 'The name on the bill') || 'Complimentary', reasons: this.reasons(v.reasons) };
      }
      case 'refund': {
        const v = value as Record<string, unknown>;
        return { enabled: !!v.enabled, prefix: text(v.prefix, 6, 'The letters in front of the number').toUpperCase() || 'CN', label: text(v.label, 40, 'The name on the note') || 'Credit note', reasons: this.reasons(v.reasons) };
      }
      case 'split': {
        const v = value as Record<string, unknown>;
        const maxParts = num(v.maxParts, 50, 'The number of parts');
        if (maxParts < 2) throw new BadRequestException('A bill is split into at least 2 parts.');
        return { enabled: !!v.enabled, maxParts };
      }
      default: throw new BadRequestException('Unknown setting.');
    }
  }

  private reasons(v: unknown): string[] {
    return (Array.isArray(v) ? v : []).map((r) => text(r, 60, 'A reason')).filter(Boolean).slice(0, 20);
  }

  private cleanOrderTypes(value: unknown, before: BillingConfig): OrderTypeConfig[] {
    const list = (Array.isArray(value) ? value : []) as Record<string, unknown>[];
    if (!list.some((t) => t.enabled)) throw new BadRequestException('At least one kind of order must stay switched on.');
    const out = list.map((t) => {
      const old = before.orderTypes.find((x) => x.id === t.id);
      const name = text(t.name, 30, 'The name of the order type', true);
      return {
        id: old?.id ?? (typeof t.id === 'string' && /^[a-z0-9_]{2,24}$/.test(t.id) ? t.id : slug(name)),
        name, hindiName: text(t.hindiName, 30, 'The Hindi name'),
        enabled: old?.isSystem ? true : !!t.enabled,
        prefix: text(t.prefix, 4, 'The letters in front of the bill number').toUpperCase(),
        serviceChargeBps: num(t.serviceChargeBps, 10000, 'The service charge'),
        packagingFlat: num(t.packagingFlat, 100000000, 'The packaging charge'),
        packagingPerItem: num(t.packagingPerItem, 100000000, 'The packaging charge for each item'),
        deliveryFlat: num(t.deliveryFlat, 100000000, 'The delivery charge'),
        noTax: !!t.noTax, needsTable: old?.isSystem ? old.needsTable : !!t.needsTable,
        onHold: !!t.onHold, holdReason: text(t.holdReason, 80, 'The reason for the hold'),
        ...(old?.isSystem ? { isSystem: true } : {}),
      } as OrderTypeConfig;
    });
    for (const sys of before.orderTypes.filter((t) => t.isSystem)) {
      if (!out.some((t) => t.id === sys.id)) throw new BadRequestException(`${sys.name} can be changed but not removed.`);
    }
    const used = new Set<string>();
    for (const t of out) {
      if (used.has(t.id)) throw new BadRequestException('Two order types have the same name.');
      used.add(t.id);
    }
    // two order types must never make the same bill number
    const prefixes = out.filter((t) => t.enabled).map((t) => t.prefix);
    if (new Set(prefixes).size !== prefixes.length) throw new BadRequestException('Each kind of order needs its own letters in front of the bill number.');
    return out;
  }

  private cleanSlabs(value: unknown): TaxSlab[] {
    const list = (Array.isArray(value) ? value : []) as Record<string, unknown>[];
    if (!list.length) throw new BadRequestException('Keep at least one tax rate in the list.');
    const out = list.map((s) => ({
      id: typeof s.id === 'string' && s.id ? s.id : slug(String(s.name ?? 'slab')),
      name: text(s.name, 30, 'The name of the tax rate', true),
      cgstBps: num(s.cgstBps, 10000, 'CGST'), sgstBps: num(s.sgstBps, 10000, 'SGST'), igstBps: num(s.igstBps, 10000, 'IGST'),
      isDefault: !!s.isDefault,
    }));
    if (out.filter((s) => s.isDefault).length !== 1) throw new BadRequestException('Mark exactly one tax rate as the usual one.');
    return out;
  }

  private cleanModes(value: unknown, before: BillingConfig): PaymentModeConfig[] {
    const list = (Array.isArray(value) ? value : []) as Record<string, unknown>[];
    if (!list.some((m) => m.enabled)) throw new BadRequestException('At least one payment mode must stay switched on.');
    const out = list.map((m) => {
      const old = before.paymentModes.find((x) => x.id === m.id);
      const name = text(m.name, 24, 'The name of the payment mode', true);
      return {
        id: old?.id ?? (typeof m.id === 'string' && /^[a-z0-9_]{2,24}$/.test(m.id) ? m.id : slug(name)),
        name, hindiName: text(m.hindiName, 24, 'The Hindi name'),
        enabled: old?.isSystem ? true : !!m.enabled,
        isCash: old?.isSystem ? old.isCash : !!m.isCash,
        needsReference: !!m.needsReference, needsConfirmation: old?.id === 'cash' ? false : !!m.needsConfirmation,
        ...(old?.isSystem ? { isSystem: true } : {}),
      } as PaymentModeConfig;
    });
    for (const sys of before.paymentModes.filter((m) => m.isSystem)) {
      if (!out.some((m) => m.id === sys.id)) throw new BadRequestException(`${sys.name} can be changed but not removed.`);
    }
    return out;
  }

  // ─── offers ────────────────────────────────────────────────────────────────

  listOffers(includeInactive = true): Offer[] {
    const rows = this.db.raw
      .prepare(`SELECT data FROM offers ${includeInactive ? '' : 'WHERE is_active=1'} ORDER BY created_at DESC`)
      .all() as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as Offer).filter((o) => includeInactive || o.enabled);
  }

  getOffer(id: string): Offer {
    const row = this.db.raw.prepare('SELECT data FROM offers WHERE id=? AND is_active=1').get(id) as { data: string } | undefined;
    if (!row) throw new NotFoundException('That offer does not exist.');
    return JSON.parse(row.data) as Offer;
  }

  saveOffer(actor: JwtPayload, id: string | null, input: Partial<Offer>): Offer {
    const old = id ? this.getOffer(id) : null;
    const base = old ?? ({ ...emptyOffer(), id: crypto.randomUUID() } as Offer);
    const o: Offer = { ...base, ...input, id: base.id };
    o.name = text(o.name, 40, 'The name of the offer', true);
    o.hindiName = text(o.hindiName, 40, 'The Hindi name');
    if (!['percent', 'flat', 'bogo', 'combo'].includes(o.kind)) throw new BadRequestException('Choose what kind of offer it is.');
    o.value = num(o.value, o.kind === 'percent' ? 10000 : 100000000, 'The value of the offer');
    if (o.kind === 'percent' && o.value === 0) throw new BadRequestException('A percent offer needs a percent.');
    o.maxDiscount = num(o.maxDiscount, 100000000, 'The biggest discount');
    o.minBill = num(o.minBill, 100000000, 'The smallest bill');
    o.buyQty = Math.max(num(o.buyQty, 99, 'How many to buy'), 1);
    o.getQty = Math.max(num(o.getQty, 99, 'How many are free'), 1);
    o.getDiscountBps = num(o.getDiscountBps, 10000, 'How much off the free one');
    o.usageLimit = num(o.usageLimit, 1000000, 'How many times it can be used');
    o.perCustomerLimit = num(o.perCustomerLimit, 10000, 'How many times one customer can use it');
    o.couponCode = text(o.couponCode, 24, 'The coupon code').toUpperCase();
    o.customerMobile = text(o.customerMobile, 15, 'The phone number');
    for (const f of ['startDate', 'endDate'] as const) {
      const v = text(o[f], 10, 'The date');
      if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new BadRequestException('A date must look like 2026-04-01.');
      o[f] = v;
    }
    for (const f of ['startTime', 'endTime'] as const) {
      const v = text(o[f], 5, 'The time');
      if (v && !/^\d{2}:\d{2}$/.test(v)) throw new BadRequestException('A time must look like 18:30.');
      o[f] = v;
    }
    if (!!o.startTime !== !!o.endTime) throw new BadRequestException('Give both the start and the end time, or neither.');
    if (o.startDate && o.endDate && o.endDate < o.startDate) throw new BadRequestException('The end date is before the start date.');
    o.days = (Array.isArray(o.days) ? o.days : []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    for (const f of ['itemIds', 'categoryIds', 'orderTypeIds', 'comboItemIds'] as const) {
      o[f] = (Array.isArray(o[f]) ? o[f] : []).map((x) => String(x)).slice(0, 200);
    }
    if (o.kind === 'combo' && o.comboItemIds.length < 2) throw new BadRequestException('A combo needs at least two dishes.');
    if (o.kind === 'bogo' && !o.buyItemId) throw new BadRequestException('Choose the dish the guest must buy.');
    if (o.couponCode && this.listOffers().some((x) => x.id !== o.id && x.couponCode === o.couponCode)) {
      throw new ConflictException(`The code ${o.couponCode} is already used by another offer.`);
    }
    o.createdAt = old?.createdAt ?? new Date().toISOString();
    const now = new Date().toISOString();
    this.audit.with(
      () => this.db.raw
        .prepare(`INSERT INTO offers(id,name,data,is_active,created_at,updated_at,device_id) VALUES(?,?,?,1,?,?,?)
                  ON CONFLICT(id) DO UPDATE SET name=excluded.name, data=excluded.data, updated_at=excluded.updated_at`)
        .run(o.id, o.name, JSON.stringify(o), o.createdAt, now, this.db.deviceId),
      () => ({ user: actor, action: old ? 'offer.edit' : 'offer.create', entity: 'offer', entityId: o.id, summary: `${old ? 'Changed' : 'Made'} the offer ${o.name}`, before: old, after: o }),
    );
    return o;
  }

  removeOffer(actor: JwtPayload, id: string): void {
    const o = this.getOffer(id);
    this.audit.with(
      () => this.db.raw.prepare('UPDATE offers SET is_active=0, updated_at=? WHERE id=?').run(new Date().toISOString(), id),
      () => ({ user: actor, action: 'offer.remove', entity: 'offer', entityId: id, summary: `Removed the offer ${o.name}` }),
    );
  }

  /** How often each offer has been used in all, and by one customer. */
  usage(customerMobile?: string): { usedTotal: Record<string, number>; usedByCustomer: Record<string, number> } {
    const total: Record<string, number> = {};
    for (const r of this.db.raw.prepare('SELECT offer_id, COUNT(*) n FROM offer_usages GROUP BY offer_id').all() as { offer_id: string; n: number }[]) total[r.offer_id] = r.n;
    const byCustomer: Record<string, number> = {};
    if (customerMobile) {
      for (const r of this.db.raw.prepare('SELECT offer_id, COUNT(*) n FROM offer_usages WHERE customer_mobile=? GROUP BY offer_id').all(customerMobile) as { offer_id: string; n: number }[]) byCustomer[r.offer_id] = r.n;
    }
    return { usedTotal: total, usedByCustomer: byCustomer };
  }
}

const LABELS: Record<keyof BillingConfig, string> = {
  orderTypes: 'the kinds of order', taxSlabs: 'the tax rates', tax: 'the tax rules', paymentModes: 'the payment modes',
  nonTax: 'non-tax bills', complimentary: 'free (complimentary) bills', refund: 'refunds', split: 'splitting bills',
};
