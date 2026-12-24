import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { attendance, settings } from '../../lib/api';
import type {
  ShiftTemplate, ShiftAssignment, Location, QRCode, Punch, Overtime,
  LeaveType, ManualAttendance, AttendanceAlert,
} from '@restrobill/shared';
import { Button, Input, Badge, Modal } from '../../components';
import { useCan } from '../../lib/permissions';

export default function AttendancePage() {
  const qc = useQueryClient();
  const can = useCan();
  const [tab, setTab] = useState<'dashboard'|'locations'|'shifts'|'qr'|'alerts'|'manual'|'punches'|'settings'>('dashboard');

  const nav = (label: string, t: typeof tab, active: boolean, perm?: string) => {
    if (perm && !can(perm)) return null;
    return (
      <button onClick={() => setTab(t)} className={`px-3 py-2 rounded-lg text-sm font-medium transition ${active ? 'bg-brand-50 text-brand-700 border border-brand-200' : 'text-gray-600 hover:bg-gray-100'}`}>
        {label}
      </button>
    );
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Staff Shifts &amp; Attendance</h1>
      </div>

      {/* Quick navigation */}
      <section className="bg-white rounded-xl border p-4">
        <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider mb-3">Quick actions</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {nav('Dashboard', 'dashboard', tab === 'dashboard')}
          {nav('Locations', 'locations', tab === 'locations', 'shifts.view')}
          {nav('Shift templates', 'shifts', tab === 'shifts', 'shifts.view')}
          {nav('QR codes', 'qr', tab === 'qr', 'shifts.view')}
          {nav('Alerts', 'alerts', tab === 'alerts', 'attendance.alerts')}
          {nav('Manual attendance', 'manual', tab === 'manual', 'attendance.edit')}
          {nav('Punches', 'punches', tab === 'punches', 'attendance.view')}
          {nav('Settings', 'settings', tab === 'settings', 'settings.general')}
        </div>
      </section>

      {tab === 'dashboard' && <DashboardCard qc={qc} setTab={setTab} />}
      {tab === 'locations' && <LocationsCard qc={qc} />}
      {tab === 'shifts' && <ShiftsCard qc={qc} />}
      {tab === 'qr' && <QRCodesCard qc={qc} />}
      {tab === 'alerts' && <AlertsCard qc={qc} />}
      {tab === 'manual' && <ManualAttendanceCard qc={qc} />}
      {tab === 'punches' && <PunchesCard qc={qc} />}
      {tab === 'settings' && <SettingsCard qc={qc} />}
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// Dashboard
// ═════════════════════════════════════════════════════════════════════════════

function DashboardCard({ qc, setTab }: { qc: ReturnType<typeof useQueryClient>; setTab: any }) {
  const { data: alerts = [], isLoading } = useQuery({ queryKey: ['attendance-alerts-dash'], queryFn: () => attendance.listAlerts(undefined, 'pending') });
  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">Pending alerts</h2>
      </div>
      <div className="bg-white rounded-xl border divide-y">
        {alerts.length === 0 ? (
          <div className="p-6 text-gray-500 text-center">No pending attendance alerts.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr><th className="text-left p-3">Staff</th><th className="text-left p-3">Punch</th><th className="text-left p-3">Type</th><th className="text-left p-3">Created</th><th className="text-right p-3">Action</th></tr>
              </thead>
              <tbody className="divide-y">
                {alerts.map((a) => (
                  <tr key={a.id} className="hover:bg-gray-50">
                    <td className="p-3 font-medium">{a.staff_id}</td>
                    <td className="p-3 text-gray-600">{a.punch_id}</td>
                    <td className="p-3 text-gray-600">{a.type}</td>
                    <td className="p-3 text-gray-600 text-sm">{a.created_at.slice(0,16)}</td>
                    <td className="p-3 text-right"><Button variant="ghost" size="sm" onClick={() => setTab('alerts')}>Open</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// Locations
// ═════════════════════════════════════════════════════════════════════════════

function LocationsCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const can = useCan();
  const { data: locations = [], isLoading } = useQuery({ queryKey: ['attendance-locations'], queryFn: () => attendance.listLocations() });
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', latitude: '', longitude: '', radius_meters: '100' });
  const [delId, setDelId] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => attendance.createLocation({
      name: form.name,
      latitude: Number(form.latitude),
      longitude: Number(form.longitude),
      radius_meters: Number(form.radius_meters),
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['attendance-locations'] }); setOpen(false); toast.success('Location created'); },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: () => attendance.deleteLocation(delId!),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['attendance-locations'] }); setDelId(null); toast.success('Location removed'); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">Locations</h2>
        {can('shifts.edit') && <Button onClick={() => { setForm({ name: '', latitude: '', longitude: '', radius_meters: '100' }); setOpen(true); }}>+ Add Location</Button>}
      </div>
      <div className="bg-white rounded-xl border divide-y">
        {locations.length === 0 ? (
          <div className="p-6 text-gray-500 text-center">No locations yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr><th className="text-left p-3">Name</th><th className="text-right p-3">Latitude</th><th className="text-right p-3">Longitude</th><th className="text-right p-3">Radius (m)</th><th className="text-left p-3">Active</th><th className="text-right p-3">Action</th></tr>
              </thead>
              <tbody className="divide-y">
                {locations.map((l) => (
                  <tr key={l.id} className="hover:bg-gray-50">
                    <td className="p-3 font-medium">{l.name}</td>
                    <td className="p-3 text-right text-gray-600">{l.latitude}</td>
                    <td className="p-3 text-right text-gray-600">{l.longitude}</td>
                    <td className="p-3 text-right text-gray-600">{l.radius_meters}</td>
                    <td className="p-3"><Badge variant={l.is_active ? 'green' : 'gray'}>{l.is_active ? 'Active' : 'Inactive'}</Badge></td>
                    <td className="p-3 text-right">
                      {can('shifts.edit') && <Button variant="ghost" size="sm" onClick={() => { setDelId(l.id); }}>Remove</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Add location">
        <div className="space-y-4">
          <Input label="Location name" value={form.name} onChange={(e) => setForm({...form, name: e.target.value})} />
          <div className="grid grid-cols-3 gap-3">
            <Input label="Latitude" type="number" step="any" value={form.latitude} onChange={(e) => setForm({...form, latitude: e.target.value})} />
            <Input label="Longitude" type="number" step="any" value={form.longitude} onChange={(e) => setForm({...form, longitude: e.target.value})} />
            <Input label="Radius (m)" type="number" value={form.radius_meters} onChange={(e) => setForm({...form, radius_meters: e.target.value})} />
          </div>
          <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>Create location</Button>
        </div>
      </Modal>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// Shift templates
// ═════════════════════════════════════════════════════════════════════════════

function ShiftsCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const can = useCan();
  const { data: templates = [], isLoading } = useQuery({ queryKey: ['attendance-templates'], queryFn: () => attendance.listTemplates() });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', start_time: '09:00', end_time: '17:00', break_minutes: '30', late_grace_minutes: '0', early_exit_grace_minutes: '0', overnight_allowed: false });
  const create = useMutation({
    mutationFn: () => attendance.createTemplate({
      name: form.name,
      start_time: form.start_time,
      end_time: form.end_time,
      break_minutes: Number(form.break_minutes),
      late_grace_minutes: Number(form.late_grace_minutes),
      early_exit_grace_minutes: Number(form.early_exit_grace_minutes),
      overnight_allowed: form.overnight_allowed,
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['attendance-templates'] }); setOpen(false); toast.success('Shift template created'); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">Shift templates</h2>
        {can('shifts.edit') && <Button onClick={() => { setForm({ name: '', start_time: '09:00', end_time: '17:00', break_minutes: '30', late_grace_minutes: '0', early_exit_grace_minutes: '0', overnight_allowed: false }); setOpen(true); }}>+ Add Shift Template</Button>}
      </div>
      <div className="bg-white rounded-xl border divide-y">
        {templates.length === 0 ? (
          <div className="p-6 text-gray-500 text-center">No shift templates yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr><th className="text-left p-3">Name</th><th className="text-left p-3">Start</th><th className="text-left p-3">End</th><th className="text-right p-3">Break (min)</th><th className="text-right p-3">Late grace (min)</th><th className="text-right p-3">Early exit (min)</th><th className="text-left p-3">Overnight</th></tr>
              </thead>
              <tbody className="divide-y">
                {templates.map((t) => (
                  <tr key={t.id} className="hover:bg-gray-50">
                    <td className="p-3 font-medium">{t.name}</td>
                    <td className="p-3 text-gray-600">{t.start_time}</td>
                    <td className="p-3 text-gray-600">{t.end_time}</td>
                    <td className="p-3 text-right text-gray-600">{t.break_minutes}</td>
                    <td className="p-3 text-right text-gray-600">{t.late_grace_minutes}</td>
                    <td className="p-3 text-right text-gray-600">{t.early_exit_grace_minutes}</td>
                    <td className="p-3"><Badge variant={t.overnight_allowed ? 'blue' : 'gray'}>{t.overnight_allowed ? 'Yes' : 'No'}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Add shift template">
        <div className="space-y-4">
          <Input label="Template name" value={form.name} onChange={(e) => setForm({...form, name: e.target.value})} />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Start time" type="time" value={form.start_time} onChange={(e) => setForm({...form, start_time: e.target.value})} />
            <Input label="End time" type="time" value={form.end_time} onChange={(e) => setForm({...form, end_time: e.target.value})} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Input label="Break (min)" type="number" value={form.break_minutes} onChange={(e) => setForm({...form, break_minutes: e.target.value})} />
            <Input label="Late grace (min)" type="number" value={form.late_grace_minutes} onChange={(e) => setForm({...form, late_grace_minutes: e.target.value})} />
            <Input label="Early exit grace (min)" type="number" value={form.early_exit_grace_minutes} onChange={(e) => setForm({...form, early_exit_grace_minutes: e.target.value})} />
          </div>
          <label className="flex items-center gap-2"><input type="checkbox" checked={form.overnight_allowed} onChange={(e) => setForm({...form, overnight_allowed: e.target.checked})} /> Overnight shift allowed</label>
          <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>Create shift template</Button>
        </div>
      </Modal>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// QR codes
// ═════════════════════════════════════════════════════════════════════════════

function QRCodesCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const can = useCan();
  const { data: qrCodes = [], isLoading } = useQuery({ queryKey: ['attendance-qr-codes'], queryFn: () => attendance.listQRCodes() });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', location_id: '' as string | null });
  const [revoking, setRevoking] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => attendance.createQRCode({ name: form.name, location_id: form.location_id ?? null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['attendance-qr-codes'] }); setOpen(false); toast.success('QR code created'); },
    onError: (e: Error) => toast.error(e.message),
  });
  const revoke = useMutation({
    mutationFn: () => attendance.revokeQRCode(revoking!),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['attendance-qr-codes'] }); setRevoking(null); toast.success('QR code revoked'); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">QR codes</h2>
        {can('shifts.edit') && <Button onClick={() => { setForm({ name: '', location_id: null }); setOpen(true); }}>+ Generate QR Code</Button>}
      </div>
      <div className="bg-white rounded-xl border divide-y">
        {qrCodes.length === 0 ? (
          <div className="p-6 text-gray-500 text-center">No QR codes yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr><th className="text-left p-3">Name</th><th className="text-left p-3">Location</th><th className="text-left p-3">Created</th><th className="text-left p-3">Last used</th><th className="text-left p-3">Status</th><th className="text-right p-3">Action</th></tr>
              </thead>
              <tbody className="divide-y">
                {qrCodes.map((q) => (
                  <tr key={q.id} className="hover:bg-gray-50">
                    <td className="p-3 font-medium">{q.name}</td>
                    <td className="p-3 text-gray-600">{q.location_id ?? '—'}</td>
                    <td className="p-3 text-gray-600 text-sm">{q.created_at.slice(0,16)}</td>
                    <td className="p-3 text-gray-600 text-sm">{q.last_used_at ? q.last_used_at.slice(0,16) : '—'}</td>
                    <td className="p-3"><Badge variant={q.is_active ? 'green' : 'red'}>{q.is_active ? 'Active' : 'Revoked'}</Badge></td>
                    <td className="p-3 text-right">
                      {q.is_active && can('shifts.edit') && <Button variant="danger" size="sm" onClick={() => { setRevoking(q.id); revoke.mutate(); }}>Revoke</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Generate QR code">
        <div className="space-y-4">
          <Input label="QR code name" value={form.name} onChange={(e) => setForm({...form, name: e.target.value})} />
          <Input label="Location (optional)" value={form.location_id ?? ''} onChange={(e) => setForm({...form, location_id: e.target.value || null})} />
          <p className="text-xs text-gray-500">Scan this QR from the staff phone to check in/out at this location.</p>
          <Button className="w-full" data-testid="generate-qr-button" onClick={() => create.mutate()} loading={create.isPending}>Generate QR code</Button>
        </div>
      </Modal>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// Alerts & approvals
// ═════════════════════════════════════════════════════════════════════════════

function AlertsCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const can = useCan();
  const { data: alerts = [], isLoading } = useQuery({ queryKey: ['attendance-alerts'], queryFn: () => attendance.listAlerts() });
  const [responding, setResponding] = useState<string | null>(null);
  const [resolution, setResolution] = useState<'punch_out' | 'official_work' | null>(null);
  const [reason, setReason] = useState('');
  const [alertId, setAlertId] = useState<string | null>(null);

  const respond = useMutation({
    mutationFn: () => attendance.respondToAlert(alertId!, resolution!, reason || null),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['attendance-alerts'] }); setResponding(null); setAlertId(null); setResolution(null); setReason(''); toast.success('Alert resolved'); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold text-gray-900">Attendance alerts &amp; approvals</h2>
      <div className="bg-white rounded-xl border divide-y">
        {alerts.length === 0 ? (
          <div className="p-6 text-gray-500 text-center">No attendance alerts.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr><th className="text-left p-3">Staff</th><th className="text-left p-3">Punch</th><th className="text-left p-3">Type</th><th className="text-left p-3">Status</th><th className="text-left p-3">Resolution</th><th className="text-left p-3">Reason</th><th className="text-left p-3">Created</th><th className="text-right p-3">Action</th></tr>
              </thead>
              <tbody className="divide-y">
                {alerts.map((a) => (
                  <tr key={a.id} className="hover:bg-gray-50">
                    <td className="p-3 font-medium">{a.staff_id}</td>
                    <td className="p-3 text-gray-600">{a.punch_id}</td>
                    <td className="p-3 text-gray-600">{a.type}</td>
                    <td className="p-3"><Badge variant={a.status === 'resolved' ? 'green' : 'yellow'}>{a.status}</Badge></td>
                    <td className="p-3 text-gray-600">{a.resolution ?? '—'}</td>
                    <td className="p-3 text-gray-600 text-sm">{a.reason ?? '—'}</td>
                    <td className="p-3 text-gray-600 text-sm">{a.created_at.slice(0,16)}</td>
                    <td className="p-3 text-right">
                      {a.status === 'pending' && can('attendance.alerts') && (
                        <Button variant="ghost" size="sm" onClick={() => { setAlertId(a.id); setResponding(a.id); }}>Resolve</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {responding && alertId && (
        <Modal open={true} onClose={() => { setResponding(null); setAlertId(null); }} title="Resolve alert">
          <div className="space-y-4">
            <p className="text-sm text-gray-600">How should this alert be resolved?</p>
            <label className="flex items-center gap-2"><input type="radio" name="res" value="punch_out" checked={resolution === 'punch_out'} onChange={() => setResolution('punch_out')} /> Punch out (no approval needed)</label>
            <label className="flex items-center gap-2"><input type="radio" name="res" value="official_work" checked={resolution === 'official_work'} onChange={() => setResolution('official_work')} /> Official work (needs admin approval)</label>
            {resolution === 'official_work' && (
              <Input label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
            )}
            <Button className="w-full" onClick={() => respond.mutate()} loading={respond.isPending}>Resolve</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// Manual attendance
// ═════════════════════════════════════════════════════════════════════════════

function ManualAttendanceCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const can = useCan();
  const { data: records = [], isLoading } = useQuery({ queryKey: ['attendance-manual'], queryFn: () => attendance.listManualAttendance() });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ staff_id: '', date: new Date().toISOString().slice(0,10), type: 'present' as 'present' | 'half_day' | 'full_day' | 'absent' | 'leave', leave_type_id: '', reason: '' });
  const [leaveTypes, setLeaveTypes] = useState<LeaveType[]>([]);
  const create = useMutation({
    mutationFn: () => attendance.createManualAttendance({
      staff_id: form.staff_id,
      date: form.date,
      type: form.type,
      leave_type_id: form.leave_type_id || null,
      reason: form.reason || null,
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['attendance-manual'] }); setOpen(false); toast.success('Manual attendance saved'); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">Manual attendance</h2>
        {can('attendance.edit') && <Button onClick={() => { setForm({ staff_id: '', date: new Date().toISOString().slice(0,10), type: 'present', leave_type_id: '', reason: '' }); setOpen(true); }}>+ Mark Attendance</Button>}
      </div>
      <div className="bg-white rounded-xl border divide-y">
        {records.length === 0 ? (
          <div className="p-6 text-gray-500 text-center">No manual attendance records yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr><th className="text-left p-3">Staff</th><th className="text-left p-3">Date</th><th className="text-left p-3">Type</th><th className="text-left p-3">Leave type</th><th className="text-left p-3">Reason</th><th className="text-left p-3">Created by</th></tr>
              </thead>
              <tbody className="divide-y">
                {records.map((r) => (
                  <tr key={r.id} className="hover:bg-gray-50">
                    <td className="p-3 font-medium">{r.staff_id}</td>
                    <td className="p-3 text-gray-600">{r.date}</td>
                    <td className="p-3 text-gray-600">{r.type}</td>
                    <td className="p-3 text-gray-600">{r.leave_type_id ?? '—'}</td>
                    <td className="p-3 text-gray-600 text-sm">{r.reason ?? '—'}</td>
                    <td className="p-3 text-gray-600 text-sm">{r.created_by}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Mark manual attendance">
        <div className="space-y-4">
          <Input label="Staff ID" value={form.staff_id} onChange={(e) => setForm({...form, staff_id: e.target.value})} />
          <Input label="Date" type="date" value={form.date} onChange={(e) => setForm({...form, date: e.target.value})} />
          <select className="border rounded-lg px-3 py-2 text-sm w-full" value={form.type} onChange={(e) => setForm({...form, type: e.target.value as any})}>
            <option value="present">Present</option>
            <option value="half_day">Half day</option>
            <option value="full_day">Full day</option>
            <option value="absent">Absent</option>
            <option value="leave">Leave</option>
          </select>
          {form.type === 'leave' && (
            <div>
              <label className="text-xs font-medium text-gray-600 block mb-1">Leave type</label>
              <select className="border rounded-lg px-3 py-2 text-sm w-full" value={form.leave_type_id} onChange={(e) => setForm({...form, leave_type_id: e.target.value})}>
                <option value="">Select leave type</option>
                {leaveTypes.map((lt) => <option key={lt.id} value={lt.id}>{lt.name} ({lt.type})</option>)}
              </select>
            </div>
          )}
          <Input label="Reason (optional)" value={form.reason} onChange={(e) => setForm({...form, reason: e.target.value})} />
          <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>Save attendance</Button>
        </div>
      </Modal>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// Punches list
// ═════════════════════════════════════════════════════════════════════════════

function PunchesCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const { data: punches = [], isLoading } = useQuery({ queryKey: ['attendance-punches'], queryFn: () => attendance.listPunches() });
  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold text-gray-900">Punches</h2>
      <div className="bg-white rounded-xl border divide-y">
        {punches.length === 0 ? (
          <div className="p-6 text-gray-500 text-center">No punches yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr><th className="text-left p-3">Staff</th><th className="text-left p-3">Type</th><th className="text-left p-3">Time</th><th className="text-left p-3">Device</th><th className="text-right p-3">Accuracy</th><th className="text-left p-3">Suspicious</th><th className="text-left p-3">Reason</th></tr>
              </thead>
              <tbody className="divide-y">
                {punches.map((p) => (
                  <tr key={p.id} className={`hover:bg-gray-50 ${p.is_suspicious ? 'bg-red-25' : ''}`}>
                    <td className="p-3 font-medium">{p.staff_id}</td>
                    <td className="p-3 text-gray-600">{p.type}</td>
                    <td className="p-3 text-gray-600 text-sm">{p.created_at.slice(0,16)}</td>
                    <td className="p-3 text-gray-600">{p.device_id}</td>
                    <td className="p-3 text-right text-gray-600">{p.accuracy != null ? p.accuracy + ' m' : '—'}</td>
                    <td className="p-3"><Badge variant={p.is_suspicious ? 'red' : 'green'}>{p.is_suspicious ? 'Yes' : 'No'}</Badge></td>
                    <td className="p-3 text-gray-600 text-sm">{p.suspicion_reason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="text-xs text-gray-500">Rows highlighted in red are suspicious punches (poor accuracy, new device, device shared by two staff, location jump).</p>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// Attendance settings
// ═════════════════════════════════════════════════════════════════════════════

function SettingsCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const { data: s } = useQuery({ queryKey: ['attendance-settings'], queryFn: () => settings.get() });
  const update = useMutation({
    mutationFn: (data: any) => settings.update(data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['attendance-settings'] }); toast.success('Attendance settings saved'); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!s) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold text-gray-900">Attendance settings</h2>
      <div className="bg-white rounded-xl border p-4 space-y-4">
        <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg border">
          <span className="text-sm text-gray-700">Overtime approval required</span>
          <label className="relative inline-flex items-center cursor-pointer">
            <input type="checkbox" className="sr-only peer" defaultChecked={s.overtimeApprovalRequired} readOnly />
            <span className={`w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer-focus:ring-2 ring-brand-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-brand-600`}></span>
          </label>
        </div>
        <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg border">
          <span className="text-sm text-gray-700">GPS accuracy limit (m)</span>
          <span className="text-sm font-medium">{s.attendanceAccuracyMeters}</span>
        </div>
        <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg border">
          <span className="text-sm text-gray-700">GPS required for check-in</span>
          <label className="relative inline-flex items-center cursor-pointer">
            <input type="checkbox" className="sr-only peer" defaultChecked={s.attendanceGpsRequired} readOnly />
            <span className={`w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer-focus:ring-2 ring-brand-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-brand-600`}></span>
          </label>
        </div>
        <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg border">
          <span className="text-sm text-gray-700">WhatsApp on shift change</span>
          <label className="relative inline-flex items-center cursor-pointer">
            <input type="checkbox" className="sr-only peer" defaultChecked={s.whatsappOnShiftChange} readOnly />
            <span className={`w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer-focus:ring-2 ring-brand-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-brand-600`}></span>
          </label>
        </div>
        <p className="text-xs text-gray-500">Overtime can be approved by hours or by day. Changes take effect immediately.</p>
      </div>
    </div>
  );
}
