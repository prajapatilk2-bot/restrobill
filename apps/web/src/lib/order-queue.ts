/**
 * Orders waiting inside this phone's browser (IndexedDB), so an order is never lost because the network, the cloud or
 * the shop PC did not answer.
 *
 * Every order gets its identity (idempotency key) ONCE, when the waiter starts it, and keeps it through every retry and
 * through a move to the shop PC. The server stores an order with the same key only once, so sending it again can never
 * make a second order.
 */
export interface QueuedOrder {
  key: string;
  body: Record<string, unknown>;
  label: string;
  createdAt: string;
  attempts: number;
  lastError: string | null;
}

const DB = 'restrobill';
const STORE = 'pending_orders';
type Listener = (n: number) => void;
const listeners = new Set<Listener>();

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: 'key' }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const r = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(r.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

async function notify(): Promise<void> {
  const n = (await allOrders()).length;
  listeners.forEach((l) => l(n));
}

export function onQueueChange(l: Listener): () => void {
  listeners.add(l);
  void allOrders().then((a) => l(a.length));
  return () => listeners.delete(l);
}

export async function allOrders(): Promise<QueuedOrder[]> {
  const list = await tx<QueuedOrder[]>('readonly', (s) => s.getAll() as IDBRequest<QueuedOrder[]>);
  return list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function putOrder(o: QueuedOrder): Promise<void> {
  await tx('readwrite', (s) => s.put(o));
  await notify();
}

export async function removeOrder(key: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(key));
  await notify();
}

/** A new identity for an order. Made once per order, never per attempt. */
export function newOrderKey(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  // plain http on the shop network has no randomUUID in some browsers
  const b = new Uint8Array(16);
  (c ?? { getRandomValues: (x: Uint8Array) => { for (let i = 0; i < x.length; i++) x[i] = Math.floor(Math.random() * 256); return x; } }).getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export type SendResult = 'sent' | 'waiting' | 'refused' | 'login';

/**
 * Tries to send one waiting order to the server this page came from.
 *   sent     - the server has it (or already had it: same key)
 *   waiting  - no answer, or the server could not keep it (503): it stays here and is tried again
 *   refused  - the server said no for a reason that will not change (a dish was removed...): taken out of the queue
 *   login    - nobody is logged in on this server yet (after a move to the shop PC): tried again after login
 */
export async function sendOne(o: QueuedOrder): Promise<{ result: SendResult; message: string }> {
  const token = localStorage.getItem('token');
  if (!token) return { result: 'login', message: 'Log in to send it.' };
  let res: Response;
  try {
    res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...o.body, idempotencyKey: o.key }),
    });
  } catch {
    await putOrder({ ...o, attempts: o.attempts + 1, lastError: 'No answer from the server.' });
    return { result: 'waiting', message: 'No answer from the server.' };
  }
  if (res.ok) { await removeOrder(o.key); return { result: 'sent', message: '' }; }
  let msg = `HTTP ${res.status}`;
  try { msg = ((await res.json()) as { message?: string }).message ?? msg; } catch { /* not json */ }
  if (res.status === 401) return { result: 'login', message: 'Log in to send it.' };
  if (res.status >= 500 || res.status === 408 || res.status === 429) {
    await putOrder({ ...o, attempts: o.attempts + 1, lastError: msg });
    return { result: 'waiting', message: msg };
  }
  await removeOrder(o.key);
  return { result: 'refused', message: msg };
}

let flushing = false;
/** Sends everything waiting, oldest first. Stops at the first one that has to wait (keeps the order of orders). */
export async function flushQueue(onRefused?: (o: QueuedOrder, msg: string) => void): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  let sent = 0;
  try {
    for (const o of await allOrders()) {
      const r = await sendOne(o);
      if (r.result === 'sent') sent += 1;
      else if (r.result === 'refused') onRefused?.(o, r.message);
      else break;
    }
  } finally {
    flushing = false;
  }
  return sent;
}
