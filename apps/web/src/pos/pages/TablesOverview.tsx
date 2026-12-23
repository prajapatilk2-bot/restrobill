import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import type { RestaurantTable } from '@restrobill/shared';
import { tables as tablesApi, holdsApi, opsConfigApi, billingConfigApi } from '../../lib/api';
import { Badge, Button, Input, Modal, Spinner } from '../../components';
import { useCan } from '../../lib/permissions';
import { wsClient } from '../../lib/ws';

/** "until 7:30 pm" or "until somebody lifts it" */
const until = (releaseAt: string | null): string =>
  releaseAt ? `until ${new Date(releaseAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : 'until somebody lifts it';

type HoldTarget = { kind: 'table' | 'service'; id: string; name: string };

export default function TablesOverviewPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const can = useCan();

  const { data: tableList = [], isLoading } = useQuery({
    queryKey: ['tables'],
    queryFn: tablesApi.list,
    refetchInterval: 10_000,
  });
  const { data: sections = [] } = useQuery({ queryKey: ['table-sections'], queryFn: tablesApi.sections });
  const { data: ops } = useQuery({ queryKey: ['ops-config'], queryFn: opsConfigApi.get });
  const { data: billing } = useQuery({ queryKey: ['billing-config'], queryFn: billingConfigApi.get });
  const { data: serviceHolds = [] } = useQuery({
    queryKey: ['holds'], queryFn: holdsApi.active, refetchInterval: 15_000, select: (h) => h.filter((x) => x.kind === 'service'),
  });

  const [editing, setEditing] = useState<{ id?: string; name: string; capacity: number; section: string } | null>(null);
  const [holding, setHolding] = useState<HoldTarget | null>(null);
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState('0');

  useEffect(() => {
    const unsub = wsClient.on('table.status_changed', () => { void qc.invalidateQueries({ queryKey: ['tables'] }); });
    return unsub;
  }, [qc]);

  const refresh = (): void => {
    void qc.invalidateQueries({ queryKey: ['tables'] });
    void qc.invalidateQueries({ queryKey: ['table-sections'] });
    void qc.invalidateQueries({ queryKey: ['holds'] });
  };

  const release = useMutation({
    mutationFn: (tableId: string) => tablesApi.releaseTable(tableId),
    onSuccess: () => { refresh(); toast.success('Table released'); },
  });

  const save = useMutation({
    mutationFn: () => editing!.id
      ? tablesApi.update(editing!.id, editing!.name, editing!.capacity, editing!.section)
      : tablesApi.create(editing!.name, editing!.capacity, editing!.section),
    onSuccess: () => { toast.success(editing?.id ? 'Table saved' : 'Table added'); setEditing(null); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => tablesApi.delete(id),
    onSuccess: () => { toast.success('Table removed'); setEditing(null); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const hold = useMutation({
    mutationFn: () => holding!.kind === 'table'
      ? holdsApi.holdTable(holding!.id, reason.trim(), parseInt(minutes, 10) || 0)
      : holdsApi.holdService(holding!.id, reason.trim(), parseInt(minutes, 10) || 0),
    onSuccess: () => { toast.success(`${holding?.name} is on hold`); setHolding(null); setReason(''); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const lift = useMutation({
    mutationFn: (t: HoldTarget) => (t.kind === 'table' ? holdsApi.liftTable(t.id) : holdsApi.liftService(t.id)),
    onSuccess: (_d, t) => { toast.success(`Hold on ${t.name} lifted`); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const grouped = useMemo(() => {
    const m = new Map<string, RestaurantTable[]>();
    for (const t of tableList) { const k = t.section || ''; if (!m.has(k)) m.set(k, []); m.get(k)!.push(t); }
    // tables with no section first, then each section in order
    return [...m.entries()].sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  }, [tableList]);

  if (isLoading) return <div className="flex items-center justify-center h-32"><Spinner /></div>;

  const statusClass = (t: RestaurantTable): string =>
    t.hold ? 'bg-gray-100 border-gray-300 hover:bg-gray-200' :
    t.status === 'free' ? 'bg-green-50 border-green-200 hover:bg-green-100' :
    t.status === 'occupied' ? 'bg-red-50 border-red-200 hover:bg-red-100' :
    'bg-yellow-50 border-yellow-200 hover:bg-yellow-100';

  const startHold = (t: HoldTarget): void => {
    setHolding(t); setReason('');
    setMinutes(String(ops?.holds.autoReleaseMinutes ?? 0));
  };

  const serviceTypes = (billing?.orderTypes ?? []).filter((t) => t.enabled && !t.needsTable);

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Tables</h1>
        {can('table.manage') && (
          <Button size="sm" data-testid="table-add" onClick={() => setEditing({ name: '', capacity: 4, section: '' })}>+ Add table</Button>
        )}
      </div>

      {/* services: takeaway, delivery, Swiggy, Zomato… */}
      {can('service.hold') && ops?.holds.services && serviceTypes.length > 0 && (
        <div className="bg-white border rounded-lg p-3" data-testid="services-panel">
          <div className="text-sm font-medium mb-2">Services</div>
          <div className="flex flex-wrap gap-2">
            {serviceTypes.map((s) => {
              const h = serviceHolds.find((x) => x.targetId === s.id);
              return (
                <div key={s.id} className={`border rounded-lg px-3 py-2 text-sm flex items-center gap-2 ${h ? 'bg-gray-100' : 'bg-green-50 border-green-200'}`} data-testid={`service-${s.id}`}>
                  <span className="font-medium">{s.name}</span>
                  {h ? (
                    <>
                      <Badge variant="gray">On hold: {h.reason || 'no reason'} ({until(h.releaseAt)})</Badge>
                      <Button size="sm" variant="secondary" data-testid={`service-lift-${s.id}`} onClick={() => lift.mutate({ kind: 'service', id: s.id, name: s.name })}>Lift hold</Button>
                    </>
                  ) : (
                    <Button size="sm" variant="secondary" data-testid={`service-hold-${s.id}`} onClick={() => startHold({ kind: 'service', id: s.id, name: s.name })}>Hold</Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {grouped.map(([section, list]) => (
        <section key={section || 'none'} data-testid={`section-${section || 'none'}`}>
          {(section || grouped.length > 1) && <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-2">{section || 'Other tables'}</h2>}
          <div className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
            {list.map((t) => (
              <div
                key={t.id}
                data-testid={`table-card-${t.name}`}
                className={`border rounded-xl p-4 cursor-pointer transition-colors ${statusClass(t)}`}
                onClick={() => navigate(`/pos/tables/${t.id}`)}
              >
                <div className="text-xl font-bold text-gray-800">{t.name}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {t.hold
                    ? <Badge variant="gray">On hold</Badge>
                    : <Badge variant={t.status === 'free' ? 'green' : t.status === 'occupied' ? 'red' : 'yellow'}>{t.status}</Badge>}
                </div>
                {t.hold && <div className="mt-1 text-xs text-gray-600" data-testid={`hold-reason-${t.name}`}>{t.hold.reason || 'No reason given'} · {until(t.hold.releaseAt)}</div>}
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
                  {t.status === 'cleaning' && (
                    <button className="text-xs text-brand-600 hover:underline" onClick={(e) => { e.stopPropagation(); release.mutate(t.id); }}>Mark Free</button>
                  )}
                  {can('table.hold') && ops?.holds.tables && t.status === 'free' && !t.hold && (
                    <button className="text-xs text-gray-600 hover:underline" data-testid={`hold-${t.name}`} onClick={(e) => { e.stopPropagation(); startHold({ kind: 'table', id: t.id, name: t.name }); }}>Hold</button>
                  )}
                  {can('table.hold') && t.hold && (
                    <button className="text-xs text-brand-600 hover:underline" data-testid={`lift-${t.name}`} onClick={(e) => { e.stopPropagation(); lift.mutate({ kind: 'table', id: t.id, name: t.name }); }}>Lift hold</button>
                  )}
                  {can('table.manage') && (
                    <button className="text-xs text-gray-500 hover:underline" data-testid={`edit-${t.name}`} onClick={(e) => { e.stopPropagation(); setEditing({ id: t.id, name: t.name, capacity: t.capacity, section: t.section }); }}>Edit</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}

      {tableList.length === 0 && (
        <p className="text-gray-500 text-sm">No tables yet. {can('table.manage') ? 'Press "+ Add table".' : 'Ask the owner to add them.'}</p>
      )}

      {/* add or change a table */}
      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? 'Change table' : 'Add table'}>
        {editing && (
          <div className="space-y-3">
            <label className="block text-sm font-medium text-gray-700">Name
              <Input data-testid="table-name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="e.g. Table 7, Bar 1" />
            </label>
            <label className="block text-sm font-medium text-gray-700">How many people
              <Input data-testid="table-capacity" type="number" min={1} max={50} value={editing.capacity} onChange={(e) => setEditing({ ...editing, capacity: parseInt(e.target.value, 10) || 1 })} />
            </label>
            <label className="block text-sm font-medium text-gray-700">Section (optional)
              <Input data-testid="table-section" list="section-list" value={editing.section} onChange={(e) => setEditing({ ...editing, section: e.target.value })} placeholder="e.g. Garden, AC hall, Roof" />
              <datalist id="section-list">{sections.map((s) => <option key={s} value={s} />)}</datalist>
            </label>
            <Button className="w-full" data-testid="table-save" loading={save.isPending} disabled={!editing.name.trim()} onClick={() => save.mutate()}>
              {editing.id ? 'Save' : 'Add table'}
            </Button>
            {editing.id && (
              <Button className="w-full" variant="danger" data-testid="table-remove" loading={remove.isPending} onClick={() => remove.mutate(editing.id!)}>
                Remove this table
              </Button>
            )}
            {editing.id && <p className="text-xs text-gray-500">A table with a guest on it can not be removed. Bills already made on it keep its name.</p>}
          </div>
        )}
      </Modal>

      {/* hold a table or a service */}
      <Modal open={!!holding} onClose={() => setHolding(null)} title={`Hold ${holding?.name ?? ''}`}>
        {holding && (
          <div className="space-y-3">
            <p className="text-sm text-gray-600">{holding.kind === 'table' ? 'No orders are taken for this table until the hold is lifted.' : `No new ${holding.name} orders are taken until the hold is lifted.`}</p>
            {(ops?.holds.reasons.length ?? 0) > 0 && (
              <div className="flex flex-wrap gap-2">
                {ops!.holds.reasons.map((r) => (
                  <button key={r} data-testid={`hold-reason-pick-${r}`} onClick={() => setReason(r)}
                    className={`px-2 py-1 text-xs rounded border ${reason === r ? 'bg-brand-600 text-white border-brand-600' : 'bg-white'}`}>{r}</button>
                ))}
              </div>
            )}
            <label className="block text-sm font-medium text-gray-700">Reason{ops?.holds.reasonRequired ? '' : ' (optional)'}
              <Input data-testid="hold-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why?" />
            </label>
            <label className="block text-sm font-medium text-gray-700">Lift it by itself after (minutes)
              <Input data-testid="hold-minutes" type="number" min={0} max={1440} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
              <span className="text-xs text-gray-500">0 = it stays until somebody lifts it.</span>
            </label>
            <Button className="w-full" data-testid="hold-submit" loading={hold.isPending} disabled={!!ops?.holds.reasonRequired && !reason.trim()} onClick={() => hold.mutate()}>Put on hold</Button>
          </div>
        )}
      </Modal>
    </div>
  );
}
