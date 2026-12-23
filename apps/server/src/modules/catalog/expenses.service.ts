import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import type { Expense, RecurringEvery, RecurringExpense } from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../access/audit.service';
import { PermissionsService } from '../access/permissions.service';
import { SettingsService } from '../settings/settings.service';
import { BillingConfigService } from './billing-config.service';
import { OpsConfigService } from './ops-config.service';
import type { JwtPayload } from '../auth/auth.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A picture of a bill, kept inside the record. About 250 KB of picture is plenty to read a bill. */
const PHOTO_MAX = 350_000;
const MAX_AMOUNT = 100_000_000; // ₹10,00,000

interface Row {
  id: string; day: string; category_id: string; category_name: string; vendor_id: string | null; vendor_name: string | null;
  amount: number; mode: string; note: string; photo: string; status: string; created_by: string; created_at: string;
  decided_by: string | null; decided_at: string | null; decision_note: string | null; recurring_id: string | null;
  created_by_name: string | null; decided_by_name: string | null;
  void_reason: string | null; voided_at: string | null; voided_by_name: string | null;
}

interface RecRow {
  id: string; category_id: string; category_name: string; vendor_id: string | null; vendor_name: string | null; amount: number;
  mode: string; note: string; every: string; start_day: string; status: string; created_by_name: string | null; created_at: string;
}

const money = (p: number): string => `₹${(p / 100).toFixed(2)}`;

/** The same expense on the same day gets the same id on every machine, so two machines can never make it twice. */
function occurrenceId(recurringId: string, day: string): string {
  const h = crypto.createHash('sha1').update(`${recurringId}|${day}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The days a repeating expense falls on, from its first day up to `until`. Monthly ones use the last day of a short month. */
export function occurrences(startDay: string, every: RecurringEvery, until: string): string[] {
  const out: string[] = [];
  if (startDay > until) return out;
  if (every === 'daily') { for (let d = startDay; d <= until && out.length < 800; d = addDays(d, 1)) out.push(d); return out; }
  if (every === 'weekly') { for (let d = startDay; d <= until && out.length < 800; d = addDays(d, 7)) out.push(d); return out; }
  const [y0, m0, d0] = startDay.split('-').map(Number);
  for (let i = 0; out.length < 300; i++) {
    const y = y0 + Math.floor((m0 - 1 + i) / 12);
    const m = ((m0 - 1 + i) % 12) + 1;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const day = `${y}-${String(m).padStart(2, '0')}-${String(Math.min(d0, last)).padStart(2, '0')}`;
    if (day > until) break;
    out.push(day);
  }
  return out;
}

/**
 * Money spent: groceries, gas, rent, salary. Every expense has a category, a payment mode (cash comes out of the drawer),
 * and may have a vendor, a note and a photo of the bill.
 *
 * An expense is never edited and never deleted. A mistake is cancelled with a reason (kept forever), and a big expense can
 * wait for somebody to approve it, so the person who spends is not the only one who decides.
 */
@Injectable()
export class ExpensesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly billing: BillingConfigService,
    private readonly rules: OpsConfigService,
  ) {}

  /** Today in the restaurant's own time. */
  today(): string {
    const tz = this.settings.get().timezone || 'Asia/Kolkata';
    return new Date().toLocaleDateString('en-CA', { timeZone: tz });
  }

  private select(): string {
    return `SELECT e.*, u.name created_by_name, d.name decided_by_name, v.reason void_reason, v.voided_at, vu.name voided_by_name
              FROM expenses e
              LEFT JOIN users u ON u.id = e.created_by LEFT JOIN users d ON d.id = e.decided_by
              LEFT JOIN expense_voids v ON v.id = e.id LEFT JOIN users vu ON vu.id = v.voided_by`;
  }

  private map(r: Row, withPhoto = false): Expense {
    const modeName = this.billing.all().paymentModes.find((m) => m.id === r.mode)?.name ?? r.mode;
    return {
      id: r.id, day: r.day, categoryId: r.category_id, categoryName: r.category_name, vendorId: r.vendor_id, vendorName: r.vendor_name,
      amount: r.amount, mode: r.mode, modeName, note: r.note, hasPhoto: !!r.photo, ...(withPhoto ? { photo: r.photo } : {}),
      status: r.status as Expense['status'], createdBy: r.created_by, createdByName: r.created_by_name ?? 'Somebody', createdAt: r.created_at,
      decidedBy: r.decided_by, decidedByName: r.decided_by_name, decidedAt: r.decided_at, decisionNote: r.decision_note,
      recurringId: r.recurring_id, voided: !!r.voided_at, voidReason: r.void_reason, voidedByName: r.voided_by_name, voidedAt: r.voided_at,
    };
  }

  private dayClosed(day: string): boolean {
    return !!(this.db.raw.prepare('SELECT 1 FROM cash_days WHERE id = ? AND closed_at IS NOT NULL').get(day));
  }

  // ─── add ───────────────────────────────────────────────────────────────────

  add(actor: JwtPayload, input: {
    categoryId: string; vendorId?: string | null; amount: number; mode: string; note?: string; photo?: string; day?: string;
  }): Expense {
    const cfg = this.rules.expenses();
    if (!cfg.enabled) throw new ConflictException('Expenses are switched off in Admin → Expenses.');
    const cat = cfg.categories.find((c) => c.id === input.categoryId && c.enabled);
    if (!cat) throw new BadRequestException('Choose a category for this expense.');
    const vendor = input.vendorId ? cfg.vendors.find((v) => v.id === input.vendorId && v.enabled) : null;
    if (input.vendorId && !vendor) throw new BadRequestException('That vendor is not in your list.');
    const amount = Math.round(Number(input.amount));
    if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_AMOUNT) throw new BadRequestException('Type the amount spent, more than 0 and at most ₹10,00,000.');
    const mode = this.billing.paymentMode(input.mode); // refuses a mode that is not on the list
    const note = String(input.note ?? '').trim().slice(0, 200);
    if (cfg.noteRequired && !note) throw new BadRequestException('Write a short note about what this was for.');
    const photo = this.cleanPhoto(input.photo);
    if (cfg.photoAbove > 0 && amount > cfg.photoAbove && !photo) {
      throw new BadRequestException(`Take a photo of the bill. It is needed for anything above ${money(cfg.photoAbove)}.`);
    }
    const today = this.today();
    const day = input.day ? this.cleanDay(input.day, today) : today;
    if (this.dayClosed(day)) throw new ConflictException(`${day} is already closed, so nothing can be added to it. Add it to today instead.`);

    const canApprove = !!this.perms.accessOf(actor.sub)?.grants['expenses.approve']?.allow;
    const needsApproval = cfg.approveAbove > 0 && amount > cfg.approveAbove && !canApprove;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.audit.with(
      () => this.db.raw
        .prepare(`INSERT INTO expenses(id,day,category_id,category_name,vendor_id,vendor_name,amount,mode,note,photo,status,created_by,created_at,decided_by,decided_at,decision_note,device_id)
                  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, day, cat.id, cat.name, vendor?.id ?? null, vendor?.name ?? null, amount, mode.id, note, photo,
          needsApproval ? 'pending' : 'approved', actor.sub, now,
          needsApproval || !(cfg.approveAbove > 0 && amount > cfg.approveAbove) ? null : actor.sub,
          needsApproval || !(cfg.approveAbove > 0 && amount > cfg.approveAbove) ? null : now,
          needsApproval || !(cfg.approveAbove > 0 && amount > cfg.approveAbove) ? null : 'Added by somebody who may approve',
          this.db.deviceId),
      () => ({
        user: actor, action: 'expense.add', entity: 'expense', entityId: id,
        summary: `Expense ${money(amount)} for ${cat.name}${vendor ? ` (${vendor.name})` : ''}, paid by ${mode.name}${needsApproval ? ' — waiting for approval' : ''}`,
        after: { day, category: cat.name, vendor: vendor?.name ?? null, amount, mode: mode.id, status: needsApproval ? 'pending' : 'approved', photo: !!photo },
        reason: note || null,
      }),
    );
    return this.get(id);
  }

  private cleanDay(day: string, today: string): string {
    if (!DAY.test(day)) throw new BadRequestException('A date must look like 2026-04-01.');
    if (day > today) throw new BadRequestException('An expense can not be dated in the future.');
    if (day < addDays(today, -62)) throw new BadRequestException('An expense can be added for the last 2 months only.');
    return day;
  }

  private cleanPhoto(photo: string | undefined): string {
    const p = String(photo ?? '');
    if (!p) return '';
    if (!/^data:image\/(png|jpeg|jpg);base64,[A-Za-z0-9+/=]+$/.test(p)) throw new BadRequestException('The bill photo must be a PNG or JPEG picture.');
    if (p.length > PHOTO_MAX) throw new BadRequestException('That photo is too big. Take it again, a little further away, or use a smaller picture.');
    return p;
  }

  // ─── approve / refuse ──────────────────────────────────────────────────────

  decide(actor: JwtPayload, id: string, approve: boolean, note?: string): Expense {
    const e = this.get(id);
    if (e.status !== 'pending') throw new ConflictException('Somebody has already answered this one.');
    const me = this.perms.accessOf(actor.sub);
    // nobody approves their own spending, except the owner
    if (e.createdBy === actor.sub && !me?.isOwner) throw new ForbiddenException('You can not approve your own expense. Ask somebody else.');
    const reason = String(note ?? '').trim().slice(0, 200);
    if (!approve && !reason) throw new BadRequestException('Say why it is refused.');
    const now = new Date().toISOString();
    this.audit.with(
      () => this.db.raw
        .prepare(`UPDATE expenses SET status=?, decided_by=?, decided_at=?, decision_note=? WHERE id=? AND status='pending'`)
        .run(approve ? 'approved' : 'rejected', actor.sub, now, reason || null, id),
      () => ({
        user: actor, action: approve ? 'expense.approve' : 'expense.reject', entity: 'expense', entityId: id,
        summary: `${approve ? 'Approved' : 'Refused'} ${e.createdByName}'s expense of ${money(e.amount)} for ${e.categoryName}`,
        before: { status: 'pending' }, after: { status: approve ? 'approved' : 'rejected' }, reason: reason || null,
      }),
    );
    return this.get(id);
  }

  // ─── cancel ────────────────────────────────────────────────────────────────

  void(actor: JwtPayload, id: string, reason: string): Expense {
    const e = this.get(id);
    if (e.voided) throw new ConflictException('This expense is already cancelled.');
    const why = String(reason ?? '').trim().slice(0, 200);
    if (!why) throw new BadRequestException('Say why this expense is being cancelled.');
    if (this.dayClosed(e.day)) throw new ConflictException(`${e.day} is already closed, so this can not be cancelled.`);
    this.audit.with(
      () => this.db.raw
        .prepare('INSERT INTO expense_voids(id,reason,voided_by,voided_at,device_id) VALUES(?,?,?,?,?)')
        .run(id, why, actor.sub, new Date().toISOString(), this.db.deviceId),
      () => ({
        user: actor, action: 'expense.void', entity: 'expense', entityId: id,
        summary: `Cancelled the expense of ${money(e.amount)} for ${e.categoryName} (${e.day})`,
        before: { amount: e.amount, status: e.status }, after: { cancelled: true }, reason: why,
      }),
    );
    return this.get(id);
  }

  // ─── read ──────────────────────────────────────────────────────────────────

  get(id: string): Expense {
    const row = this.db.raw.prepare(`${this.select()} WHERE e.id = ?`).get(id) as Row | undefined;
    if (!row) throw new NotFoundException('That expense does not exist.');
    return this.map(row, true);
  }

  list(f: { from?: string; to?: string; status?: string } = {}): Expense[] {
    this.makeDue();
    const where: string[] = [];
    const args: string[] = [];
    if (f.from) { where.push('e.day >= ?'); args.push(f.from); }
    if (f.to) { where.push('e.day <= ?'); args.push(f.to); }
    if (f.status && ['approved', 'pending', 'rejected'].includes(f.status)) { where.push('e.status = ?'); args.push(f.status); }
    const sql = `${this.select()}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY e.day DESC, e.created_at DESC LIMIT 500`;
    return (this.db.raw.prepare(sql).all(...args) as Row[]).map((r) => this.map(r));
  }

  /** What was really paid out on a day, by payment mode: approved, not cancelled. Pending and refused ones are not money out. */
  paidOutByMode(day: string): Record<string, number> {
    const rows = this.db.raw
      .prepare(`SELECT e.mode m, COALESCE(SUM(e.amount),0) total FROM expenses e
                 WHERE e.day = ? AND e.status = 'approved' AND NOT EXISTS (SELECT 1 FROM expense_voids v WHERE v.id = e.id) GROUP BY e.mode`)
      .all(day) as { m: string; total: number }[];
    return Object.fromEntries(rows.map((r) => [r.m, r.total]));
  }

  // ─── repeating expenses ────────────────────────────────────────────────────

  private mapRec(r: RecRow): RecurringExpense {
    return {
      id: r.id, categoryId: r.category_id, categoryName: r.category_name, vendorId: r.vendor_id, vendorName: r.vendor_name,
      amount: r.amount, mode: r.mode, note: r.note, every: r.every as RecurringEvery, nextDay: this.nextDay(r.start_day, r.every as RecurringEvery),
      status: r.status as RecurringExpense['status'], createdByName: r.created_by_name ?? 'Somebody', createdAt: r.created_at,
    };
  }

  /** The next day after today (or today) that this repeating expense falls on. */
  private nextDay(start: string, every: RecurringEvery): string {
    const today = this.today();
    const far = addDays(today, 400);
    return occurrences(start, every, far).find((d) => d >= today) ?? start;
  }

  listRecurring(): RecurringExpense[] {
    return (this.db.raw
      .prepare(`SELECT r.*, u.name created_by_name FROM expense_recurring r LEFT JOIN users u ON u.id = r.created_by ORDER BY r.status, r.created_at DESC`)
      .all() as RecRow[]).map((r) => this.mapRec(r));
  }

  addRecurring(actor: JwtPayload, input: {
    categoryId: string; vendorId?: string | null; amount: number; mode: string; note?: string; every: string; startDay?: string;
  }): RecurringExpense {
    const cfg = this.rules.expenses();
    if (!cfg.enabled || !cfg.recurringEnabled) throw new ConflictException('Repeating expenses are switched off in Admin → Expenses.');
    const cat = cfg.categories.find((c) => c.id === input.categoryId && c.enabled);
    if (!cat) throw new BadRequestException('Choose a category.');
    const vendor = input.vendorId ? cfg.vendors.find((v) => v.id === input.vendorId && v.enabled) : null;
    if (input.vendorId && !vendor) throw new BadRequestException('That vendor is not in your list.');
    const amount = Math.round(Number(input.amount));
    if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_AMOUNT) throw new BadRequestException('Type the amount, more than 0 and at most ₹10,00,000.');
    const mode = this.billing.paymentMode(input.mode);
    if (!['daily', 'weekly', 'monthly'].includes(input.every)) throw new BadRequestException('Choose how often: every day, every week or every month.');
    const today = this.today();
    const startDay = input.startDay ? String(input.startDay) : today;
    if (!DAY.test(startDay) || startDay < today) throw new BadRequestException('A repeating expense starts today or later.');
    const id = crypto.randomUUID();
    this.audit.with(
      () => this.db.raw
        .prepare(`INSERT INTO expense_recurring(id,category_id,category_name,vendor_id,vendor_name,amount,mode,note,every,start_day,status,created_by,created_at,device_id)
                  VALUES(?,?,?,?,?,?,?,?,?,?,'active',?,?,?)`)
        .run(id, cat.id, cat.name, vendor?.id ?? null, vendor?.name ?? null, amount, mode.id, String(input.note ?? '').trim().slice(0, 200), input.every,
          startDay, actor.sub, new Date().toISOString(), this.db.deviceId),
      () => ({
        user: actor, action: 'expense.repeat', entity: 'expense_recurring', entityId: id,
        summary: `Set up ${cat.name} ${money(amount)} every ${input.every === 'daily' ? 'day' : input.every === 'weekly' ? 'week' : 'month'} from ${startDay}`,
        after: { category: cat.name, amount, mode: mode.id, every: input.every, startDay },
      }),
    );
    this.makeDue();
    return this.listRecurring().find((r) => r.id === id)!;
  }

  stopRecurring(actor: JwtPayload, id: string): RecurringExpense {
    const r = this.listRecurring().find((x) => x.id === id);
    if (!r) throw new NotFoundException('That repeating expense does not exist.');
    if (r.status === 'stopped') throw new ConflictException('It is already stopped.');
    this.audit.with(
      () => this.db.raw.prepare(`UPDATE expense_recurring SET status='stopped', stopped_by=?, stopped_at=? WHERE id=? AND status='active'`).run(actor.sub, new Date().toISOString(), id),
      () => ({
        user: actor, action: 'expense.repeat.stop', entity: 'expense_recurring', entityId: id,
        summary: `Stopped the repeating expense ${r.categoryName} ${money(r.amount)}`, before: { status: 'active' }, after: { status: 'stopped' },
      }),
    );
    return this.listRecurring().find((x) => x.id === id)!;
  }

  /**
   * Makes the expenses that have fallen due since the last time. Safe to run any number of times, on any machine: every
   * one has a fixed id, so an expense that already exists is left alone. If the day it belongs to is already closed it is
   * put on today instead (with a note), so a closed day never changes.
   */
  makeDue(): number {
    const today = this.today();
    let made = 0;
    const recs = this.db.raw.prepare(`SELECT * FROM expense_recurring WHERE status = 'active' AND start_day <= ?`).all(today) as (RecRow & { created_by: string })[];
    for (const r of recs) {
      for (const day of occurrences(r.start_day, r.every as RecurringEvery, today)) {
        const id = occurrenceId(r.id, day);
        if (this.db.raw.prepare('SELECT 1 FROM expenses WHERE id = ?').get(id)) continue;
        const closed = this.dayClosed(day);
        this.db.raw
          .prepare(`INSERT INTO expenses(id,day,category_id,category_name,vendor_id,vendor_name,amount,mode,note,photo,status,created_by,created_at,decided_by,decided_at,decision_note,recurring_id,device_id)
                    VALUES(?,?,?,?,?,?,?,?,?,'','approved',?,?,NULL,NULL,NULL,?,?)`)
          .run(id, closed ? today : day, r.category_id, r.category_name, r.vendor_id, r.vendor_name, r.amount, r.mode,
            `${r.note ? `${r.note} — ` : ''}repeating${closed ? ` (for ${day})` : ''}`.slice(0, 200), r.created_by, new Date().toISOString(), r.id, this.db.deviceId);
        made++;
      }
    }
    return made;
  }
}
