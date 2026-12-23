import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../access/audit.service';
import { BillingConfigService } from './billing-config.service';
import { ExpensesService } from './expenses.service';
import { SettingsService } from '../settings/settings.service';
import { dayRange } from '../../util/shop-time';
import type { JwtPayload } from '../auth/auth.service';

export interface ModeTotal { mode: string; name: string; isCash: boolean; taken: number; givenBack: number; /** spent on expenses with this mode */ spent: number; net: number; counted: number | null; difference: number | null }

export interface DayEnd {
  day: string;
  opening: number;
  /** money in and out, one line for each payment mode */
  modes: ModeTotal[];
  /** bills, so the owner can see the day at a glance */
  bills: { count: number; sales: number; tax: number; discount: number; offers: number; complimentary: number; nonTax: number; voided: number; refunds: number };
  /** money spent today on expenses (approved, not cancelled), and how many are still waiting to be approved */
  expenses: { total: number; count: number; waiting: number };
  expectedCash: number;
  countedCash: number | null;
  difference: number | null;
  closed: boolean;
  closedAt: string | null;
  closedByName: string | null;
  note: string | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The day's money: what came in by each mode, what went back out, and whether the cash drawer agrees. */
@Injectable()
export class CashflowService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: BillingConfigService,
    private readonly audit: AuditService,
    private readonly expenses: ExpensesService,
    private readonly settings: SettingsService,
  ) {}

  private check(day: string): string {
    if (!DAY.test(day)) throw new BadRequestException('A date must look like 2026-04-01.');
    return day;
  }

  /** A day runs from midnight to midnight in the SHOP's own timezone (not the server's). */
  private range(day: string): [string, string] {
    return dayRange(day, this.settings.get().timezone);
  }

  /** Which day "today" is, in the shop's timezone. */
  today(): string { return this.expenses.today(); }

  day(day: string): DayEnd {
    this.check(day);
    const [from, to] = this.range(day);
    const row = this.db.raw.prepare('SELECT * FROM cash_days WHERE id=?').get(day) as
      { opening: number; counted: string; note: string | null; closed_at: string | null; closed_by: string | null } | undefined;
    const counted = row ? (JSON.parse(row.counted || '{}') as Record<string, number>) : {};

    const taken = this.db.raw
      .prepare(`SELECT p.method m, COALESCE(SUM(p.amount),0) total FROM payments p JOIN bills b ON b.id=p.bill_id
                 WHERE p.status='confirmed' AND p.confirmed_at >= ? AND p.confirmed_at < ? AND b.status <> 'void' GROUP BY p.method`)
      .all(from, to) as { m: string; total: number }[];
    const back = this.db.raw
      .prepare('SELECT mode m, COALESCE(SUM(amount),0) total FROM refunds WHERE created_at >= ? AND created_at < ? GROUP BY mode')
      .all(from, to) as { m: string; total: number }[];

    // repeating expenses that have fallen due are made first, so the day's money includes them
    this.expenses.makeDue();
    const spentBy = this.expenses.paidOutByMode(day);

    const modes: ModeTotal[] = this.config.all().paymentModes.map((m) => {
      const t = taken.find((x) => x.m === m.id)?.total ?? 0;
      const g = back.find((x) => x.m === m.id)?.total ?? 0;
      const sp = spentBy[m.id] ?? 0;
      const c = counted[m.id] ?? null;
      const net = t - g - sp;
      return { mode: m.id, name: m.name, isCash: m.isCash, taken: t, givenBack: g, spent: sp, net, counted: c, difference: c === null ? null : c - (m.isCash ? net + (row?.opening ?? 0) : net) };
    });
    // a mode that was removed from the list but still has money today is still shown
    for (const t of taken) if (!modes.some((m) => m.mode === t.m)) modes.push({ mode: t.m, name: t.m, isCash: t.m === 'cash', taken: t.total, givenBack: 0, spent: spentBy[t.m] ?? 0, net: t.total - (spentBy[t.m] ?? 0), counted: null, difference: null });
    for (const [m, v] of Object.entries(spentBy)) if (!modes.some((x) => x.mode === m)) modes.push({ mode: m, name: m, isCash: m === 'cash', taken: 0, givenBack: 0, spent: v, net: -v, counted: null, difference: null });

    const ex = this.db.raw
      .prepare(`SELECT COALESCE(SUM(CASE WHEN e.status='approved' AND v.id IS NULL THEN e.amount ELSE 0 END),0) total,
                       COALESCE(SUM(CASE WHEN e.status='approved' AND v.id IS NULL THEN 1 ELSE 0 END),0) count,
                       COALESCE(SUM(CASE WHEN e.status='pending' AND v.id IS NULL THEN 1 ELSE 0 END),0) waiting
                  FROM expenses e LEFT JOIN expense_voids v ON v.id = e.id WHERE e.day = ?`)
      .get(day) as { total: number; count: number; waiting: number };

    const b = this.db.raw
      .prepare(`SELECT COUNT(*) count, COALESCE(SUM(grand_total),0) sales,
                       COALESCE(SUM(cgst_amount+sgst_amount+igst_amount),0) tax,
                       COALESCE(SUM(discount_amount),0) discount, COALESCE(SUM(offer_discount),0) offers,
                       COALESCE(SUM(complimentary_amount),0) complimentary,
                       COALESCE(SUM(CASE WHEN non_tax=1 THEN grand_total ELSE 0 END),0) nonTax
                  FROM bills WHERE created_at >= ? AND created_at < ? AND status <> 'void'`)
      .get(from, to) as { count: number; sales: number; tax: number; discount: number; offers: number; complimentary: number; nonTax: number };
    const voided = (this.db.raw.prepare(`SELECT COALESCE(SUM(grand_total),0) v FROM bills WHERE created_at >= ? AND created_at < ? AND status='void'`).get(from, to) as { v: number }).v;
    const refunds = (this.db.raw.prepare('SELECT COALESCE(SUM(amount),0) v FROM refunds WHERE created_at >= ? AND created_at < ?').get(from, to) as { v: number }).v;

    const opening = row?.opening ?? 0;
    const cash = modes.filter((m) => m.isCash);
    const expectedCash = opening + cash.reduce((s, m) => s + m.net, 0);
    const countedCash = cash.some((m) => m.counted !== null) ? cash.reduce((s, m) => s + (m.counted ?? 0), 0) : null;
    const closedByName = row?.closed_by
      ? (this.db.raw.prepare('SELECT name FROM users WHERE id=?').get(row.closed_by) as { name: string } | undefined)?.name ?? null
      : null;

    return {
      day, opening, modes, bills: { ...b, voided, refunds }, expenses: ex,
      expectedCash, countedCash, difference: countedCash === null ? null : countedCash - expectedCash,
      closed: !!row?.closed_at, closedAt: row?.closed_at ?? null, closedByName, note: row?.note ?? null,
    };
  }

  setOpening(actor: JwtPayload, day: string, opening: number): DayEnd {
    this.check(day);
    if (!Number.isInteger(opening) || opening < 0) throw new BadRequestException('Type the cash the day started with.');
    const before = this.day(day);
    if (before.closed) throw new BadRequestException('This day is already closed.');
    this.audit.with(
      () => this.upsert(day, { opening, opened_by: actor.sub }),
      () => ({ user: actor, action: 'cash.opening', entity: 'cash_day', entityId: day, summary: `Cash at the start of ${day}: ₹${(opening / 100).toFixed(2)}`, before: { opening: before.opening }, after: { opening } }),
    );
    return this.day(day);
  }

  close(actor: JwtPayload, day: string, counted: Record<string, number>, note?: string): DayEnd {
    this.check(day);
    const before = this.day(day);
    if (before.closed) throw new BadRequestException('This day is already closed.');
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(counted ?? {})) {
      if (!Number.isInteger(v) || v < 0) throw new BadRequestException('Every counted amount must be a whole number.');
      clean[k] = v;
    }
    const now = new Date().toISOString();
    this.upsert(day, { counted: JSON.stringify(clean), note: note?.trim() || null, closed_at: now, closed_by: actor.sub });
    const after = this.day(day);
    this.audit.record({
      user: actor, action: 'cash.close', entity: 'cash_day', entityId: day,
      summary: `Closed ${day}: counted ₹${((after.countedCash ?? 0) / 100).toFixed(2)}, expected ₹${(after.expectedCash / 100).toFixed(2)}, difference ₹${((after.difference ?? 0) / 100).toFixed(2)}`,
      before: { expected: after.expectedCash }, after: { counted: clean, difference: after.difference }, reason: note?.trim() || null,
    });
    return after;
  }

  private upsert(day: string, fields: Record<string, string | number | null>): void {
    const cols = Object.keys(fields);
    this.db.raw
      .prepare(`INSERT INTO cash_days(id,${cols.join(',')},updated_at,device_id) VALUES(?,${cols.map(() => '?').join(',')},?,?)
                ON CONFLICT(id) DO UPDATE SET ${cols.map((c) => `${c}=excluded.${c}`).join(', ')}, updated_at=excluded.updated_at`)
      .run(day, ...cols.map((c) => fields[c]), new Date().toISOString(), this.db.deviceId);
  }
}
