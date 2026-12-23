import { BadRequestException, Injectable } from '@nestjs/common';
import {
  DEFAULT_EXPENSE_CONFIG, DEFAULT_HOLD_RULES, DEFAULT_REPORT_RULES, OPS_CONFIG_KEYS,
  type ExpenseConfig, type HoldRules, type OpsConfig, type ReportRules,
} from '@restrobill/shared';
import { PermissionsService } from '../access/permissions.service';
import { AuditService } from '../access/audit.service';
import type { JwtPayload } from '../auth/auth.service';

const LABELS: Record<keyof OpsConfig, string> = {
  holds: 'the rules for holding tables and services',
  expenses: 'the expense settings',
  reports: 'the report settings',
};

const str = (v: unknown, max: number): string => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
const bool = (v: unknown): boolean => v === true;

/** A whole number of paise, or 0 for "never". */
function paise(v: unknown, what: string): number {
  const n = Math.round(Number(v ?? 0));
  if (!Number.isFinite(n) || n < 0 || n > 100_000_000) throw new BadRequestException(`${what} must be an amount from 0 to ₹10,00,000.`);
  return n;
}

/** Make an id from a name: "Gas and fuel" -> "gas-and-fuel". */
function idFrom(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'item';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/** The phase 4 settings: holds, expenses, reports. Every change is in the audit log with before and after. */
@Injectable()
export class OpsConfigService {
  constructor(
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  all(): OpsConfig {
    return {
      holds: { ...DEFAULT_HOLD_RULES, ...this.perms.config<Partial<HoldRules>>(OPS_CONFIG_KEYS.holds, {}) },
      expenses: { ...DEFAULT_EXPENSE_CONFIG, ...this.perms.config<Partial<ExpenseConfig>>(OPS_CONFIG_KEYS.expenses, {}) },
      reports: { ...DEFAULT_REPORT_RULES, ...this.perms.config<Partial<ReportRules>>(OPS_CONFIG_KEYS.reports, {}) },
    };
  }

  holds(): HoldRules { return this.all().holds; }
  expenses(): ExpenseConfig { return this.all().expenses; }
  reports(): ReportRules { return this.all().reports; }

  save<K extends keyof OpsConfig>(actor: JwtPayload, part: K, value: unknown): OpsConfig {
    const before = this.all();
    const cleaned = this.clean(part, value);
    this.audit.with(
      () => this.perms.setConfig(OPS_CONFIG_KEYS[part], cleaned),
      () => ({
        user: actor, action: 'settings.ops', entity: 'settings', entityId: part,
        summary: `Changed ${LABELS[part]}`, before: before[part], after: cleaned,
      }),
    );
    return this.all();
  }

  private clean<K extends keyof OpsConfig>(part: K, value: unknown): OpsConfig[K] {
    const v = (value ?? {}) as Record<string, unknown>;
    switch (part) {
      case 'holds': return this.cleanHolds(v) as OpsConfig[K];
      case 'expenses': return this.cleanExpenses(v) as OpsConfig[K];
      case 'reports': return this.cleanReports(v) as OpsConfig[K];
      default: throw new BadRequestException('There is no such setting.');
    }
  }

  private cleanHolds(v: Record<string, unknown>): HoldRules {
    const mins = Math.round(Number(v.autoReleaseMinutes ?? 0));
    if (!Number.isFinite(mins) || mins < 0 || mins > 1440) throw new BadRequestException('A hold can lift itself after 0 to 1440 minutes (0 = never).');
    return {
      tables: bool(v.tables),
      services: bool(v.services),
      reasons: (Array.isArray(v.reasons) ? v.reasons : []).map((r) => str(r, 60)).filter(Boolean).slice(0, 12),
      autoReleaseMinutes: mins,
      reasonRequired: bool(v.reasonRequired),
    };
  }

  private cleanExpenses(v: Record<string, unknown>): ExpenseConfig {
    const taken = new Set<string>();
    const categories = (Array.isArray(v.categories) ? v.categories : []).slice(0, 40).map((c) => {
      const o = (c ?? {}) as Record<string, unknown>;
      const name = str(o.name, 40);
      if (!name) throw new BadRequestException('Every expense category needs a name.');
      const given = str(o.id, 30);
      let id = given && !taken.has(given) ? given : idFrom(name, taken);
      taken.add(id);
      if (!id) id = idFrom(name, taken);
      return { id, name, hindiName: str(o.hindiName, 40), enabled: o.enabled !== false };
    });
    if (!categories.some((c) => c.enabled)) throw new BadRequestException('Keep at least one expense category switched on.');
    const vTaken = new Set<string>();
    const vendors = (Array.isArray(v.vendors) ? v.vendors : []).slice(0, 200).map((x) => {
      const o = (x ?? {}) as Record<string, unknown>;
      const name = str(o.name, 60);
      if (!name) throw new BadRequestException('Every vendor needs a name.');
      const given = str(o.id, 30);
      const id = given && !vTaken.has(given) ? given : idFrom(name, vTaken);
      vTaken.add(id);
      return { id, name, phone: str(o.phone, 20), enabled: o.enabled !== false };
    });
    return {
      enabled: bool(v.enabled),
      categories, vendors,
      approveAbove: paise(v.approveAbove, 'The amount that needs approval'),
      photoAbove: paise(v.photoAbove, 'The amount that needs a photo'),
      noteRequired: bool(v.noteRequired),
      recurringEnabled: bool(v.recurringEnabled),
    };
  }

  private cleanReports(v: Record<string, unknown>): ReportRules {
    const bps = Math.round(Number(v.misuseWarnBps ?? DEFAULT_REPORT_RULES.misuseWarnBps));
    if (!Number.isFinite(bps) || bps < 0 || bps > 10_000) throw new BadRequestException('The warning level must be between 0% and 100%.');
    return { misuseWarnBps: bps };
  }
}
