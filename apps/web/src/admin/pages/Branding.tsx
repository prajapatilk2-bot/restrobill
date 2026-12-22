import React, { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  DEFAULT_BILL_SHOW, DEFAULT_KOT_LAYOUT, buildLines,
  type BillCopy, type BillShow, type BrandingConfig, type BusinessProfile, type KotLayout, type KotRules,
  type PrintDoc, type TicketLine, type UpiConfig,
} from '@restrobill/shared';
import { brandingApi } from '../../lib/api';
import { Button, Input } from '../../components';
import { sampleBillDoc, sampleKotDoc, TicketPreview } from '../../components/TicketPreview';

type Tab = 'business' | 'bill' | 'kot' | 'upi';

/**
 * How the shop looks on paper and how it takes UPI money.
 *
 * Nothing here is fixed in the code: the shop's details, the logo, which lines a bill shows, the words on it, the
 * kitchen ticket, who may change an order the kitchen already has, and the two UPI ids.
 */
export default function BrandingPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('business');
  const { data, isLoading, isError, error } = useQuery({ queryKey: ['branding'], queryFn: brandingApi.get });
  const save = useMutation({
    mutationFn: ({ part, value }: { part: keyof BrandingConfig; value: BrandingConfig[keyof BrandingConfig] }) => brandingApi.save(part, value),
    onSuccess: () => { toast.success('Saved'); void qc.invalidateQueries({ queryKey: ['branding'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  if (isError || !data) return <div className="p-6 text-red-700">{(error as Error)?.message ?? 'Could not load these settings.'}</div>;

  const tabs: { id: Tab; label: string }[] = [
    { id: 'business', label: 'Business details' },
    { id: 'bill', label: 'Bill design' },
    { id: 'kot', label: 'Kitchen ticket' },
    { id: 'upi', label: 'UPI' },
  ];

  return (
    <div className="p-6 max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Shop look and UPI</h1>
        <p className="text-sm text-gray-500">Your name, logo and address on the bill, what the bill and the kitchen ticket show, and the UPI ids money is asked to.</p>
      </div>
      <div className="flex gap-2 flex-wrap">
        {tabs.map((t) => (
          <button
            key={t.id} data-testid={`branding-tab-${t.id}`} onClick={() => setTab(t.id)}
            className={`px-3 py-1.5 rounded border text-sm ${tab === t.id ? 'bg-blue-600 text-white border-blue-600' : 'bg-white'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'business' && <Business data={data} onSave={(v) => save.mutate({ part: 'profile', value: v })} saving={save.isPending} />}
      {tab === 'bill' && <BillDesign data={data} onSave={(v) => save.mutate({ part: 'billLayout', value: v })} saving={save.isPending} />}
      {tab === 'kot' && (
        <KitchenTicket
          data={data}
          onSaveLayout={(v) => save.mutate({ part: 'kotLayout', value: v })}
          onSaveRules={(v) => save.mutate({ part: 'kotRules', value: v })}
          saving={save.isPending}
        />
      )}
      {tab === 'upi' && <Upi data={data} onSave={(v) => save.mutate({ part: 'upi', value: v })} saving={save.isPending} />}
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

function Check({ on, onChange, label, testId }: { on: boolean; onChange: (v: boolean) => void; label: string; testId?: string }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={on} data-testid={testId} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

// ─── Business details ─────────────────────────────────────────────────────────

function Business({ data, onSave, saving }: { data: BrandingConfig; onSave: (v: BusinessProfile) => void; saving: boolean }) {
  const [p, setP] = useState<BusinessProfile>(data.profile);
  const file = useRef<HTMLInputElement>(null);
  const set = (x: Partial<BusinessProfile>) => setP({ ...p, ...x });

  /** The logo is kept as a small picture inside the settings, so it travels to the cloud and back with everything else. */
  const pickLogo = (f: File | null): void => {
    if (!f) return;
    if (!/^image\/(png|jpeg)$/.test(f.type)) { toast.error('Please choose a PNG or JPEG picture.'); return; }
    if (f.size > 300_000) { toast.error('That picture is too big. Please use one under 300 KB.'); return; }
    const r = new FileReader();
    r.onload = () => set({ logo: String(r.result ?? '') });
    r.onerror = () => toast.error('That picture could not be read.');
    r.readAsDataURL(f);
  };

  return (
    <Section title="Your business" hint="This is what prints at the top of every bill. Leave a box empty to keep it off the bill.">
      <div className="grid sm:grid-cols-2 gap-3">
        <label><span className="text-xs text-gray-500">Name</span>
          <Input value={p.name} data-testid="profile-name" onChange={(e) => set({ name: e.target.value })} /></label>
        <label><span className="text-xs text-gray-500">Name in Hindi (optional)</span>
          <Input value={p.hindiName} onChange={(e) => set({ hindiName: e.target.value })} /></label>
        <label className="sm:col-span-2"><span className="text-xs text-gray-500">Address</span>
          <textarea
            className="w-full border rounded px-3 py-2 text-sm" rows={3} value={p.address} data-testid="profile-address"
            onChange={(e) => set({ address: e.target.value })}
          /></label>
        <label><span className="text-xs text-gray-500">Phone</span>
          <Input value={p.phone} data-testid="profile-phone" onChange={(e) => set({ phone: e.target.value })} /></label>
        <label><span className="text-xs text-gray-500">Email (optional)</span>
          <Input value={p.email} onChange={(e) => set({ email: e.target.value })} /></label>
        <label><span className="text-xs text-gray-500">GSTIN (optional)</span>
          <Input value={p.gstin} data-testid="profile-gstin" onChange={(e) => set({ gstin: e.target.value.toUpperCase() })} /></label>
        <label><span className="text-xs text-gray-500">FSSAI licence (optional)</span>
          <Input value={p.fssai} data-testid="profile-fssai" onChange={(e) => set({ fssai: e.target.value })} /></label>
        <label className="sm:col-span-2"><span className="text-xs text-gray-500">Thank-you line at the bottom</span>
          <Input value={p.footer} data-testid="profile-footer" onChange={(e) => set({ footer: e.target.value })} /></label>
      </div>

      <div className="border-t pt-3 space-y-2">
        <div className="text-sm font-medium">Logo</div>
        <p className="text-xs text-gray-500">
          A PNG or JPEG under 300 KB. It prints as a picture, so it works on a thermal printer too. Black and white
          prints best.
        </p>
        <div className="flex items-center gap-3">
          {p.logo
            ? <img src={p.logo} alt="Your logo" data-testid="profile-logo-preview" className="h-16 border rounded bg-white object-contain" />
            : <div className="h-16 w-24 border rounded grid place-items-center text-xs text-gray-400">No logo</div>}
          <input ref={file} type="file" accept="image/png,image/jpeg" data-testid="profile-logo-file" className="hidden" onChange={(e) => pickLogo(e.target.files?.[0] ?? null)} />
          <Button variant="secondary" onClick={() => file.current?.click()}>Choose a picture</Button>
          {p.logo && <Button variant="secondary" data-testid="profile-logo-remove" onClick={() => set({ logo: '' })}>Remove</Button>}
        </div>
      </div>

      <Button onClick={() => onSave(p)} disabled={saving} data-testid="profile-save">Save business details</Button>
    </Section>
  );
}

// ─── Bill design ──────────────────────────────────────────────────────────────

const SHOW_LABELS: { key: keyof BillShow; label: string }[] = [
  { key: 'logo', label: 'Logo' },
  { key: 'name', label: 'Shop name' },
  { key: 'hindiName', label: 'Hindi name' },
  { key: 'address', label: 'Address' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'gstin', label: 'GSTIN' },
  { key: 'fssai', label: 'FSSAI' },
  { key: 'headerLines', label: 'Extra header lines' },
  { key: 'billNumber', label: 'Bill number' },
  { key: 'dateTime', label: 'Date and time' },
  { key: 'orderType', label: 'Kind of order' },
  { key: 'tableName', label: 'Table' },
  { key: 'waiter', label: 'Waiter name and code' },
  { key: 'covers', label: 'Number of people' },
  { key: 'customer', label: 'Customer name and mobile' },
  { key: 'itemRate', label: 'Price of one item' },
  { key: 'taxBreakup', label: 'CGST and SGST lines' },
  { key: 'offers', label: 'Offer line' },
  { key: 'savings', label: '"You saved" line' },
  { key: 'paymentLines', label: 'How it was paid' },
  { key: 'upiQr', label: 'UPI QR to pay' },
  { key: 'footer', label: 'Thank-you line' },
  { key: 'specialMarks', label: 'Free / no-tax / part-of-split marks' },
];

function BillDesign({ data, onSave, saving }: { data: BrandingConfig; onSave: (v: BrandingConfig['billLayout']) => void; saving: boolean }) {
  const [L, setL] = useState(data.billLayout);
  const [which, setWhich] = useState<'customer' | 'internal'>('customer');
  const [paper, setPaper] = useState<'58' | '80' | 'a4'>('80');
  const copy: BillCopy = which === 'customer' ? L.customer : L.internal;
  const setCopy = (c: Partial<BillCopy>) => setL({ ...L, [which]: { ...copy, ...c } });
  const setShow = (k: keyof BillShow, v: boolean) => setCopy({ show: { ...copy.show, [k]: v } });

  const doc = useMemo<PrintDoc>(() => sampleBillDoc(data.profile, L, which), [data.profile, L, which]);

  return (
    <div className="grid lg:grid-cols-2 gap-4 items-start">
      <div className="space-y-4">
        <Section title="Which copy" hint="The guest's copy can hide the table and the waiter. The shop copy can show everything.">
          <div className="flex gap-2">
            <Button variant={which === 'customer' ? 'primary' : 'secondary'} data-testid="copy-customer" onClick={() => setWhich('customer')}>Guest copy</Button>
            <Button variant={which === 'internal' ? 'primary' : 'secondary'} data-testid="copy-internal" onClick={() => setWhich('internal')}>Shop copy</Button>
          </div>
          <Check
            on={L.internalEnabled} testId="internal-enabled"
            onChange={(v) => setL({ ...L, internalEnabled: v })}
            label="Also print a second copy for the shop with every bill"
          />
        </Section>

        <Section title="Words on the bill">
          <div className="grid sm:grid-cols-2 gap-3">
            <label><span className="text-xs text-gray-500">Title at the top</span>
              <Input value={copy.title} data-testid="copy-title" onChange={(e) => setCopy({ title: e.target.value })} /></label>
            <label><span className="text-xs text-gray-500">Line under the bill</span>
              <Input value={copy.note} onChange={(e) => setCopy({ note: e.target.value })} /></label>
            <label><span className="text-xs text-gray-500">Heading over the items</span>
              <Input value={L.itemsHeader} onChange={(e) => setL({ ...L, itemsHeader: e.target.value })} /></label>
            <label><span className="text-xs text-gray-500">Word for the total</span>
              <Input value={L.totalLabel} data-testid="total-label" onChange={(e) => setL({ ...L, totalLabel: e.target.value })} /></label>
            <label><span className="text-xs text-gray-500">Logo width in dots (48–576)</span>
              <Input type="number" min="48" max="576" value={L.logoDots} onChange={(e) => setL({ ...L, logoDots: parseInt(e.target.value, 10) || 200 })} /></label>
          </div>
        </Section>

        <Section title="What this copy shows" hint="Switch off anything you do not want printed.">
          <div className="grid sm:grid-cols-2 gap-1">
            {SHOW_LABELS.map((s) => (
              <Check key={s.key} on={copy.show[s.key]} testId={`show-${which}-${s.key}`} onChange={(v) => setShow(s.key, v)} label={s.label} />
            ))}
          </div>
          <button className="text-xs text-blue-700 underline" onClick={() => setCopy({ show: { ...DEFAULT_BILL_SHOW } })}>Put back the usual lines</button>
        </Section>

        <Button onClick={() => onSave(L)} disabled={saving} data-testid="bill-design-save">Save bill design</Button>
      </div>

      <div className="space-y-2 lg:sticky lg:top-4">
        <div className="flex gap-2 items-center">
          <span className="text-sm text-gray-500">Paper</span>
          {(['58', '80', 'a4'] as const).map((p) => (
            <button
              key={p} data-testid={`preview-paper-${p}`} onClick={() => setPaper(p)}
              className={`px-2 py-1 text-xs rounded border ${paper === p ? 'bg-blue-600 text-white border-blue-600' : 'bg-white'}`}
            >
              {p === 'a4' ? 'A4' : `${p} mm`}
            </button>
          ))}
        </div>
        <TicketPreview doc={doc} paper={paper} testId="bill-preview-paper" />
        <p className="text-xs text-gray-500">This is exactly what the printer prints, letter for letter.</p>
      </div>
    </div>
  );
}

// ─── Kitchen ticket ───────────────────────────────────────────────────────────

const KOT_LABELS: { key: keyof KotLayout['show']; label: string }[] = [
  { key: 'shopName', label: 'Shop name' },
  { key: 'kotNumber', label: 'KOT number' },
  { key: 'dateTime', label: 'Date and time' },
  { key: 'orderType', label: 'Kind of order' },
  { key: 'tableName', label: 'Table' },
  { key: 'waiterName', label: 'Waiter name' },
  { key: 'waiterCode', label: 'Waiter code' },
  { key: 'covers', label: 'Number of people' },
  { key: 'course', label: 'Course headings' },
  { key: 'priority', label: 'Urgent mark' },
  { key: 'notes', label: 'Notes on an item' },
  { key: 'addons', label: 'Add-ons' },
];

function KitchenTicket({ data, onSaveLayout, onSaveRules, saving }: {
  data: BrandingConfig; onSaveLayout: (v: KotLayout) => void; onSaveRules: (v: KotRules) => void; saving: boolean;
}) {
  const [K, setK] = useState<KotLayout>(data.kotLayout);
  const [R, setR] = useState<KotRules>(data.kotRules);
  const [kind, setKind] = useState<'new' | 'update' | 'cancel'>('new');
  const doc = useMemo<PrintDoc>(() => sampleKotDoc(data.profile, K, kind), [data.profile, K, kind]);

  return (
    <div className="grid lg:grid-cols-2 gap-4 items-start">
      <div className="space-y-4">
        <Section title="What the kitchen ticket shows">
          <div className="grid sm:grid-cols-2 gap-1">
            {KOT_LABELS.map((s) => (
              <Check key={s.key} on={K.show[s.key]} testId={`kot-show-${s.key}`} onChange={(v) => setK({ ...K, show: { ...K.show, [s.key]: v } })} label={s.label} />
            ))}
          </div>
          <Check on={K.bigItems} testId="kot-big-items" onChange={(v) => setK({ ...K, bigItems: v })} label="Print the item names in big letters" />
          <button className="text-xs text-blue-700 underline" onClick={() => setK({ ...DEFAULT_KOT_LAYOUT })}>Put back the usual kitchen ticket</button>
        </Section>

        <Section title="The big word at the top" hint="The kitchen must see at a glance whether this is new work, extra items, or items to stop.">
          <div className="grid sm:grid-cols-3 gap-3">
            <label><span className="text-xs text-gray-500">New order</span>
              <Input value={K.newTitle} onChange={(e) => setK({ ...K, newTitle: e.target.value })} /></label>
            <label><span className="text-xs text-gray-500">Extra items</span>
              <Input value={K.updateTitle} data-testid="kot-update-title" onChange={(e) => setK({ ...K, updateTitle: e.target.value })} /></label>
            <label><span className="text-xs text-gray-500">Items taken off</span>
              <Input value={K.cancelTitle} data-testid="kot-cancel-title" onChange={(e) => setK({ ...K, cancelTitle: e.target.value })} /></label>
          </div>
          <Button onClick={() => onSaveLayout(K)} disabled={saving} data-testid="kot-layout-save">Save kitchen ticket design</Button>
        </Section>

        <Section
          title="Who may change an order the kitchen already has"
          hint="A reason is always needed, a CANCEL KOT is printed and the kitchen screen shows it."
        >
          <div className="space-y-2 text-sm">
            {([
              ['waiter', 'The waiter does it', 'Fastest. Use it when you trust your waiters.'],
              ['pos', 'Somebody at the billing counter does it', 'The waiter asks; the counter takes the item off.'],
              ['manager', "A manager's PIN is needed", 'Safest. Nothing comes off without a manager.'],
            ] as const).map(([v, label, hint]) => (
              <label key={v} className="flex items-start gap-2">
                <input type="radio" name="kotpolicy" className="mt-1" checked={R.policy === v} data-testid={`kot-policy-${v}`} onChange={() => setR({ ...R, policy: v })} />
                <span><span className="font-medium">{label}</span><br /><span className="text-xs text-gray-500">{hint}</span></span>
              </label>
            ))}
          </div>
          <Check
            on={R.waiterRequests} testId="kot-waiter-requests"
            onChange={(v) => setR({ ...R, waiterRequests: v })}
            label="Waiters may send a change request from their phone"
          />
          <label className="block"><span className="text-xs text-gray-500">Reasons the waiter can pick (one per line)</span>
            <textarea
              className="w-full border rounded px-3 py-2 text-sm" rows={4} data-testid="kot-reasons"
              value={R.reasons.join('\n')}
              onChange={(e) => setR({ ...R, reasons: e.target.value.split('\n') })}
            /></label>
          <Button onClick={() => onSaveRules({ ...R, reasons: R.reasons.map((r) => r.trim()).filter(Boolean) })} disabled={saving} data-testid="kot-rules-save">Save these rules</Button>
        </Section>
      </div>

      <div className="space-y-2 lg:sticky lg:top-4">
        <div className="flex gap-2 items-center">
          <span className="text-sm text-gray-500">Show</span>
          {([['new', 'New'], ['update', 'Extra items'], ['cancel', 'Taken off']] as const).map(([v, label]) => (
            <button
              key={v} data-testid={`kot-preview-${v}`} onClick={() => setKind(v)}
              className={`px-2 py-1 text-xs rounded border ${kind === v ? 'bg-blue-600 text-white border-blue-600' : 'bg-white'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <TicketPreview doc={doc} paper="80" testId="kot-preview-paper" />
      </div>
    </div>
  );
}

// ─── UPI ──────────────────────────────────────────────────────────────────────

function Upi({ data, onSave, saving }: { data: BrandingConfig; onSave: (v: UpiConfig) => void; saving: boolean }) {
  const [u, setU] = useState<UpiConfig>(data.upi);
  const set = (x: Partial<UpiConfig>) => setU({ ...u, ...x });

  return (
    <div className="space-y-4 max-w-3xl">
      <Section title="UPI ids" hint="Two ids: the one you use, and a backup for the day a bank is down. The bill prints a QR for the exact amount.">
        <Check on={u.enabled} testId="upi-enabled" onChange={(v) => set({ enabled: v })} label="Take money by UPI" />
        <div className="grid sm:grid-cols-2 gap-3">
          <label><span className="text-xs text-gray-500">First UPI id</span>
            <Input value={u.primaryId} data-testid="upi-primary-id" placeholder="shopname@okhdfcbank" onChange={(e) => set({ primaryId: e.target.value.trim() })} /></label>
          <label><span className="text-xs text-gray-500">Name shown in the app</span>
            <Input value={u.primaryName} data-testid="upi-primary-name" onChange={(e) => set({ primaryName: e.target.value })} /></label>
          <label><span className="text-xs text-gray-500">Backup UPI id</span>
            <Input value={u.backupId} data-testid="upi-backup-id" placeholder="shopname@ybl" onChange={(e) => set({ backupId: e.target.value.trim() })} /></label>
          <label><span className="text-xs text-gray-500">Backup name shown in the app</span>
            <Input value={u.backupName} data-testid="upi-backup-name" onChange={(e) => set({ backupName: e.target.value })} /></label>
        </div>
        <div className="flex flex-wrap gap-4 items-center pt-1">
          <label className="flex items-center gap-2 text-sm">
            <span className="text-gray-500">Asking money to</span>
            <select
              className="border rounded px-2 py-1 text-sm" value={u.active} data-testid="upi-active"
              onChange={(e) => set({ active: e.target.value as UpiConfig['active'] })}
            >
              <option value="primary">The first id</option>
              <option value="backup">The backup id</option>
            </select>
          </label>
          <Check on={u.printQr} testId="upi-print-qr" onChange={(v) => set({ printQr: v })} label="Print the QR on the bill" />
          <label className="flex items-center gap-2 text-sm">
            <span className="text-gray-500">Move to the backup after</span>
            <Input
              type="number" min="0" max="20" className="w-20" value={u.autoSwitchAfter} data-testid="upi-auto-switch"
              onChange={(e) => set({ autoSwitchAfter: parseInt(e.target.value, 10) || 0 })}
            />
            <span className="text-gray-500">failed payments (0 = never)</span>
          </label>
        </div>
      </Section>

      <Section
        title="Automatic confirmation (optional)"
        hint="Without a payment gateway, a QR is only a request for money. Nothing tells RestroBill whether the guest's app worked, so the cashier still says 'the money came'."
      >
        <label className="flex items-center gap-2 text-sm">
          <span className="text-gray-500">Gateway</span>
          <select className="border rounded px-2 py-1 text-sm" value={u.gateway} data-testid="upi-gateway" onChange={(e) => set({ gateway: e.target.value as UpiConfig['gateway'] })}>
            <option value="none">None (the cashier confirms)</option>
            <option value="razorpay">Razorpay</option>
            <option value="cashfree">Cashfree</option>
          </select>
        </label>
        {u.gateway !== 'none' && (
          <>
            <label className="block max-w-sm"><span className="text-xs text-gray-500">Key id (not the secret)</span>
              <Input value={u.gatewayKeyId} data-testid="upi-gateway-key" onChange={(e) => set({ gatewayKeyId: e.target.value.trim() })} /></label>
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded p-2" data-testid="upi-gateway-note">
              Not active yet. Your choice is saved, but RestroBill does not talk to {u.gateway === 'razorpay' ? 'Razorpay' : 'Cashfree'}
              yet, so every UPI payment still waits for the cashier to say "payment received". The secret key is never
              typed here and is never kept in RestroBill's settings.
            </p>
          </>
        )}
      </Section>

      <Button onClick={() => onSave(u)} disabled={saving} data-testid="upi-save">Save UPI settings</Button>
    </div>
  );
}

export type { TicketLine };
