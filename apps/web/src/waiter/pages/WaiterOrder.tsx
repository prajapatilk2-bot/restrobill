import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { tables as tablesApi, menu as menuApi, orders as ordersApi, rupeesDisplay } from '../../lib/api';
import { putOrder, sendOne, newOrderKey, type QueuedOrder } from '../../lib/order-queue';
import { Button, Spinner, Input, VegDot } from '../../components';
import type { MenuItem } from '@restrobill/shared';

type CartItem = {
  menuItemId: string;
  name: string;
  basePrice: number;
  quantity: number;
  notes?: string;
  /** 1 starters, 2 main course, 3 sweet (0 = the kitchen decides) */
  course?: number;
  /** cook this one first */
  priority?: boolean;
};

function useOnline() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  return online;
}

export default function WaiterOrderPage() {
  const { tableId } = useParams<{ tableId: string }>();
  const navigate = useNavigate();
  const online = useOnline();

  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');
  const [covers, setCovers] = useState('');
  const [view, setView] = useState<'menu' | 'cart'>('menu');
  const [sending, setSending] = useState(false);

  const { data: table } = useQuery({
    queryKey: ['table', tableId],
    queryFn: () => tablesApi.list().then((ts) => ts.find((t) => t.id === tableId)),
  });

  const { data: categories = [] } = useQuery({
    queryKey: ['menu'],
    queryFn: menuApi.listWithItems,
  });

  const allItems: MenuItem[] = categories.flatMap((c) => c.items ?? []);
  const filtered = search
    ? allItems.filter((i) => i.name.toLowerCase().includes(search.toLowerCase()) && i.isAvailable && !i.archivedAt)
    : allItems.filter((i) => i.isAvailable && !i.archivedAt);

  const addToCart = useCallback((item: MenuItem) => {
    setCart((prev) => {
      const existing = prev.find((c) => c.menuItemId === item.id);
      if (existing) return prev.map((c) => c.menuItemId === item.id ? { ...c, quantity: c.quantity + 1 } : c);
      return [...prev, { menuItemId: item.id, name: item.name, basePrice: item.basePrice, quantity: 1 }];
    });
  }, []);

  const removeFromCart = useCallback((itemId: string) => {
    setCart((prev) => {
      const existing = prev.find((c) => c.menuItemId === itemId);
      if (!existing) return prev;
      if (existing.quantity <= 1) return prev.filter((c) => c.menuItemId !== itemId);
      return prev.map((c) => c.menuItemId === itemId ? { ...c, quantity: c.quantity - 1 } : c);
    });
  }, []);

  const cartTotal = cart.reduce((s, c) => s + c.basePrice * c.quantity, 0);
  const cartCount = cart.reduce((s, c) => s + c.quantity, 0);

  // One identity per order, made when the waiter starts it and kept through every retry, a lost answer and a move to the
  // shop PC. (It used to be made again on every press of "Send Order", which could put the same order in twice.)
  const orderKey = useRef<string>(newOrderKey());

  const sendOrder = async () => {
    if (!cart.length) return;
    setSending(true);
    const queued: QueuedOrder = {
      key: orderKey.current,
      label: table?.name ?? 'a table',
      createdAt: new Date().toISOString(),
      attempts: 0,
      lastError: null,
      body: {
        tableId: tableId!,
        orderType: 'dine_in',
        customerName: customerName || undefined,
        customerMobile: customerMobile || undefined,
        covers: parseInt(covers, 10) || undefined,
        items: cart.map((c) => ({ menuItemId: c.menuItemId, qty: c.quantity, notes: c.notes, course: c.course, priority: c.priority })),
      },
    };
    try {
      // saved on the phone FIRST, so it cannot be lost whatever happens next
      await putOrder(queued);
      const r = await sendOne(queued);
      if (r.result === 'refused') {
        toast.error(`Order NOT sent: ${r.message}`);
        return; // the cart stays, so the waiter can fix it
      }
      if (r.result === 'sent') toast.success('Order sent to kitchen!');
      else toast('Saved on this phone. It will be sent by itself – do NOT take this order again.', { icon: '⏳', duration: 6000 });
      setCart([]);
      orderKey.current = newOrderKey();
      navigate('/waiter');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 pb-24">
      {/* Header */}
      <header className="bg-white border-b px-4 py-3 sticky top-0 z-20">
        <div className="flex items-center justify-between">
          <button onClick={() => navigate('/waiter')} className="text-brand-600 text-sm">← Tables</button>
          <span className="font-semibold">{table?.name ?? '…'}</span>
          <button
            onClick={() => setView(view === 'menu' ? 'cart' : 'menu')}
            className="relative text-sm"
          >
            {view === 'menu' ? '🛒' : '📋'}
            {cartCount > 0 && (
              <span className="absolute -top-1 -right-2 bg-brand-500 text-white text-xs rounded-full w-4 h-4 flex items-center justify-center">
                {cartCount}
              </span>
            )}
          </button>
        </div>
        {!online && (
          <div className="mt-2 bg-red-100 text-red-700 text-xs text-center px-3 py-1 rounded-lg font-semibold">
            ⚠️ OFFLINE — orders are saved on this phone and sent when the connection is back
          </div>
        )}
      </header>

      {view === 'menu' ? (
        <div className="p-4 space-y-4">
          <Input
            placeholder="Search menu…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />

          <div className="flex gap-2">
            <Input
              placeholder="Customer name (optional)"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              className="flex-1"
            />
            <Input
              placeholder="Mobile (optional)"
              value={customerMobile}
              onChange={(e) => setCustomerMobile(e.target.value)}
              className="flex-1"
              type="tel"
            />
            <Input
              placeholder="People"
              value={covers}
              data-testid="order-covers"
              onChange={(e) => setCovers(e.target.value.replace(/[^0-9]/g, '').slice(0, 2))}
              className="w-20"
              type="tel"
              aria-label="How many people are eating"
            />
          </div>

          {search ? (
            <ItemList items={filtered} cart={cart} onAdd={addToCart} onRemove={removeFromCart} allItems={allItems} />
          ) : (
            categories.map((cat) => {
              const catItems = (cat.items ?? []).filter((i) => i.isAvailable && !i.archivedAt);
              if (!catItems.length) return null;
              return (
                <div key={cat.id}>
                  <h2 className="font-semibold text-gray-700 mb-2">{cat.name}</h2>
                  <ItemList items={catItems} cart={cart} onAdd={addToCart} onRemove={removeFromCart} allItems={allItems} />
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="p-4 space-y-3">
          <h2 className="font-semibold text-lg">Your Cart</h2>
          {cart.length === 0 ? (
            <p className="text-gray-400 text-center py-10">Cart is empty. Add items from the menu.</p>
          ) : (
            cart.map((item) => (
              <div key={item.menuItemId} className="bg-white border rounded-lg p-3 flex items-center gap-3">
                <div className="flex-1">
                  <div className="font-medium text-sm">{item.name}</div>
                  <div className="text-xs text-gray-500">{rupeesDisplay(item.basePrice)} each</div>
                  <input
                    className="mt-1 text-xs border rounded px-2 py-0.5 w-full"
                    placeholder="Notes (optional)"
                    value={item.notes ?? ''}
                    onChange={(e) => setCart((prev) =>
                      prev.map((c) => c.menuItemId === item.menuItemId ? { ...c, notes: e.target.value } : c)
                    )}
                  />
                  <div className="mt-1 flex items-center gap-2 text-xs">
                    <select
                      className="border rounded px-1 py-0.5" value={item.course ?? 0}
                      data-testid={`course-${item.menuItemId}`} aria-label={`Course for ${item.name}`}
                      onChange={(e) => setCart((prev) => prev.map((c) => c.menuItemId === item.menuItemId ? { ...c, course: parseInt(e.target.value, 10) } : c))}
                    >
                      <option value={0}>Any time</option>
                      <option value={1}>Starters</option>
                      <option value={2}>Main course</option>
                      <option value={3}>Sweet</option>
                    </select>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox" checked={!!item.priority} data-testid={`priority-${item.menuItemId}`}
                        onChange={(e) => setCart((prev) => prev.map((c) => c.menuItemId === item.menuItemId ? { ...c, priority: e.target.checked } : c))}
                      />
                      <span>Urgent</span>
                    </label>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={() => removeFromCart(item.menuItemId)}
                    className="w-7 h-7 rounded-full bg-gray-100 flex items-center justify-center text-gray-700 font-bold active:bg-gray-200">−</button>
                  <span className="w-6 text-center font-semibold text-sm">{item.quantity}</span>
                  <button onClick={() => { const m = allItems.find((mi) => mi.id === item.menuItemId); if (m) addToCart(m); }}
                    className="w-7 h-7 rounded-full bg-brand-100 flex items-center justify-center text-brand-700 font-bold active:bg-brand-200">+</button>
                </div>
              </div>
            ))
          )}

          {cart.length > 0 && (
            <div className="bg-white border rounded-lg p-3 flex items-center justify-between">
              <span className="font-semibold">Total (approx)</span>
              <span className="font-bold text-brand-600">{rupeesDisplay(cartTotal)}</span>
            </div>
          )}
        </div>
      )}

      {/* Sticky bottom bar */}
      {cart.length > 0 && (
        <div className="fixed bottom-0 left-0 right-0 bg-white border-t p-4">
          <Button
            variant="primary"
            className="w-full"
            onClick={sendOrder}
            disabled={sending || !cart.length}
          >
            {sending ? 'Sending…' : `Send Order · ${rupeesDisplay(cartTotal)} (${cartCount} items)`}
          </Button>
          {!online && (
            <p className="text-red-600 text-xs text-center mt-1 font-semibold">
              You are offline — the order is saved on this phone and sent when the connection is back
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function ItemList({
  items, cart, onAdd, onRemove, allItems,
}: {
  items: MenuItem[];
  cart: CartItem[];
  onAdd: (item: MenuItem) => void;
  onRemove: (id: string) => void;
  allItems: MenuItem[];
}) {
  return (
    <div className="space-y-2">
      {items.map((item) => {
        const cartItem = cart.find((c) => c.menuItemId === item.id);
        const qty = cartItem?.quantity ?? 0;
        return (
          <div key={item.id} className="bg-white border rounded-lg p-3 flex items-center gap-3">
            <VegDot isVeg={item.isVeg} />
            <div className="flex-1 min-w-0">
              <div className="font-medium text-sm truncate">{item.name}</div>
              <div className="text-xs text-gray-500">{rupeesDisplay(item.basePrice)}</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {qty > 0 ? (
                <>
                  <button onClick={() => onRemove(item.id)}
                    className="w-7 h-7 rounded-full bg-gray-100 flex items-center justify-center font-bold text-gray-700 active:bg-gray-200">−</button>
                  <span className="w-6 text-center font-semibold text-sm">{qty}</span>
                  <button onClick={() => onAdd(item)}
                    className="w-7 h-7 rounded-full bg-brand-100 flex items-center justify-center font-bold text-brand-700 active:bg-brand-200">+</button>
                </>
              ) : (
                <button onClick={() => onAdd(item)}
                  className="px-3 py-1 bg-brand-500 text-white text-xs rounded-lg font-medium active:bg-brand-600">
                  ADD
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
