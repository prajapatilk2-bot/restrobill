import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  LEGACY_ROLE, OWNER_ROLE_ID, PERMISSION_KEYS, effectiveGrants, permissionDef, pinProblem,
  type Grant, type Grants, type RoleInfo, type Salary, type SalaryRequest, type SalaryType, type StaffMember, type UserRole,
} from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import { AuthService, type JwtPayload } from '../auth/auth.service';
import { AuditService } from './audit.service';
import { PermissionsService } from './permissions.service';

export interface StaffInput { name?: string; phone?: string; roleId?: string; isWaiter?: boolean; overrides?: Grants; staffCode?: string }
interface Row { id: string; name: string; role: UserRole; phone: string; role_id: string; is_waiter: number; is_active: number; overrides: string; created_at: string; staff_code: string }
interface ReqRow {
  id: string; user_id: string; old_amount: number | null; old_type: SalaryType | null; new_amount: number; new_type: SalaryType; reason: string;
  status: SalaryRequest['status']; requested_by: string; requested_at: string; decided_by: string | null; decided_at: string | null; note: string | null;
}
const SALARY_TYPES: SalaryType[] = ['monthly', 'daily', 'hourly'];

@Injectable()
export class StaffService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  // ─── roles ─────────────────────────────────────────────────────────────────

  listRoles(): RoleInfo[] {
    const rows = this.db.raw
      .prepare(
        `SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id=r.id AND u.is_active=1) n FROM roles r WHERE r.is_active=1
          ORDER BY r.is_system DESC, r.rowid`,
      )
      .all() as { id: string; name: string; base: UserRole; is_system: number; is_waiter: number; is_active: number; grants: string; n: number }[];
    return rows.map((r) => ({
      id: r.id, name: r.name, base: r.base, isSystem: r.is_system === 1, isActive: r.is_active === 1, isWaiterDefault: r.is_waiter === 1,
      grants: r.id === OWNER_ROLE_ID ? effectiveGrants({ id: OWNER_ROLE_ID, grants: {} }, {}, true) : (JSON.parse(r.grants) as Grants), staffCount: r.n,
    }));
  }

  saveRole(actor: JwtPayload, id: string | null, input: { name?: string; grants?: Grants; isWaiterDefault?: boolean }): RoleInfo {
    if (id === OWNER_ROLE_ID) throw new BadRequestException('The Owner role always has everything and can not be changed.');
    const old = id ? this.listRoles().find((r) => r.id === id) : undefined;
    if (id && !old) throw new NotFoundException('This role does not exist.');
    const name = (input.name ?? old?.name ?? '').trim();
    if (name.length < 2 || name.length > 40) throw new BadRequestException('Give the role a name (2 to 40 letters).');
    if (this.listRoles().some((r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase())) throw new ConflictException(`There is already a role called ${name}.`);
    const grants = input.grants ? cleanGrants(input.grants) : old?.grants ?? {};
    this.perms.assertNotAbove(actor.sub, grants, `The role ${name}`);
    const rid = id ?? `role-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    return this.audit.with(
      () => {
        if (id) {
          this.db.raw.prepare('UPDATE roles SET name=?, grants=?, is_waiter=?, updated_at=? WHERE id=?')
            .run(name, JSON.stringify(grants), (input.isWaiterDefault ?? old!.isWaiterDefault) ? 1 : 0, now, id);
        } else {
          this.db.raw.prepare("INSERT INTO roles(id,name,base,is_system,is_waiter,grants,updated_at,device_id) VALUES(?,?,'waiter',0,?,?,?,?)")
            .run(rid, name, input.isWaiterDefault ? 1 : 0, JSON.stringify(grants), now, this.db.deviceId);
        }
        return this.listRoles().find((r) => r.id === rid)!;
      },
      (r) => ({ user: actor, action: id ? 'role.edit' : 'role.create', entity: 'role', entityId: rid, summary: `${id ? 'Changed' : 'Made'} the role ${name}`, before: old && { name: old.name, grants: old.grants }, after: { name: r.name, grants: r.grants } }),
    );
  }

  removeRole(actor: JwtPayload, id: string): void {
    const r = this.listRoles().find((x) => x.id === id);
    if (!r) throw new NotFoundException('This role does not exist.');
    if (r.isSystem) throw new BadRequestException('The five standard roles can be edited but not removed.');
    if (r.staffCount > 0) throw new ConflictException(`${r.staffCount} active staff still have this role. Give them another role first.`);
    this.audit.with(
      () => this.db.raw.prepare('UPDATE roles SET is_active=0, updated_at=? WHERE id=?').run(new Date().toISOString(), id),
      () => ({ user: actor, action: 'role.remove', entity: 'role', entityId: id, summary: `Removed the role ${r.name}` }),
    );
  }

  // ─── staff ─────────────────────────────────────────────────────────────────

  private row(id: string): Row {
    const r = this.db.raw.prepare('SELECT * FROM users WHERE id=?').get(id) as Row | undefined;
    if (!r) throw new NotFoundException('This person does not exist.');
    return r;
  }

  private salaryOf(id: string): Salary | null {
    const s = this.db.raw.prepare('SELECT amount,type FROM staff_salaries WHERE id=?').get(id) as Salary | undefined;
    return s ? { amount: s.amount, type: s.type } : null;
  }

  private map(r: Row, showSalary: boolean): StaffMember {
    const roleId = r.role_id || LEGACY_ROLE[r.role];
    return {
      id: r.id, name: r.name, role: r.role, phone: r.phone, roleId, roleName: this.perms.roleGrants(roleId)?.name ?? r.role,
      isWaiter: r.is_waiter === 1, isActive: r.is_active === 1, overrides: JSON.parse(r.overrides || '{}') as Grants, createdAt: r.created_at,
      staffCode: r.staff_code ?? '',
      ...(showSalary ? { salary: this.salaryOf(r.id) } : {}),
    };
  }

  list(actor: JwtPayload): StaffMember[] {
    const show = this.perms.can(actor.sub, 'salary.view');
    return (this.db.raw.prepare('SELECT * FROM users ORDER BY is_active DESC, name').all() as Row[]).map((r) => this.map(r, show));
  }

  /** What this role + exceptions would allow. Used to stop people from giving away more than they have. */
  private checkLevel(actor: JwtPayload, roleId: string, overrides: Grants, who: string): { base: UserRole; isWaiterDefault: boolean } {
    const role = this.listRoles().find((r) => r.id === roleId);
    if (!role) throw new BadRequestException('Choose a role.');
    this.perms.assertNotAbove(actor.sub, effectiveGrants({ id: role.id, grants: role.grants }, overrides, false), who);
    return { base: role.base, isWaiterDefault: role.isWaiterDefault };
  }

  /**
   * The short code printed on the kitchen ticket, for example "R1". Letters and numbers only, and no two people may
   * have the same one, or the kitchen can not tell whose order it is.
   */
  private checkCode(code: string | undefined, selfId: string): string {
    const c = String(code ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (!c) return '';
    const taken = this.db.raw.prepare('SELECT name FROM users WHERE staff_code=? AND id<>? AND is_active=1').get(c, selfId) as { name: string } | undefined;
    if (taken) throw new BadRequestException(`${taken.name} already has the code ${c}. Choose another one.`);
    return c;
  }

  private checkPin(pin: string): string {
    const p = String(pin ?? '').trim();
    const problem = pinProblem(p, this.perms.security().pinLength);
    if (problem) throw new BadRequestException(problem);
    return p;
  }

  async create(actor: JwtPayload, input: StaffInput & { pin: string; salary?: Salary | null }): Promise<StaffMember> {
    const name = (input.name ?? '').trim();
    if (name.length < 2) throw new BadRequestException('Type the name (at least 2 letters).');
    const phone = checkPhone(input.phone);
    const overrides = cleanGrants(input.overrides ?? {});
    const role = this.checkLevel(actor, input.roleId ?? '', overrides, name);
    const pin = this.checkPin(input.pin);
    const salary = input.salary ? checkSalary(input.salary) : null;
    if (salary && !this.perms.can(actor.sub, 'salary.view')) throw new ForbiddenException('You are not allowed to see or set salaries.');
    const hash = await this.auth.hashPin(pin);
    const id = crypto.randomUUID(); const now = new Date().toISOString();
    const isWaiter = input.isWaiter ?? role.isWaiterDefault;
    this.audit.with(
      () => {
        this.db.raw
          .prepare(
            `INSERT INTO users(id,name,role,pin_hash,phone,role_id,is_waiter,overrides,staff_code,created_at,updated_at,device_id)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(id, name, role.base, hash, phone, input.roleId, isWaiter ? 1 : 0, JSON.stringify(overrides),
            this.checkCode(input.staffCode, id), now, now, this.db.deviceId);
        if (salary) this.writeSalary(id, salary);
      },
      () => ({ user: actor, action: 'staff.create', entity: 'user', entityId: id, summary: `Added ${name} (${this.perms.roleGrants(input.roleId!)?.name})`, after: { name, phone, roleId: input.roleId, isWaiter, overrides } }),
    );
    if (salary) this.audit.record({ user: actor, action: 'salary.set', entity: 'salary', entityId: id, summary: `Set the first salary of ${name}`, after: salary });
    return this.map(this.row(id), this.perms.can(actor.sub, 'salary.view'));
  }

  update(actor: JwtPayload, id: string, input: StaffInput): StaffMember {
    const old = this.map(this.row(id), false);
    this.assertMayTouch(actor, old);
    const next = {
      name: (input.name ?? old.name).trim(), phone: input.phone === undefined ? old.phone : checkPhone(input.phone),
      roleId: input.roleId ?? old.roleId, isWaiter: input.isWaiter ?? old.isWaiter, overrides: input.overrides ? cleanGrants(input.overrides) : old.overrides,
      staffCode: input.staffCode === undefined ? old.staffCode : this.checkCode(input.staffCode, id),
    };
    if (next.name.length < 2) throw new BadRequestException('Type the name (at least 2 letters).');
    const levelChanged = next.roleId !== old.roleId || JSON.stringify(next.overrides) !== JSON.stringify(old.overrides);
    if (levelChanged && id === actor.sub && !this.perms.accessOf(actor.sub)?.isOwner) throw new ForbiddenException('You can not change your own role or permissions.');
    const role = this.checkLevel(actor, next.roleId, next.overrides, next.name);
    if (old.roleId === OWNER_ROLE_ID && next.roleId !== OWNER_ROLE_ID) this.assertNotLastOwner(id);
    this.audit.with(
      () => this.db.raw
        .prepare('UPDATE users SET name=?, phone=?, role=?, role_id=?, is_waiter=?, overrides=?, staff_code=?, updated_at=? WHERE id=?')
        .run(next.name, next.phone, role.base, next.roleId, next.isWaiter ? 1 : 0, JSON.stringify(next.overrides), next.staffCode, new Date().toISOString(), id),
      () => ({
        user: actor, action: levelChanged ? 'staff.permissions' : 'staff.edit', entity: 'user', entityId: id, summary: `Changed ${next.name}`,
        before: { name: old.name, phone: old.phone, roleId: old.roleId, isWaiter: old.isWaiter, overrides: old.overrides }, after: next,
      }),
    );
    return this.map(this.row(id), this.perms.can(actor.sub, 'salary.view'));
  }

  setActive(actor: JwtPayload, id: string, active: boolean): void {
    const s = this.map(this.row(id), false);
    this.assertMayTouch(actor, s);
    if (!active && id === actor.sub) throw new BadRequestException('You can not deactivate yourself.');
    if (!active && s.roleId === OWNER_ROLE_ID) this.assertNotLastOwner(id);
    this.audit.with(
      () => this.db.raw.prepare('UPDATE users SET is_active=?, updated_at=? WHERE id=?').run(active ? 1 : 0, new Date().toISOString(), id),
      () => ({ user: actor, action: active ? 'staff.activate' : 'staff.deactivate', entity: 'user', entityId: id, summary: `${active ? 'Activated' : 'Deactivated'} ${s.name}` }),
    );
  }

  async setPin(actor: JwtPayload, id: string, newPin: string): Promise<void> {
    const s = this.map(this.row(id), false);
    if (id !== actor.sub) this.assertMayTouch(actor, s);
    await this.auth.updatePin(id, this.checkPin(newPin));
    this.audit.record({ user: actor, action: 'staff.pin', entity: 'user', entityId: id, summary: id === actor.sub ? `${s.name} chose a new PIN` : `Gave ${s.name} a new PIN` });
  }

  /** A manager must not reset the owner's PIN and then log in as the owner. */
  private assertMayTouch(actor: JwtPayload, s: StaffMember): void {
    this.perms.assertNotAbove(actor.sub, effectiveGrants(this.perms.roleGrants(s.roleId), s.overrides, false), s.name);
  }

  private assertNotLastOwner(id: string): void {
    const n = (this.db.raw.prepare("SELECT COUNT(*) c FROM users WHERE is_active=1 AND id<>? AND (role_id=? OR (role_id='' AND role='admin'))").get(id, OWNER_ROLE_ID) as { c: number }).c;
    if (n === 0) throw new ConflictException('There must always be at least one active owner.');
  }

  // ─── salary: changed only by an approved request ───────────────────────────

  private writeSalary(userId: string, s: Salary): void {
    this.db.raw
      .prepare('INSERT INTO staff_salaries(id,amount,type,updated_at,device_id) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET amount=excluded.amount, type=excluded.type, updated_at=excluded.updated_at')
      .run(userId, s.amount, s.type, new Date().toISOString(), this.db.deviceId);
  }

  requestSalary(actor: JwtPayload, userId: string, input: Salary & { reason?: string }): SalaryRequest {
    const who = this.row(userId);
    const s = checkSalary(input);
    const reason = (input.reason ?? '').trim();
    if (!reason) throw new BadRequestException('Write a reason for the salary change.');
    if (this.db.raw.prepare("SELECT 1 FROM salary_requests WHERE user_id=? AND status='pending'").get(userId)) {
      throw new ConflictException(`There is already a salary request waiting for ${who.name}.`);
    }
    const old = this.salaryOf(userId);
    const id = crypto.randomUUID();
    this.audit.with(
      () => this.db.raw
        .prepare('INSERT INTO salary_requests(id,user_id,old_amount,old_type,new_amount,new_type,reason,requested_by,requested_at,device_id) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(id, userId, old?.amount ?? null, old?.type ?? null, s.amount, s.type, reason, actor.sub, new Date().toISOString(), this.db.deviceId),
      () => ({ user: actor, action: 'salary.request', entity: 'salary', entityId: userId, summary: `Asked for a salary change for ${who.name}`, before: old, after: s, reason }),
    );
    return this.salaryRequests(actor).find((r) => r.id === id)!;
  }

  salaryRequests(actor: JwtPayload): SalaryRequest[] {
    const see = this.perms.can(actor.sub, 'salary.view');
    const rows = this.db.raw.prepare('SELECT * FROM salary_requests ORDER BY requested_at DESC LIMIT 200').all() as ReqRow[];
    const name = (id: string | null): string | null => (id ? (this.db.raw.prepare('SELECT name FROM users WHERE id=?').get(id) as { name: string } | undefined)?.name ?? '?' : null);
    return rows
      .filter((r) => see || r.requested_by === actor.sub)
      .map((r) => ({
        id: r.id, userId: r.user_id, userName: name(r.user_id)!, oldAmount: see ? r.old_amount : null, oldType: see ? r.old_type : null,
        newAmount: r.new_amount, newType: r.new_type, reason: r.reason, status: r.status, requestedBy: name(r.requested_by)!, requestedAt: r.requested_at,
        decidedBy: name(r.decided_by), decidedAt: r.decided_at, note: r.note,
      }));
  }

  decideSalary(actor: JwtPayload, id: string, approve: boolean, note?: string): void {
    const r = this.db.raw.prepare('SELECT * FROM salary_requests WHERE id=?').get(id) as ReqRow | undefined;
    if (!r) throw new NotFoundException('No such request.');
    if (r.status !== 'pending') throw new ConflictException(`This request was already ${r.status}.`);
    if (r.requested_by === actor.sub && !this.perms.accessOf(actor.sub)?.isOwner) throw new ForbiddenException('You can not approve your own request.');
    const who = this.row(r.user_id);
    const old = this.salaryOf(r.user_id);
    this.audit.with(
      () => {
        this.db.raw.prepare('UPDATE salary_requests SET status=?, decided_by=?, decided_at=?, note=? WHERE id=?')
          .run(approve ? 'approved' : 'rejected', actor.sub, new Date().toISOString(), note?.trim() || null, id);
        if (approve) this.writeSalary(r.user_id, { amount: r.new_amount, type: r.new_type });
      },
      () => ({
        user: actor, action: approve ? 'salary.approve' : 'salary.reject', entity: 'salary', entityId: r.user_id,
        summary: `${approve ? 'Approved' : 'Rejected'} the salary change for ${who.name}`, before: old, after: approve ? { amount: r.new_amount, type: r.new_type } : old, reason: note?.trim() || r.reason,
      }),
    );
  }
}

/** Keeps only known keys and sensible numbers. */
export function cleanGrants(input: Grants): Grants {
  const out: Grants = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    const def = permissionDef(k);
    if (!def || !PERMISSION_KEYS.includes(k) || typeof v?.allow !== 'boolean') continue;
    const g: Grant = { allow: v.allow };
    const num = (x: unknown, max: number, what: string): number | null => {
      if (x === null || x === undefined || x === '') return null;
      if (!Number.isInteger(x) || (x as number) < 0 || (x as number) > max) throw new BadRequestException(`${def.label}: the ${what} limit is not a sensible number.`);
      return x as number;
    };
    if (v.allow && def.limits?.includes('percent')) g.maxPercentBps = num(v.maxPercentBps, 10_000, 'percent');
    if (v.allow && def.limits?.includes('amount')) g.maxAmount = num(v.maxAmount, 1_000_000_000, 'amount');
    out[k] = g;
  }
  return out;
}

function checkPhone(p: string | undefined): string {
  const v = (p ?? '').replace(/[\s-]/g, '');
  if (v && !/^\+?\d{7,15}$/.test(v)) throw new BadRequestException('That phone number does not look right.');
  return v;
}

function checkSalary(s: Salary): Salary {
  if (!Number.isInteger(s?.amount) || s.amount < 0 || s.amount > 1_000_000_000) throw new BadRequestException('Type a salary amount.');
  if (!SALARY_TYPES.includes(s.type)) throw new BadRequestException('Choose monthly, daily or hourly.');
  return { amount: s.amount, type: s.type };
}
