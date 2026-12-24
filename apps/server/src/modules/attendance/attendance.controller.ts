import {
  Controller, Get, Post, Param, Body, Patch, Delete, UseGuards, Query, BadRequestException,
} from '@nestjs/common';
import { JwtAuthGuard, CurrentUser } from '../auth/guards';
import { Perm, PermGuard } from '../access/perm.guard';
import { AttendanceService } from './attendance.service';
import type {
  ShiftTemplate, ShiftAssignment, Location, QRCode, Punch, Overtime,
  LeaveType, ManualAttendance, AttendanceAlert,
  ShiftType,
} from '@restrobill/shared';
import type { JwtPayload } from '../auth/auth.service';

function requireBodyBoolean(v: unknown, def: boolean): boolean { return v === undefined ? def : Boolean(v); }
function requireBodyString(v: unknown, def: string): string {
  if (v === undefined) return def;
  if (typeof v !== 'string') throw new BadRequestException('expected string');
  return v.trim();
}
function requireBodyNumber(v: unknown, def: number): number {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new BadRequestException('expected number');
  return n;
}

@Controller('api/attendance')
@UseGuards(JwtAuthGuard, PermGuard)
export class AttendanceController {
  constructor(private readonly att: AttendanceService) {}

  // ─── Shift Templates ──────────────────────────────────────────────────────

  @Get('shift-templates')
  @Perm('shifts.view')
  listTemplates() {
    return this.att.listTemplates();
  }

  @Post('shift-templates')
  @Perm('shifts.edit')
  createTemplate(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.att.createTemplate({
      name: requireBodyString(b['name'], ''),
      start_time: requireBodyString(b['start_time'], ''),
      end_time: requireBodyString(b['end_time'], ''),
      break_minutes: requireBodyNumber(b['break_minutes'], 0),
      late_grace_minutes: requireBodyNumber(b['late_grace_minutes'], 0),
      early_exit_grace_minutes: requireBodyNumber(b['early_exit_grace_minutes'], 0),
      overnight_allowed: requireBodyBoolean(b['overnight_allowed'], false),
    }, user.sub);
  }

  // ─── Shift Assignments ────────────────────────────────────────────────────

  @Get('shift-assignments')
  @Perm('shifts.view')
  listAssignments(@Query('staff_id') staffId: string | undefined,
    @Query('date') date: string | undefined) {
    return this.att.listAssignments(staffId, date);
  }

  @Post('shift-assignments')
  @Perm('shifts.edit')
  createAssignment(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.att.createAssignment({
      staff_id: requireBodyString(b['staff_id'], ''),
      shift_template_id: requireBodyString(b['shift_template_id'], ''),
      date: requireBodyString(b['date'], ''),
      start_override: b['start_override'] ?? null,
      end_override: b['end_override'] ?? null,
      is_week_off: requireBodyBoolean(b['is_week_off'], false),
      location_id: b['location_id'] ?? null,
    }, user.sub);
  }

  // ─── Locations ────────────────────────────────────────────────────────────

  @Get('locations')
  @Perm('shifts.view')
  listLocations() {
    return this.att.listLocations();
  }

  @Post('locations')
  @Perm('shifts.edit')
  createLocation(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.att.createLocation({
      name: requireBodyString(b['name'], ''),
      latitude: requireBodyNumber(b['latitude'], 0),
      longitude: requireBodyNumber(b['longitude'], 0),
      radius_meters: requireBodyNumber(b['radius_meters'], 100),
    }, user.sub);
  }

  // ─── QR Codes ─────────────────────────────────────────────────────────────

  @Get('qr-codes')
  @Perm('shifts.view')
  listQRCodes() {
    return this.att.listQRCodes();
  }

  @Post('qr-codes')
  @Perm('shifts.edit')
  createQRCode(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.att.createQRCode({
      name: requireBodyString(b['name'], ''),
      location_id: b['location_id'] ?? null,
    }, user.sub);
  }

  @Post('qr-codes/:id/revoke')
  @Perm('shifts.edit')
  revokeQRCode(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.att.revokeQRCode(id, user.sub);
  }

  // ─── Punches ──────────────────────────────────────────────────────────────

  @Get('punches')
  @Perm('attendance.view')
  listPunches(@Query('staff_id') staffId: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined) {
    return this.att.listPunches(staffId, from, to);
  }

  @Post('punches')
  @Perm('attendance.edit')
  createPunch(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.att.createPunch({
      staff_id: requireBodyString(b['staff_id'], ''),
      type: b['type'] as 'check_in' | 'check_out',
      punch_id: b['punch_id'] ?? null,
      qr_token_hash: b['qr_token_hash'] ?? null,
      latitude: b['latitude'] ?? null,
      longitude: b['longitude'] ?? null,
      accuracy: b['accuracy'] ?? null,
      device_id: requireBodyString(b['device_id'], ''),
    }, user.sub);
  }

  // ─── Overtime ─────────────────────────────────────────────────────────────

  @Get('overtime')
  @Perm('attendance.view')
  listOvertime(@Query('staff_id') staffId: string | undefined,
    @Query('status') status: string | undefined) {
    return this.att.listOvertime(staffId, status);
  }

  @Post('overtime')
  @Perm('attendance.edit')
  createOvertime(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.att.createOvertime({
      staff_id: requireBodyString(b['staff_id'], ''),
      start_time: requireBodyString(b['start_time'], ''),
      end_time: requireBodyString(b['end_time'], ''),
      hours: requireBodyNumber(b['hours'], 0),
      rate_multiplier: requireBodyNumber(b['rate_multiplier'], 1.0),
      amount: requireBodyNumber(b['amount'], 0),
    }, user.sub);
  }

  @Post('overtime/:id/approve')
  @Perm('attendance.approve')
  approveOvertime(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.att.approveOvertime(id, user.sub);
  }

  @Get('overtime/hours')
  @Perm('attendance.report')
  overtimeByHours(@Query('staff_id') staffId: string,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined) {
    return this.att.overtimeByHours(requireBodyString(staffId, ''), from, to);
  }

  @Get('overtime/day')
  @Perm('attendance.report')
  overtimeByDay(@Query('staff_id') staffId: string,
    @Query('date') date: string) {
    return this.att.overtimeByDay(requireBodyString(staffId, ''), requireBodyString(date, ''));
  }

  // ─── Leave Types ──────────────────────────────────────────────────────────

  @Get('leave-types')
  @Perm('attendance.view')
  listLeaveTypes() {
    return this.att.listLeaveTypes();
  }

  @Post('leave-types')
  @Perm('shifts.edit')
  createLeaveType(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.att.createLeaveType({
      name: requireBodyString(b['name'], ''),
      type: b['type'] as 'paid' | 'unpaid' | 'sick' | 'custom',
    }, user.sub);
  }

  // ─── Manual Attendance ────────────────────────────────────────────────────

  @Get('manual-attendance')
  @Perm('attendance.view')
  listManualAttendance(@Query('staff_id') staffId: string | undefined) {
    return this.att.listManualAttendance(staffId);
  }

  @Post('manual-attendance')
  @Perm('attendance.edit')
  createManualAttendance(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.att.createManualAttendance({
      staff_id: requireBodyString(b['staff_id'], ''),
      date: requireBodyString(b['date'], ''),
      type: b['type'] as 'present' | 'half_day' | 'full_day' | 'absent' | 'leave',
      leave_type_id: b['leave_type_id'] ?? null,
      reason: b['reason'] ?? null,
    }, user.sub);
  }

  // ─── Attendance Alerts ──────────────────────────────────────────────────

  @Get('alerts')
  @Perm('attendance.alerts')
  listAlerts(@Query('staff_id') staffId: string | undefined,
    @Query('status') status: string | undefined) {
    return this.att.listAlerts(staffId, status);
  }

  @Post('alerts/:id/respond')
  @Perm('attendance.alerts')
  respondToAlert(@Param('id') id: string, @Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.att.respondToAlert(
      id,
      b['resolution'] as 'punch_out' | 'official_work',
      b['reason'] ?? null,
      user.sub,
    );
  }
}