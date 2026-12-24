import {
  Injectable, Logger, ForbiddenException, NotFoundException, BadRequestException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import Database from 'better-sqlite3';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import type {
  ShiftTemplate, ShiftAssignment, Location, QRCode, Punch, Overtime,
  LeaveType, ManualAttendance, AttendanceAlert,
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
  is_week_off: number; location_id: string | null;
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
  client_punch_id: string | null;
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

interface AttendanceAlertRow {
  id: string; staff_id: string; punch_id: string;
  type: string; status: string;
  resolution: string | null; reason: string | null;
  created_at: string; resolved_at: string | null;
  resolved_by: string | null; device_id: string;
}

interface SettingsRow {
  attendance_accuracy_meters: number;
  attendance_gps_required: number;
  overtime_approval_required: number;
  whatsapp_on_shift_change: number;
}

/** Haversine distance in meters between two lat/lon points. */
function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000; // earth radius in meters
  const toRad = (d: number) => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name);

  constructor(private readonly db: DatabaseService, private readonly events: EventsService) {}

  // ─── helpers ──────────────────────────────────────────────────────────────

  private getSettings(): SettingsRow {
    const r = this.db.raw.prepare<[], SettingsRow>(
      'SELECT attendance_accuracy_meters, attendance_gps_required, overtime_approval_required, whatsapp_on_shift_change FROM restaurant_settings WHERE id=1'
    ).get() as SettingsRow | undefined;
    if (!r) {
      return { attendance_accuracy_meters: 100, attendance_gps_required: 1, overtime_approval_required: 1, whatsapp_on_shift_change: 0 };
    }
    return r;
  }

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
    is_week_off?: boolean; location_id?: string | null;
  }, actorId: string): ShiftAssignment {
    requireUuid(input.staff_id, 'staff_id');
    requireUuid(input.shift_template_id, 'shift_template_id');
    requireString(input.date, 'date');
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`
      INSERT INTO shift_assignments(id,staff_id,shift_template_id,date,start_override,end_override,is_week_off,location_id,created_at,updated_at,device_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, input.staff_id, input.shift_template_id, input.date,
      input.start_override ?? null, input.end_override ?? null,
      input.is_week_off ? 1 : 0, input.location_id ?? null,
      ts, ts, this.db.deviceId,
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
      is_week_off: Boolean(r.is_week_off), location_id: r.location_id,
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
    const sql = 'SELECT * FROM qr_codes ORDER BY name';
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

  /** Look up a QR code by its hashed token. Returns null when not found. */
  private findQRCodeByToken(token_hash: string): QRCodeRow | undefined {
    return this.db.raw.prepare<[string], QRCodeRow>(
      'SELECT * FROM qr_codes WHERE token_hash = ?'
    ).get(token_hash) as QRCodeRow | undefined;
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
    return stmt.all(...(params as any[])).map((r: PunchRow) => this.mapPunch(r));
  }

  /**
   * Create a punch. The phone supplies a stable `punch_id` so a retry or
   * emergency hand-back never creates two records for the same event.
   *
   * Validation (all must pass or a 400 is thrown):
   *   1. staff exists
   *   2. if punch_id already used → return the existing punch (idempotent retry)
   *   3. if qr_token_hash given → QR code exists, is_active=1, has a location
   *   4. GPS (if given) must be inside the QR's location radius (haversine)
   *   5. accuracy (if given) must be <= attendance_accuracy_meters (default 100 m)
   *   6. no same-type punch by this staff within 5 minutes (double punch)
   *
   * Suspicious flags (reasons are saved, punch is still created unless a hard reject above):
   *   • poor accuracy accepted (accuracy > 0 but close to the limit)
   *   • new device for this staff member
   *   • same device used by a different staff member
   *   • location jump (far from this staff's last punch)
   *   • far from roster (not near the staff's assigned shift location)
   */
  createPunch(input: {
    staff_id: string; type: 'check_in' | 'check_out';
    punch_id?: string | null;
    qr_token_hash: string | null; latitude: number | null;
    longitude: number | null; accuracy: number | null;
    device_id: string;
  }, actorId: string): Punch {
    const staffId = requireUuid(input.staff_id, 'staff_id');
    const type = requireString(input.type, 'type') as 'check_in' | 'check_out';
    const clientPunchId = input.punch_id ?? null;
    const deviceId = requireString(input.device_id, 'device_id');

    // staff exists
    const staff = this.db.raw.prepare<[string], { id: string; name: string }>(
      'SELECT id, name FROM users WHERE id=?'
    ).get(staffId);
    if (!staff) throw new NotFoundException(`Staff ${staffId} not found`);

    // idempotent: same client punch_id already used → return the existing punch
    if (clientPunchId) {
      const existing = this.db.raw.prepare<[string], { id: string }>(
        'SELECT id FROM punches WHERE client_punch_id = ?'
      ).get(clientPunchId) as { id: string } | undefined;
      if (existing) return this.getPunch(existing.id);
    }

    const id = clientPunchId ?? uid();
    const ts = nowIso();

    // ─── QR code validation ──────────────────────────────────────────────
    let qr: QRCodeRow | undefined;
    let loc: LocationRow | undefined;
    let distanceMeters: number | null = null;
    let outsideRadius = false;
    const suspicionReasons: string[] = [];

    if (input.qr_token_hash) {
      qr = this.findQRCodeByToken(input.qr_token_hash);
      if (!qr) throw new BadRequestException('QR code not found');
      if (!qr.is_active) throw new BadRequestException('QR code has been revoked');
      if (!qr.location_id) throw new BadRequestException('QR code is not linked to a location');

      loc = this.db.raw.prepare<[string], LocationRow>(
        'SELECT * FROM locations WHERE id=?'
      ).get(qr.location_id) as LocationRow | undefined;
      if (!loc) throw new BadRequestException('QR code location not found');

      // GPS inside location radius (haversine)
      if (input.latitude != null && input.longitude != null) {
        distanceMeters = haversineMeters(
          input.latitude, input.longitude,
          loc.latitude, loc.longitude,
        );
        outsideRadius = distanceMeters > loc.radius_meters;
      } else if (this.getSettings().attendance_gps_required) {
        throw new BadRequestException('GPS location is required for check-in');
      }
    }

    // ─── Accuracy check ─────────────────────────────────────────────────
    const settings = this.getSettings();
    const maxAccuracy = settings.attendance_accuracy_meters;
    if (input.accuracy != null && input.accuracy > maxAccuracy) {
      throw new BadRequestException(
        `GPS accuracy ${Math.round(input.accuracy)} m is worse than the allowed ${maxAccuracy} m`
      );
    }
    if (input.accuracy != null && input.accuracy > maxAccuracy * 0.5) {
      suspicionReasons.push(`poor accuracy ${Math.round(input.accuracy)} m`);
    }

    // ─── Double punch check (same type within 5 minutes) ────────────────
    const recent = this.db.raw.prepare<[string, string], { n: number }>(
      `SELECT COUNT(*) n FROM punches WHERE staff_id=? AND type=? AND created_at > datetime('now','-5 minutes')`
    ).get(staffId, type) as { n: number };
    if (recent.n > 0) {
      throw new BadRequestException(`A ${type} punch was already recorded less than 5 minutes ago`);
    }

    // ─── Left-the-radius alert ────────────────────────────────────────────
    // If the punch is outside the QR location's radius and the staff already
    // has an active check-in (no matching check-out), raise an alert instead
    // of rejecting. If there is no active check-in, reject as before.
    let alertPunchId: string | null = null;
    if (outsideRadius && loc) {
      const activeCheckIn = this.db.raw.prepare<[string], { id: string } | undefined>(
        `SELECT p.id FROM punches p
         WHERE p.staff_id=? AND p.type='check_in'
           AND NOT EXISTS (SELECT 1 FROM punches p2 WHERE p2.staff_id=p.staff_id AND p2.type='check_out' AND p2.created_at>p.created_at)
         ORDER BY p.created_at DESC LIMIT 1`
      ).get(staffId) as { id: string } | undefined;
      if (!activeCheckIn) {
        throw new BadRequestException(
          `You are ${Math.round(distanceMeters ?? 0)} m from ${loc.name}, outside the ${loc.radius_meters} m check-in radius`
        );
      }
      alertPunchId = activeCheckIn.id;
    }

    // ─── Suspicious: new device for this staff ──────────────────────────
    const priorDevice = this.db.raw.prepare<[string, string], { device_id: string } | undefined>(
      `SELECT device_id FROM punches WHERE staff_id=? AND device_id <> ? ORDER BY created_at DESC LIMIT 1`
    ).get(staffId, deviceId) as { device_id: string } | undefined;
    const deviceCount = this.db.raw.prepare<[string, string], { n: number }>(
      `SELECT COUNT(*) n FROM punches WHERE staff_id=? AND device_id=?`
    ).get(staffId, deviceId) as { n: number };
    if (deviceCount.n === 0) {
      suspicionReasons.push(`new device ${deviceId}`);
    }

    // ─── Suspicious: same device used by another staff member ────────────
    const otherStaff = this.db.raw.prepare<[string, string], { id: string } | undefined>(
      `SELECT staff_id FROM punches WHERE device_id=? AND staff_id <> ? ORDER BY created_at DESC LIMIT 1`
    ).get(deviceId, staffId) as { staff_id: string } | undefined;
    if (otherStaff) {
      suspicionReasons.push(`device shared with staff ${otherStaff.staff_id}`);
    }

    // ─── Suspicious: location jump (far from last punch) ────────────────
    if (input.latitude != null && input.longitude != null) {
      const lastPunch = this.db.raw.prepare<[string], { latitude: number; longitude: number } | undefined>(
        `SELECT latitude, longitude FROM punches WHERE staff_id=? AND latitude IS NOT NULL AND longitude IS NOT NULL
         ORDER BY created_at DESC LIMIT 1`
      ).get(staffId) as { latitude: number; longitude: number } | undefined;
      if (lastPunch) {
        const jump = haversineMeters(
          input.latitude, input.longitude,
          lastPunch.latitude, lastPunch.longitude,
        );
        if (jump > 5000) { // more than 5 km since last punch
          suspicionReasons.push(`location jump ${Math.round(jump)} m`);
        }
      }
    }

    // ─── Suspicious: far from roster (not near assigned shift location) ────
    if (input.latitude != null && input.longitude != null) {
      const roster = this.db.raw.prepare<[string, string], { latitude: number; longitude: number } | undefined>(
        `SELECT l.latitude, l.longitude FROM shift_assignments sa
         JOIN locations l ON l.id = sa.location_id
         WHERE sa.staff_id=? AND sa.date=? AND sa.is_week_off=0
         ORDER BY sa.date DESC LIMIT 1`
      ).get(staffId, ts.slice(0, 10)) as { latitude: number; longitude: number } | undefined;
      if (roster) {
        const fromRoster = haversineMeters(
          input.latitude, input.longitude,
          roster.latitude, roster.longitude,
        );
        if (fromRoster > 500) {
          suspicionReasons.push(`far from roster ${Math.round(fromRoster)} m`);
        }
      }
    }

    const is_suspicious = suspicionReasons.length > 0 ? 1 : 0;

    this.db.raw.prepare(`
      INSERT INTO punches(id,staff_id,type,qr_token_hash,latitude,longitude,accuracy,created_at,device_id,client_punch_id,is_suspicious,suspicion_reason)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, staffId, type,
      input.qr_token_hash ?? null,
      input.latitude, input.longitude, input.accuracy,
      ts, deviceId, clientPunchId,
      is_suspicious,
      suspicionReasons.join('; ') || null,
    );

    // ─── Left-the-radius alert ────────────────────────────────────────────
    if (alertPunchId) {
      this.db.raw.prepare(`
        INSERT INTO attendance_alerts(id,staff_id,punch_id,type,status,resolution,reason,created_at,device_id)
        VALUES(?,?,?,'outside_radius','pending',null,null,?,?)`).run(
        uid(), staffId, alertPunchId, ts, deviceId,
      );
    }

    // log device, accuracy, time
    this.logger.log(
      `Punch ${type} staff=${staffId} device=${deviceId} accuracy=${input.accuracy ?? 'n/a'}m time=${ts}`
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
      created_at: r.created_at, device_id: r.device_id, client_punch_id: r.client_punch_id,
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
    return stmt.all(...(params as any[])).map((r: OvertimeRow) => this.mapOvertime(r));
  }

  createOvertime(input: {
    staff_id: string; start_time: string; end_time: string;
    hours: number; rate_multiplier?: number; amount?: number;
  }, actorId: string): Overtime {
    requireUuid(input.staff_id, 'staff_id');
    const settings = this.getSettings();
    const id = uid(); const ts = nowIso();
    const status = settings.overtime_approval_required ? 'pending' : 'approved';
    const decidedAt = settings.overtime_approval_required ? null : ts;
    this.db.raw.prepare(`
      INSERT INTO overtime(id,staff_id,start_time,end_time,hours,rate_multiplier,amount,status,approver_id,decided_at,created_at,updated_at,device_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, input.staff_id, input.start_time, input.end_time,
      input.hours, input.rate_multiplier ?? 1.0, Math.round(input.hours * (input.rate_multiplier ?? 1) * 100),
      status, settings.overtime_approval_required ? null : actorId, decidedAt,
      ts, ts, this.db.deviceId,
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

  // ─── Overtime by hours and by day ────────────────────────────────────────

  overtimeByHours(staffId: string, from?: string, to?: string): { hours: number; count: number } {
    let sql = 'SELECT COALESCE(SUM(hours),0) h, COUNT(*) c FROM overtime WHERE staff_id=? AND status=\'approved\'';
    const params: unknown[] = [staffId];
    if (from) { sql += ' AND start_time>=?'; params.push(from); }
    if (to) { sql += ' AND end_time<=?'; params.push(to); }
    const r = this.db.raw.prepare(sql) as any;
    const row = r.get(...(params as any[])) as { h: number; c: number };
    return { hours: row.h, count: row.c };
  }

  overtimeByDay(staffId: string, date: string): { hours: number; count: number } {
    const r = this.db.raw.prepare<[string, string], { h: number; c: number }>(
      `SELECT COALESCE(SUM(hours),0) h, COUNT(*) c FROM overtime WHERE staff_id=? AND date(start_time)=? AND status='approved'`
    ).get(staffId, date) as { h: number; c: number };
    return { hours: r.h, count: r.c };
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

  /**
   * Create or edit a manual attendance record. The original punch (if any)
   * is left untouched; an audit line is written recording the change.
   */
  createManualAttendance(input: {
    staff_id: string; date: string; type: 'present' | 'half_day' | 'full_day' | 'absent' | 'leave';
    leave_type_id?: string | null; reason?: string | null;
  }, actorId: string): ManualAttendance {
    requireUuid(input.staff_id, 'staff_id');
    requireString(input.date, 'date');
    requireString(input.type, 'type');
    const ts = nowIso();

    // check for an existing record for this staff+date (an edit)
    const existing = this.db.raw.prepare<[string, string], { id: string } | undefined>(
      'SELECT id FROM manual_attendance WHERE staff_id=? AND date=?'
    ).get(input.staff_id, input.date) as { id: string } | undefined;

    const id = existing?.id ?? uid();
    const beforeJson = existing ? JSON.stringify(this.getManualAttendance(existing.id)) : null;

    if (existing) {
      this.db.raw.prepare(`
        UPDATE manual_attendance SET type=?, leave_type_id=?, reason=?, updated_at=?, device_id=? WHERE id=?`
      ).run(
        input.type, input.leave_type_id ?? null, input.reason ?? null, ts, this.db.deviceId, id,
      );
    } else {
      this.db.raw.prepare(`
        INSERT INTO manual_attendance(id,staff_id,date,type,leave_type_id,reason,created_by,created_at,updated_at,device_id)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
        id, input.staff_id, input.date, input.type,
        input.leave_type_id ?? null, input.reason ?? null, actorId,
        ts, ts, this.db.deviceId,
      );
    }

    // write an audit line (original punch is not modified)
    this.db.raw.prepare(`
      INSERT INTO audit_log(id,at,user_id,action,entity,entity_id,summary,before_json,after_json,reason,device_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      uid(), ts, actorId,
      existing ? 'manual_attendance.edit' : 'manual_attendance.create',
      'manual_attendance', id,
      `Manual attendance ${existing ? 'edited' : 'created'} for ${input.staff_id} on ${input.date}: ${input.type}`,
      beforeJson,
      JSON.stringify({ staff_id: input.staff_id, date: input.date, type: input.type, leave_type_id: input.leave_type_id, reason: input.reason }),
      input.reason ?? null,
      this.db.deviceId,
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

  // ─── Attendance Alerts ──────────────────────────────────────────────────

  listAlerts(staffId?: string, status?: string): AttendanceAlert[] {
    let sql = 'SELECT * FROM attendance_alerts WHERE 1=1'; const params: unknown[] = [];
    if (staffId) { sql += ' AND staff_id=?'; params.push(staffId); }
    if (status) { sql += ' AND status=?'; params.push(status); }
    sql += ' ORDER BY created_at DESC';
    const stmt = this.db.raw.prepare(sql) as any;
    return stmt.all(...(params as any[])).map((r: AttendanceAlertRow) => this.mapAlert(r));
  }

  private getAlert(id: string): AttendanceAlert {
    const r = this.db.raw.prepare<[string], AttendanceAlertRow>('SELECT * FROM attendance_alerts WHERE id=?').get(id) as AttendanceAlertRow | undefined;
    if (!r) throw new NotFoundException(`Attendance alert ${id} not found`);
    return this.mapAlert(r);
  }

  private mapAlert(r: AttendanceAlertRow): AttendanceAlert {
    return {
      id: r.id, staff_id: r.staff_id, punch_id: r.punch_id,
      type: r.type as 'outside_radius',
      status: r.status as 'pending' | 'resolved',
      resolution: r.resolution as 'punch_out' | 'official_work' | null,
      reason: r.reason,
      created_at: r.created_at,
      resolved_at: r.resolved_at,
      resolved_by: r.resolved_by,
      deviceId: r.device_id,
    };
  }

  /**
   * Respond to an attendance alert.
   *   resolution='punch_out'   → resolved immediately, no approval needed
   *   resolution='official_work'
   *     • actor is the staff member → status stays 'pending', needs admin approval
   *     • actor is an admin         → status='resolved', final
   */
  respondToAlert(id: string, resolution: 'punch_out' | 'official_work', reason: string | null, actorId: string): AttendanceAlert {
    const alert = this.getAlert(id);
    if (alert.status !== 'pending') throw new BadRequestException('Alert already resolved');

    // actor is the staff member the alert belongs to?
    const isStaffMember = alert.staff_id === actorId;
    // actor is an admin user (role === 'admin' means owner)?
    const actor = this.db.raw.prepare<[string], { role: string; role_id: string } | undefined>(
      'SELECT role, role_id FROM users WHERE id=?'
    ).get(actorId) as { role: string; role_id: string } | undefined;
    const isAdmin = actor && (actor.role === 'admin' || actor.role_id === 'role-owner');

    const now = nowIso();
    let status: 'pending' | 'resolved';

    if (resolution === 'punch_out') {
      status = 'resolved';
    } else if (resolution === 'official_work') {
      if (isAdmin) {
        status = 'resolved'; // admin decision is final
      } else if (isStaffMember) {
        status = 'pending'; // staff request needs admin approval
      } else {
        throw new ForbiddenException('Only the staff member or an admin can resolve this alert');
      }
    } else {
      throw new BadRequestException('Invalid resolution');
    }

    this.db.raw.prepare(`
      UPDATE attendance_alerts
      SET status=?, resolution=?, reason=COALESCE(?, reason), resolved_at=?, resolved_by=?, device_id=?
      WHERE id=?`
    ).run(status, resolution, reason, status === 'resolved' ? now : null, actorId, this.db.deviceId, id);

    // audit line
    this.db.raw.prepare(`
      INSERT INTO audit_log(id,at,user_id,action,entity,entity_id,summary,before_json,after_json,reason,device_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      uid(), now, actorId,
      'attendance_alert.respond',
      'attendance_alert', id,
      `Alert ${id} resolved as ${resolution} (${status})`,
      JSON.stringify({ status: alert.status, resolution: alert.resolution, reason: alert.reason }),
      JSON.stringify({ status, resolution, reason }),
      reason ?? null,
      this.db.deviceId,
    );

    return this.getAlert(id);
  }
}