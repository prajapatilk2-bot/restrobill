import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  DEFAULT_APPROVER, canNeedApproval, permissionDef,
  type ApprovalRequest, type ApprovalRules, type AuditEntry, type Grants, type RoleInfo, type Salary, type SalaryRequest, type StaffMember,
} from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import { CurrentUser, JwtAuthGuard } from '../auth/guards';
import type { JwtPayload } from '../auth/auth.service';
import { AuditService } from './audit.service';
import { Perm, PermGuard } from './perm.guard';
import { PermissionsService, requestHash } from './permissions.service';
import { StaffService, type StaffInput } from './staff.service';

@Controller('api/staff')
@UseGuards(PermGuard)
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @Get() @Perm('staff.manage')
  list(@CurrentUser() u: JwtPayload): StaffMember[] { return this.staff.list(u); }

  @Post() @Perm('staff.manage')
  create(@CurrentUser() u: JwtPayload, @Body() b: StaffInput & { pin: string; salary?: Salary | null }): Promise<StaffMember> { return this.staff.create(u, b); }

  @Get('salary-requests') @Perm()
  requests(@CurrentUser() u: JwtPayload): SalaryRequest[] { return this.staff.salaryRequests(u); }

  @Post('salary-requests/:id/decide') @HttpCode(200) @Perm('salary.view', 'salary.approve')
  decide(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() b: { approve?: boolean; note?: string }): { ok: true } {
    this.staff.decideSalary(u, id, b.approve === true, b.note);
    return { ok: true };
  }

  @Patch(':id') @Perm('staff.manage')
  update(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() b: StaffInput): StaffMember { return this.staff.update(u, id, b); }

  @Post(':id/active') @HttpCode(200) @Perm('staff.manage')
  active(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() b: { active?: boolean }): { ok: true } {
    this.staff.setActive(u, id, b.active === true);
    return { ok: true };
  }

  @Post(':id/pin') @HttpCode(200) @Perm('staff.manage')
  async pin(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() b: { newPin?: string }): Promise<{ ok: true }> {
    await this.staff.setPin(u, id, String(b.newPin ?? ''));
    return { ok: true };
  }

  @Post(':id/salary-requests') @Perm('salary.request')
  request(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() b: Salary & { reason?: string }): SalaryRequest { return this.staff.requestSalary(u, id, b); }
}

@Controller('api/access')
@UseGuards(PermGuard)
export class AccessController {
  constructor(
    private readonly staff: StaffService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  @Get('roles') @Perm('staff.manage')
  roles(): RoleInfo[] { return this.staff.listRoles(); }

  @Post('roles') @Perm('roles.manage')
  addRole(@CurrentUser() u: JwtPayload, @Body() b: { name?: string; grants?: Grants; isWaiterDefault?: boolean }): RoleInfo { return this.staff.saveRole(u, null, b); }

  @Patch('roles/:id') @Perm('roles.manage')
  editRole(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() b: { name?: string; grants?: Grants; isWaiterDefault?: boolean }): RoleInfo { return this.staff.saveRole(u, id, b); }

  @Delete('roles/:id') @Perm('roles.manage')
  removeRole(@CurrentUser() u: JwtPayload, @Param('id') id: string): { ok: true } { this.staff.removeRole(u, id); return { ok: true }; }

  @Get('rules') @Perm('roles.manage')
  rules(): { rules: ApprovalRules; pinLength: number } { return { rules: this.perms.rules(), pinLength: this.perms.security().pinLength }; }

  @Put('rules') @Perm('roles.manage')
  setRules(@CurrentUser() u: JwtPayload, @Body() b: { rules?: ApprovalRules; pinLength?: number }): { rules: ApprovalRules; pinLength: number } {
    const before = this.rules();
    if (b.pinLength !== undefined && ![4, 5, 6, 7, 8].includes(b.pinLength)) throw new BadRequestException('A PIN has 4 to 8 digits.');
    const rules: ApprovalRules = {};
    for (const [k, r] of Object.entries(b.rules ?? before.rules)) {
      if (!permissionDef(k) || !canNeedApproval(k) || !['none', 'pin', 'approval'].includes(r?.mode)) continue;
      if (r.mode !== 'none') rules[k] = { mode: r.mode, approver: permissionDef(r.approver) ? r.approver : DEFAULT_APPROVER };
    }
    return this.audit.with(
      () => {
        this.perms.setConfig('approval_rules', rules);
        if (b.pinLength !== undefined) this.perms.setConfig('security', { pinLength: b.pinLength });
        return this.rules();
      },
      (after) => ({ user: u, action: 'rules.edit', entity: 'rules', summary: 'Changed the approval rules', before, after }),
    );
  }

  @Get('audit') @Perm('audit.view')
  auditList(@CurrentUser() u: JwtPayload, @Query() q: { from?: string; to?: string; userId?: string; action?: string; limit?: string }): AuditEntry[] {
    return this.audit.list({ ...q, limit: q.limit ? parseInt(q.limit, 10) : undefined }, this.perms.can(u.sub, 'salary.view'));
  }
}

interface ApprovalRow {
  id: string; action: string; summary: string; reason: string; status: ApprovalRequest['status']; requested_by: string; created_at: string;
  decided_by: string | null; decided_at: string | null; note: string | null; used_at: string | null; by_name: string | null; decider_name: string | null;
}

/** "Please approve this": the asking person waits, a manager answers from any screen. */
@Controller('api/approvals')
@UseGuards(JwtAuthGuard)
export class ApprovalsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  private rows(where: string, ...p: unknown[]): ApprovalRequest[] {
    return (this.db.raw
      .prepare(
        `SELECT a.*, u.name by_name, d.name decider_name FROM approvals a LEFT JOIN users u ON u.id=a.requested_by LEFT JOIN users d ON d.id=a.decided_by
          WHERE ${where} ORDER BY a.created_at DESC LIMIT 100`,
      )
      .all(...p) as ApprovalRow[]).map((a) => ({
      id: a.id, action: a.action, actionLabel: permissionDef(a.action)?.label ?? a.action, summary: a.summary, reason: a.reason, status: a.status,
      requestedBy: a.requested_by, requestedByName: a.by_name ?? '?', createdAt: a.created_at, decidedByName: a.decider_name, decidedAt: a.decided_at, note: a.note, usedAt: a.used_at,
    }));
  }

  @Get('approvers')
  approvers(@CurrentUser() u: JwtPayload, @Query('action') action: string): { id: string; name: string }[] { return this.perms.approversFor(action, u.sub); }

  @Get()
  list(@CurrentUser() u: JwtPayload): ApprovalRequest[] {
    const since = new Date(Date.now() - 7 * 86400_000).toISOString();
    if (this.perms.can(u.sub, DEFAULT_APPROVER)) return this.rows('a.created_at > ?', since);
    // somebody who is the special approver of only some actions sees those, everybody sees their own
    const mine = Object.entries(this.perms.rules()).filter(([, r]) => this.perms.can(u.sub, r.approver)).map(([k]) => k);
    return this.rows(`a.created_at > ? AND (a.requested_by = ? ${mine.length ? `OR a.action IN (${mine.map(() => '?').join(',')})` : ''})`, since, u.sub, ...mine);
  }

  @Get(':id')
  one(@CurrentUser() u: JwtPayload, @Param('id') id: string): ApprovalRequest {
    const a = this.rows('a.id = ?', id)[0];
    if (!a || (a.requestedBy !== u.sub && !this.mayDecide(u.sub, a.action))) throw new NotFoundException('No such request.');
    return a;
  }

  @Post()
  ask(@CurrentUser() u: JwtPayload, @Body() b: { action?: string; method?: string; path?: string; body?: unknown; reason?: string }): ApprovalRequest {
    const def = permissionDef(String(b.action ?? ''));
    if (!def || !b.path || !b.method) throw new BadRequestException('Something is missing in this request.');
    if (!this.perms.can(u.sub, def.key)) throw new ForbiddenException(`You are not allowed to do this: ${def.label}.`);
    const reason = String(b.reason ?? '').trim();
    if (!reason) throw new BadRequestException('Write a reason, so the manager knows what it is about.');
    const id = crypto.randomUUID();
    this.db.raw
      .prepare('INSERT INTO approvals(id,action,request_hash,summary,reason,requested_by,created_at,device_id) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, def.key, requestHash(b.method, b.path, b.body), this.describe(def.label, b.path, b.body), reason, u.sub, new Date().toISOString(), this.db.deviceId);
    return this.rows('a.id = ?', id)[0];
  }

  @Post(':id/decide') @HttpCode(200)
  decide(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() b: { approve?: boolean; note?: string }): { ok: true } {
    const a = this.rows('a.id = ?', id)[0];
    if (!a) throw new NotFoundException('No such request.');
    if (!this.mayDecide(u.sub, a.action)) throw new ForbiddenException('You are not allowed to approve this.');
    if (a.requestedBy === u.sub) throw new ForbiddenException('You can not approve your own request.');
    if (a.status !== 'pending') throw new BadRequestException(`This request was already ${a.status}.`);
    const status = b.approve === true ? 'approved' : 'rejected';
    this.audit.with(
      () => this.db.raw.prepare('UPDATE approvals SET status=?, decided_by=?, decided_at=?, note=? WHERE id=?').run(status, u.sub, new Date().toISOString(), b.note?.trim() || null, id),
      () => ({ user: u, action: `approval.${status}`, entity: 'approval', entityId: id, summary: `${status === 'approved' ? 'Approved' : 'Rejected'}: ${a.summary} (asked by ${a.requestedByName})`, reason: b.note?.trim() || a.reason }),
    );
    return { ok: true };
  }

  private mayDecide(userId: string, action: string): boolean {
    return this.perms.can(userId, this.perms.rules()[action]?.approver || DEFAULT_APPROVER) && this.perms.can(userId, action);
  }

  /** What the manager reads. Made here from the real request, not from what the asking screen claims. */
  private describe(label: string, path: string, body: unknown): string {
    const b = (body ?? {}) as { discountType?: string; discountValue?: number; tableId?: string };
    const parts = [label];
    const billId = /\/bills\/([^/?]+)/.exec(path)?.[1];
    const bill = billId && (this.db.raw.prepare('SELECT bill_number n, grand_total t FROM bills WHERE id=?').get(billId) as { n: string; t: number } | undefined);
    if (bill) parts.push(`${bill.n}, Rs.${(bill.t / 100).toFixed(2)}`);
    if (b.discountType && b.discountValue) parts.push(b.discountType === 'percent' ? `discount ${b.discountValue / 100}%` : `discount Rs.${(b.discountValue / 100).toFixed(2)}`);
    const orderId = /\/orders\/([^/?]+)/.exec(path)?.[1];
    const table = (b.tableId || orderId) && (this.db.raw
      .prepare('SELECT t.name n FROM restaurant_tables t WHERE t.id = COALESCE(?, (SELECT table_id FROM orders WHERE id=?))')
      .get(b.tableId ?? null, orderId ?? null) as { n: string } | undefined);
    if (table) parts.push(`table ${table.n}`);
    return parts.join(' - ');
  }
}
