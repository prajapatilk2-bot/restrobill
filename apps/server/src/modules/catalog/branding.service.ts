import { BadRequestException, Injectable } from '@nestjs/common';
import {
  BRANDING_CONFIG_KEYS, DEFAULT_BRANDING, DEFAULT_BILL_LAYOUT, DEFAULT_BILL_SHOW, DEFAULT_KOT_LAYOUT,
  DEFAULT_KOT_RULES, DEFAULT_PROFILE, DEFAULT_UPI, upiIdProblem,
  type BillCopy, type BillLayout, type BillShow, type BrandingConfig, type BusinessProfile, type KotLayout,
  type KotRules, type UpiConfig,
} from '@restrobill/shared';
import { PermissionsService } from '../access/permissions.service';
import { AuditService } from '../access/audit.service';
import type { JwtPayload } from '../auth/auth.service';

const LABELS: Record<keyof BrandingConfig, string> = {
  profile: 'the business details',
  billLayout: 'the bill design',
  kotLayout: 'the kitchen ticket design',
  kotRules: 'the rules for changing an order',
  upi: 'the UPI settings',
};

/** The biggest a logo may be, as a data URL. A thermal printer needs only a few hundred dots, so this is plenty. */
const LOGO_MAX_BYTES = 400_000;

const str = (v: unknown, max: number): string => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
const bool = (v: unknown): boolean => v === true;

/**
 * Everything about how the shop looks on paper, and the UPI ids. Saved in app_config, so it travels to the shop PC and
 * back with the rest of the settings, and every change is written in the audit log.
 */
@Injectable()
export class BrandingService {
  constructor(
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  all(): BrandingConfig {
    return {
      profile: this.perms.config(BRANDING_CONFIG_KEYS.profile, DEFAULT_PROFILE),
      billLayout: this.perms.config(BRANDING_CONFIG_KEYS.billLayout, DEFAULT_BILL_LAYOUT),
      kotLayout: this.perms.config(BRANDING_CONFIG_KEYS.kotLayout, DEFAULT_KOT_LAYOUT),
      kotRules: this.perms.config(BRANDING_CONFIG_KEYS.kotRules, DEFAULT_KOT_RULES),
      upi: this.perms.config(BRANDING_CONFIG_KEYS.upi, DEFAULT_UPI),
    };
  }

  profile(): BusinessProfile { return this.all().profile; }
  billLayout(): BillLayout { return this.all().billLayout; }
  kotLayout(): KotLayout { return this.all().kotLayout; }
  kotRules(): KotRules { return this.all().kotRules; }
  upi(): UpiConfig { return this.all().upi; }

  /** What the public (the POS, the waiter app) may see: never a gateway key, never anything secret. */
  publicConfig(): BrandingConfig {
    const c = this.all();
    return { ...c, upi: { ...c.upi, gatewayKeyId: c.upi.gatewayKeyId ? 'set' : '' } };
  }

  save<K extends keyof BrandingConfig>(actor: JwtPayload, part: K, value: unknown): BrandingConfig {
    const before = this.all();
    const cleaned = this.clean(part, value);
    this.audit.with(
      () => this.perms.setConfig(BRANDING_CONFIG_KEYS[part], cleaned),
      () => ({
        user: actor, action: 'settings.branding', entity: 'settings', entityId: part,
        summary: `Changed ${LABELS[part]}`,
        // a logo is a whole picture: the audit log keeps the fact that it changed, not the picture itself
        before: part === 'profile' ? { ...before.profile, logo: before.profile.logo ? '(a logo)' : '' } : before[part],
        after: part === 'profile' ? { ...(cleaned as BusinessProfile), logo: (cleaned as BusinessProfile).logo ? '(a logo)' : '' } : cleaned,
      }),
    );
    return this.all();
  }

  private clean<K extends keyof BrandingConfig>(part: K, value: unknown): BrandingConfig[K] {
    const v = (value ?? {}) as Record<string, unknown>;
    switch (part) {
      case 'profile': return this.cleanProfile(v) as BrandingConfig[K];
      case 'billLayout': return this.cleanBillLayout(v) as BrandingConfig[K];
      case 'kotLayout': return this.cleanKotLayout(v) as BrandingConfig[K];
      case 'kotRules': return this.cleanKotRules(v) as BrandingConfig[K];
      case 'upi': return this.cleanUpi(v) as BrandingConfig[K];
      default: throw new BadRequestException('There is no such setting.');
    }
  }

  private cleanProfile(v: Record<string, unknown>): BusinessProfile {
    const logo = String(v.logo ?? '');
    if (logo) {
      if (!/^data:image\/(png|jpeg|jpg);base64,/i.test(logo)) {
        throw new BadRequestException('The logo must be a PNG or JPEG picture.');
      }
      if (logo.length > LOGO_MAX_BYTES) {
        throw new BadRequestException('That picture is too big. Please use one under about 300 KB.');
      }
    }
    const gstin = str(v.gstin, 20).toUpperCase();
    if (gstin && !/^[0-9A-Z]{15}$/.test(gstin)) throw new BadRequestException('A GSTIN is 15 letters and numbers.');
    const email = str(v.email, 120);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new BadRequestException('That email address does not look right.');
    return {
      name: str(v.name, 80),
      hindiName: str(v.hindiName, 80),
      address: String(v.address ?? '').replace(/\r/g, '').trim().split('\n').slice(0, 4).join('\n').slice(0, 200),
      phone: str(v.phone, 40),
      email,
      gstin,
      fssai: str(v.fssai, 20),
      footer: str(v.footer, 120),
      headerLines: (Array.isArray(v.headerLines) ? v.headerLines : []).map((l) => str(l, 60)).filter(Boolean).slice(0, 4),
      logo,
    };
  }

  private cleanShow(v: unknown): BillShow {
    const got = (v ?? {}) as Record<string, unknown>;
    const out = {} as Record<string, boolean>;
    for (const key of Object.keys(DEFAULT_BILL_SHOW)) {
      out[key] = key in got ? bool(got[key]) : (DEFAULT_BILL_SHOW as unknown as Record<string, boolean>)[key];
    }
    return out as unknown as BillShow;
  }

  private cleanCopy(v: unknown, fallback: BillCopy): BillCopy {
    const got = (v ?? {}) as Record<string, unknown>;
    return {
      title: str(got.title ?? fallback.title, 40),
      note: str(got.note ?? fallback.note, 120),
      show: this.cleanShow(got.show ?? fallback.show),
    };
  }

  private cleanBillLayout(v: Record<string, unknown>): BillLayout {
    const dots = Math.round(Number(v.logoDots ?? DEFAULT_BILL_LAYOUT.logoDots));
    if (!Number.isFinite(dots) || dots < 48 || dots > 576) throw new BadRequestException('The logo width must be between 48 and 576 dots.');
    return {
      customer: this.cleanCopy(v.customer, DEFAULT_BILL_LAYOUT.customer),
      internalEnabled: bool(v.internalEnabled),
      internal: this.cleanCopy(v.internal, DEFAULT_BILL_LAYOUT.internal),
      itemsHeader: str(v.itemsHeader ?? DEFAULT_BILL_LAYOUT.itemsHeader, 20) || 'Item',
      totalLabel: str(v.totalLabel ?? DEFAULT_BILL_LAYOUT.totalLabel, 20) || 'TOTAL',
      logoDots: dots,
    };
  }

  private cleanKotLayout(v: Record<string, unknown>): KotLayout {
    const got = (v.show ?? {}) as Record<string, unknown>;
    const show = {} as Record<string, boolean>;
    for (const key of Object.keys(DEFAULT_KOT_LAYOUT.show)) {
      show[key] = key in got ? bool(got[key]) : (DEFAULT_KOT_LAYOUT.show as unknown as Record<string, boolean>)[key];
    }
    return {
      show: show as unknown as KotLayout['show'],
      newTitle: str(v.newTitle ?? DEFAULT_KOT_LAYOUT.newTitle, 20) || 'KOT',
      updateTitle: str(v.updateTitle ?? DEFAULT_KOT_LAYOUT.updateTitle, 20) || 'UPDATE KOT',
      cancelTitle: str(v.cancelTitle ?? DEFAULT_KOT_LAYOUT.cancelTitle, 20) || 'CANCEL KOT',
      bigItems: bool(v.bigItems),
    };
  }

  private cleanKotRules(v: Record<string, unknown>): KotRules {
    const policy = String(v.policy ?? DEFAULT_KOT_RULES.policy);
    if (!['waiter', 'pos', 'manager'].includes(policy)) throw new BadRequestException('Choose who may change an order the kitchen already has.');
    return {
      policy: policy as KotRules['policy'],
      reasons: (Array.isArray(v.reasons) ? v.reasons : DEFAULT_KOT_RULES.reasons).map((r) => str(r, 60)).filter(Boolean).slice(0, 10),
      waiterRequests: bool(v.waiterRequests),
    };
  }

  private cleanUpi(v: Record<string, unknown>): UpiConfig {
    const primaryId = str(v.primaryId, 80);
    const backupId = str(v.backupId, 80);
    for (const id of [primaryId, backupId]) {
      const problem = upiIdProblem(id);
      if (problem) throw new BadRequestException(problem);
    }
    if (backupId && backupId === primaryId) throw new BadRequestException('The backup UPI id must be a different one.');
    const active = v.active === 'backup' ? 'backup' : 'primary';
    if (active === 'backup' && !backupId) throw new BadRequestException('There is no backup UPI id to switch to yet.');
    const gateway = String(v.gateway ?? 'none');
    if (!['none', 'razorpay', 'cashfree'].includes(gateway)) throw new BadRequestException('That payment gateway is not one of the two supported ones.');
    const after = Math.round(Number(v.autoSwitchAfter ?? 0));
    if (!Number.isFinite(after) || after < 0 || after > 20) throw new BadRequestException('Switch to the backup after 0 to 20 failed payments.');
    if (after > 0 && !backupId) throw new BadRequestException('Add a backup UPI id first.');
    return {
      enabled: bool(v.enabled),
      primaryId,
      primaryName: str(v.primaryName, 60),
      backupId,
      backupName: str(v.backupName, 60),
      active,
      autoSwitchAfter: after,
      printQr: bool(v.printQr),
      gateway: gateway as UpiConfig['gateway'],
      gatewayKeyId: str(v.gatewayKeyId, 80),
      // The gateway adapter is not built yet, so nothing can confirm a payment by itself: it is always the cashier.
      // (The name and key id are kept so the choice is not lost when the adapter arrives.)
      gatewayAutoConfirm: false,
    };
  }

  // ─── UPI: which id to ask money to, and the count of payments that did not come ───

  /** How many UPI payments in a row did not come. */
  failures(): number { return Number(this.perms.config<number>('upi.failures', 0)) || 0; }

  /** A UPI payment did not come. After the number the owner set, the backup id takes over by itself. */
  noteFailure(actor: JwtPayload | null): { failures: number; switched: boolean } {
    const u = this.upi();
    const failures = this.failures() + 1;
    this.perms.setConfig('upi.failures', failures);
    if (u.autoSwitchAfter > 0 && failures >= u.autoSwitchAfter && u.active === 'primary' && u.backupId) {
      this.perms.setConfig(BRANDING_CONFIG_KEYS.upi, { ...u, active: 'backup' });
      this.perms.setConfig('upi.failures', 0);
      this.audit.record({
        user: actor, action: 'settings.branding', entity: 'settings', entityId: 'upi',
        summary: `Moved to the backup UPI id after ${failures} payments did not come`,
        before: { active: 'primary' }, after: { active: 'backup' },
      });
      return { failures: 0, switched: true };
    }
    return { failures, switched: false };
  }

  /** A UPI payment came: the count starts again. */
  noteSuccess(): void { if (this.failures() > 0) this.perms.setConfig('upi.failures', 0); }

  /** The cashier presses "Use the backup UPI id" (or goes back to the first one). */
  useUpi(actor: JwtPayload, which: 'primary' | 'backup'): UpiConfig {
    const u = this.upi();
    if (which === 'backup' && !u.backupId) throw new BadRequestException('There is no backup UPI id. Add one in Admin → UPI.');
    this.audit.record({
      user: actor, action: 'settings.branding', entity: 'settings', entityId: 'upi',
      summary: `Now asking for UPI money on the ${which === 'backup' ? 'backup' : 'first'} id`,
      before: { active: u.active }, after: { active: which },
    });
    this.perms.setConfig(BRANDING_CONFIG_KEYS.upi, { ...u, active: which });
    this.perms.setConfig('upi.failures', 0);
    return this.upi();
  }
}
