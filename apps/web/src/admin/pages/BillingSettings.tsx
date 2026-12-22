import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import type { BillingConfig, OrderTypeConfig, PaymentModeConfig, TaxSlab } from '@restrobill/shared';
import { billingConfigApi } from '../../lib/api';
import { Button, Input } from '../../components';

const money = (p: number) => (p / 100).toFixed(2);
const toPaise = (v: string) => Math.round((parseFloat(v) || 0) * 100);
const pct = (bps: number) => (bps / 100).toFixed(2).replace(/\.00$/, '');
const toBps = (v: string) => Math.round((parseFloat(v) || 0) * 100);

/**
 * Every billing rule the owner can change: the kinds of order, the tax slabs and how tax is worked out, the payment
 * modes, free bills, non-tax bills, refunds and splitting. Nothing here is fixed in the code.
 */
export default function BillingSettingsPage() {
  const qc = useQueryClient();
  const { data, isLoading, isError, error } = useQuery({ queryKey: ['billing-config'], queryFn: billingConfigApi.get });
  const save = useMutation({
    mutationFn: ({ part, value }: { part: keyof BillingConfig; value: BillingConfig[keyof BillingConfig] }) => billingConfigApi.save(part, value),
    onSuccess: () => { toast.success('Saved'); void qc.invalidateQueries({ queryKey: ['billing-config'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  if (isError || !data) return <div className="p-6 text-red-700">{(error as Error)?.message ?? 'Could not load the billing settings.'}</div>;

  return (
    <div className="p-6 max-w-4xl space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Billing rules</h1>
        <p className="text-sm text-gray-500">Change the names, the charges, the tax and the payment modes. The POS follows whatever is set here.</p>
      </div>
      <OrderTypes data={data} onSave={(value) => save.mutate({ part: 'orderTypes', value })} saving={save.isPending} />
      <TaxSlabs data={data} onSave={(value) => save.mutate({ part: 'taxSlabs', value })} saving={save.isPending} />
      <TaxRules data={data} onSave={(value) => save.mutate({ part: 'tax', value })} saving={save.isPending} />
      <PaymentModes data={data} onSave={(value) => save.mutate({ part: 'paymentModes', value })} saving={save.isPending} />
      <Switches data={data} onSave={(part, value) => save.mutate({ part, value })} saving={save.isPending} />
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="bg-white border rounded-lg p-4 space-y-3">
      <div>
        <h2 className="font-semibold">{title}</h2>
        {hint && <p className="text-xs text-gray-500">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function OrderTypes({ data, onSave, saving }: { data: BillingConfig; onSave: (v: OrderTypeConfig[]) => void; saving: boolean }) {
  const [rows, setRows] = useState<OrderTypeConfig[]>(data.orderTypes);
  useEffect(() => setRows(data.orderTypes), [data.orderTypes]);
  const patch = (i: number, p: Partial<OrderTypeConfig>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));

  return (
    <Section title="Kinds of order" hint="Dine-in, takeaway, delivery and any other kind you take. Each one has its own name, charges and bill letters.">
      <div className="space-y-3">
        {rows.map((t, i) => (
          <div key={t.id} className="border rounded p-3 space-y-2" data-testid={`type-row-${t.id}`}>
            <div className="flex flex-wrap gap-3 items-end">
              <label className="flex-1 min-w-[8rem]">
                <span className="text-xs text-gray-500">Name on the screen</span>
                <Input value={t.name} data-testid={`type-name-${t.id}`} onChange={(e) => patch(i, { name: e.target.value })} />
              </label>
              <label className="flex-1 min-w-[8rem]">
                <span className="text-xs text-gray-500">Hindi name (optional)</span>
                <Input value={t.hindiName} onChange={(e) => patch(i, { hindiName: e.target.value })} />
              </label>
              <label className="w-28">
                <span className="text-xs text-gray-500">Bill letters</span>
                <Input value={t.prefix} data-testid={`type-prefix-${t.id}`} onChange={(e) => patch(i, { prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) })} />
              </label>
              <label className="flex items-center gap-2 text-sm pb-2">
                <input type="checkbox" checked={t.enabled} disabled={t.isSystem} data-testid={`type-enabled-${t.id}`} onChange={(e) => patch(i, { enabled: e.target.checked })} />
                <span>{t.isSystem ? 'Always on' : 'On'}</span>
              </label>
            </div>
            <div className="flex flex-wrap gap-3 items-end">
              <label className="w-32">
                <span className="text-xs text-gray-500">Service charge %</span>
                <Input type="number" min="0" value={pct(t.serviceChargeBps)} onChange={(e) => patch(i, { serviceChargeBps: toBps(e.target.value) })} />
              </label>
              <label className="w-32">
                <span className="text-xs text-gray-500">Packing ₹ per bill</span>
                <Input type="number" min="0" value={money(t.packagingFlat)} onChange={(e) => patch(i, { packagingFlat: toPaise(e.target.value) })} />
              </label>
              <label className="w-32">
                <span className="text-xs text-gray-500">Packing ₹ per item</span>
                <Input type="number" min="0" value={money(t.packagingPerItem)} onChange={(e) => patch(i, { packagingPerItem: toPaise(e.target.value) })} />
              </label>
              <label className="w-32">
                <span className="text-xs text-gray-500">Delivery ₹</span>
                <Input type="number" min="0" value={money(t.deliveryFlat)} onChange={(e) => patch(i, { deliveryFlat: toPaise(e.target.value) })} />
              </label>
              <label className="flex items-center gap-2 text-sm pb-2">
                <input type="checkbox" checked={t.needsTable} disabled={t.isSystem} onChange={(e) => patch(i, { needsTable: e.target.checked })} />
                <span>Uses a table</span>
              </label>
              <label className="flex items-center gap-2 text-sm pb-2">
                <input type="checkbox" checked={t.noTax} onChange={(e) => patch(i, { noTax: e.target.checked })} />
                <span>No tax on this kind</span>
              </label>
              {!t.isSystem && (
                <Button size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, k) => k !== i))}>Remove</Button>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" data-testid="type-add" onClick={() => setRows([...rows, {
          id: `type_${Date.now()}`, name: 'New kind', hindiName: '', enabled: true, prefix: '', serviceChargeBps: 0,
          packagingFlat: 0, packagingPerItem: 0, deliveryFlat: 0, noTax: false, needsTable: false, onHold: false, holdReason: '', isSystem: false,
        }])}>Add a kind of order</Button>
        <Button size="sm" variant="primary" data-testid="type-save" loading={saving} onClick={() => onSave(rows)}>Save</Button>
      </div>
    </Section>
  );
}

function TaxSlabs({ data, onSave, saving }: { data: BillingConfig; onSave: (v: TaxSlab[]) => void; saving: boolean }) {
  const [rows, setRows] = useState<TaxSlab[]>(data.taxSlabs);
  useEffect(() => setRows(data.taxSlabs), [data.taxSlabs]);
  const patch = (i: number, p: Partial<TaxSlab>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));

  return (
    <Section title="Tax slabs" hint="The GST rates you use. Each menu item picks one. Exactly one slab is the normal one for new items.">
      <div className="space-y-2">
        {rows.map((s, i) => (
          <div key={s.id} className="flex flex-wrap gap-3 items-end border rounded p-2" data-testid={`slab-${s.id}`}>
            <label className="flex-1 min-w-[8rem]">
              <span className="text-xs text-gray-500">Name</span>
              <Input value={s.name} onChange={(e) => patch(i, { name: e.target.value })} />
            </label>
            <label className="w-28">
              <span className="text-xs text-gray-500">CGST %</span>
              <Input type="number" min="0" value={pct(s.cgstBps)} onChange={(e) => patch(i, { cgstBps: toBps(e.target.value) })} />
            </label>
            <label className="w-28">
              <span className="text-xs text-gray-500">SGST %</span>
              <Input type="number" min="0" value={pct(s.sgstBps)} onChange={(e) => patch(i, { sgstBps: toBps(e.target.value) })} />
            </label>
            <label className="w-28">
              <span className="text-xs text-gray-500">IGST %</span>
              <Input type="number" min="0" value={pct(s.igstBps)} onChange={(e) => patch(i, { igstBps: toBps(e.target.value) })} />
            </label>
            <label className="flex items-center gap-2 text-sm pb-2">
              <input type="radio" name="default-slab" checked={s.isDefault} onChange={() => setRows(rows.map((r, k) => ({ ...r, isDefault: k === i })))} />
              <span>Normal slab</span>
            </label>
            {!s.isDefault && <Button size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, k) => k !== i))}>Remove</Button>}
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" onClick={() => setRows([...rows, { id: `slab_${Date.now()}`, name: 'New slab', cgstBps: 0, sgstBps: 0, igstBps: 0, isDefault: false }])}>Add a slab</Button>
        <Button size="sm" variant="primary" data-testid="slab-save" loading={saving} onClick={() => onSave(rows)}>Save</Button>
      </div>
    </Section>
  );
}

function TaxRules({ data, onSave, saving }: { data: BillingConfig; onSave: (v: BillingConfig['tax']) => void; saving: boolean }) {
  const [t, setT] = useState(data.tax);
  useEffect(() => setT(data.tax), [data.tax]);
  return (
    <Section title="How tax is worked out" hint="Whether your menu prices already include tax, how the total is rounded, and the charges you add.">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" data-testid="prices-include-tax" checked={t.pricesIncludeTax} onChange={(e) => setT({ ...t, pricesIncludeTax: e.target.checked })} />
        <span>Menu prices already include tax (the tax is taken out of the price)</span>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" data-testid="igst-enabled" checked={t.igstEnabled} onChange={(e) => setT({ ...t, igstEnabled: e.target.checked })} />
        <span>I also bill guests from other states (IGST instead of CGST + SGST)</span>
      </label>
      <div className="flex flex-wrap gap-3 items-end">
        <label className="w-40">
          <span className="text-xs text-gray-500">Service charge % (all orders)</span>
          <Input type="number" min="0" value={pct(t.serviceChargeBps)} onChange={(e) => setT({ ...t, serviceChargeBps: toBps(e.target.value) })} />
        </label>
        <label className="w-56">
          <span className="text-xs text-gray-500">Round the total</span>
          <select className="w-full border rounded px-2 py-2 text-sm" data-testid="round-off" value={t.roundOff} onChange={(e) => setT({ ...t, roundOff: e.target.value as BillingConfig['tax']['roundOff'] })}>
            <option value="none">Do not round</option>
            <option value="nearest">To the nearest rupee</option>
            <option value="up">Up to the next rupee</option>
            <option value="down">Down to the rupee</option>
          </select>
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={t.serviceChargeTaxable} onChange={(e) => setT({ ...t, serviceChargeTaxable: e.target.checked })} />
        <span>Charge tax on the service charge</span>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={t.chargesTaxable} onChange={(e) => setT({ ...t, chargesTaxable: e.target.checked })} />
        <span>Charge tax on packing and delivery charges</span>
      </label>
      <Button size="sm" variant="primary" data-testid="tax-save" loading={saving} onClick={() => onSave(t)}>Save</Button>
    </Section>
  );
}

function PaymentModes({ data, onSave, saving }: { data: BillingConfig; onSave: (v: PaymentModeConfig[]) => void; saving: boolean }) {
  const [rows, setRows] = useState<PaymentModeConfig[]>(data.paymentModes);
  useEffect(() => setRows(data.paymentModes), [data.paymentModes]);
  const patch = (i: number, p: Partial<PaymentModeConfig>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
  return (
    <Section title="Payment modes" hint="Cash and UPI are always there. Add card, wallet or anything else you take. Every bill must be closed with one of these.">
      <div className="space-y-2">
        {rows.map((m, i) => (
          <div key={m.id} className="flex flex-wrap gap-3 items-end border rounded p-2" data-testid={`mode-${m.id}`}>
            <label className="flex-1 min-w-[8rem]">
              <span className="text-xs text-gray-500">Name</span>
              <Input value={m.name} data-testid={`mode-name-${m.id}`} onChange={(e) => patch(i, { name: e.target.value })} />
            </label>
            <label className="flex items-center gap-2 text-sm pb-2">
              <input type="checkbox" checked={m.enabled} disabled={m.isSystem} data-testid={`mode-enabled-${m.id}`} onChange={(e) => patch(i, { enabled: e.target.checked })} />
              <span>{m.isSystem ? 'Always on' : 'On'}</span>
            </label>
            <label className="flex items-center gap-2 text-sm pb-2">
              <input type="checkbox" checked={m.isCash} onChange={(e) => patch(i, { isCash: e.target.checked })} />
              <span>Counts as cash in the drawer</span>
            </label>
            <label className="flex items-center gap-2 text-sm pb-2">
              <input type="checkbox" checked={m.needsConfirmation} onChange={(e) => patch(i, { needsConfirmation: e.target.checked })} />
              <span>Cashier confirms the money</span>
            </label>
            <label className="flex items-center gap-2 text-sm pb-2">
              <input type="checkbox" checked={m.needsReference} onChange={(e) => patch(i, { needsReference: e.target.checked })} />
              <span>Needs a reference number</span>
            </label>
            {!m.isSystem && <Button size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, k) => k !== i))}>Remove</Button>}
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" data-testid="mode-add" onClick={() => setRows([...rows, {
          id: `mode_${Date.now()}`, name: 'New mode', hindiName: '', enabled: true, isCash: false, needsConfirmation: false, needsReference: false, isSystem: false,
        }])}>Add a mode</Button>
        <Button size="sm" variant="primary" data-testid="mode-save" loading={saving} onClick={() => onSave(rows)}>Save</Button>
      </div>
    </Section>
  );
}

function Switches({ data, onSave, saving }: { data: BillingConfig; onSave: (part: keyof BillingConfig, value: BillingConfig[keyof BillingConfig]) => void; saving: boolean }) {
  const [nonTax, setNonTax] = useState(data.nonTax);
  const [comp, setComp] = useState(data.complimentary);
  const [refund, setRefund] = useState(data.refund);
  const [split, setSplit] = useState(data.split);
  useEffect(() => { setNonTax(data.nonTax); setComp(data.complimentary); setRefund(data.refund); setSplit(data.split); }, [data]);

  return (
    <Section title="Special bills" hint="Switch each one on or off, and choose its name and its number letters.">
      <div className="space-y-4">
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" data-testid="nontax-enabled" checked={nonTax.enabled} onChange={(e) => setNonTax({ ...nonTax, enabled: e.target.checked })} />
            <span>Allow bills with no tax (they get their own numbers and are marked in every report)</span>
          </label>
          <div className="flex gap-3 items-end">
            <label className="w-40"><span className="text-xs text-gray-500">Name</span><Input value={nonTax.label} onChange={(e) => setNonTax({ ...nonTax, label: e.target.value })} /></label>
            <label className="w-28"><span className="text-xs text-gray-500">Bill letters</span><Input value={nonTax.prefix} onChange={(e) => setNonTax({ ...nonTax, prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) })} /></label>
            <Button size="sm" variant="primary" data-testid="nontax-save" loading={saving} onClick={() => onSave('nonTax', nonTax)}>Save</Button>
          </div>
        </div>
        <div className="space-y-2 border-t pt-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" data-testid="comp-enabled" checked={comp.enabled} onChange={(e) => setComp({ ...comp, enabled: e.target.checked })} />
            <span>Allow free (complimentary) bills and items</span>
          </label>
          <div className="flex gap-3 items-end">
            <label className="w-40"><span className="text-xs text-gray-500">Name</span><Input value={comp.label} onChange={(e) => setComp({ ...comp, label: e.target.value })} /></label>
            <label className="flex-1 min-w-[12rem]">
              <span className="text-xs text-gray-500">Ready-made reasons (separated by commas)</span>
              <Input value={comp.reasons.join(', ')} onChange={(e) => setComp({ ...comp, reasons: e.target.value.split(',').map((r) => r.trim()).filter(Boolean) })} />
            </label>
            <Button size="sm" variant="primary" data-testid="comp-save" loading={saving} onClick={() => onSave('complimentary', comp)}>Save</Button>
          </div>
        </div>
        <div className="space-y-2 border-t pt-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" data-testid="refund-enabled" checked={refund.enabled} onChange={(e) => setRefund({ ...refund, enabled: e.target.checked })} />
            <span>Allow money to be given back (a credit note is made; the bill is never changed)</span>
          </label>
          <div className="flex gap-3 items-end">
            <label className="w-40"><span className="text-xs text-gray-500">Credit note letters</span><Input value={refund.prefix} onChange={(e) => setRefund({ ...refund, prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) })} /></label>
            <label className="flex-1 min-w-[12rem]">
              <span className="text-xs text-gray-500">Ready-made reasons (separated by commas)</span>
              <Input value={refund.reasons.join(', ')} onChange={(e) => setRefund({ ...refund, reasons: e.target.value.split(',').map((r) => r.trim()).filter(Boolean) })} />
            </label>
            <Button size="sm" variant="primary" data-testid="refund-save" loading={saving} onClick={() => onSave('refund', refund)}>Save</Button>
          </div>
        </div>
        <div className="space-y-2 border-t pt-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" data-testid="split-enabled" checked={split.enabled} onChange={(e) => setSplit({ ...split, enabled: e.target.checked })} />
            <span>Allow bills to be split by item and shared between people</span>
          </label>
          <div className="flex gap-3 items-end">
            <label className="w-40"><span className="text-xs text-gray-500">Most parts</span>
              <Input type="number" min="2" max="20" value={split.maxParts} onChange={(e) => setSplit({ ...split, maxParts: Math.max(2, Math.min(20, parseInt(e.target.value, 10) || 2)) })} />
            </label>
            <Button size="sm" variant="primary" data-testid="split-save" loading={saving} onClick={() => onSave('split', split)}>Save</Button>
          </div>
        </div>
      </div>
    </Section>
  );
}
