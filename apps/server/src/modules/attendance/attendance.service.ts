import {
  Injectable, Logger, ForbiddenException, NotFoundException, BadRequestException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import Database from 'better-sqlite3';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import type {
  ShiftTemplate, ShiftAssignment, Location, QRCode, Punch, Overtime,
  LeaveType, ManualAttendance,
} from '@restrobill/shared';

const UUID_RE = /^[0-9a-f-]{36}$/;
function requireUuid(id: unknown, field = 'id'): string {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new BadRequestException(`${field} must be a valid UUID`);
  return id;
}
function requireString(v: unknown, field = 'value'): string {
  if (typeof v !== 'string' || v.trim().length === 0) throw new BadRequestException(`${field} is required`);
  return v.trim();
}
function requireNumber(v: unknown, field = 'value'): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new BadRequestException(`${field} must be a number`);
  return n;
}
function nowIso(): string { return new Date().toISOString(); }
function uid(): string { return requireUuid(crypto.randomUUID(), 'uuid'); }

interface ShiftTemplateRow {
  id: string; name: string; start_time: string; end_time: string;
  break_minutes: number; late_grace_minutes: number; early_exit_grace_minutes: number;
  overnight_allowed: number; is_active: number;
  created_at: string; updated_at: string; device_id: string;
}

interface ShiftAssignmentRow {
  id: string; staff_id: string; shift_template_id: string; date: string;
  start_override: string | null; end_override: string | null;
  is_week_off: number;
  created_at: string; updated_at: string; device_id: string;
}

interface LocationRow {
  id: string; name: string; latitude: number; longitude: number;
  radius_meters: number; is_active: number;
  created_at: string; updated_at: string; device_id: string;
}

interface QRCodeRow {
  id: string; name: string; token_hash: string; location_id: string | null;
  is_active: number; created_at: string; updated_at: string;
  device_id: string; last_used_at: string | null;
}

interface PunchRow {
  id: string; staff_id: string; type: string;
  qr_token_hash: string | null; latitude: number | null; longitude: number | null;
  accuracy: number | null; created_at: string; device_id: string;
  is_suspicious: number; suspicion_reason: string | null;
}

interface OvertimeRow {
  id: string; staff_id: string; start_time: string; end_time: string;
  hours: number; rate_multiplier: number; amount: number;
  status: string; approver_id: string | null; decided_at: string | null;
  created_at: string; updated_at: string; device_id: string;
}

interface LeaveTypeRow {
  id: string; name: string; type: string; is_active: number;
  created_at: string; updated_at: string; device_id: string;
}

interface ManualAttendanceRow {
  id: string; staff_id: string; date: string;
  type: string; leave_type_id: string | null;
  reason: string | null; created_by: string;
  created_at: string; updated_at: string; device_id: string;
}

@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name);

  constructor(private readonly db: DatabaseService, private readonly events: EventsService) {}

  // ─── Shift Templates ─────────────────────────────────────────────────────

  listTemplates(): ShiftTemplate[] {
    const rows = this.db.raw.prepare<[], ShiftTemplateRow>('SELECT * FROM shift_templates WHERE is_active=1 ORDER BY name').all() as ShiftTemplateRow[];
    return rows.map(r => this.mapShiftTemplate(r));
  }

  createTemplate(input: {
    name: string; start_time: string; end_time: string;
    break_minutes?: number; late_grace_minutes?: number;
    early_exit_grace_minutes?: number; overnight_allowed?: boolean;
  }, actorId: string): ShiftTemplate {
    const name = requireString(input.name, 'name');
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`
      INSERT INTO shift_templates(id,name,start_time,end_time,break_minutes,late_grace_minutes,
        early_exit_grace_minutes,overnight_allowed,is_active,created_at,updated_at,device_id)
      VALUES(?,?,?,?,?,?,?,?,1,?,?,?)`).run(
      id, name, input.start_time, input.end_time,
      input.break_minutes ?? 0, input.late_grace_minutes ?? 0,
      input.early_exit_grace_minutes ?? 0, input.overnight_allowed ? 1 : 0,
      ts, ts, this.db.deviceId,
    );
    return this.getTemplate(id);
  }

  private getTemplate(id: string): ShiftTemplate {
    const r = this.db.raw.prepare<[string], ShiftTemplateRow>('SELECT * FROM shift_templates WHERE id=?').get(id) as ShiftTemplateRow | undefined;
    if (!r) throw new NotFoundException(`Shift template ${id} not found`);
    return this.mapShiftTemplate(r);
  }

  private mapShiftTemplate(r: ShiftTemplateRow): ShiftTemplate {
    return {
      id: r.id, name: r.name, start_time: r.start_time, end_time: r.end_time,
      break_minutes: r.break_minutes, late_grace_minutes: r.late_grace_minutes,
      early_exit_grace_minutes: r.early_exit_grace_minutes,
      overnight_allowed: Boolean(r.overnight_allowed), is_active: Boolean(r.is_active),
      created_at: r.created_at, updated_at: r.updated_at, deviceId: r.device_id,
    };
  }

  // ─── Shift Assignments ────────────────────────────────────────────────────

  listAssignments(staffId?: string, date?: string): ShiftAssignment[] {
    let sql = 'SELECT * FROM shift_assignments WHERE 1=1'; const params: unknown[] = [];
    if (staffId) { sql += ' AND staff_id=?'; params.push(staffId); }
    if (date) { sql += ' AND date=?'; params.push(date); }
    sql += ' ORDER BY date, start_override';
    const stmt = this.db.raw.prepare(sql) as any;
    return stmt.all(...(params as any[])).map((r: ShiftAssignmentRow) => this.mapShiftAssignment(r));
  }

  createAssignment(input: {
    staff_id: string; shift_template_id: string; date: string;
    start_override?: string | null; end_override?: string | null;
    is_week_off?: boolean;
  }, actorId: string): ShiftAssignment {
    requireUuid(input.staff_id, 'staff_id');
    requireUuid(input.shift_template_id, 'shift_template_id');
    requireString(input.date, 'date');
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`
      INSERT INTO shift_assignments(id,staff_id,shift_template_id,date,start_override,end_override,is_week_off,created_at,updated_at,device_id)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
      id, input.staff_id, input.shift_template_id, input.date,
      input.start_override ?? null, input.end_override ?? null,
      input.is_week_off ? 1 : 0, ts, ts, this.db.deviceId,
    );
    return this.getAssignment(id);
  }

  private getAssignment(id: string): ShiftAssignment {
    const r = this.db.raw.prepare<[string], ShiftAssignmentRow>('SELECT * FROM shift_assignments WHERE id=?').get(id) as ShiftAssignmentRow | undefined;
    if (!r) throw new NotFoundException(`Shift assignment ${id} not found`);
    return this.mapShiftAssignment(r);
  }

  private mapShiftAssignment(r: ShiftAssignmentRow): ShiftAssignment {
    return {
      id: r.id, staff_id: r.staff_id, shift_template_id: r.shift_template_id,
      date: r.date, start_override: r.start_override, end_override: r.end_override,
      is_week_off: Boolean(r.is_week_off),
      created_at: r.created_at, updated_at: r.updated_at, deviceId: r.device_id,
    };
  }

  // ─── Locations ─────────────────────────────────────────────────────────────

  listLocations(): Location[] {
    const sql = 'SELECT * FROM locations WHERE is_active=1 ORDER BY name';
    return (this.db.raw.prepare<[], LocationRow>(sql).all() as LocationRow[]).map(r => this.mapLocation(r));
  }

  createLocation(input: {
    name: string; latitude: number; longitude: number; radius_meters?: number;
  }, actorId: string): Location {
    const name = requireString(input.name, 'name');
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`
      INSERT INTO locations(id,name,latitude,longitude,radius_meters,is_active,created_at,updated_at,device_id)
      VALUES(?,?,?,?,?,1,?,?,?)`).run(
      id, name, input.latitude, input.longitude,
      input.radius_meters ?? 100, ts, ts, this.db.deviceId,
    );
    return this.getLocation(id);
  }

  private getLocation(id: string): Location {
    const r = this.db.raw.prepare<[string], LocationRow>('SELECT * FROM locations WHERE id=?').get(id) as LocationRow | undefined;
    if (!r) throw new NotFoundException(`Location ${id} not found`);
    return this.mapLocation(r);
  }

  private mapLocation(r: LocationRow): Location {
    return {
      id: r.id, name: r.name, latitude: r.latitude, longitude: r.longitude,
      radius_meters: r.radius_meters, is_active: Boolean(r.is_active),
      created_at: r.created_at, updated_at: r.updated_at, deviceId: r.device_id,
    };
  }

  // ─── QR Codes ─────────────────────────────────────────────────────────────

  listQRCodes(): QRCode[] {
    const sql = 'SELECT * FROM qr_codes WHERE is_active=1 ORDER BY name';
    return (this.db.raw.prepare<[], QRCodeRow>(sql).all() as QRCodeRow[]).map(r => this.mapQRCode(r));
  }

  createQRCode(input: {
    name: string; location_id: string | null;
  }, actorId: string): QRCode {
    const name = requireString(input.name, 'name');
    const id = uid(); const ts = nowIso();
    const token_hash = crypto.createHash('sha256').update(crypto.randomUUID()).digest('hex');
    this.db.raw.prepare(`
      INSERT INTO qr_codes(id,name,token_hash,location_id,is_active,created_at,updated_at,device_id)
      VALUES(?,?,?,?,1,?,?,?)`).run(
      id, name, token_hash, input.location_id ?? null, ts, ts, this.db.deviceId,
    );
    return this.getQRCode(id);
  }

  private getQRCode(id: string): QRCode {
    const r = this.db.raw.prepare<[string], QRCodeRow>('SELECT * FROM qr_codes WHERE id=?').get(id) as QRCodeRow | undefined;
    if (!r) throw new NotFoundException(`QR code ${id} not found`);
    return this.mapQRCode(r);
  }

  private mapQRCode(r: QRCodeRow): QRCode {
    return {
      id: r.id, name: r.name, token_hash: r.token_hash,
      location_id: r.location_id, is_active: Boolean(r.is_active),
      created_at: r.created_at, updated_at: r.updated_at,
      deviceId: r.device_id, last_used_at: r.last_used_at,
    };
  }

  revokeQRCode(id: string, actorId: string): QRCode {
    const qr = this.getQRCode(id);
    this.db.raw.prepare(`UPDATE qr_codes SET is_active=0, updated_at=? WHERE id=?`).run(nowIso(), id);
    return this.getQRCode(id);
  }

  // ─── Punches ─────────────────────────────────────────────────────────────

  listPunches(staffId?: string, from?: string, to?: string): Punch[] {
    let sql = 'SELECT * FROM punches WHERE 1=1'; const params: unknown[] = [];
    if (staffId) { sql += ' AND staff_id=?'; params.push(staffId); }
    if (from) { sql += ' AND created_at>=?'; params.push(from); }
    if (to) { sql += ' AND created_at<=?'; params.push(to); }
    sql += ' ORDER BY created_at DESC';
    const stmt = this.db.raw.prepare(sql) as any;
    return (stmt.all(...params) as PunchRow[]).map(r => this.mapPunch(r));
  }

  createPunch(input: {
    staff_id: string; type: 'check_in' | 'check_out';
    qr_token_hash: string | null; latitude: number | null;
    longitude: number | null; accuracy: number | null;
  }, actorId: string): Punch {
    const id = uid(); const ts = nowIso();
    const staff = this.db.raw.prepare<[string], { name: string }>('SELECT name FROM users WHERE id=?').get(input.staff_id);
    if (!staff) throw new NotFoundException(`Staff ${input.staff_id} not found`);

    const existing = this.db.raw.prepare<[string, string], { n: number }>(
      `SELECT COUNT(*) n FROM punches WHERE staff_id=? AND type=? AND created_at > datetime('now','-5 minutes')`
    ).get(input.staff_id, input.type) as { n: number };
    const is_suspicious = existing.n > 0 ? 1 : 0;

    this.db.raw.prepare(`
      INSERT INTO punches(id,staff_id,type,qr_token_hash,latitude,longitude,accuracy,created_at,device_id,is_suspicious,suspicion_reason)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, input.staff_id, input.type, input.qr_token_hash ?? null,
      input.latitude, input.longitude, input.accuracy, ts, this.db.deviceId,
      is_suspicious,
      is_suspicious ? 'Duplicate punch within 5 minutes' : null,
    );
    return this.getPunch(id);
  }

  private getPunch(id: string): Punch {
    const r = this.db.raw.prepare<[string], PunchRow>('SELECT * FROM punches WHERE id=?').get(id) as PunchRow | undefined;
    if (!r) throw new NotFoundException(`Punch ${id} not found`);
    return this.mapPunch(r);
  }

  private mapPunch(r: PunchRow): Punch {
    return {
      id: r.id, staff_id: r.staff_id, type: r.type as 'check_in' | 'check_out',
      qr_token_hash: r.qr_token_hash,
      latitude: r.latitude, longitude: r.longitude, accuracy: r.accuracy,
      created_at: r.created_at, device_id: r.device_id,
      is_suspicious: Boolean(r.is_suspicious), suspicion_reason: r.suspicion_reason,
    };
  }

  // ─── Overtime ─────────────────────────────────────────────────────────────

  listOvertime(staffId?: string, status?: string): Overtime[] {
    let sql = 'SELECT * FROM overtime WHERE 1=1'; const params: unknown[] = [];
    if (staffId) { sql += ' AND staff_id=?'; params.push(staffId); }
    if (status) { sql += ' AND status=?'; params.push(status); }
    sql += ' ORDER BY start_time DESC';
    const stmt = this.db.raw.prepare(sql) as any;
    return (stmt.all(...params) as OvertimeRow[]).map(r => this.mapOvertime(r));
  }

  createOvertime(input: {
    staff_id: string; start_time: string; end_time: string;
    hours: number; rate_multiplier?: number; amount?: number;
  }, actorId: string): Overtime {
    requireUuid(input.staff_id, 'staff_id');
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`
      INSERT INTO overtime(id,staff_id,start_time,end_time,hours,rate_multiplier,amount,status,created_at,updated_at,device_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, input.staff_id, input.start_time, input.end_time,
      input.hours, input.rate_multiplier ?? 1.0, Math.round(input.hours * (input.rate_multiplier ?? 1) * 100),
      'pending', ts, ts, this.db.deviceId,
    );
    return this.getOvertime(id);
  }

  private getOvertime(id: string): Overtime {
    const r = this.db.raw.prepare<[string], OvertimeRow>('SELECT * FROM overtime WHERE id=?').get(id) as OvertimeRow | undefined;
    if (!r) throw new NotFoundException(`Overtime ${id} not found`);
    return this.mapOvertime(r);
  }

  private mapOvertime(r: OvertimeRow): Overtime {
    return {
      id: r.id, staff_id: r.staff_id, start_time: r.start_time, end_time: r.end_time,
      hours: r.hours, rate_multiplier: r.rate_multiplier, amount: r.amount,
      status: r.status as 'pending' | 'approved' | 'rejected',
      approver_id: r.approver_id, decided_at: r.decided_at,
      created_at: r.created_at, updated_at: r.updated_at, deviceId: r.device_id,
    };
  }

  approveOvertime(id: string, actorId: string): Overtime {
    const ot = this.getOvertime(id);
    if (ot.status !== 'pending') throw new BadRequestException('Overtime already decided');
    this.db.raw.prepare(`
      UPDATE overtime SET status='approved', approver_id=?, decided_at=?, updated_at=? WHERE id=?`
    ).run(actorId, nowIso(), nowIso(), id);
    return this.getOvertime(id);
  }

  // ─── Leave Types ─────────────────────────────────────────────────────────

  listLeaveTypes(): LeaveType[] {
    const sql = 'SELECT * FROM leave_types WHERE is_active=1 ORDER BY name';
    return (this.db.raw.prepare<[], LeaveTypeRow>(sql).all() as LeaveTypeRow[]).map(r => this.mapLeaveType(r));
  }

  createLeaveType(input: {
    name: string; type: 'paid' | 'unpaid' | 'sick' | 'custom';
  }, actorId: string): LeaveType {
    const name = requireString(input.name, 'name');
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`
      INSERT INTO leave_types(id,name,type,is_active,created_at,updated_at,device_id)
      VALUES(?,?,?,1,?,?,?)`).run(
      id, input.name, input.type, ts, ts, this.db.deviceId,
    );
    return this.getLeaveType(id);
  }

  private getLeaveType(id: string): LeaveType {
    const r = this.db.raw.prepare<[string], LeaveTypeRow>('SELECT * FROM leave_types WHERE id=?').get(id) as LeaveTypeRow | undefined;
    if (!r) throw new NotFoundException(`Leave type ${id} not found`);
    return this.mapLeaveType(r);
  }

  private mapLeaveType(r: LeaveTypeRow): LeaveType {
    return {
      id: r.id, name: r.name, type: r.type as 'paid' | 'unpaid' | 'sick' | 'custom',
      is_active: Boolean(r.is_active),
      created_at: r.created_at, updated_at: r.updated_at, deviceId: r.device_id,
    };
  }

  // ─── Manual Attendance ──────────────────────────────────────────────────

  listManualAttendance(staffId?: string): ManualAttendance[] {
    let sql = 'SELECT * FROM manual_attendance WHERE 1=1'; const params: unknown[] = [];
    if (staffId) { sql += ' AND staff_id=?'; params.push(staffId); }
    sql += ' ORDER BY date DESC';
    const stmt = this.db.raw.prepare(sql) as any;
    return stmt.all(...(params as any[])).map((r: ManualAttendanceRow) => this.mapManualAttendance(r));
  }

  createManualAttendance(input: {
    staff_id: string; date: string; type: 'present' | 'half_day' | 'full_day' | 'absent' | 'leave';
    leave_type_id?: string | null; reason?: string | null;
  }, actorId: string): ManualAttendance {
    requireUuid(input.staff_id, 'staff_id');
    requireString(input.date, 'date');
    requireString(input.type, 'type');
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`
      INSERT INTO manual_attendance(id,staff_id,date,type,leave_type_id,reason,created_by,created_at,updated_at,device_id)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
      id, input.staff_id, input.date, input.type,
      input.leave_type_id ?? null, input.reason ?? null, actorId,
      ts, ts, this.db.deviceId,
    );
    return this.getManualAttendance(id);
  }

  private getManualAttendance(id: string): ManualAttendance {
    const r = this.db.raw.prepare<[string], ManualAttendanceRow>('SELECT * FROM manual_attendance WHERE id=?').get(id) as ManualAttendanceRow | undefined;
    if (!r) throw new NotFoundException(`Manual attendance ${id} not found`);
    return this.mapManualAttendance(r);
  }

  private mapManualAttendance(r: ManualAttendanceRow): ManualAttendance {
    return {
      id: r.id, staff_id: r.staff_id, date: r.date,
      type: r.type as 'present' | 'half_day' | 'full_day' | 'absent' | 'leave',
      leave_type_id: r.leave_type_id, reason: r.reason,
      created_by: r.created_by, created_at: r.created_at,
      updated_at: r.updated_at, deviceId: r.device_id,
    };
  }
}