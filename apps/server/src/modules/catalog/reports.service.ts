import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { REPORT_KINDS, type ReportColumn, type ReportFilters, type ReportResult } from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import { SettingsService } from '../settings/settings.service';
import { BillingConfigService } from './billing-config.service';
import { CashflowService } from './cashflow.service';
import { ExpensesService } from './expenses.service';
import { OpsConfigService } from './ops-config.service';
import { dayStart, daysBetween, shopDay } from '../../util/shop-time';

interface BillRow {
  id: string; bill_number: string; order_type: string; status: string; created_by: string; staff_name: string | null; created_at: string; day: string;
  table_name: string | null; subtotal: number; discount_amount: number; offer_discount: number; complimentary: number; complimentary_amount: number;
  non_tax: number; service_charge_amount: number; packaging_amount: number; delivery_amount: number;
  cgst_amount: number; sgst_amount: number; igst_amount: number; round_off: number; grand_total: number; voided_by: string | null; voided_by_name: string | null;
}

interface LineRow {
  bill_id: string; item_name: string; menu_item_id: string | null; qty: number; line_total: number; complimentary: number;
  cgst_rate: number; sgst_rate: number; cgst_amount: number; sgst_amount: number; igst_amount: number;
}

const MAX_DAYS = 366;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const col = (key: string, label: string, kind: ReportColumn['kind'] = 'text', total = false): ReportColumn => ({ key, label, kind, ...(total ? { total } : {}) });
const pctOf = (a: number, b: number): number => (b > 0 ? Math.round((a * 10000) / b) / 100 : 0);

/** Share a whole number of paise between lines in proportion to their weights, so the parts add up exactly. */
function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (total <= 0 || sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map(Math.floor);
  let left = total - out.reduce((s, v) => s + v, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k].i] += 1;
  return out;
}

/**
 * The reports. Each one answers a plain question, counts only what it says it counts, and prints those rules under the
 * table. A bill that was cancelled (void) is never counted as sales. Money given back is a credit note on the day it was
 * given, not taken off the old bill. Every amount is paise, added up as whole numbers.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly settings: SettingsService,
    private readonly billing: BillingConfigService,
    private readonly cash: CashflowService,
    private readonly expenses: ExpensesService,
    private readonly rules: OpsConfigService,
  ) {}

  /** The reports this person may see. */
  allowedKinds(can: (perm: string) => boolean): typeof REPORT_KINDS[number][] {
    return REPORT_KINDS.filter((k) => can(k.perm));
  }

  kindOf(id: string): typeof REPORT_KINDS[number] {
    const k = REPORT_KINDS.find((x) => x.id === id);
    if (!k) throw new BadRequestException('There is no such report.');
    return k;
  }

  private tz(): string { return this.settings.get().timezone || 'Asia/Kolkata'; }

  check(f: Partial<ReportFilters>): ReportFilters {
    if (!f.from || !DAY.test(f.from) || !f.to || !DAY.test(f.to)) throw new BadRequestException('Choose the first and the last day, like 2026-04-01.');
    if (f.from > f.to) throw new BadRequestException('The first day must not be after the last day.');
    if (daysBetween(f.from, f.to, MAX_DAYS + 1).length > MAX_DAYS) throw new BadRequestException('Choose at most one year at a time.');
    const source = f.source === 'main' || f.source === 'shop-pc' ? f.source : '';
    return { from: f.from, to: f.to, source, groupBy: f.groupBy };
  }

  // ─── the data every report starts from ─────────────────────────────────────

  private bills(f: ReportFilters): BillRow[] {
    const tz = this.tz();
    const next = daysBetween(f.to, '9999-12-31', 2)[1];
    const start = dayStart(f.from, tz);
    const end = dayStart(next, tz);
    const source = f.source === 'shop-pc' ? " AND b.bill_number LIKE 'INV-L-%'" : f.source === 'main' ? " AND b.bill_number NOT LIKE 'INV-L-%'" : '';
    const rows = this.db.raw
      .prepare(`SELECT b.*, u.name staff_name, vu.name voided_by_name FROM bills b
                  LEFT JOIN users u ON u.id = b.created_by LEFT JOIN users vu ON vu.id = b.voided_by
                 WHERE b.created_at >= ? AND b.created_at < ?${source} ORDER BY b.created_at`)
      .all(start, end) as BillRow[];
    for (const r of rows) r.day = shopDay(r.created_at, tz);
    return rows;
  }

  private lines(billIds: string[]): LineRow[] {
    const out: LineRow[] = [];
    for (let i = 0; i < billIds.length; i += 400) {
      const chunk = billIds.slice(i, i + 400);
      out.push(...(this.db.raw
        .prepare(`SELECT bill_id, item_name, menu_item_id, CASE WHEN portion > 0 THEN portion ELSE quantity END qty, line_total, complimentary,
                         cgst_rate, sgst_rate, cgst_amount, sgst_amount, igst_amount
                    FROM bill_items WHERE bill_id IN (${chunk.map(() => '?').join(',')})`)
        .all(...chunk) as LineRow[]));
    }
    return out;
  }

  private refunds(f: ReportFilters): { id: string; bill_id: string; amount: number; mode: string; created_by: string; staff_name: string | null; day: string }[] {
    const tz = this.tz();
    const start = dayStart(f.from, tz);
    const end = dayStart(daysBetween(f.to, '9999-12-31', 2)[1], tz);
    const source = f.source === 'shop-pc' ? " AND r.refund_number LIKE 'L-%'" : f.source === 'main' ? " AND r.refund_number NOT LIKE 'L-%'" : '';
    const rows = this.db.raw
      .prepare(`SELECT r.id, r.bill_id, r.amount, r.mode, r.created_by, r.created_at, u.name staff_name FROM refunds r LEFT JOIN users u ON u.id = r.created_by
                 WHERE r.created_at >= ? AND r.created_at < ?${source}`)
      .all(start, end) as { id: string; bill_id: string; amount: number; mode: string; created_by: string; created_at: string; staff_name: string | null; day: string }[];
    for (const r of rows) r.day = shopDay(r.created_at, tz);
    return rows;
  }

  private base(kind: string, f: ReportFilters, columns: ReportColumn[], rows: ReportResult['rows'], notes: string[]): ReportResult {
    const totals: Record<string, string | number> = {};
    for (const c of columns) if (c.total) totals[c.key] = rows.reduce((s, r) => s + Number(r[c.key] ?? 0), 0);
    const first = columns[0]?.key;
    if (first && Object.keys(totals).length) totals[first] = 'Total';
    const source = f.source === 'shop-pc' ? 'Made on the shop PC (emergency)' : f.source === 'main' ? 'Made on the main server' : 'Everywhere';
    return {
      kind, title: REPORT_KINDS.find((k) => k.id === kind)?.label ?? kind, from: f.from, to: f.to, source,
      columns, rows, totals, notes, generatedAt: new Date().toISOString(),
    };
  }

  // ─── run one ───────────────────────────────────────────────────────────────

  run(kind: string, filters: Partial<ReportFilters>, can: (perm: string) => boolean): ReportResult {
    const def = this.kindOf(kind);
    if (!can(def.perm)) throw new ForbiddenException({ code: 'no_permission', action: def.perm, message: `You are not allowed to see this report: ${def.label}.` });
    const f = this.check(filters);
    switch (kind) {
      case 'sales-by-day': return this.salesByDay(f);
      case 'sales-by-item': return this.salesByItem(f);
      case 'sales-by-category': return this.salesByCategory(f);
      case 'sales-by-staff': return this.salesByStaff(f);
      case 'sales-by-order-type': return this.salesByOrderType(f);
      case 'sales-by-payment': return this.salesByPayment(f);
      case 'sales-by-tax': return this.taxReport(f, 'sales-by-tax');
      case 'gst-summary': return this.taxReport(f, 'gst-summary');
      case 'menu-performance': return this.menuPerformance(f);
      case 'staff-risk': return this.staffRisk(f);
      case 'cashflow': return this.cashflow(f);
      case 'expenses': return this.expensesReport(f);
      case 'non-tax-bills': return this.nonTax(f);
      case 'staff-monthly': return this.staffMonthly(f);
      default: throw new BadRequestException('There is no such report.');
    }
  }

  private static readonly COUNTED = 'Cancelled (void) bills are not counted.';

  private live(rows: BillRow[]): BillRow[] { return rows.filter((b) => b.status !== 'void'); }

  private salesByDay(f: ReportFilters): ReportResult {
    const live = this.live(this.bills(f));
    const refunds = this.refunds(f);
    const days = new Map<string, Record<string, number>>();
    const at = (d: string): Record<string, number> => { if (!days.has(d)) days.set(d, { bills: 0, subtotal: 0, discount: 0, free: 0, charges: 0, tax: 0, total: 0, refunds: 0 }); return days.get(d)!; };
    for (const b of live) {
      const r = at(b.day);
      r.bills += 1; r.subtotal += b.subtotal; r.discount += b.discount_amount + b.offer_discount; r.free += b.complimentary_amount;
      r.charges += b.service_charge_amount + b.packaging_amount + b.delivery_amount; r.tax += b.cgst_amount + b.sgst_amount + b.igst_amount; r.total += b.grand_total;
    }
    for (const x of refunds) at(x.day).refunds += x.amount;
    const rows = [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, r]) => ({ day, ...r, net: r.total - r.refunds }));
    return this.base('sales-by-day', f, [
      col('day', 'Day'), col('bills', 'Bills', 'int', true), col('subtotal', 'Food and drink', 'money', true), col('discount', 'Discounts', 'money', true),
      col('free', 'Given free', 'money', true), col('charges', 'Charges', 'money', true), col('tax', 'Tax', 'money', true), col('total', 'Bill total', 'money', true),
      col('refunds', 'Given back', 'money', true), col('net', 'After money given back', 'money', true),
    ], rows, [
      ReportsService.COUNTED, 'Bill total = food and drink − discounts − free items + charges + tax, rounded as on the bill.',
      'Money given back (credit notes) is taken off on the day it was given, not on the day of the old bill.',
    ]);
  }

  private salesByItem(f: ReportFilters): ReportResult {
    const live = this.live(this.bills(f));
    const ids = new Set(live.map((b) => b.id));
    const m = new Map<string, { qty: number; amount: number; free: number }>();
    for (const l of this.lines([...ids])) {
      const r = m.get(l.item_name) ?? { qty: 0, amount: 0, free: 0 };
      if (l.complimentary) r.free += l.qty; else { r.qty += l.qty; r.amount += l.line_total; }
      m.set(l.item_name, r);
    }
    const rows = [...m.entries()].map(([item, r]) => ({ item, qty: r.qty, free: r.free, amount: r.amount })).sort((a, b) => b.amount - a.amount || (a.item < b.item ? -1 : 1));
    return this.base('sales-by-item', f, [col('item', 'Item'), col('qty', 'Sold', 'int', true), col('free', 'Given free', 'int', true), col('amount', 'Amount', 'money', true)], rows, [
      ReportsService.COUNTED, 'Amounts are the price of the items, before the bill\u2019s discount and before tax.', 'Items given free are counted in "Given free", not in "Sold".',
    ]);
  }

  private salesByCategory(f: ReportFilters): ReportResult {
    const live = this.live(this.bills(f));
    const catOf = new Map<string, string>();
    const byId = new Map<string, string>();
    for (const r of this.db.raw.prepare('SELECT mi.id, mi.name, c.name cat FROM menu_items mi JOIN menu_categories c ON c.id = mi.category_id').all() as { id: string; name: string; cat: string }[]) {
      byId.set(r.id, r.cat); catOf.set(r.name, r.cat);
    }
    const m = new Map<string, { qty: number; amount: number }>();
    for (const l of this.lines(live.map((b) => b.id))) {
      if (l.complimentary) continue;
      const cat = (l.menu_item_id && byId.get(l.menu_item_id)) || catOf.get(l.item_name) || 'Not in the menu any more';
      const r = m.get(cat) ?? { qty: 0, amount: 0 };
      r.qty += l.qty; r.amount += l.line_total;
      m.set(cat, r);
    }
    const total = [...m.values()].reduce((s, r) => s + r.amount, 0);
    const rows = [...m.entries()].map(([category, r]) => ({ category, qty: r.qty, amount: r.amount, share: pctOf(r.amount, total) })).sort((a, b) => b.amount - a.amount);
    return this.base('sales-by-category', f, [col('category', 'Category'), col('qty', 'Sold', 'int', true), col('amount', 'Amount', 'money', true), col('share', 'Share of sales', 'percent')], rows, [
      ReportsService.COUNTED, 'Items given free are not counted. Amounts are before the bill\u2019s discount and before tax.',
    ]);
  }

  private salesByStaff(f: ReportFilters): ReportResult {
    const live = this.live(this.bills(f));
    const m = new Map<string, { name: string; bills: number; total: number; discount: number }>();
    for (const b of live) {
      const r = m.get(b.created_by) ?? { name: b.staff_name ?? 'Unknown', bills: 0, total: 0, discount: 0 };
      r.bills += 1; r.total += b.grand_total; r.discount += b.discount_amount + b.offer_discount;
      m.set(b.created_by, r);
    }
    const rows = [...m.values()].map((r) => ({ staff: r.name, bills: r.bills, total: r.total, average: r.bills ? Math.round(r.total / r.bills) : 0, discount: r.discount })).sort((a, b) => b.total - a.total);
    return this.base('sales-by-staff', f, [col('staff', 'Staff'), col('bills', 'Bills', 'int', true), col('total', 'Bill total', 'money', true), col('average', 'Average bill', 'money'), col('discount', 'Discounts given', 'money', true)], rows, [
      ReportsService.COUNTED, 'A bill belongs to the person who made it at the counter.',
    ]);
  }

  private salesByOrderType(f: ReportFilters): ReportResult {
    const live = this.live(this.bills(f));
    const names = new Map(this.billing.all().orderTypes.map((t) => [t.id, t.name]));
    const m = new Map<string, Record<string, number>>();
    for (const b of live) {
      const r = m.get(b.order_type) ?? { bills: 0, subtotal: 0, charges: 0, tax: 0, total: 0 };
      r.bills += 1; r.subtotal += b.subtotal - b.discount_amount - b.offer_discount - b.complimentary_amount;
      r.charges += b.service_charge_amount + b.packaging_amount + b.delivery_amount; r.tax += b.cgst_amount + b.sgst_amount + b.igst_amount; r.total += b.grand_total;
      m.set(b.order_type, r);
    }
    const rows = [...m.entries()].map(([id, r]) => ({ type: names.get(id) ?? id, bills: r.bills, subtotal: r.subtotal, charges: r.charges, tax: r.tax, total: r.total })).sort((a, b) => b.total - a.total);
    return this.base('sales-by-order-type', f, [col('type', 'Kind of order'), col('bills', 'Bills', 'int', true), col('subtotal', 'Food and drink (after discounts)', 'money', true), col('charges', 'Charges', 'money', true), col('tax', 'Tax', 'money', true), col('total', 'Bill total', 'money', true)], rows, [ReportsService.COUNTED]);
  }

  private salesByPayment(f: ReportFilters): ReportResult {
    const tz = this.tz();
    const start = dayStart(f.from, tz);
    const end = dayStart(daysBetween(f.to, '9999-12-31', 2)[1], tz);
    const source = f.source === 'shop-pc' ? " AND b.bill_number LIKE 'INV-L-%'" : f.source === 'main' ? " AND b.bill_number NOT LIKE 'INV-L-%'" : '';
    const taken = this.db.raw
      .prepare(`SELECT p.method m, COUNT(*) n, COALESCE(SUM(p.amount),0) total FROM payments p JOIN bills b ON b.id = p.bill_id
                 WHERE p.status = 'confirmed' AND p.confirmed_at >= ? AND p.confirmed_at < ? AND b.status <> 'void'${source} GROUP BY p.method`)
      .all(start, end) as { m: string; n: number; total: number }[];
    const back = new Map<string, { n: number; total: number }>();
    for (const x of this.refunds(f)) { const r = back.get(x.mode) ?? { n: 0, total: 0 }; r.n += 1; r.total += x.amount; back.set(x.mode, r); }
    const names = new Map(this.billing.all().paymentModes.map((m) => [m.id, m.name]));
    const ids = new Set([...taken.map((t) => t.m), ...back.keys()]);
    const rows = [...ids].map((id) => {
      const t = taken.find((x) => x.m === id);
      return { mode: names.get(id) ?? id, payments: t?.n ?? 0, taken: t?.total ?? 0, back: back.get(id)?.total ?? 0, net: (t?.total ?? 0) - (back.get(id)?.total ?? 0) };
    }).sort((a, b) => b.taken - a.taken);
    return this.base('sales-by-payment', f, [col('mode', 'Payment mode'), col('payments', 'Payments', 'int', true), col('taken', 'Taken', 'money', true), col('back', 'Given back', 'money', true), col('net', 'Net', 'money', true)], rows, [
      'Only payments that were confirmed are counted, on the day they were confirmed.', ReportsService.COUNTED,
    ]);
  }

  /**
   * Tax by rate. A bill's discount is shared between its items in proportion to their price, so the taxable amount of each
   * line is what the guest really paid tax on. The tax amounts are the ones on the bill. Bills with no tax are left out.
   */
  private taxReport(f: ReportFilters, kind: 'sales-by-tax' | 'gst-summary'): ReportResult {
    const live = this.live(this.bills(f)).filter((b) => !b.non_tax);
    const byBill = new Map(live.map((b) => [b.id, b]));
    const lines = this.lines(live.map((b) => b.id));
    const perBill = new Map<string, LineRow[]>();
    for (const l of lines) { if (!perBill.has(l.bill_id)) perBill.set(l.bill_id, []); perBill.get(l.bill_id)!.push(l); }

    const rate = new Map<string, { bps: number; taxable: number; cgst: number; sgst: number; igst: number }>();
    let lineTax = 0;
    for (const [billId, ls] of perBill) {
      const b = byBill.get(billId)!;
      const paying = ls.filter((l) => !l.complimentary);
      const share = allocate(b.discount_amount + b.offer_discount, paying.map((l) => l.line_total));
      paying.forEach((l, i) => {
        const bps = l.cgst_rate + l.sgst_rate;
        const key = String(bps);
        const r = rate.get(key) ?? { bps, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
        r.taxable += l.line_total - share[i]; r.cgst += l.cgst_amount; r.sgst += l.sgst_amount; r.igst += l.igst_amount;
        lineTax += l.cgst_amount + l.sgst_amount + l.igst_amount;
        rate.set(key, r);
      });
    }
    const rows: ReportResult['rows'] = [...rate.values()].sort((a, b) => a.bps - b.bps).map((r) => ({
      rate: r.bps === 0 ? 'No tax (0%)' : `${r.bps / 100}% GST`, taxable: r.taxable, cgst: r.cgst, sgst: r.sgst, igst: r.igst, tax: r.cgst + r.sgst + r.igst,
    }));

    // the tax on the bills themselves is the truth; any rounding between it and the lines is shown, never hidden
    const billTax = { cgst: 0, sgst: 0, igst: 0 };
    for (const b of live) { billTax.cgst += b.cgst_amount; billTax.sgst += b.sgst_amount; billTax.igst += b.igst_amount; }
    const diff = { cgst: billTax.cgst - rows.reduce((s, r) => s + Number(r.cgst), 0), sgst: billTax.sgst - rows.reduce((s, r) => s + Number(r.sgst), 0), igst: billTax.igst - rows.reduce((s, r) => s + Number(r.igst), 0) };
    void lineTax;
    if (diff.cgst || diff.sgst || diff.igst) rows.push({ rate: 'Rounding on the bills', taxable: 0, cgst: diff.cgst, sgst: diff.sgst, igst: diff.igst, tax: diff.cgst + diff.sgst + diff.igst });

    const notes = ['Bills with no tax are not in this report (see "Bills with no tax").', ReportsService.COUNTED,
      'A bill\u2019s discount is shared between its items by price, so "Taxable" is what the guest was taxed on.'];

    if (kind === 'gst-summary') {
      // money given back takes tax back: the share of the bill that was tax, worked out from the bill itself
      let credit = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
      for (const x of this.refunds(f)) {
        const b = this.db.raw.prepare('SELECT grand_total, cgst_amount, sgst_amount, igst_amount, non_tax FROM bills WHERE id = ?').get(x.bill_id) as
          { grand_total: number; cgst_amount: number; sgst_amount: number; igst_amount: number; non_tax: number } | undefined;
        if (!b || b.non_tax || b.grand_total <= 0) continue;
        const c = Math.round((x.amount * b.cgst_amount) / b.grand_total), s = Math.round((x.amount * b.sgst_amount) / b.grand_total), g = Math.round((x.amount * b.igst_amount) / b.grand_total);
        credit = { taxable: credit.taxable + (x.amount - c - s - g), cgst: credit.cgst + c, sgst: credit.sgst + s, igst: credit.igst + g };
      }
      if (credit.taxable || credit.cgst || credit.sgst || credit.igst) {
        rows.push({ rate: 'Credit notes (money given back)', taxable: -credit.taxable, cgst: -credit.cgst, sgst: -credit.sgst, igst: -credit.igst, tax: -(credit.cgst + credit.sgst + credit.igst) });
        notes.push('Credit notes take back their share of tax, worked out from the bill they belong to.');
      }
    }
    return this.base(kind, f, [col('rate', 'Tax rate'), col('taxable', 'Taxable amount', 'money', true), col('cgst', 'CGST', 'money', true), col('sgst', 'SGST', 'money', true), col('igst', 'IGST', 'money', true), col('tax', 'Total tax', 'money', true)], rows, notes);
  }

  private menuPerformance(f: ReportFilters): ReportResult {
    const live = this.live(this.bills(f));
    const sold = new Map<string, { qty: number; amount: number }>();
    for (const l of this.lines(live.map((b) => b.id))) {
      if (l.complimentary) continue;
      const r = sold.get(l.item_name) ?? { qty: 0, amount: 0 };
      r.qty += l.qty; r.amount += l.line_total;
      sold.set(l.item_name, r);
    }
    const menu = this.db.raw.prepare('SELECT mi.name, c.name cat, mi.archived_at FROM menu_items mi JOIN menu_categories c ON c.id = mi.category_id').all() as { name: string; cat: string; archived_at: string | null }[];
    const cat = new Map(menu.map((m) => [m.name, m.cat]));
    const names = new Set<string>([...sold.keys(), ...menu.filter((m) => !m.archived_at).map((m) => m.name)]);
    const total = [...sold.values()].reduce((s, r) => s + r.amount, 0);
    const ranked = [...names].map((item) => ({ item, category: cat.get(item) ?? '—', qty: sold.get(item)?.qty ?? 0, amount: sold.get(item)?.amount ?? 0 }))
      .sort((a, b) => b.amount - a.amount || b.qty - a.qty || (a.item < b.item ? -1 : 1));
    const sellers = ranked.filter((r) => r.qty > 0).length;
    const top = Math.max(1, Math.ceil(sellers * 0.2));
    const rows = ranked.map((r, i) => ({
      rank: r.qty > 0 ? i + 1 : '—', item: r.item, category: r.category, qty: r.qty, amount: r.amount, average: r.qty ? Math.round(r.amount / r.qty) : 0, share: pctOf(r.amount, total),
      verdict: r.qty === 0 ? 'Did not sell' : i < top ? 'Best seller' : i >= sellers - top && sellers > top * 2 ? 'Slow seller' : 'Steady',
    }));
    return this.base('menu-performance', f, [
      col('rank', '#'), col('item', 'Item'), col('category', 'Category'), col('qty', 'Sold', 'int', true), col('amount', 'Amount', 'money', true), col('average', 'Average price', 'money'),
      col('share', 'Share of sales', 'percent'), col('verdict', 'How it sold'),
    ], rows, [
      'Ranked by the money each item brought in. "Best seller" is the top fifth of the items that sold; "Slow seller" the bottom fifth; "Did not sell" is a dish on your menu with no sales in these days.',
      ReportsService.COUNTED, 'Items given free are not counted.',
    ]);
  }

  private staffRisk(f: ReportFilters): ReportResult {
    const all = this.bills(f);
    const warn = this.rules.reports().misuseWarnBps;
    const m = new Map<string, { name: string; bills: number; sales: number; discN: number; disc: number; freeN: number; free: number; voidN: number; voidAmt: number; refN: number; ref: number; ntN: number; nt: number }>();
    const at = (id: string, name: string | null) => {
      if (!m.has(id)) m.set(id, { name: name ?? 'Unknown', bills: 0, sales: 0, discN: 0, disc: 0, freeN: 0, free: 0, voidN: 0, voidAmt: 0, refN: 0, ref: 0, ntN: 0, nt: 0 });
      return m.get(id)!;
    };
    for (const b of all) {
      if (b.status === 'void') {
        const r = at(b.voided_by ?? b.created_by, b.voided_by_name ?? b.staff_name);
        r.voidN += 1; r.voidAmt += b.grand_total;
        continue;
      }
      const r = at(b.created_by, b.staff_name);
      r.bills += 1; r.sales += b.grand_total;
      if (b.discount_amount > 0) { r.discN += 1; r.disc += b.discount_amount; }
      if (b.complimentary_amount > 0) { r.freeN += 1; r.free += b.complimentary_amount; }
      if (b.non_tax) { r.ntN += 1; r.nt += b.grand_total; }
    }
    for (const x of this.refunds(f)) { const r = at(x.created_by, x.staff_name); r.refN += 1; r.ref += x.amount; }
    const rows = [...m.values()].map((r) => {
      const risky = r.disc + r.free + r.voidAmt + r.ref;
      const share = pctOf(risky, r.sales);
      const flag = risky > 0 && (r.sales === 0 || share * 100 >= warn);
      return {
        staff: r.name, bills: r.bills, sales: r.sales, discN: r.discN, disc: r.disc, freeN: r.freeN, free: r.free, voidN: r.voidN, voidAmt: r.voidAmt,
        refN: r.refN, ref: r.ref, ntN: r.ntN, share, flag: flag ? 'Look at this' : '',
      };
    }).sort((a, b) => b.share - a.share);
    return this.base('staff-risk', f, [
      col('staff', 'Staff'), col('bills', 'Bills made', 'int', true), col('sales', 'Sales', 'money', true),
      col('discN', 'Discounts (times)', 'int', true), col('disc', 'Discounts (money)', 'money', true),
      col('freeN', 'Free (times)', 'int', true), col('free', 'Free (value)', 'money', true),
      col('voidN', 'Bills cancelled (times)', 'int', true), col('voidAmt', 'Bills cancelled (value)', 'money', true),
      col('refN', 'Money given back (times)', 'int', true), col('ref', 'Money given back', 'money', true),
      col('ntN', 'Bills with no tax', 'int', true), col('share', 'Share of sales', 'percent'), col('flag', 'Check'),
    ], rows, [
      `"Share of sales" = discounts + free items + cancelled bills + money given back, as a share of that person's sales. ${warn / 100}% or more is marked "Look at this" (you can change this level in Admin → Tables and holds → Reports).`,
      'A cancelled bill belongs to the person who cancelled it; money given back to the person who gave it. Offers set up by you are not counted as a person\u2019s discount.',
      'This is a pointer, not proof: a busy person with big groups can also show high numbers.',
    ]);
  }

  private cashflow(f: ReportFilters): ReportResult {
    const days = daysBetween(f.from, f.to, 93);
    if (days.length > 92) throw new BadRequestException('Choose at most 92 days for the money report.');
    const m = new Map<string, { name: string; taken: number; back: number; spent: number }>();
    for (const day of days) {
      for (const x of this.cash.day(day).modes) {
        const r = m.get(x.mode) ?? { name: x.name, taken: 0, back: 0, spent: 0 };
        r.taken += x.taken; r.back += x.givenBack; r.spent += x.spent;
        m.set(x.mode, r);
      }
    }
    const rows = [...m.values()].filter((r) => r.taken || r.back || r.spent).map((r) => ({ mode: r.name, taken: r.taken, back: r.back, spent: r.spent, net: r.taken - r.back - r.spent }));
    return this.base('cashflow', f, [col('mode', 'Payment mode'), col('taken', 'Taken', 'money', true), col('back', 'Given back', 'money', true), col('spent', 'Spent on expenses', 'money', true), col('net', 'Net', 'money', true)], rows, [
      'Net = taken − given back − spent. Expenses waiting for approval, refused or cancelled are not counted.',
      'The "where made" choice does not apply here: this report is the money in your drawers and accounts, whichever machine took it.',
    ]);
  }

  private expensesReport(f: ReportFilters): ReportResult {
    const groupBy = f.groupBy === 'vendor' || f.groupBy === 'day' ? f.groupBy : 'category';
    const list = this.expenses.list({ from: f.from, to: f.to });
    const counted = list.filter((e) => e.status === 'approved' && !e.voided);
    const m = new Map<string, { n: number; amount: number }>();
    for (const e of counted) {
      const key = groupBy === 'vendor' ? e.vendorName ?? 'No vendor' : groupBy === 'day' ? e.day : e.categoryName;
      const r = m.get(key) ?? { n: 0, amount: 0 };
      r.n += 1; r.amount += e.amount;
      m.set(key, r);
    }
    const rows = [...m.entries()].map(([group, r]) => ({ group, n: r.n, amount: r.amount })).sort((a, b) => (groupBy === 'day' ? (a.group < b.group ? -1 : 1) : b.amount - a.amount));
    const waiting = list.filter((e) => e.status === 'pending' && !e.voided);
    const label = groupBy === 'vendor' ? 'Vendor' : groupBy === 'day' ? 'Day' : 'Category';
    const notes = ['Only approved expenses that were not cancelled are counted.'];
    if (waiting.length) notes.push(`${waiting.length} expense${waiting.length > 1 ? 's are' : ' is'} still waiting for approval (₹${(waiting.reduce((s, e) => s + e.amount, 0) / 100).toFixed(2)}) and not counted.`);
    return this.base('expenses', f, [col('group', label), col('n', 'Expenses', 'int', true), col('amount', 'Amount', 'money', true)], rows, notes);
  }

  private nonTax(f: ReportFilters): ReportResult {
    const rows = this.live(this.bills(f)).filter((b) => b.non_tax).map((b) => ({ day: b.day, bill: b.bill_number, staff: b.staff_name ?? 'Unknown', table: b.table_name ?? '—', total: b.grand_total }));
    return this.base('non-tax-bills', f, [col('day', 'Day'), col('bill', 'Bill'), col('staff', 'Made by'), col('table', 'Table'), col('total', 'Bill total', 'money', true)], rows, [
      ReportsService.COUNTED, 'These bills carry no tax, so they are not in the GST report.',
    ]);
  }

  private staffMonthly(f: ReportFilters): ReportResult {
    const tz = this.tz();
    const start = dayStart(f.from, tz);
    const end = dayStart(daysBetween(f.to, '9999-12-31', 2)[1], tz);
    const source = f.source === 'shop-pc' ? " AND p.bill_number LIKE 'INV-L-%'" : f.source === 'main' ? " AND p.bill_number NOT LIKE 'INV-L-%'" : '';
    // staff members
    const staff = this.db.raw.prepare('SELECT id, name FROM users WHERE is_active = 1 ORDER BY name').all() as { id: string; name: string }[];
    const rows: ReportResult['rows'] = [];
    for (const s of staff) {
      // punches in period
      const punches = this.db.raw.prepare<[string, string, string], { type: string; created_at: string }>(
        `SELECT type, created_at FROM punches WHERE staff_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at`
      ).all(s.id, start, end) as { type: string; created_at: string }[];
      const checkIns = punches.filter((p) => p.type === 'check_in').length;
      const checkOuts = punches.filter((p) => p.type === 'check_out').length;
      // overtime approved
      const ot = this.db.raw.prepare<[string, string, string], { hours: number }>(
        `SELECT COALESCE(SUM(hours),0) hours FROM overtime WHERE staff_id = ? AND status = 'approved' AND start_time >= ? AND end_time < ?`
      ).get(s.id, start, end) as { hours: number };
      // manual attendance by type
      const ma = this.db.raw.prepare<[string, string, string], { type: string; n: number }>(
        `SELECT type, COUNT(*) n FROM manual_attendance WHERE staff_id = ? AND date >= ? AND date <= ? GROUP BY type`
      ).all(s.id, f.from, f.to) as { type: string; n: number }[];
      const present = ma.find((x) => x.type === 'present')?.n ?? 0;
      const halfDay = ma.find((x) => x.type === 'half_day')?.n ?? 0;
      const absent = ma.find((x) => x.type === 'absent')?.n ?? 0;
      const leave = ma.find((x) => x.type === 'leave')?.n ?? 0;
      rows.push({
        staff: s.name, days: checkIns, checkOuts, overtimeHours: ot.hours,
        present, halfDay, absent, leave,
        workingDays: present + halfDay + absent + leave,
      });
    }
    rows.sort((a, b) => (b.workingDays as number) - (a.workingDays as number) || (a.staff as string).localeCompare(b.staff as string));
    return this.base('staff-monthly', f, [
      col('staff', 'Staff'), col('days', 'Shifts', 'int', true), col('checkOuts', 'Check-outs', 'int', true),
      col('overtimeHours', 'Overtime (h)', 'int', true), col('present', 'Present', 'int', true),
      col('halfDay', 'Half day', 'int', true), col('absent', 'Absent', 'int', true), col('leave', 'Leave', 'int', true),
      col('workingDays', 'Working days', 'int', true),
    ], rows, ['Shifts = check-in punches in the period. Overtime hours are approved overtime only.']);
  }
}
