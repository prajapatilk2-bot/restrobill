import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { aggregator } from '../../lib/api';
import type {
  AggregatorChannel, AggregatorOrder, AggregatorChannelType,
  AggregatorOrderStatus, AggregatorEventType, IntegrationEvent,
  MenuChannelAvailability,
} from '@restrobill/shared';
import { Button, Input, Badge, Modal } from '../../components';
import { useCan } from '../../lib/permissions';

export default function AggregatorPage() {
  const qc = useQueryClient();
  const can = useCan();
  const [tab, setTab] = useState<'dashboard'|'channels'|'orders'|'menu'|'events'>('dashboard');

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
        <h1 className="text-2xl font-bold text-gray-900">Aggregator Channels</h1>
      </div>

      <section className="bg-white rounded-xl border p-4">
        <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider mb-3">Quick actions</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {nav('Dashboard', 'dashboard', tab === 'dashboard', 'aggregator.view')}
          {nav('Channels', 'channels', tab === 'channels', 'aggregator.view')}
          {nav('Orders', 'orders', tab === 'orders', 'aggregator.view')}
          {nav('Menu Availability', 'menu', tab === 'menu', 'aggregator.edit')}
          {nav('Events', 'events', tab === 'events', 'aggregator.view')}
        </div>
      </section>

      {tab === 'dashboard' && <DashboardCard qc={qc} />}
      {tab === 'channels' && <ChannelsCard qc={qc} />}
      {tab === 'orders' && <OrdersCard qc={qc} />}
      {tab === 'menu' && <MenuAvailabilityCard qc={qc} />}
      {tab === 'events' && <EventsCard qc={qc} />}
    </div>
  );
}

function DashboardCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const { data: channels = [], isLoading } = useQuery({ queryKey: ['aggregator-channels'], queryFn: () => aggregator.listChannels() });
  const { data: orders = [] } = useQuery({ queryKey: ['aggregator-orders'], queryFn: () => aggregator.listOrders() });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;

  const activeChannels = channels.filter(c => c.is_active).length;
  const pendingOrders = orders.filter(o => o.status === 'received').length;
  const totalAmount = orders.reduce((s, o) => s + o.total_amount, 0);

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold text-gray-900">Aggregator dashboard</h2>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border p-4">
          <div className="text-xs font-semibold text-gray-600 uppercase tracking-wider">Active channels</div>
          <div className="text-2xl font-bold text-gray-900">{activeChannels}</div>
        </div>
        <div className="bg-white rounded-xl border p-4">
          <div className="text-xs font-semibold text-gray-600 uppercase tracking-wider">Pending orders</div>
          <div className="text-2xl font-bold text-gray-900">{pendingOrders}</div>
        </div>
        <div className="bg-white rounded-xl border p-4">
          <div className="text-xs font-semibold text-gray-600 uppercase tracking-wider">Total order value</div>
          <div className="text-2xl font-bold text-gray-900">₹{(totalAmount / 100).toFixed(2)}</div>
        </div>
        <div className="bg-white rounded-xl border p-4">
          <div className="text-xs font-semibold text-gray-600 uppercase tracking-wider">Total orders</div>
          <div className="text-2xl font-bold text-gray-900">{orders.length}</div>
        </div>
      </div>
    </div>
  );
}

function ChannelsCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const can = useCan();
  const { data: channels = [], isLoading } = useQuery({ queryKey: ['aggregator-channels'], queryFn: () => aggregator.listChannels() });
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [delId, setDelId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', channel: 'swiggy' as AggregatorChannelType, api_key: '', api_secret: '', webhook_url: '', direct_to_kitchen: false });

  const create = useMutation({
    mutationFn: () => aggregator.createChannel({
      channel: form.channel,
      name: form.name,
      api_key: form.api_key,
      api_secret: form.api_secret,
      webhook_url: form.webhook_url,
      direct_to_kitchen: form.direct_to_kitchen,
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['aggregator-channels'] }); setOpen(false); toast.success('Channel created'); },
    onError: (e: Error) => toast.error(e.message),
  });

  const update = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => aggregator.updateChannel(id, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['aggregator-channels'] }); setEditId(null); toast.success('Channel updated'); },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: () => aggregator.deleteChannel(delId!),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['aggregator-channels'] }); setDelId(null); toast.success('Channel deleted'); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">Channels</h2>
        {can('aggregator.edit') && <Button onClick={() => { setForm({ name: '', channel: 'swiggy', api_key: '', api_secret: '', webhook_url: '', direct_to_kitchen: false }); setOpen(true); }}>+ Add Channel</Button>}
      </div>
      <div className="bg-white rounded-xl border divide-y">
        {channels.length === 0
          ? <div className="p-6 text-gray-500 text-center">No channels yet.</div>
          : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50">
                  <tr><th className="text-left p-3">Channel</th><th className="text-left p-3">Name</th><th className="text-right p-3">Direct to kitchen</th><th className="text-left p-3">Active</th><th className="text-right p-3">Action</th></tr>
                </thead>
                <tbody className="divide-y">
                  {channels.map((c) => (
                    <tr key={c.id} className="hover:bg-gray-50">
                      <td className="p-3 font-medium">{c.channel}</td>
                      <td className="p-3 text-gray-600">{c.name}</td>
                      <td className="p-3 text-right">
                        <label className="relative inline-flex items-center cursor-pointer">
                          <input type="checkbox" className="sr-only peer" defaultChecked={c.direct_to_kitchen} readOnly />
                          <span className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer-focus:ring-2 ring-brand-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-brand-600"></span>
                        </label>
                      </td>
                      <td className="p-3"><Badge variant={c.is_active ? 'green' : 'gray'}>{c.is_active ? 'Active' : 'Inactive'}</Badge></td>
                      <td className="p-3 text-right">
                        {can('aggregator.edit') && (
                          <>
                            <Button variant="ghost" size="sm" onClick={() => { setForm({ name: c.name, channel: c.channel, api_key: c.api_key, api_secret: c.api_secret, webhook_url: c.webhook_url, direct_to_kitchen: c.direct_to_kitchen }); setEditId(c.id); }}>Edit</Button>
                            <Button variant="danger" size="sm" onClick={() => { setDelId(c.id); }}>Delete</Button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Add channel">
        <div className="space-y-4">
          <Input label="Channel name" value={form.name} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, name: e.target.value})} />
          <select className="border rounded-lg px-3 py-2 text-sm w-full" value={form.channel} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setForm({...form, channel: e.target.value as AggregatorChannelType})}>
            <option value="swiggy">Swiggy</option>
            <option value="zomato">Zomato</option>
          </select>
          <Input label="API key" value={form.api_key} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, api_key: e.target.value})} />
          <Input label="API secret" value={form.api_secret} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, api_secret: e.target.value})} />
          <Input label="Webhook URL" value={form.webhook_url} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, webhook_url: e.target.value})} />
          <label className="flex items-center gap-2"><input type="checkbox" checked={form.direct_to_kitchen} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, direct_to_kitchen: e.target.checked})} /> Send orders directly to kitchen</label>
          <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>Create channel</Button>
        </div>
      </Modal>
      {editId && (
        <Modal open={true} onClose={() => setEditId(null)} title="Edit channel">
          <div className="space-y-4">
            <Input label="Channel name" value={form.name} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, name: e.target.value})} />
            <Input label="API key" value={form.api_key} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, api_key: e.target.value})} />
            <Input label="API secret" value={form.api_secret} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, api_secret: e.target.value})} />
            <Input label="Webhook URL" value={form.webhook_url} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, webhook_url: e.target.value})} />
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.direct_to_kitchen} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, direct_to_kitchen: e.target.checked})} /> Send orders directly to kitchen</label>
            <Button className="w-full" onClick={() => update.mutate({ id: editId, data: { name: form.name, api_key: form.api_key, api_secret: form.api_secret, webhook_url: form.webhook_url, direct_to_kitchen: form.direct_to_kitchen } })} loading={update.isPending}>Update channel</Button>
          </div>
        </Modal>
      )}
      {delId && (
        <Modal open={true} onClose={() => setDelId(null)} title="Delete channel">
          <div className="space-y-4">
            <p className="text-sm text-gray-600">Are you sure you want to delete this channel?</p>
            <div className="flex gap-3">
              <Button variant="ghost" onClick={() => { setDelId(null); }}>Cancel</Button>
              <Button variant="danger" onClick={() => remove.mutate()} loading={remove.isPending}>Delete</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function OrdersCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const { data: orders = [], isLoading } = useQuery({ queryKey: ['aggregator-orders'], queryFn: () => aggregator.listOrders() });

  const [accepting, setAccepting] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [cancelId, setCancelId] = useState<string | null>(null);

  const accept = useMutation({
    mutationFn: (id: string) => aggregator.acceptOrder(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['aggregator-orders'] }); toast.success('Order accepted'); },
    onError: (e: Error) => toast.error(e.message),
  });

  const reject = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string | null }) => aggregator.rejectOrder(id, reason),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['aggregator-orders'] }); setRejecting(null); setCancelId(null); toast.success('Order rejected'); },
    onError: (e: Error) => { toast.error(e.message); setRejecting(null); setCancelId(null); },
  });

  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string | null }) => aggregator.cancelOrder(id, reason),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['aggregator-orders'] }); setCancelId(null); toast.success('Order cancelled'); },
    onError: (e: Error) => { toast.error(e.message); setCancelId(null); },
  });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;

  const emptyMsg = <div className="p-6 text-gray-500 text-center">No orders yet.</div>;

  const ordersTable = (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-gray-50">
          <tr><th className="text-left p-3">Channel order ID</th><th className="text-left p-3">Channel</th><th className="text-left p-3">Customer</th><th className="text-right p-3">Total</th><th className="text-left p-3">Status</th><th className="text-left p-3">Section</th><th className="text-left p-3">Created</th><th className="text-right p-3">Action</th></tr>
        </thead>
        <tbody className="divide-y">
          {orders.map((o) => (
            <tr key={o.id} className={`hover:bg-gray-50 ${o.status === 'cancelled' ? 'opacity-50' : ''}`}>
              <td className="p-3 font-mono text-gray-600">{o.channel_order_id}</td>
              <td className="p-3 font-medium">{o.channel}</td>
              <td className="p-3 text-gray-600">{o.customer_name}</td>
              <td className="p-3 text-right font-mono text-gray-700">₹{(o.total_amount / 100).toFixed(2)}</td>
              <td className="p-3"><Badge variant={o.status === 'received' ? 'yellow' : o.status === 'accepted' ? 'blue' : o.status === 'preparing' ? 'blue' : o.status === 'ready' ? 'green' : o.status === 'delivered' ? 'green' : 'gray'}>{o.status}</Badge></td>
              <td className="p-3 text-gray-600 text-sm">{o.assigned_kitchen_section ?? '—'}</td>
              <td className="p-3 text-gray-600 text-sm">{o.created_at.slice(0, 16)}</td>
              <td className="p-3 text-right">
                {o.status === 'received' && (
                  <>
                    <button className="px-2 py-1 text-xs text-gray-600 hover:bg-gray-100 rounded" onClick={() => { setAccepting(o.id); accept.mutate(o.id); }} disabled={accepting === o.id}>Accept</button>
                    <button className="px-2 py-1 text-xs text-gray-600 hover:bg-gray-100 rounded" onClick={() => { setRejecting(o.id); setCancelId(o.id); }} disabled={rejecting === o.id}>Reject</button>
                  </>
                )}
                {rejecting === o.id && (
                  <div className="flex flex-col gap-1">
                    <input type="text" className="border rounded px-2 py-1 text-xs w-full" placeholder="Reason" />
                    <button className="px-2 py-1 text-xs text-red-600 hover:bg-red-100 rounded" onClick={() => { setRejecting(null); setCancelId(null); }}>Cancel</button>
                  </div>
                )}
                <button className="px-2 py-1 text-xs text-red-600 hover:bg-red-100 rounded" onClick={() => setCancelId(o.id)}>Cancel</button>
                {cancelId === o.id && (
                  <div className="flex flex-col gap-1">
                    <input type="text" className="border rounded px-2 py-1 text-xs w-full" placeholder="Reason" />
                    <button className="px-2 py-1 text-xs text-red-600 hover:bg-red-100 rounded" onClick={() => { cancel.mutate({ id: o.id, reason: null }); }}>Cancel</button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold text-gray-900">Aggregator orders</h2>
      {orders.length === 0 ? emptyMsg : ordersTable}
    </div>
  );
}

function EventsCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const { data: events = [], isLoading } = useQuery({ queryKey: ['aggregator-events'], queryFn: () => aggregator.listEvents() });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;

  const emptyMsg = <div className="p-6 text-gray-500 text-center">No events yet.</div>;

  const eventsTable = (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-gray-50">
          <tr><th className="text-left p-3">Channel</th><th className="text-left p-3">Event</th><th className="text-left p-3">Channel order ID</th><th className="text-left p-3">Processed</th><th className="text-left p-3">Created</th></tr>
        </thead>
        <tbody className="divide-y">
          {events.map((e) => (
            <tr key={e.id} className="hover:bg-gray-50">
              <td className="p-3 font-medium">{e.channel}</td>
              <td className="p-3 text-gray-600">{e.event_type}</td>
              <td className="p-3 font-mono text-gray-600">{e.channel_order_id}</td>
              <td className="p-3"><Badge variant={e.processed ? 'green' : 'yellow'}>{e.processed ? 'Yes' : 'No'}</Badge></td>
              <td className="p-3 text-gray-600 text-sm">{e.created_at.slice(0, 16)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold text-gray-900">Integration events</h2>
      {events.length === 0 ? emptyMsg : eventsTable}
    </div>
  );
}

function MenuAvailabilityCard({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const can = useCan();
  const { data: items = [], isLoading } = useQuery({ queryKey: ['aggregator-menu-availability'], queryFn: () => aggregator.listMenuAvailability() });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ menu_item_id: '', channel: 'swiggy' as AggregatorChannelType, is_available: true });
  const [menuItems, setMenuItems] = useState<{ id: string; name: string }[]>([]);

  const setAvailability = useMutation({
    mutationFn: () => aggregator.setMenuAvailability(form.menu_item_id, form.channel, form.is_available),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['aggregator-menu-availability'] }); setOpen(false); toast.success('Availability updated'); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;

  const emptyMsg = <tr><td className="p-6 text-center text-gray-500" colSpan={4}>No items found. Add menu items first.</td></tr>;

  const itemsTable = (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-gray-50">
          <tr><th className="text-left p-3">Item</th><th className="text-left p-3">Channel</th><th className="text-left p-3">Available</th><th className="text-right p-3">Action</th></tr>
        </thead>
        <tbody className="divide-y">
          {items.map((item: any) => (
            <tr key={item.id} className="hover:bg-gray-50">
              <td className="p-3 font-medium">{item.name}</td>
              <td className="p-3 text-gray-600">Swiggy</td>
              <td className="p-3 text-right">
                <Badge variant="green">Available</Badge>
              </td>
              <td className="p-3 text-right">
                <Button variant="ghost" size="sm" onClick={() => { setForm({ menu_item_id: item.id, channel: 'swiggy', is_available: true }); setOpen(true); }}>Set</Button>
              </td>
              <td className="p-3 text-right">
                <Badge variant="green">Available</Badge>
              </td>
              <td className="p-3 text-right">
                <Button variant="ghost" size="sm" onClick={() => { setForm({ menu_item_id: item.id, channel: 'zomato', is_available: true }); setOpen(true); }}>Set</Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold text-gray-900">Menu Availability by Channel</h2>
      <p className="text-sm text-gray-600">Set menu item availability per delivery channel. Items unavailable on a channel are hidden from that channel's ordering page.</p>

      <div className="bg-white rounded-xl border p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-600 uppercase tracking-wider">Availability by Item</h3>
          {can('aggregator.edit') && <Button onClick={() => setOpen(true)}>+ Set Availability</Button>}
        </div>
        {items.length === 0 ? emptyMsg : itemsTable}
        <Modal open={open} onClose={() => setOpen(false)} title="Set Menu Availability">
          <div className="space-y-4">
            <Input label="Menu Item" value={form.menu_item_id} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, menu_item_id: e.target.value})} />
            <select className="border rounded-lg px-3 py-2 text-sm w-full" value={form.channel} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setForm({...form, channel: e.target.value as AggregatorChannelType})}>
              <option value="swiggy">Swiggy</option>
              <option value="zomato">Zomato</option>
            </select>
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.is_available} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setForm({...form, is_available: e.target.checked})} /> Available on this channel</label>
            <Button className="w-full" onClick={() => setAvailability.mutate()} loading={setAvailability.isPending}>Set Availability</Button>
          </div>
        </Modal>
      </div>
    </div>
  );
}
