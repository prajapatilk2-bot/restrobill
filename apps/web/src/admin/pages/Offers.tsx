import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { emptyOffer, type Offer } from '@restrobill/shared';
import { billingConfigApi, menu as menuApi, offersApi } from '../../lib/api';
import { Badge, Button, Input } from '../../components';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const money = (p: number) => (p / 100).toFixed(2);

/** Offers: percent off, flat off, buy X get Y, combo price — with all the usual conditions the owner can set. */
export default function OffersPage() {
  const qc = useQueryClient();
  const { data: offers = [], isLoading } = useQuery({ queryKey: ['offers', 'all'], queryFn: () => offersApi.list(true) });
  const { data: config } = useQuery({ queryKey: ['billing-config'], queryFn: billingConfigApi.get });
  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: () => menuApi.listCategories() });
  const { data: items = [] } = useQuery({ queryKey: ['menu-items'], queryFn: () => menuApi.listItems() });
  const [editing, setEditing] = useState<Offer | null>(null);

  const save = useMutation({
    mutationFn: (o: Offer) => (o.id && offers.some((x) => x.id === o.id) ? offersApi.edit(o.id, o) : offersApi.add(o)),
    onSuccess: () => { toast.success('Offer saved'); setEditing(null); void qc.invalidateQueries({ queryKey: ['offers'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => offersApi.remove(id),
    onSuccess: () => { toast.success('Offer removed'); void qc.invalidateQueries({ queryKey: ['offers'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;

  return (
    <div className="p-6 max-w-4xl space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Offers</h1>
          <p className="text-sm text-gray-500">Discounts the POS can put on a bill. Switch one off and it stops at once.</p>
        </div>
        <Button variant="primary" data-testid="offer-new" onClick={() => setEditing({ ...emptyOffer(), id: '' })}>New offer</Button>
      </div>

      <div className="space-y-2">
        {offers.length === 0 && <p className="text-sm text-gray-500">No offers yet.</p>}
        {offers.map((o) => (
          <div key={o.id} className="bg-white border rounded-lg p-3 flex items-center justify-between" data-testid={`offer-row-${o.id}`}>
            <div>
              <div className="font-medium flex items-center gap-2">
                {o.name}
                {!o.enabled && <Badge variant="gray">off</Badge>}
                {o.couponCode && <Badge variant="yellow">code {o.couponCode}</Badge>}
                {o.needsApproval && <Badge variant="red">needs a manager</Badge>}
              </div>
              <div className="text-xs text-gray-500">{describe(o)}</div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" data-testid={`offer-edit-${o.id}`} onClick={() => setEditing(o)}>Change</Button>
              <Button size="sm" variant="ghost" onClick={() => remove.mutate(o.id)}>Remove</Button>
            </div>
          </div>
        ))}
      </div>

      {editing && (
        <OfferForm
          offer={editing}
          orderTypes={(config?.orderTypes ?? []).filter((t) => t.enabled)}
          categories={categories.map((c) => ({ id: c.id, name: c.name }))}
          items={items.map((i) => ({ id: i.id, name: i.name }))}
          saving={save.isPending}
          onCancel={() => setEditing(null)}
          onSave={(o) => save.mutate(o)}
        />
      )}
    </div>
  );
}

function describe(o: Offer): string {
  const what = o.kind === 'percent' ? `${o.value / 100}% off`
    : o.kind === 'flat' ? `₹${money(o.value)} off`
      : o.kind === 'bogo' ? `buy ${o.buyQty} get ${o.getQty} free`
        : `combo price ₹${money(o.value)}`;
  const when = [
    o.minBill > 0 ? `bill over ₹${money(o.minBill)}` : '',
    o.days.length > 0 && o.days.length < 7 ? o.days.map((d) => DAYS[d]).join(' ') : '',
    o.startTime && o.endTime ? `${o.startTime}–${o.endTime}` : '',
    o.startDate ? `from ${o.startDate}` : '',
    o.endDate ? `to ${o.endDate}` : '',
    o.usageLimit > 0 ? `${o.usageLimit} uses in all` : '',
  ].filter(Boolean).join(', ');
  return when ? `${what} — ${when}` : what;
}

function OfferForm({ offer, orderTypes, categories, items, saving, onCancel, onSave }: {
  offer: Offer;
  orderTypes: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  items: { id: string; name: string }[];
  saving: boolean;
  onCancel: () => void;
  onSave: (o: Offer) => void;
}) {
  const [o, setO] = useState<Offer>(offer);
  useEffect(() => setO(offer), [offer]);
  const set = (p: Partial<Offer>) => setO({ ...o, ...p });
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  return (
    <div className="bg-white border rounded-lg p-4 space-y-3" data-testid="offer-form">
      <h2 className="font-semibold">{offer.name ? 'Change this offer' : 'New offer'}</h2>
      <div className="flex flex-wrap gap-3 items-end">
        <label className="flex-1 min-w-[12rem]">
          <span className="text-xs text-gray-500">Name the guest sees</span>
          <Input value={o.name} data-testid="offer-name" onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label className="w-44">
          <span className="text-xs text-gray-500">Kind of offer</span>
          <select className="w-full border rounded px-2 py-2 text-sm" data-testid="offer-kind" value={o.kind} onChange={(e) => set({ kind: e.target.value as Offer['kind'] })}>
            <option value="percent">Percent off</option>
            <option value="flat">Flat ₹ off</option>
            <option value="bogo">Buy X get Y free</option>
            <option value="combo">Combo price</option>
          </select>
        </label>
        {o.kind !== 'bogo' && (
          <label className="w-36">
            <span className="text-xs text-gray-500">{o.kind === 'percent' ? 'Percent %' : o.kind === 'flat' ? 'Amount ₹' : 'Combo price ₹'}</span>
            <Input type="number" min="0" data-testid="offer-value"
              value={o.kind === 'percent' ? o.value / 100 : o.value / 100}
              onChange={(e) => set({ value: Math.round((parseFloat(e.target.value) || 0) * 100) })} />
          </label>
        )}
        {o.kind === 'bogo' && (
          <>
            <label className="w-24"><span className="text-xs text-gray-500">Buy</span>
              <Input type="number" min="1" value={o.buyQty} onChange={(e) => set({ buyQty: Math.max(1, parseInt(e.target.value, 10) || 1) })} /></label>
            <label className="w-24"><span className="text-xs text-gray-500">Get free</span>
              <Input type="number" min="1" value={o.getQty} onChange={(e) => set({ getQty: Math.max(1, parseInt(e.target.value, 10) || 1) })} /></label>
          </>
        )}
        {o.kind === 'percent' && (
          <label className="w-40"><span className="text-xs text-gray-500">Most it can take off ₹ (0 = no limit)</span>
            <Input type="number" min="0" value={o.maxDiscount / 100} onChange={(e) => set({ maxDiscount: Math.round((parseFloat(e.target.value) || 0) * 100) })} /></label>
        )}
      </div>

      <div className="flex flex-wrap gap-3 items-end">
        <label className="w-40"><span className="text-xs text-gray-500">Only above bill ₹</span>
          <Input type="number" min="0" data-testid="offer-minbill" value={o.minBill / 100} onChange={(e) => set({ minBill: Math.round((parseFloat(e.target.value) || 0) * 100) })} /></label>
        <label className="w-36"><span className="text-xs text-gray-500">Coupon code</span>
          <Input data-testid="offer-coupon" value={o.couponCode} onChange={(e) => set({ couponCode: e.target.value.toUpperCase().replace(/\s/g, '') })} /></label>
        <label className="w-40"><span className="text-xs text-gray-500">Only this mobile number</span>
          <Input value={o.customerMobile} onChange={(e) => set({ customerMobile: e.target.value.replace(/\D/g, '').slice(0, 10) })} /></label>
        <label className="w-32"><span className="text-xs text-gray-500">Uses in all (0 = no limit)</span>
          <Input type="number" min="0" data-testid="offer-usage-limit" value={o.usageLimit} onChange={(e) => set({ usageLimit: Math.max(0, parseInt(e.target.value, 10) || 0) })} /></label>
        <label className="w-36"><span className="text-xs text-gray-500">Uses per guest (0 = no limit)</span>
          <Input type="number" min="0" value={o.perCustomerLimit} onChange={(e) => set({ perCustomerLimit: Math.max(0, parseInt(e.target.value, 10) || 0) })} /></label>
      </div>

      <div className="flex flex-wrap gap-3 items-end">
        <label className="w-40"><span className="text-xs text-gray-500">Starts on</span>
          <Input type="date" value={o.startDate} onChange={(e) => set({ startDate: e.target.value })} /></label>
        <label className="w-40"><span className="text-xs text-gray-500">Ends on</span>
          <Input type="date" value={o.endDate} onChange={(e) => set({ endDate: e.target.value })} /></label>
        <label className="w-32"><span className="text-xs text-gray-500">From time</span>
          <Input type="time" data-testid="offer-start-time" value={o.startTime} onChange={(e) => set({ startTime: e.target.value })} /></label>
        <label className="w-32"><span className="text-xs text-gray-500">To time</span>
          <Input type="time" value={o.endTime} onChange={(e) => set({ endTime: e.target.value })} /></label>
      </div>

      <div>
        <span className="text-xs text-gray-500">Days (none chosen = every day)</span>
        <div className="flex gap-2 mt-1">
          {DAYS.map((d, i) => (
            <button key={d} type="button" data-testid={`offer-day-${i}`}
              onClick={() => set({ days: o.days.includes(i) ? o.days.filter((x) => x !== i) : [...o.days, i] })}
              className={`px-2 py-1 text-xs rounded border ${o.days.includes(i) ? 'bg-brand-600 text-white border-brand-600' : 'bg-white'}`}>{d}</button>
          ))}
        </div>
      </div>

      {orderTypes.length > 1 && (
        <div>
          <span className="text-xs text-gray-500">Only for these kinds of order (none = all)</span>
          <div className="flex flex-wrap gap-2 mt-1">
            {orderTypes.map((t) => (
              <button key={t.id} type="button" onClick={() => set({ orderTypeIds: toggle(o.orderTypeIds, t.id) })}
                className={`px-2 py-1 text-xs rounded border ${o.orderTypeIds.includes(t.id) ? 'bg-brand-600 text-white border-brand-600' : 'bg-white'}`}>{t.name}</button>
            ))}
          </div>
        </div>
      )}

      <details>
        <summary className="text-sm text-brand-700 cursor-pointer">Only on some items or categories</summary>
        <div className="mt-2 grid grid-cols-2 gap-4 text-sm">
          <div>
            <div className="text-xs text-gray-500 mb-1">Categories</div>
            <div className="max-h-40 overflow-auto space-y-1">
              {categories.map((c) => (
                <label key={c.id} className="flex items-center gap-2">
                  <input type="checkbox" checked={o.categoryIds.includes(c.id)} onChange={() => set({ categoryIds: toggle(o.categoryIds, c.id) })} />
                  <span>{c.name}</span>
                </label>
              ))}
            </div>
          </div>
          <div>
            <div className="text-xs text-gray-500 mb-1">Items {o.kind === 'combo' && '(the combo is these items together)'}</div>
            <div className="max-h-40 overflow-auto space-y-1">
              {items.map((i) => (
                <label key={i.id} className="flex items-center gap-2">
                  <input type="checkbox"
                    checked={o.kind === 'combo' ? o.comboItemIds.includes(i.id) : o.itemIds.includes(i.id)}
                    onChange={() => set(o.kind === 'combo' ? { comboItemIds: toggle(o.comboItemIds, i.id) } : { itemIds: toggle(o.itemIds, i.id) })} />
                  <span>{i.name}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
      </details>

      <div className="flex flex-wrap gap-4 text-sm border-t pt-3">
        <label className="flex items-center gap-2"><input type="checkbox" data-testid="offer-enabled" checked={o.enabled} onChange={(e) => set({ enabled: e.target.checked })} /><span>On</span></label>
        <label className="flex items-center gap-2"><input type="checkbox" data-testid="offer-autoapply" checked={o.autoApply} onChange={(e) => set({ autoApply: e.target.checked })} /><span>Put it on every bill that fits</span></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={o.stackable} onChange={(e) => set({ stackable: e.target.checked })} /><span>Can be used with other offers</span></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={o.needsApproval} onChange={(e) => set({ needsApproval: e.target.checked })} /><span>A manager must approve it</span></label>
      </div>

      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" data-testid="offer-save" loading={saving} disabled={!o.name.trim()} onClick={() => onSave(o)}>Save the offer</Button>
      </div>
    </div>
  );
}
