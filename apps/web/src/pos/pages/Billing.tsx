import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  tables as tablesApi, orders as ordersApi, billing as billingApi, kots as kotsApi,
  payments as paymentsApi, whatsapp as waApi, rupeesDisplay, billingConfigApi, brandingApi, offersApi, refundsApi,
} from '../../lib/api';
import { Button, Badge, Spinner, Modal, Input } from '../../components';
import { useCan } from '../../lib/permissions';
import { wsClient } from '../../lib/ws';
import {
  kotLabel, type Bill, type BillingConfig, type Offer, type Order, type Payment, type KotTicket,
} from '@restrobill/shared';

/** What the cashier chose for this bill before it is made. */
export interface BillChoices {
  orderType: string;
  nonTax: boolean;
  interstate: boolean;
  complimentary: boolean;
  complimentaryReason: string;
  offerIds: string[];
  couponCodes: string[];
  /** order items given free on an otherwise paid bill */
  freeItemIds: string[];
}

const confirmedPaid = (b: Bill): number =>
  b.payments.filter((p) => p.status === 'confirmed').reduce((sum, p) => sum + p.amount, 0);

type Tab = 'order' | 'billing' | 'payment';

export default function BillingPage() {
  const { id: tableId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('order');
  const [voidReason, setVoidReason] = useState('');
  const [showVoidModal, setShowVoidModal] = useState(false);
  const [voidBillId, setVoidBillId] = useState<string | null>(null);
  const [discountPct, setDiscountPct] = useState(0);
  const [discountAmt, setDiscountAmt] = useState(0);
  const [choices, setChoices] = useState<BillChoices>({ orderType: 'dine_in', nonTax: false, interstate: false, complimentary: false, complimentaryReason: '', offerIds: [], couponCodes: [], freeItemIds: [] });

  const { data: table } = useQuery({
    queryKey: ['table', tableId],
    queryFn: () => tablesApi.list().then((ts) => ts.find((t) => t.id === tableId)),
  });

  const { data: allOrders = [] } = useQuery({
    queryKey: ['orders', tableId],
    queryFn: () => ordersApi.listByTable(tableId!),
    enabled: !!tableId,
    refetchInterval: 15_000,
  });
  // Only the CURRENT sitting: orders that are still open. Finished orders belong to the Bills history.
  const activeOrders = allOrders.filter((o) => o.status === 'placed');

  const { data: bills = [] } = useQuery<Bill[]>({
    queryKey: ['bills', tableId],
    queryFn: () => billingApi.listByTable(tableId!),
    enabled: !!tableId,
  });

  useEffect(() => {
    const unsub = wsClient.on('order.placed', () => qc.invalidateQueries({ queryKey: ['orders', tableId] }));
    const unsub2 = wsClient.on('bill.finalized', () => qc.invalidateQueries({ queryKey: ['bills', tableId] }));
    return () => { unsub(); unsub2(); };
  }, [qc, tableId]);

  const { data: config } = useQuery({ queryKey: ['billing-config'], queryFn: () => billingConfigApi.get() });

  // dine-in is the kind of order a table always has; the owner can rename it but never remove it
  const discountBody = () => (discountPct > 0
    ? { discountType: 'percent' as const, discountValue: Math.round(discountPct * 100) }
    : discountAmt > 0
      ? { discountType: 'flat' as const, discountValue: Math.round(discountAmt * 100) }
      : {});
  const billBody = () => ({
    tableId: tableId!,
    orderType: choices.orderType,
    nonTax: choices.nonTax,
    interstate: choices.interstate,
    complimentary: choices.complimentary,
    complimentaryReason: choices.complimentaryReason || undefined,
    complimentaryItemIds: choices.freeItemIds,
    offerIds: choices.offerIds,
    couponCodes: choices.couponCodes,
    ...discountBody(),
  });

  const createBill = useMutation({
    mutationFn: () => {
      // Percent is sent in basis points (10% = 1000); a fixed discount is sent in paise.
      const discount = discountBody();
      void discount;
      return billingApi.create(billBody());
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['bills', tableId] });
      toast.success('Bill created');
      setDiscountPct(0);
      setDiscountAmt(0);
      setTab('payment');
    },
    onError: (e: Error) => toast.error(e.message || 'Could not create the bill'),
  });

  const printBill = useMutation({
    mutationFn: (billId: string) => billingApi.print(billId),
    onSuccess: () => toast.success('Print queued'),
    onError: (e: Error) => toast.error(e.message || 'Print failed'),
  });

  const voidBill = useMutation({
    mutationFn: ({ billId, reason }: { billId: string; reason: string }) =>
      billingApi.voidBill(billId, reason),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['bills', tableId] });
      setShowVoidModal(false);
      setVoidReason('');
      toast.success('Bill voided');
    },
    onError: (e: Error) => toast.error(e.message || 'Could not void the bill'),
  });

  // The bill we are working on now:
  //  - a bill that is not fully paid yet, or
  //  - the bill that was just paid, while the table is waiting to be marked free.
  // Older paid bills of earlier customers are never shown here (see Bills history).
  const unpaidBill = bills.find((b) => b.status === 'finalized' && confirmedPaid(b) < b.grandTotal);
  const justPaidBill =
    !unpaidBill && activeOrders.length === 0 && table?.status === 'cleaning'
      ? bills.find((b) => b.status === 'finalized')
      : undefined;
  const activeBill = unpaidBill ?? justPaidBill;
  const billedItemIds = new Set((activeBill?.items ?? []).map((i) => i.orderItemId).filter(Boolean) as string[]);
  const hasUnbilledItems = activeOrders.some((o) => o.items.some((i) => !i.cancelledAt && !billedItemIds.has(i.id)));

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-4">
      <div className="flex items-center gap-4">
        <button onClick={() => navigate('/pos/tables')} className="text-brand-600 hover:underline text-sm">
          ← Tables
        </button>
        <h1 className="text-2xl font-bold text-gray-900">
          {table?.name ?? 'Loading…'}
        </h1>
        {table && (
          <Badge variant={table.status === 'free' ? 'green' : table.status === 'occupied' ? 'red' : 'yellow'}>
            {table.status}
          </Badge>
        )}
      </div>

      <div className="flex gap-2 border-b">
        {(['order', 'billing', 'payment'] as Tab[]).map((t) => (
          <button
            key={t}
            data-testid={`tab-${t}`}
            onClick={() => setTab(t)}
            className={`px-4 py-2 text-sm font-medium capitalize border-b-2 -mb-px transition-colors ${
              tab === t ? 'border-brand-500 text-brand-700' : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {t === 'order' ? 'Orders' : t === 'billing' ? 'Create Bill' : 'Payment'}
          </button>
        ))}
      </div>

      {tab === 'order' && <OrdersPanel orders={activeOrders} billedItemIds={billedItemIds} />}
      {tab === 'billing' && (
        <BillingPanel
          tableId={tableId!}
          orders={activeOrders}
          activeBill={activeBill}
          hasUnbilledItems={hasUnbilledItems && !!unpaidBill}
          discountPct={discountPct}
          setDiscountPct={setDiscountPct}
          discountAmt={discountAmt}
          setDiscountAmt={setDiscountAmt}
          onCreateBill={() => createBill.mutate()}
          onPrint={(id) => printBill.mutate(id)}
          onVoid={(id) => { setVoidBillId(id); setShowVoidModal(true); }}
          isCreating={createBill.isPending}
          config={config}
          choices={choices}
          setChoices={setChoices}
          billBody={billBody}
          onSplit={() => { qc.invalidateQueries({ queryKey: ['bills', tableId] }); setTab('payment'); }}
        />
      )}
      {tab === 'payment' && activeBill && (
        <PaymentPanel key={activeBill.id} bill={activeBill} config={config} onComplete={() => navigate('/pos/tables')} />
      )}
      {tab === 'payment' && !activeBill && (
        <div className="text-gray-400 text-center py-10">No bill waiting for payment. Create a bill first.</div>
      )}

      <Modal open={showVoidModal} title="Void Bill" onClose={() => setShowVoidModal(false)}>
        <div className="space-y-3">
          <p className="text-sm text-gray-600">Reason is required and will be audited.</p>
          <Input
            placeholder="Reason for void…"
            value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
          />
          <div className="flex gap-2 justify-end">
            <Button variant="secondary" onClick={() => setShowVoidModal(false)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={!voidReason.trim() || voidBill.isPending}
              onClick={() => voidBillId && voidBill.mutate({ billId: voidBillId, reason: voidReason })}
            >
              Void Bill
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function OrdersPanel({ orders, billedItemIds }: { orders: Order[]; billedItemIds: Set<string> }) {
  if (!orders.length) return <div className="text-gray-400 text-center py-10">No active orders for this table.</div>;
  return (
    <div className="space-y-3">
      {orders.map((o) => <OrderCard key={o.id} order={o} billedItemIds={billedItemIds} />)}
    </div>
  );
}

function OrderCard({ order: o, billedItemIds }: { order: Order; billedItemIds: Set<string> }) {
  const qc = useQueryClient();
  const [confirmingItem, setConfirmingItem] = useState<string | null>(null);
  // the kitchen needs to know WHY an item is coming off, so the reason is asked before anything happens
  const [reason, setReason] = useState('');
  const { data: branding } = useQuery({ queryKey: ['branding'], queryFn: brandingApi.get });
  const reasons = branding?.kotRules.reasons ?? [];

  const { data: kotList = [] } = useQuery<KotTicket[]>({
    queryKey: ['kots', o.id],
    queryFn: () => kotsApi.listForOrder(o.id),
  });

  const cancelItem = useMutation({
    mutationFn: (itemId: string) => ordersApi.cancelItems(o.id, [itemId], reason.trim()),
    onSuccess: () => {
      setConfirmingItem(null);
      setReason('');
      toast.success('Item cancelled – CANCEL KOT sent to the kitchen printer');
      qc.invalidateQueries({ queryKey: ['orders'] });
      // the CANCEL KOT is created a moment after the cancel call returns
      setTimeout(() => qc.invalidateQueries({ queryKey: ['kots', o.id] }), 600);
    },
    onError: (e: Error) => { toast.error(e.message || 'Could not cancel the item'); },
  });

  const reprint = useMutation({
    mutationFn: (kotId: string) => kotsApi.reprint(kotId),
    onSuccess: () => toast.success('KOT reprint sent to the kitchen printer'),
    onError: (e: Error) => toast.error(e.message || 'Reprint failed'),
  });

  return (
    <div className="bg-white rounded-lg border p-4" data-testid="order-card">
      <div className="flex items-center justify-between mb-2">
        <span className="font-medium text-sm">Order #{o.id.slice(-6)}</span>
        <Badge variant={o.status === 'placed' ? 'yellow' : o.status === 'completed' ? 'green' : 'gray'}>
          {o.status}
        </Badge>
      </div>
      {o.items?.map((item) => {
        const cancelled = !!item.cancelledAt;
        const billed = billedItemIds.has(item.id);
        return (
          <div key={item.id} className="text-sm flex items-center justify-between py-0.5 gap-2">
            <span className={cancelled ? 'line-through text-gray-400' : ''}>
              {item.quantity}× {item.menuItemName}
              {cancelled && <span className="ml-2 text-xs text-red-500 no-underline">cancelled</span>}
            </span>
            <span className="flex items-center gap-2">
              <span className="text-gray-500">{rupeesDisplay(item.unitPrice * item.quantity)}</span>
              {!cancelled && o.status === 'placed' && (
                confirmingItem === item.id ? (
                  <span className="flex flex-wrap gap-1 items-center justify-end">
                    {reasons.length > 0 && (
                      <select
                        className="border rounded px-1 py-1 text-xs" value={reasons.includes(reason) ? reason : ''}
                        data-testid="cancel-reason-pick" onChange={(e) => setReason(e.target.value)}
                      >
                        <option value="">Why?</option>
                        {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
                      </select>
                    )}
                    <Input
                      className="w-36 text-xs" placeholder="Reason" value={reason}
                      data-testid="cancel-reason" onChange={(e) => setReason(e.target.value)}
                    />
                    <Button
                      size="sm" variant="danger" loading={cancelItem.isPending}
                      data-testid="cancel-item-confirm" disabled={!reason.trim()}
                      onClick={() => cancelItem.mutate(item.id)}
                    >
                      Yes, cancel
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => { setConfirmingItem(null); setReason(''); }}>No</Button>
                  </span>
                ) : (
                  <button
                    className="text-xs text-red-600 hover:underline disabled:text-gray-300 disabled:no-underline"
                    disabled={billed}
                    title={billed ? 'This item is already on a bill. Void the bill first.' : 'Cancel this item'}
                    aria-label={`Cancel item ${item.menuItemName}`}
                    onClick={() => setConfirmingItem(item.id)}
                  >
                    Cancel item
                  </button>
                )
              )}
            </span>
          </div>
        );
      })}
      {kotList.length > 0 && (
        <div className="mt-3 pt-2 border-t flex flex-wrap gap-2">
          {kotList.map((k) => (
            <span key={k.id} className="inline-flex items-center gap-2 text-xs bg-gray-50 border rounded-full pl-3 pr-1 py-0.5">
              <span>KOT #{kotLabel(k)}{k.isCancel ? ' (CANCEL)' : ''}</span>
              <button
                className="px-2 py-0.5 rounded-full bg-white border hover:bg-gray-100"
                aria-label={`Reprint KOT ${kotLabel(k)}${k.isCancel ? ' cancel' : ''}`}
                disabled={reprint.isPending}
                onClick={() => reprint.mutate(k.id)}
              >
                🖨️ Reprint
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function BillingPanel({
  orders, activeBill, hasUnbilledItems, discountPct, setDiscountPct, discountAmt, setDiscountAmt,
  onCreateBill, onPrint, onVoid, isCreating, config, choices, setChoices, billBody, onSplit,
}: {
  tableId: string;
  orders: Order[];
  activeBill?: Bill;
  hasUnbilledItems: boolean;
  discountPct: number; setDiscountPct: (n: number) => void;
  discountAmt: number; setDiscountAmt: (n: number) => void;
  onCreateBill: () => void;
  onPrint: (id: string) => void;
  onVoid: (id: string) => void;
  isCreating: boolean;
  config?: BillingConfig;
  choices: BillChoices;
  setChoices: React.Dispatch<React.SetStateAction<BillChoices>>;
  billBody: () => Record<string, unknown>;
  onSplit: () => void;
}) {
  const [waPhone, setWaPhone] = useState('');
  const hasOrders = orders.some((o) => o.status !== 'cancelled');

  const sendWa = useMutation({
    mutationFn: ({ billId, mobile }: { billId: string; mobile: string }) =>
      waApi.send(billId, mobile, 'bill'),
    onSuccess: () => toast.success('Bill queued for WhatsApp'),
    onError: () => toast.error('WhatsApp send failed'),
  });

  if (activeBill) {
    const mobile = activeBill.customerMobile ?? waPhone;
    return (
      <div className="bg-white rounded-lg border p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <div className="font-semibold">Bill #{activeBill.billNumber}</div>
            <div className="text-sm text-gray-500">
              <Badge variant={activeBill.status === 'finalized' ? 'green' : activeBill.status === 'void' ? 'red' : 'yellow'}>
                {activeBill.status}
              </Badge>
            </div>
          </div>
          <div className="text-right">
            <div className="text-xl font-bold">{rupeesDisplay(activeBill.grandTotal)}</div>
            <div className="text-xs text-gray-500">incl. taxes</div>
          </div>
        </div>
        <div className="text-sm space-y-1 border-t pt-2">
          <div className="flex justify-between"><span>Subtotal</span><span>{rupeesDisplay(activeBill.subtotal)}</span></div>
          {activeBill.discountAmount > 0 && <div className="flex justify-between text-red-600"><span>Discount</span><span>-{rupeesDisplay(activeBill.discountAmount)}</span></div>}
          {activeBill.cgstAmount > 0 && <div className="flex justify-between text-gray-500"><span>CGST</span><span>{rupeesDisplay(activeBill.cgstAmount)}</span></div>}
          {activeBill.sgstAmount > 0 && <div className="flex justify-between text-gray-500"><span>SGST</span><span>{rupeesDisplay(activeBill.sgstAmount)}</span></div>}
          {activeBill.serviceChargeAmount > 0 && <div className="flex justify-between text-gray-500"><span>Service Charge</span><span>{rupeesDisplay(activeBill.serviceChargeAmount)}</span></div>}
          {activeBill.roundOff !== 0 && <div className="flex justify-between text-gray-400 text-xs"><span>Round-off</span><span>{rupeesDisplay(activeBill.roundOff)}</span></div>}
        </div>
        {hasUnbilledItems && (
          <p className="text-xs text-amber-700 bg-amber-50 rounded p-2">
            New items were added after this bill was made. Finish this payment first, then bill the new items — or void this bill and make a new one.
          </p>
        )}
        {activeBill.status === 'finalized' && (
          <div className="border-t pt-2 space-y-2">
            {!activeBill.customerMobile && (
              <Input
                placeholder="Customer mobile for WhatsApp (10 digits)"
                value={waPhone}
                onChange={(e) => setWaPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
              />
            )}
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => onPrint(activeBill.id)}>🖨️ Print</Button>
              <Button
                size="sm" variant="secondary"
                disabled={mobile.length < 10 || sendWa.isPending}
                onClick={() => sendWa.mutate({ billId: activeBill.id, mobile })}
              >
                {sendWa.isPending ? '…' : '💬 WhatsApp'}
              </Button>
              <Button size="sm" variant="danger" onClick={() => onVoid(activeBill.id)}>Void</Button>
            </div>
          </div>
        )}
        {activeBill.status === 'void' && (
          <div className="flex gap-2 border-t pt-2">
            <Button size="sm" variant="secondary" onClick={() => onPrint(activeBill.id)}>🖨️ Print</Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <NewBillPanel
      orders={orders} hasOrders={hasOrders} isCreating={isCreating} onCreateBill={onCreateBill}
      discountPct={discountPct} setDiscountPct={setDiscountPct} discountAmt={discountAmt} setDiscountAmt={setDiscountAmt}
      config={config} choices={choices} setChoices={setChoices} billBody={billBody} onSplit={onSplit}
    />
  );
}

/** Everything the cashier can choose before the bill is made, with the total updating as they choose. */
function NewBillPanel({
  orders, hasOrders, isCreating, onCreateBill, discountPct, setDiscountPct, discountAmt, setDiscountAmt,
  config, choices, setChoices, billBody, onSplit,
}: {
  orders: Order[]; hasOrders: boolean; isCreating: boolean; onCreateBill: () => void;
  discountPct: number; setDiscountPct: (n: number) => void;
  discountAmt: number; setDiscountAmt: (n: number) => void;
  config?: BillingConfig; choices: BillChoices; setChoices: React.Dispatch<React.SetStateAction<BillChoices>>;
  billBody: () => Record<string, unknown>; onSplit: () => void;
}) {
  const can = useCan();
  const [coupon, setCoupon] = useState('');
  const [showSplit, setShowSplit] = useState(false);
  const { data: offers = [] } = useQuery<Offer[]>({ queryKey: ['offers'], queryFn: () => offersApi.list() });
  const set = (part: Partial<BillChoices>) => setChoices((c) => ({ ...c, ...part }));

  // the live total: the server works it out, so the screen and the bill can never disagree
  const body = billBody();
  const { data: quote } = useQuery({
    queryKey: ['bill-quote', JSON.stringify(body)],
    queryFn: () => billingApi.quote(body),
    enabled: hasOrders,
  });

  const liveItems = orders.flatMap((o) => o.items.filter((i) => !i.cancelledAt).map((i) => ({ ...i, orderId: o.id })));
  const types = (config?.orderTypes ?? []).filter((t) => t.enabled && !t.onHold);
  const pickable = offers.filter((o) => !o.couponCode && !o.autoApply);

  return (
    <div className="space-y-4">
      {!hasOrders && <p className="text-sm text-gray-500">No orders to bill yet.</p>}

      {types.length > 1 && (
        <div className="bg-white rounded-lg border p-4 space-y-2">
          <h3 className="font-medium text-sm">Kind of order</h3>
          <div className="flex flex-wrap gap-2">
            {types.map((t) => (
              <button
                key={t.id}
                data-testid={`order-type-${t.id}`}
                onClick={() => set({ orderType: t.id })}
                className={`px-3 py-1.5 text-sm rounded-full border ${choices.orderType === t.id ? 'bg-brand-600 text-white border-brand-600' : 'bg-white hover:bg-gray-50'}`}
              >
                {t.name}{t.hindiName ? ` / ${t.hindiName}` : ''}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="bg-white rounded-lg border p-4 space-y-3">
        <h3 className="font-medium text-sm">Discount (optional) <span className="text-xs text-gray-400 font-normal">— use % or ₹, not both</span></h3>
        <div className="flex gap-3">
          <label className="flex-1">
            <span className="text-xs text-gray-500">Percent %</span>
            <Input type="number" min="0" max="100" value={discountPct || ''}
              onChange={(e) => { setDiscountPct(parseFloat(e.target.value) || 0); setDiscountAmt(0); }} />
          </label>
          <label className="flex-1">
            <span className="text-xs text-gray-500">Fixed ₹</span>
            <Input type="number" min="0" value={discountAmt || ''}
              onChange={(e) => { setDiscountAmt(parseFloat(e.target.value) || 0); setDiscountPct(0); }} />
          </label>
        </div>
      </div>

      {(pickable.length > 0 || offers.some((o) => o.couponCode)) && (
        <div className="bg-white rounded-lg border p-4 space-y-2" data-testid="offers-box">
          <h3 className="font-medium text-sm">Offers</h3>
          {pickable.map((o) => (
            <label key={o.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                data-testid={`offer-${o.id}`}
                checked={choices.offerIds.includes(o.id)}
                onChange={(e) => set({ offerIds: e.target.checked ? [...choices.offerIds, o.id] : choices.offerIds.filter((x) => x !== o.id) })}
              />
              <span>{o.name}</span>
            </label>
          ))}
          <div className="flex gap-2 items-end">
            <label className="flex-1">
              <span className="text-xs text-gray-500">Coupon code</span>
              <Input data-testid="coupon-input" value={coupon} onChange={(e) => setCoupon(e.target.value.toUpperCase())} placeholder="e.g. FEST" />
            </label>
            <Button size="sm" variant="secondary" data-testid="coupon-apply" onClick={() => { if (coupon.trim()) { set({ couponCodes: [...new Set([...choices.couponCodes, coupon.trim()])] }); setCoupon(''); } }}>Use</Button>
          </div>
          {choices.couponCodes.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {choices.couponCodes.map((c) => (
                <button key={c} className="text-xs bg-gray-100 rounded-full px-2 py-0.5" onClick={() => set({ couponCodes: choices.couponCodes.filter((x) => x !== c) })}>
                  {c} ✕
                </button>
              ))}
            </div>
          )}
          {(quote?.offers.length ?? 0) > 0 && (
            <p className="text-xs text-green-700" data-testid="offers-applied">
              Offer used: {quote!.offers.map((o) => `${o.name} (−${rupeesDisplay(o.discount)})`).join(', ')}
            </p>
          )}
        </div>
      )}

      {(can('bill.complimentary') || can('bill.nonTax')) && (
        <div className="bg-white rounded-lg border p-4 space-y-3">
          <h3 className="font-medium text-sm">Special bills</h3>
          {can('bill.complimentary') && config?.complimentary.enabled && (
            <>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" data-testid="complimentary-toggle" checked={choices.complimentary}
                  onChange={(e) => set({ complimentary: e.target.checked, freeItemIds: e.target.checked ? [] : choices.freeItemIds })} />
                <span>{config.complimentary.label} — the whole bill is free</span>
              </label>
              {!choices.complimentary && liveItems.length > 0 && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-brand-700">Give only some items free</summary>
                  <div className="mt-2 space-y-1">
                    {liveItems.map((i) => (
                      <label key={i.id} className="flex items-center gap-2">
                        <input type="checkbox" data-testid={`free-item-${i.id}`} checked={choices.freeItemIds.includes(i.id)}
                          onChange={(e) => set({ freeItemIds: e.target.checked ? [...choices.freeItemIds, i.id] : choices.freeItemIds.filter((x) => x !== i.id) })} />
                        <span>{i.quantity}× {i.menuItemName}</span>
                      </label>
                    ))}
                  </div>
                </details>
              )}
              {(choices.complimentary || choices.freeItemIds.length > 0) && (
                <Input data-testid="complimentary-reason" placeholder="Why is it free? (needed)" value={choices.complimentaryReason}
                  onChange={(e) => set({ complimentaryReason: e.target.value })} />
              )}
            </>
          )}
          {can('bill.nonTax') && config?.nonTax.enabled && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" data-testid="non-tax-toggle" checked={choices.nonTax} onChange={(e) => set({ nonTax: e.target.checked })} />
              <span>{config.nonTax.label} — no tax on this bill, own number series</span>
            </label>
          )}
          {config?.tax.igstEnabled && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" data-testid="interstate-toggle" checked={choices.interstate} onChange={(e) => set({ interstate: e.target.checked })} />
              <span>Guest is from another state (IGST instead of CGST + SGST)</span>
            </label>
          )}
        </div>
      )}

      {quote && hasOrders && (
        <div className="bg-white rounded-lg border p-4 text-sm space-y-1" data-testid="bill-preview">
          <div className="flex justify-between"><span>Items</span><span>{rupeesDisplay(quote.math.subtotal)}</span></div>
          {quote.math.complimentaryAmount > 0 && <div className="flex justify-between text-green-700"><span>Free (complimentary)</span><span>−{rupeesDisplay(quote.math.complimentaryAmount)}</span></div>}
          {quote.math.discountAmount > 0 && <div className="flex justify-between text-red-600"><span>Discount</span><span>−{rupeesDisplay(quote.math.discountAmount)}</span></div>}
          {quote.math.offerDiscount > 0 && <div className="flex justify-between text-red-600"><span>Offer</span><span>−{rupeesDisplay(quote.math.offerDiscount)}</span></div>}
          {quote.math.packagingAmount > 0 && <div className="flex justify-between"><span>Packing</span><span>{rupeesDisplay(quote.math.packagingAmount)}</span></div>}
          {quote.math.deliveryAmount > 0 && <div className="flex justify-between"><span>Delivery</span><span>{rupeesDisplay(quote.math.deliveryAmount)}</span></div>}
          {quote.math.serviceChargeAmount > 0 && <div className="flex justify-between"><span>Service charge</span><span>{rupeesDisplay(quote.math.serviceChargeAmount)}</span></div>}
          {quote.math.cgstAmount > 0 && <div className="flex justify-between text-gray-500"><span>CGST</span><span>{rupeesDisplay(quote.math.cgstAmount)}</span></div>}
          {quote.math.sgstAmount > 0 && <div className="flex justify-between text-gray-500"><span>SGST</span><span>{rupeesDisplay(quote.math.sgstAmount)}</span></div>}
          {quote.math.igstAmount > 0 && <div className="flex justify-between text-gray-500"><span>IGST</span><span>{rupeesDisplay(quote.math.igstAmount)}</span></div>}
          {quote.math.roundOff !== 0 && <div className="flex justify-between text-gray-400 text-xs"><span>Round-off</span><span>{rupeesDisplay(quote.math.roundOff)}</span></div>}
          <div className="flex justify-between font-bold text-base border-t pt-1" data-testid="preview-total">
            <span>Total</span><span>{rupeesDisplay(quote.math.grandTotal)}</span>
          </div>
        </div>
      )}

      <div className="flex gap-2">
        <Button
          variant="primary"
          data-testid="create-bill-submit"
          disabled={!hasOrders || isCreating}
          onClick={onCreateBill}
          className="flex-1"
        >
          {isCreating ? 'Creating…' : 'Create Bill'}
        </Button>
        {can('bill.split') && config?.split.enabled && (
          <Button variant="secondary" data-testid="split-open" disabled={!hasOrders} onClick={() => setShowSplit(true)}>Split by item</Button>
        )}
      </div>

      {showSplit && (
        <SplitByItemModal
          items={liveItems}
          maxParts={config?.split.maxParts ?? 10}
          body={body}
          onClose={() => setShowSplit(false)}
          onDone={() => { setShowSplit(false); onSplit(); }}
        />
      )}
    </div>
  );
}

/** Each guest gets their own bill with their own number. Every portion must be in exactly one part. */
function SplitByItemModal({ items, maxParts, body, onClose, onDone }: {
  items: { id: string; menuItemName: string; quantity: number }[];
  maxParts: number;
  body: Record<string, unknown>;
  onClose: () => void;
  onDone: () => void;
}) {
  const [parts, setParts] = useState(2);
  // where each portion of each item goes: itemId → list of part numbers, one for every portion
  const [place, setPlace] = useState<Record<string, number[]>>(() =>
    Object.fromEntries(items.map((i) => [i.id, Array.from({ length: i.quantity }, () => 0)])));

  const move = (itemId: string, index: number, part: number) =>
    setPlace((p) => ({ ...p, [itemId]: p[itemId].map((v, k) => (k === index ? part : v)) }));

  const split = useMutation({
    mutationFn: () => {
      const grouped: { orderItemId: string; portion: number }[][] = Array.from({ length: parts }, () => []);
      for (const [itemId, where] of Object.entries(place)) {
        for (let part = 0; part < parts; part++) {
          const n = where.filter((w) => w === part).length;
          if (n > 0) grouped[part].push({ orderItemId: itemId, portion: n });
        }
      }
      return billingApi.split({ ...body, parts: grouped });
    },
    onSuccess: (bills) => { toast.success(`${bills.length} bills made: ${bills.map((b) => b.billNumber).join(', ')}`); onDone(); },
    onError: (e: Error) => toast.error(e.message || 'Could not split the bill'),
  });

  const empty = Array.from({ length: parts }, (_, p) => Object.values(place).every((w) => !w.includes(p)));

  return (
    <Modal open title="Split the bill by item" onClose={onClose}>
      <div className="space-y-3">
        <label className="text-sm flex items-center gap-2">
          <span>How many bills?</span>
          <Input type="number" min="2" max={String(maxParts)} className="w-20" data-testid="split-parts"
            value={parts} onChange={(e) => {
              const n = Math.max(2, Math.min(maxParts, parseInt(e.target.value, 10) || 2));
              setParts(n);
              setPlace((p) => Object.fromEntries(Object.entries(p).map(([k, w]) => [k, w.map((v) => (v >= n ? 0 : v))])));
            }} />
        </label>
        <div className="space-y-2 max-h-72 overflow-auto">
          {items.map((i) => (
            <div key={i.id} className="text-sm border rounded p-2">
              <div className="font-medium">{i.menuItemName}</div>
              {place[i.id]?.map((part, index) => (
                <div key={index} className="flex items-center gap-2 mt-1">
                  <span className="text-xs text-gray-500 w-16">Portion {index + 1}</span>
                  <select
                    className="border rounded px-2 py-1 text-sm"
                    data-testid={`split-${i.id}-${index}`}
                    value={part}
                    onChange={(e) => move(i.id, index, parseInt(e.target.value, 10))}
                  >
                    {Array.from({ length: parts }, (_, p) => <option key={p} value={p}>Bill {p + 1}</option>)}
                  </select>
                </div>
              ))}
            </div>
          ))}
        </div>
        {empty.some(Boolean) && <p className="text-xs text-amber-700">Bill {empty.findIndex(Boolean) + 1} has no items yet.</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" data-testid="split-submit" disabled={empty.some(Boolean) || split.isPending} onClick={() => split.mutate()}>
            {split.isPending ? 'Making bills…' : 'Make the bills'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function PaymentPanel({ bill, config, onComplete }: { bill: Bill; config?: BillingConfig; onComplete: () => void }) {
  const qc = useQueryClient();
  const [method, setMethod] = useState<string>('cash');
  const [cashAmount, setCashAmount] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [upiRef, setUpiRef] = useState('');
  const [showRefund, setShowRefund] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const can = useCan();
  const canRefund = can('bill.refund');
  const canSplit = can('bill.split');
  const modes = (config?.paymentModes ?? []).filter((m) => m.enabled);
  const chosenMode = modes.find((m) => m.id === method);
  const { data: refunds = [] } = useQuery({ queryKey: ['refunds', bill.id], queryFn: () => refundsApi.forBill(bill.id), enabled: canRefund });

  const { data: billPayments = [] } = useQuery<Payment[]>({
    queryKey: ['payments', bill.id],
    queryFn: () => paymentsApi.listByBill(bill.id),
    refetchInterval: 5000,
  });

  const paidAmount = billPayments.filter((p) => p.status === 'confirmed').reduce((s, p) => s + p.amount, 0);
  const pendingAmount = bill.grandTotal - paidAmount;

  // After a payment is confirmed the orders, bills and table status may all have changed.
  const refreshAfterPayment = () => {
    qc.invalidateQueries({ queryKey: ['payments', bill.id] });
    qc.invalidateQueries({ queryKey: ['bills'] });
    qc.invalidateQueries({ queryKey: ['orders'] });
    qc.invalidateQueries({ queryKey: ['table'] });
    qc.invalidateQueries({ queryKey: ['tables'] });
  };

  const addPayment = useMutation({
    mutationFn: (data: { amount: number; method: string; upiRef?: string }) =>
      paymentsApi.create(bill.id, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['payments', bill.id] }); },
    onError: (e: Error) => toast.error(e.message || 'Could not record the payment'),
  });

  const confirmPayment = useMutation({
    mutationFn: (paymentId: string) => paymentsApi.confirm(paymentId),
    onSuccess: refreshAfterPayment,
    onError: (e: Error) => toast.error(e.message || 'Could not confirm the payment'),
  });

  // UPI: the cashier has looked at the bank / UPI app and sees the money. Only then we record it.
  const upiReceived = useMutation({
    mutationFn: async () => {
      const created = await paymentsApi.create(bill.id, { amount: pendingAmount, method: 'upi' });
      return paymentsApi.confirm(created.id, upiRef.trim() || undefined);
    },
    onSuccess: () => {
      setUpiRef('');
      toast.success('UPI payment recorded');
      refreshAfterPayment();
    },
    onError: (e: Error) => {
      qc.invalidateQueries({ queryKey: ['payments', bill.id] });
      toast.error(e.message || 'Could not record the UPI payment');
    },
  });

  // which UPI id the QR asks money to, and how many payments in a row did not come
  const [upiWhich, setUpiWhich] = useState<'primary' | 'backup'>('primary');
  const [upiId, setUpiId] = useState('');
  const [upiBusy, setUpiBusy] = useState(false);
  const { data: upiState } = useQuery({
    queryKey: ['upi-state'],
    queryFn: brandingApi.upiState,
    enabled: method === 'upi',
  });

  const loadQr = async () => {
    try {
      const data = await paymentsApi.getUpiQr(bill.id, pendingAmount);
      setQrDataUrl(data.qrDataUrl);
      setUpiWhich(data.which);
      setUpiId(data.upiId);
    } catch (e) {
      setQrDataUrl('');
      toast.error((e as Error).message || 'The UPI QR could not be made.');
    }
  };

  useEffect(() => {
    if (method === 'upi' && pendingAmount > 0) void loadQr();
  }, [method, pendingAmount]);

  /** The cashier presses "Use the backup UPI id" (or goes back to the first one). */
  const switchUpi = async (which: 'primary' | 'backup') => {
    setUpiBusy(true);
    try {
      await brandingApi.useUpi(which);
      await qc.invalidateQueries({ queryKey: ['upi-state'] });
      await loadQr();
      toast.success(which === 'backup' ? 'Now asking for money on the backup UPI id' : 'Back on the first UPI id');
    } catch (e) {
      toast.error((e as Error).message);
    } finally { setUpiBusy(false); }
  };

  /** The guest's app did not pay. Counted, so the backup can take over by itself. */
  const upiDidNotCome = async () => {
    setUpiBusy(true);
    try {
      const r = await brandingApi.upiFailed();
      await qc.invalidateQueries({ queryKey: ['upi-state'] });
      await loadQr();
      toast(r.switched ? 'Moved to the backup UPI id. Show the new QR.' : 'Noted. Try again, or use the backup id.');
    } catch (e) {
      toast.error((e as Error).message);
    } finally { setUpiBusy(false); }
  };

  const handleCashPay = () => {
    const amt = Math.round(parseFloat(cashAmount) * 100);
    if (!amt) return;
    addPayment.mutate({ amount: amt, method: 'cash' });
    setCashAmount('');
  };

  const isFullyPaid = pendingAmount <= 0;

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-lg border p-4 flex justify-between items-center">
        <div>
          <div className="text-sm text-gray-500">Total</div>
          <div className="font-bold text-xl">{rupeesDisplay(bill.grandTotal)}</div>
        </div>
        <div>
          <div className="text-sm text-gray-500">Paid</div>
          <div className="font-semibold text-green-600">{rupeesDisplay(paidAmount)}</div>
        </div>
        <div>
          <div className="text-sm text-gray-500">Pending</div>
          <div className={`font-semibold ${pendingAmount > 0 ? 'text-red-600' : 'text-green-600'}`}>
            {rupeesDisplay(Math.max(0, pendingAmount))}
          </div>
        </div>
      </div>

      {bill.paymentPlan && bill.paymentPlan.length > 0 && (
        <div className="bg-white rounded-lg border p-4 space-y-1 text-sm" data-testid="payment-plan">
          <h3 className="font-medium">Shared between {bill.paymentPlan.length} people</h3>
          {bill.paymentPlan.map((share, i) => (
            <div key={i} className="flex justify-between">
              <span>Person {i + 1}</span><span className="font-medium">{rupeesDisplay(share)}</span>
            </div>
          ))}
          <p className="text-xs text-gray-500 pt-1">Take each share with its own payment mode below. The bill is one bill, so the tax does not change.</p>
        </div>
      )}

      {!isFullyPaid && modes.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {modes.map((m) => (
            <button key={m.id} onClick={() => setMethod(m.id)} data-testid={`pay-mode-${m.id}`}
              className={`flex-1 min-w-[6rem] py-2 text-sm rounded-lg border transition-colors ${method === m.id ? 'bg-brand-50 border-brand-400 text-brand-700 font-medium' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
            >
              {m.name}
            </button>
          ))}
        </div>
      )}

      {!isFullyPaid && canSplit && config?.split.enabled && !bill.paymentPlan && (
        <div className="text-right">
          <Button size="sm" variant="ghost" data-testid="share-bill-open" onClick={() => setShowShare(true)}>Share this bill between people</Button>
        </div>
      )}

      {method === 'cash' && pendingAmount > 0 && (
        <div className="bg-white rounded-lg border p-4 space-y-3">
          <Input
            type="number"
            placeholder={`Amount (pending: ₹${(pendingAmount / 100).toFixed(2)})`}
            value={cashAmount}
            onChange={(e) => setCashAmount(e.target.value)}
          />
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setCashAmount((pendingAmount / 100).toFixed(2))}>
              Exact
            </Button>
            <Button variant="primary" size="sm" onClick={handleCashPay} disabled={!cashAmount}>
              Record Cash
            </Button>
          </div>
        </div>
      )}

      {method === 'upi' && pendingAmount > 0 && (
        <div className="bg-white rounded-lg border p-4 space-y-3">
          {qrDataUrl ? (
            <>
              <p className="text-xs text-gray-500">Show this QR to the customer. Confirm after they pay.</p>
              <img src={qrDataUrl} alt="UPI QR" className="mx-auto w-48 h-48" />
              <p className="text-xs text-center text-gray-600" data-testid="upi-active-id">
                Money goes to <span className="font-medium">{upiId}</span>{upiWhich === 'backup' ? ' (backup id)' : ''}
              </p>
              <div className="flex flex-wrap gap-2 justify-center">
                {upiState?.upi.backupId && upiWhich === 'primary' && (
                  <Button size="sm" variant="secondary" data-testid="upi-use-backup" loading={upiBusy} onClick={() => void switchUpi('backup')}>
                    Use backup UPI
                  </Button>
                )}
                {upiWhich === 'backup' && (
                  <Button size="sm" variant="ghost" data-testid="upi-use-primary" loading={upiBusy} onClick={() => void switchUpi('primary')}>
                    Back to the first id
                  </Button>
                )}
                <Button size="sm" variant="ghost" data-testid="upi-not-received" loading={upiBusy} onClick={() => void upiDidNotCome()}>
                  Payment did not come
                </Button>
              </div>
              {(upiState?.failures ?? 0) > 0 && (
                <p className="text-xs text-amber-700 text-center" data-testid="upi-failures">
                  {upiState?.failures} payment{(upiState?.failures ?? 0) > 1 ? 's' : ''} in a row did not come
                  {(upiState?.upi.autoSwitchAfter ?? 0) > 0 ? ` (the backup id takes over after ${upiState?.upi.autoSwitchAfter})` : ''}.
                </p>
              )}
              <p className="text-xs text-amber-600 font-medium text-center">
                {upiState?.upi.gateway !== 'none' && upiState?.upi.gatewayAutoConfirm
                  ? '⚠️ The gateway confirms payments. If it does not answer, confirm here by hand.'
                  : '⚠️ A QR only asks for money. Nothing can tell RestroBill whether the app paid, so look at your bank app and confirm here.'}
              </p>
              <p className="text-sm text-center font-semibold">Amount to receive: {rupeesDisplay(pendingAmount)}</p>
              <Input
                placeholder={`UPI reference / transaction id${chosenMode?.needsReference ? ' (needed)' : ' (optional)'}`}
                aria-label="UPI reference"
                value={upiRef}
                onChange={(e) => setUpiRef(e.target.value)}
              />
              <Button
                variant="primary"
                className="w-full"
                loading={upiReceived.isPending}
                disabled={chosenMode?.needsReference && !upiRef.trim()}
                onClick={() => upiReceived.mutate()}
              >
                ✓ Payment received (UPI)
              </Button>
              <p className="text-xs text-gray-500 text-center">Press this only after you have seen the money in your bank / UPI app.</p>
            </>
          ) : <div className="flex justify-center py-4"><Spinner /></div>}
        </div>
      )}

      {method !== 'cash' && method !== 'upi' && pendingAmount > 0 && (
        <div className="bg-white rounded-lg border p-4 space-y-3">
          <Input
            type="number"
            data-testid="other-amount"
            placeholder={`Amount (pending: ₹${(pendingAmount / 100).toFixed(2)})`}
            value={cashAmount}
            onChange={(e) => setCashAmount(e.target.value)}
          />
          {chosenMode?.needsReference && (
            <Input data-testid="other-reference" placeholder={`${chosenMode.name} reference number`} value={upiRef} onChange={(e) => setUpiRef(e.target.value)} />
          )}
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setCashAmount((pendingAmount / 100).toFixed(2))}>Exact</Button>
            <Button
              variant="primary" size="sm" data-testid="other-record"
              disabled={!cashAmount || (chosenMode?.needsReference && !upiRef.trim())}
              onClick={() => {
                const amt = Math.round(parseFloat(cashAmount) * 100);
                if (!amt) return;
                addPayment.mutate({ amount: amt, method, upiRef: upiRef.trim() || undefined });
                setCashAmount(''); setUpiRef('');
              }}
            >
              Record {chosenMode?.name ?? 'payment'}
            </Button>
          </div>
          {chosenMode?.needsConfirmation && <p className="text-xs text-gray-500">This mode waits for your confirmation, so the money is counted only after you press Confirm.</p>}
        </div>
      )}

      {/* Money given back on this bill */}
      {refunds.length > 0 && (
        <div className="bg-white rounded-lg border p-4 text-sm space-y-1" data-testid="refund-list">
          <h3 className="font-medium">Money given back</h3>
          {refunds.map((r) => (
            <div key={r.id} className="flex justify-between">
              <span>{r.refundNumber} · {r.modeName} · {r.reason}</span>
              <span className="text-red-600">−{rupeesDisplay(r.amount)}</span>
            </div>
          ))}
        </div>
      )}

      {canRefund && paidAmount > 0 && bill.status === 'finalized' && (
        <div className="text-right">
          <Button size="sm" variant="secondary" data-testid="refund-open" onClick={() => setShowRefund(true)}>Give money back (refund)</Button>
        </div>
      )}

      {showRefund && (
        <RefundModal bill={bill} config={config} onClose={() => setShowRefund(false)}
          onDone={() => { setShowRefund(false); qc.invalidateQueries({ queryKey: ['refunds', bill.id] }); qc.invalidateQueries({ queryKey: ['bills'] }); }} />
      )}

      {showShare && (
        <ShareBillModal bill={bill} maxParts={config?.split.maxParts ?? 10} onClose={() => setShowShare(false)}
          onDone={() => { setShowShare(false); qc.invalidateQueries({ queryKey: ['bills'] }); }} />
      )}

      {/* Pending payment rows */}
      {billPayments.filter((p) => p.status === 'pending').map((p) => (
        <div key={p.id} className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 flex items-center justify-between text-sm">
          <div>
            <span className="font-medium">{rupeesDisplay(p.amount)}</span>
            <span className="text-gray-500 ml-2">{p.method.toUpperCase()} · PENDING</span>
          </div>
          <Button size="sm" variant="primary" onClick={() => confirmPayment.mutate(p.id)}>Confirm</Button>
        </div>
      ))}

      {/* Confirmed payment rows */}
      {billPayments.filter((p) => p.status === 'confirmed').map((p) => (
        <div key={p.id} className="bg-green-50 border border-green-200 rounded-lg p-3 flex items-center justify-between text-sm">
          <span className="font-medium">{rupeesDisplay(p.amount)}</span>
          <span className="text-green-700">{p.method.toUpperCase()}{p.upiRef ? ` · ${p.upiRef}` : ''} ✓</span>
        </div>
      ))}

      {isFullyPaid && (
        <div className="text-center py-4">
          <div className="text-green-600 font-semibold text-lg">✓ Fully Paid</div>
          <p className="text-xs text-gray-500 mt-1">Table is now waiting to be cleaned. Press “Mark Free” on the Tables screen when it is ready.</p>
          <Button variant="secondary" size="sm" onClick={onComplete} className="mt-2">Back to Tables</Button>
        </div>
      )}
    </div>
  );
}

/** Give money back on a bill. The bill itself never changes: a credit note is made with its own number. */
export function RefundModal({ bill, config, onClose, onDone }: {
  bill: Bill; config?: BillingConfig; onClose: () => void; onDone: () => void;
}) {
  const modes = (config?.paymentModes ?? []).filter((m) => m.enabled);
  const [mode, setMode] = useState(modes[0]?.id ?? 'cash');
  const [reason, setReason] = useState('');
  const [whole, setWhole] = useState(true);
  const [qty, setQty] = useState<Record<string, number>>({});

  const paid = bill.payments.filter((p) => p.status === 'confirmed').reduce((s, p) => s + p.amount, 0);
  const left = Math.min(paid, bill.grandTotal) - bill.refundedAmount;

  const refund = useMutation({
    mutationFn: () => refundsApi.create(bill.id, {
      ...(whole ? {} : { items: Object.entries(qty).filter(([, n]) => n > 0).map(([billItemId, quantity]) => ({ billItemId, quantity })) }),
      mode, reason: reason.trim(),
    }),
    onSuccess: (r) => { toast.success(`Credit note ${r.refundNumber} for ${rupeesDisplay(r.amount)}`); onDone(); },
    onError: (e: Error) => toast.error(e.message || 'Could not give the money back'),
  });

  const chosenAny = Object.values(qty).some((n) => n > 0);

  return (
    <Modal open title="Give money back (refund)" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p className="text-gray-600">
          The bill {bill.billNumber} is never changed. A credit note is made with its own number, and it is shown in the reports.
        </p>
        <p>Still possible to give back: <span className="font-semibold">{rupeesDisplay(left)}</span></p>
        <div className="flex gap-2">
          <button data-testid="refund-whole" onClick={() => setWhole(true)} className={`px-3 py-1.5 rounded-full border ${whole ? 'bg-brand-600 text-white border-brand-600' : 'bg-white'}`}>Everything that is left</button>
          <button data-testid="refund-items" onClick={() => setWhole(false)} className={`px-3 py-1.5 rounded-full border ${!whole ? 'bg-brand-600 text-white border-brand-600' : 'bg-white'}`}>Only some items</button>
        </div>
        {!whole && (
          <div className="space-y-1 max-h-48 overflow-auto border rounded p-2">
            {bill.items.map((i) => (
              <label key={i.id} className="flex items-center justify-between gap-2">
                <span>{i.itemName} <span className="text-gray-400">({i.portion || i.quantity} on the bill)</span></span>
                <Input type="number" className="w-20" min="0" max={String(i.portion || i.quantity)}
                  data-testid={`refund-qty-${i.id}`}
                  value={qty[i.id] ?? ''}
                  onChange={(e) => setQty({ ...qty, [i.id]: Math.max(0, Math.min(i.portion || i.quantity, parseInt(e.target.value, 10) || 0)) })} />
              </label>
            ))}
          </div>
        )}
        <label className="block">
          <span className="text-xs text-gray-500">How is the money going back?</span>
          <select className="w-full border rounded px-2 py-2" data-testid="refund-mode" value={mode} onChange={(e) => setMode(e.target.value)}>
            {modes.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <Input data-testid="refund-reason" placeholder="Why? (needed, and kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" data-testid="refund-submit" disabled={!reason.trim() || (!whole && !chosenAny) || refund.isPending} onClick={() => refund.mutate()}>
            {refund.isPending ? 'Giving back…' : 'Give the money back'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Share ONE bill between guests. The bill, its number and its tax stay as they are. */
function ShareBillModal({ bill, maxParts, onClose, onDone }: {
  bill: Bill; maxParts: number; onClose: () => void; onDone: () => void;
}) {
  const [kind, setKind] = useState<'equal' | 'percent' | 'amount'>('equal');
  const [count, setCount] = useState(2);
  const [values, setValues] = useState<string[]>(['', '']);

  const plan = useMutation({
    mutationFn: () => billingApi.paymentPlan(bill.id, {
      kind,
      // percent: everybody is listed. amount: one more person is added at the end for the rest.
      count: kind === 'equal' ? count : kind === 'percent' ? values.length : values.length + 1,
      values: kind === 'equal' ? [] : values.map((v) => Math.round((parseFloat(v) || 0) * 100)),
    }),
    onSuccess: () => { toast.success('The bill is shared out. Take each share below.'); onDone(); },
    onError: (e: Error) => toast.error(e.message || 'Could not share the bill'),
  });

  return (
    <Modal open title="Share this bill between people" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p className="text-gray-600">One bill, paid in parts. Each part can be paid with a different mode.</p>
        <div className="flex gap-2">
          {(['equal', 'percent', 'amount'] as const).map((k) => (
            <button key={k} data-testid={`share-${k}`} onClick={() => setKind(k)}
              className={`px-3 py-1.5 rounded-full border ${kind === k ? 'bg-brand-600 text-white border-brand-600' : 'bg-white'}`}>
              {k === 'equal' ? 'Equal parts' : k === 'percent' ? 'By percent' : 'Fixed amounts'}
            </button>
          ))}
        </div>
        {kind === 'equal' ? (
          <label className="flex items-center gap-2">
            <span>How many people?</span>
            <Input type="number" className="w-20" min="2" max={String(maxParts)} data-testid="share-count"
              value={count} onChange={(e) => setCount(Math.max(2, Math.min(maxParts, parseInt(e.target.value, 10) || 2)))} />
          </label>
        ) : (
          <div className="space-y-2">
            {values.map((v, i) => (
              <label key={i} className="flex items-center gap-2">
                <span className="w-20">Person {i + 1}</span>
                <Input type="number" min="0" data-testid={`share-value-${i}`} value={v}
                  onChange={(e) => setValues(values.map((x, k) => (k === i ? e.target.value : x)))} />
                <span className="text-gray-400">{kind === 'percent' ? '%' : '₹'}</span>
              </label>
            ))}
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => setValues([...values, ''])} disabled={values.length + 1 >= maxParts}>Add a person</Button>
              {values.length > 1 && <Button size="sm" variant="ghost" onClick={() => setValues(values.slice(0, -1))}>Remove</Button>}
            </div>
            <p className="text-xs text-gray-500">
              {kind === 'percent' ? 'Write every person\u2019s percent. Together they must make 100%.' : 'Write the fixed amounts. One more person is added at the end, who pays whatever is left.'}
            </p>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" data-testid="share-submit" disabled={plan.isPending} onClick={() => plan.mutate()}>
            {plan.isPending ? 'Sharing…' : 'Share the bill'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
