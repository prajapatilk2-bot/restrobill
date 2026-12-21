import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  tables as tablesApi, orders as ordersApi, billing as billingApi, kots as kotsApi,
  payments as paymentsApi, whatsapp as waApi, rupeesDisplay,
} from '../../lib/api';
import { Button, Badge, Spinner, Modal, Input } from '../../components';
import { wsClient } from '../../lib/ws';
import { kotLabel, type Bill, type Order, type Payment, type KotTicket } from '@restrobill/shared';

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

  const createBill = useMutation({
    mutationFn: () => {
      // Percent is sent in basis points (10% = 1000); a fixed discount is sent in paise.
      const discount = discountPct > 0
        ? { discountType: 'percent' as const, discountValue: Math.round(discountPct * 100) }
        : discountAmt > 0
          ? { discountType: 'flat' as const, discountValue: Math.round(discountAmt * 100) }
          : {};
      return billingApi.create({ tableId: tableId!, ...discount });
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
        />
      )}
      {tab === 'payment' && activeBill && (
        <PaymentPanel key={activeBill.id} bill={activeBill} onComplete={() => navigate('/pos/tables')} />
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

  const { data: kotList = [] } = useQuery<KotTicket[]>({
    queryKey: ['kots', o.id],
    queryFn: () => kotsApi.listForOrder(o.id),
  });

  const cancelItem = useMutation({
    mutationFn: (itemId: string) => ordersApi.cancelItems(o.id, [itemId]),
    onSuccess: () => {
      setConfirmingItem(null);
      toast.success('Item cancelled – CANCEL KOT sent to the kitchen printer');
      qc.invalidateQueries({ queryKey: ['orders'] });
      // the CANCEL KOT is created a moment after the cancel call returns
      setTimeout(() => qc.invalidateQueries({ queryKey: ['kots', o.id] }), 600);
    },
    onError: (e: Error) => { setConfirmingItem(null); toast.error(e.message || 'Could not cancel the item'); },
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
                  <span className="flex gap-1">
                    <Button size="sm" variant="danger" loading={cancelItem.isPending} onClick={() => cancelItem.mutate(item.id)}>
                      Yes, cancel
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmingItem(null)}>No</Button>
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
  onCreateBill, onPrint, onVoid, isCreating,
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
    <div className="space-y-4">
      {!hasOrders && <p className="text-sm text-gray-500">No orders to bill yet.</p>}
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
      <Button
        variant="primary"
        data-testid="create-bill-submit"
        disabled={!hasOrders || isCreating}
        onClick={onCreateBill}
        className="w-full"
      >
        {isCreating ? 'Creating…' : 'Create Bill'}
      </Button>
    </div>
  );
}

function PaymentPanel({ bill, onComplete }: { bill: Bill; onComplete: () => void }) {
  const qc = useQueryClient();
  const [method, setMethod] = useState<'cash' | 'upi'>('cash');
  const [cashAmount, setCashAmount] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [upiRef, setUpiRef] = useState('');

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
    mutationFn: (data: { amount: number; method: string }) =>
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

  const loadQr = async () => {
    const data = await paymentsApi.getUpiQr(bill.id, pendingAmount);
    setQrDataUrl(data.qrDataUrl);
  };

  useEffect(() => {
    if (method === 'upi' && pendingAmount > 0) void loadQr();
  }, [method, pendingAmount]);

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

      {!isFullyPaid && (
        <div className="flex gap-2">
          {(['cash', 'upi'] as const).map((m) => (
            <button key={m} onClick={() => setMethod(m)}
              className={`flex-1 py-2 text-sm rounded-lg border transition-colors ${method === m ? 'bg-brand-50 border-brand-400 text-brand-700 font-medium' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
            >
              {m === 'cash' ? '💵 Cash' : '📱 UPI'}
            </button>
          ))}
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
              <p className="text-xs text-amber-600 font-medium text-center">
                ⚠️ QR does NOT auto-confirm. Cashier must confirm manually.
              </p>
              <p className="text-sm text-center font-semibold">Amount to receive: {rupeesDisplay(pendingAmount)}</p>
              <Input
                placeholder="UPI reference / transaction id (optional)"
                aria-label="UPI reference"
                value={upiRef}
                onChange={(e) => setUpiRef(e.target.value)}
              />
              <Button
                variant="primary"
                className="w-full"
                loading={upiReceived.isPending}
                onClick={() => upiReceived.mutate()}
              >
                ✓ Payment received (UPI)
              </Button>
              <p className="text-xs text-gray-500 text-center">Press this only after you have seen the money in your bank / UPI app.</p>
            </>
          ) : <div className="flex justify-center py-4"><Spinner /></div>}
        </div>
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
