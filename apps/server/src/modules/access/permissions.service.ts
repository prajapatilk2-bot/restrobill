import { ForbiddenException, Injectable, Logger, OnApplicationBootstrap, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  DEFAULT_APPROVER, DEFAULT_SECURITY, LATER_ROLE_KEYS, LEGACY_ROLE, ORDER_TAKING_KEYS, OWNER_ROLE_ID, PERMISSION_KEYS, ROLE_TEMPLATES,
  effectiveGrants, permissionDef, withinLimit,
  type ApprovalMode, type ApprovalRules, type Grants, type SecurityConfig, type UserRole,
} from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import { AuthService, type JwtPayload } from '../auth/auth.service';
import { AuditService } from './audit.service';

export interface Access { userId: string; name: string; base: UserRole; roleId: string; roleName: string; isWaiter: boolean; grants: Grants; isOwner: boolean }

/** The request, as far as the permission check needs it. */
export interface AuthorizedRequest {
  user: JwtPayload;
  method: string;
  originalUrl: string;
  body?: unknown;
  headers: Record<string, string | string[] | undefined>;
  res?: { once(ev: 'finish', cb: () => void): void; statusCode: number };
  /** the manager who approved this one request (checked once, remembered while the request runs) */
  approver?: Access;
}

interface LimitCtx { percentBps?: number; amount?: number }
interface UserRow { id: string; name: string; role: UserRole; role_id: string; is_waiter: number; overrides: string; is_active: number }

const APPROVAL_VALID_MS = 30 * 60_000;

/**
 * The one place that answers "may this person do this, now?".
 *
 *  1. role template + the person's own exceptions + the "Is a waiter" switch -> allowed at all?
 *  2. inside their limit (discount % / amount)?
 *  3. does this action need a manager's PIN, or an approval from another screen?
 *
 * Read from the database on every request, so a change by the owner works at once, without logging in again.
 */
@Injectable()
export class PermissionsService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Permissions');

  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  /** Runs after the cloud has rebuilt its copy, so the owner's own edits of a role are never overwritten. */
  onApplicationBootstrap(): void { this.ensureSystemRoles(); }

  ensureSystemRoles(): void {
    const raw = this.db.raw;
    const standby = !!raw.prepare("SELECT 1 FROM device_config WHERE key='standby_token'").get();
    const st = raw.prepare('SELECT cashier_discount_max_bps m FROM restaurant_settings WHERE id=1').get() as { m: number | null } | undefined;
    this.db.transaction(() => {
      // on a standby PC the roles come from the cloud: these are only placeholders and must not be handed back
      if (standby) raw.prepare('UPDATE sync_flags SET applying_cloud=1 WHERE id=1').run();
      for (const t of ROLE_TEMPLATES) {
        const grants: Grants = { ...t.grants };
        if (t.id === 'role-cashier' && st) {
          // the old "cashier discount limit" setting becomes the limit of the Cashier role (0 meant: no limit)
          grants['bill.discount'] = { allow: true, maxPercentBps: st.m && st.m > 0 ? st.m : st.m === 0 ? null : 2000 };
        }
        raw
          .prepare('INSERT OR IGNORE INTO roles(id,name,base,is_system,is_waiter,is_active,grants,updated_at,device_id) VALUES(?,?,?,1,?,1,?,?,?)')
          .run(t.id, t.name, t.base, t.isWaiter ? 1 : 0, JSON.stringify(grants), new Date().toISOString(), this.db.deviceId);
      }
      this.topUpRoles();
      if (standby) raw.prepare('UPDATE sync_flags SET applying_cloud=0 WHERE id=1').run();
    });
  }

  /**
   * An older shop already has its five roles stored. When a later version adds a permission, the roles that should have it
   * by default are topped up here, ONCE per addition (a marker is kept), so a new feature is not locked to the owner
   * alone and a permission the owner switched off on purpose is never switched back on.
   */
  private topUpRoles(): void {
    const raw = this.db.raw;
    const done = new Set(this.config<string[]>('roles.topped_up', []));
    let changed = false;
    for (const step of LATER_ROLE_KEYS) {
      if (done.has(step.id)) continue;
      for (const [roleId, add] of Object.entries(step.roles)) {
        const row = raw.prepare('SELECT grants FROM roles WHERE id = ?').get(roleId) as { grants: string } | undefined;
        if (!row) continue;
        const have = JSON.parse(row.grants) as Grants;
        let touched = false;
        for (const [k, g] of Object.entries(add)) if (!have[k]) { have[k] = g; touched = true; }
        if (touched) raw.prepare('UPDATE roles SET grants = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(have), new Date().toISOString(), roleId);
      }
      done.add(step.id);
      changed = true;
    }
    if (changed) this.setConfig('roles.topped_up', [...done]);
  }

  // ─── rules kept as settings ────────────────────────────────────────────────

  config<T>(key: string, fallback: T): T {
    const r = this.db.raw.prepare('SELECT value FROM app_config WHERE id=?').get(key) as { value: string } | undefined;
    if (!r) return fallback;
    try { return JSON.parse(r.value) as T; } catch { return fallback; }
  }

  setConfig(key: string, value: unknown): void {
    this.db.raw
      .prepare('INSERT INTO app_config(id,value,updated_at,device_id) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
      .run(key, JSON.stringify(value), new Date().toISOString(), this.db.deviceId);
  }

  rules(): ApprovalRules { return this.config<ApprovalRules>('approval_rules', {}); }
  security(): SecurityConfig { return { ...DEFAULT_SECURITY, ...this.config<Partial<SecurityConfig>>('security', {}) }; }

  // ─── what a person may do ──────────────────────────────────────────────────

  roleGrants(roleId: string): { id: string; name: string; grants: Grants } | null {
    const r = this.db.raw.prepare('SELECT id,name,grants FROM roles WHERE id=?').get(roleId) as { id: string; name: string; grants: string } | undefined;
    if (r) return { id: r.id, name: r.name, grants: JSON.parse(r.grants) as Grants };
    const t = ROLE_TEMPLATES.find((x) => x.id === roleId);
    return t ? { id: t.id, name: t.name, grants: t.grants } : null;
  }

  accessOf(userId: string): Access | null {
    const u = this.db.raw.prepare('SELECT id,name,role,role_id,is_waiter,overrides,is_active FROM users WHERE id=?').get(userId) as UserRow | undefined;
    if (!u || !u.is_active) return null;
    const role = this.roleGrants(u.role_id || LEGACY_ROLE[u.role]) ?? this.roleGrants(LEGACY_ROLE[u.role])!;
    const isWaiter = u.is_waiter === 1;
    return {
      userId: u.id, name: u.name, base: u.role, roleId: role.id, roleName: role.name, isWaiter, isOwner: role.id === OWNER_ROLE_ID,
      grants: effectiveGrants(role, JSON.parse(u.overrides || '{}') as Grants, isWaiter),
    };
  }

  can(userId: string, key: string): boolean { return !!this.accessOf(userId)?.grants[key]?.allow; }

  /** Nobody may hand out more than they have themselves (a manager can not make an owner, or raise their own discount limit). */
  assertNotAbove(actorId: string, grants: Grants, what: string): void {
    const me = this.accessOf(actorId);
    if (me?.isOwner) return;
    for (const key of PERMISSION_KEYS) {
      const g = grants[key];
      if (!g?.allow || ORDER_TAKING_KEYS.includes(key)) continue;
      const mine = me?.grants[key];
      const over = !mine?.allow
        || (mine.maxPercentBps != null && (g.maxPercentBps == null || g.maxPercentBps > mine.maxPercentBps))
        || (mine.maxAmount != null && (g.maxAmount == null || g.maxAmount > mine.maxAmount));
      if (over) throw new ForbiddenException(`${what} would be allowed more than you are ("${permissionDef(key)?.label ?? key}"). Ask the owner.`);
    }
  }

  // ─── the check in front of every action ────────────────────────────────────

  /**
   * @param force makes this action need an approval even when the owner set no rule for it (the KOT change policy uses
   *   this: "a manager's PIN is needed to take an item off an order the kitchen already has").
   */
  async authorize(req: AuthorizedRequest, key: string, ctx: LimitCtx = {}, force?: ApprovalMode): Promise<void> {
    const me = this.accessOf(req.user.sub);
    if (!me) throw new UnauthorizedException('This person is not active any more. Please log in again.');
    const label = permissionDef(key)?.label ?? key;
    const g = me.grants[key];
    if (!g?.allow) throw new ForbiddenException({ code: 'no_permission', action: key, message: `You are not allowed to do this: ${label}.` });

    const over = !withinLimit(g, ctx);
    const rule = this.rules()[key];
    const approverKey = rule?.approver || DEFAULT_APPROVER;
    const ruleApplies = ((!!rule && rule.mode !== 'none') || !!force) && !me.grants[approverKey]?.allow;
    if (!over && !ruleApplies) return;

    const mode: ApprovalMode = force ?? (ruleApplies && rule ? rule.mode : 'pin');
    const qualifies = (a: Access): boolean => a.userId !== me.userId && !!a.grants[approverKey]?.allow && !!a.grants[key]?.allow && withinLimit(a.grants[key], ctx);

    const need = (message: string): ForbiddenException =>
      new ForbiddenException({ code: 'approval_required', action: key, actionLabel: label, mode, message });

    if (!req.approver) {
      const found = mode === 'pin' ? await this.byPin(req, need) : this.byApproval(req, key);
      if (found) {
        req.approver = found;
        req.user.approvedBy = found.userId;
      }
    }
    if (req.approver) {
      if (!qualifies(req.approver)) throw need(`${req.approver.name} may not approve this. Please ask somebody else.`);
      return;
    }
    throw need(over ? `This is more than your limit (${limitText(g)}). A manager must approve it.` : `"${label}" needs ${mode === 'pin' ? "a manager's PIN" : 'approval from a manager'}.`);
  }

  private header(req: AuthorizedRequest, name: string): string { return String(req.headers[name] ?? '').trim(); }

  private async byPin(req: AuthorizedRequest, need: (m: string) => Error): Promise<Access | null> {
    const id = this.header(req, 'x-approver-id'); const pin = this.header(req, 'x-approver-pin');
    if (!id || !pin) return null;
    try { await this.auth.verifyPin(id, pin); } catch (e) { throw need((e as Error).message); }
    return this.accessOf(id);
  }

  private byApproval(req: AuthorizedRequest, key: string): Access | null {
    const id = this.header(req, 'x-approval-id');
    if (!id) return null;
    const a = this.db.raw.prepare('SELECT * FROM approvals WHERE id=?').get(id) as
      { action: string; request_hash: string; status: string; requested_by: string; decided_by: string | null; decided_at: string | null; used_at: string | null } | undefined;
    if (!a || a.action !== key || a.status !== 'approved' || a.used_at || a.requested_by !== req.user.sub || !a.decided_by) return null;
    if (a.request_hash !== requestHash(req.method, req.originalUrl, req.body)) return null; // approved for something else
    if (Date.now() - Date.parse(a.decided_at ?? '') > APPROVAL_VALID_MS) return null;
    // one approval = one time. If the action then fails, it may be tried again.
    const used = this.db.raw.prepare('UPDATE approvals SET used_at=? WHERE id=? AND used_at IS NULL').run(new Date().toISOString(), id);
    if (used.changes !== 1) return null;
    req.res?.once('finish', () => {
      if ((req.res?.statusCode ?? 200) >= 400) this.db.raw.prepare('UPDATE approvals SET used_at=NULL WHERE id=?').run(id);
    });
    return this.accessOf(a.decided_by);
  }

  /** People who could approve this action right now (for the PIN window). */
  approversFor(key: string, exceptUserId: string): { id: string; name: string }[] {
    const approverKey = this.rules()[key]?.approver || DEFAULT_APPROVER;
    const rows = this.db.raw.prepare('SELECT id FROM users WHERE is_active=1 ORDER BY name').all() as { id: string }[];
    return rows
      .map((r) => this.accessOf(r.id)!)
      .filter((a) => a.userId !== exceptUserId && a.grants[approverKey]?.allow && a.grants[key]?.allow)
      .map((a) => ({ id: a.userId, name: a.name }));
  }
}

function limitText(g: { maxPercentBps?: number | null; maxAmount?: number | null }): string {
  const parts: string[] = [];
  if (g.maxPercentBps != null) parts.push(`${g.maxPercentBps / 100}% of the bill`);
  if (g.maxAmount != null) parts.push(`Rs.${(g.maxAmount / 100).toFixed(2)}`);
  return parts.join(' and ');
}

/** An approval belongs to exactly one request: same address, same content. */
export function requestHash(method: string, url: string, body: unknown): string {
  return crypto.createHash('sha256').update(`${method.toUpperCase()} ${url}\n${JSON.stringify(body ?? {})}`).digest('hex');
}
