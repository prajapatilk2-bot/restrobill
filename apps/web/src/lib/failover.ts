/**
 * Moving a screen between the cloud and the shop PC (docs/CLOUD_PRIMARY.md section 4).
 *
 * A page opened from the https cloud may not call the shop PC's http address (browsers block "mixed content"), but it MAY
 * navigate there. So when the cloud stops answering, the whole page moves to the shop PC and carries the orders that are
 * still waiting on this phone in the address (after "#", which is never sent to any server). The shop PC page keeps them
 * and sends them there, each with its original identity, so nothing is lost and nothing is doubled.
 */
import { allOrders, putOrder, flushQueue, onQueueChange, type QueuedOrder } from './order-queue';

export type Mode = 'starting' | 'ok' | 'waking' | 'not-answering' | 'emergency' | 'returning' | 'local-only';

export interface FailoverState {
  mode: Mode;
  side: 'cloud' | 'local' | 'unknown';
  localUrl: string | null;
  cloudUrl: string | null;
  queued: number;
  /** seconds the cloud has been fine again (shop PC side) */
  healthyFor: number;
  healthySec: number;
  failAfterSec: number;
  pendingUpload: number;
  backOnCloud: boolean;
}

const TARGET_KEY = 'rb_failover_target';
const HAND = 'rb-handoff=';

/** Screens that move by themselves. Admin only shows the bar and offers buttons (the owner may be setting up the PC). */
export function autoScreen(path = location.pathname): boolean {
  return /^\/(waiter|pos|kitchen)(\/|$)/.test(path);
}

type Listener = (s: FailoverState) => void;

export class FailoverWatcher {
  private s: FailoverState = {
    mode: 'starting', side: 'unknown', localUrl: null, cloudUrl: null, queued: 0, healthyFor: 0,
    healthySec: 60, failAfterSec: 15, pendingUpload: 0, backOnCloud: false,
  };
  private listeners = new Set<Listener>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlightSince: number | null = null;
  private firstFailAt: number | null = null;
  private healthySince: number | null = null;
  private lastTargetAt = 0;
  private stopped = false;

  get state(): FailoverState { return this.s; }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    l(this.s);
    return () => this.listeners.delete(l);
  }

  private set(p: Partial<FailoverState>): void {
    this.s = { ...this.s, ...p };
    this.listeners.forEach((l) => l(this.s));
  }

  async start(): Promise<void> {
    onQueueChange((n) => this.set({ queued: n }));
    await this.takeHandoff();
    if (location.hash.includes('rb-back=1')) {
      history.replaceState(null, '', location.pathname + location.search);
      // remembered for a moment, so the green bar still shows if the page reloads straight away (for example to log in)
      sessionStorage.setItem('rb_back_at', String(Date.now()));
    }
    const backAt = Number(sessionStorage.getItem('rb_back_at') ?? 0);
    if (Date.now() - backAt < 15_000) {
      this.set({ backOnCloud: true });
      setTimeout(() => this.set({ backOnCloud: false }), 15_000 - (Date.now() - backAt));
    }
    try {
      const r = await fetch('/api/failover/local', { cache: 'no-store' });
      const l = (await r.json()) as { role: 'cloud' | 'local'; paired: boolean; cloudUrl: string | null; pendingUpload: number };
      if (l.role === 'cloud') {
        this.set({ side: 'cloud', mode: 'ok' });
        await this.refreshTarget(true);
        this.registerServiceWorker();
      } else if (l.paired) {
        this.set({ side: 'local', mode: 'emergency', cloudUrl: l.cloudUrl, pendingUpload: l.pendingUpload });
        await this.refreshTarget(true);
      } else {
        this.set({ side: 'local', mode: 'local-only' });
        return; // a shop PC that works alone: nothing to watch
      }
    } catch {
      // the server this page came from did not answer at all: we can only be the cloud page served from cache
      const cached = this.cachedTarget();
      this.set({ side: 'cloud', mode: 'not-answering', ...(cached ?? {}) });
      this.firstFailAt = Date.now();
    }
    this.loop(0);
  }

  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); }

  private loop(ms: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.tick().finally(() => this.loop(this.s.side === 'cloud' ? 2000 : 3000)), ms);
  }

  // ─── the cloud side ────────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    if (this.s.side === 'cloud') return this.tickCloud();
    if (this.s.side === 'local') return this.tickLocal();
  }

  private async tickCloud(): Promise<void> {
    if (this.inFlightSince !== null) return;
    this.inFlightSince = Date.now();
    const started = this.inFlightSince;
    // A request that is held open (not refused) is what a sleeping free server does while it wakes up. This runs while the
    // request is still waiting - the next check cannot start until it has finished.
    const wake = setTimeout(() => { if (this.inFlightSince === started) this.set({ mode: 'waking' }); }, 3000);
    let ok = false;
    try {
      const r = await fetch(`/api/healthz?t=${started}`, { cache: 'no-store', signal: AbortSignal.timeout(30_000) });
      ok = r.ok && ((await r.json()) as { role?: string }).role === 'cloud';
    } catch { ok = false; }
    clearTimeout(wake);
    this.inFlightSince = null;

    if (ok) {
      this.firstFailAt = null;
      this.set({ mode: 'ok' });
      if (Date.now() - this.lastTargetAt > 60_000) await this.refreshTarget(false);
      void flushQueue();
      return;
    }
    this.firstFailAt = this.firstFailAt ?? started;
    const down = (Date.now() - this.firstFailAt) / 1000 >= this.s.failAfterSec;
    this.set({ mode: down ? 'not-answering' : (this.s.mode === 'waking' ? 'waking' : 'not-answering') });
    if (down && autoScreen()) await this.moveToLocal();
  }

  /** "Use local server now", or by itself after the cloud has not answered for the set time. */
  async moveToLocal(): Promise<boolean> {
    const target = this.s.localUrl ?? this.cachedTarget()?.localUrl ?? null;
    if (!target) return false;
    const orders = await allOrders();
    const hand = encodeURIComponent(JSON.stringify(orders));
    location.href = `${target}${location.pathname}${location.search}#${HAND}${hand}`;
    return true;
  }

  // ─── the shop PC side ──────────────────────────────────────────────────────

  private async tickLocal(): Promise<void> {
    let pending = this.s.pendingUpload;
    try {
      const r = await fetch('/api/failover/local', { cache: 'no-store' });
      const l = (await r.json()) as { paired: boolean; cloudUrl: string | null; pendingUpload: number };
      pending = l.pendingUpload;
      if (!l.paired) { this.set({ mode: 'local-only' }); return; }
      this.set({ cloudUrl: l.cloudUrl, pendingUpload: pending });
    } catch { /* the shop PC itself did not answer: nothing we can do from here */ }

    if (localStorage.getItem('token')) void flushQueue();

    let cloudOk = false;
    if (this.s.cloudUrl) {
      try {
        const r = await fetch(`${this.s.cloudUrl}/api/healthz?t=${Date.now()}`, { cache: 'no-store', mode: 'cors', signal: AbortSignal.timeout(8000) });
        cloudOk = r.ok && ((await r.json()) as { role?: string }).role === 'cloud';
      } catch { cloudOk = false; }
    }
    if (!cloudOk) { this.healthySince = null; this.set({ mode: 'emergency', healthyFor: 0 }); return; }
    this.healthySince = this.healthySince ?? Date.now();
    const healthyFor = Math.floor((Date.now() - this.healthySince) / 1000);
    // Back only when the cloud has been fine for a while AND everything done here has been handed back AND nothing is
    // still waiting on this phone. Then there is nothing the cloud does not know.
    const ready = healthyFor >= this.s.healthySec && pending === 0 && this.s.queued === 0;
    this.set({ mode: ready ? 'returning' : 'emergency', healthyFor });
    if (ready && autoScreen()) this.moveToCloud();
  }

  moveToCloud(): void {
    if (!this.s.cloudUrl) return;
    location.href = `${this.s.cloudUrl}${location.pathname}${location.search}#rb-back=1`;
  }

  /** Orders carried over from the cloud page in the address: keep them here (same identity), then clean the address. */
  private async takeHandoff(): Promise<void> {
    const i = location.hash.indexOf(HAND);
    if (i < 0) return;
    try {
      const list = JSON.parse(decodeURIComponent(location.hash.slice(i + HAND.length))) as QueuedOrder[];
      const have = new Set((await allOrders()).map((o) => o.key));
      for (const o of list) if (o && o.key && !have.has(o.key)) await putOrder(o);
    } catch { /* a damaged address: the orders are still on the cloud page's own list */ }
    history.replaceState(null, '', location.pathname + location.search);
  }

  // ─── helpers ───────────────────────────────────────────────────────────────

  private async refreshTarget(first: boolean): Promise<void> {
    try {
      const r = await fetch('/api/failover/target', { cache: 'no-store' });
      const t = (await r.json()) as { localUrl: string | null; failAfterSec: number; healthySec: number };
      this.lastTargetAt = Date.now();
      // remembered in the phone, because when the cloud is down it cannot be asked
      if (this.s.side === 'cloud') localStorage.setItem(TARGET_KEY, JSON.stringify(t));
      this.set({ localUrl: t.localUrl ?? this.s.localUrl, failAfterSec: t.failAfterSec, healthySec: t.healthySec });
    } catch {
      if (first) { const c = this.cachedTarget(); if (c) this.set(c); }
    }
  }

  private cachedTarget(): { localUrl: string | null; failAfterSec: number; healthySec: number } | null {
    try { return JSON.parse(localStorage.getItem(TARGET_KEY) ?? 'null'); } catch { return null; }
  }

  private registerServiceWorker(): void {
    const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
    if (!secure || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }
}

export const failover = new FailoverWatcher();
