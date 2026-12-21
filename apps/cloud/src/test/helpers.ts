/**
 * Test harness: a real cloud app (in this process, real PostgreSQL), real PC servers
 * (separate node processes with their own SQLite files) and a fault-injecting proxy
 * between them, so we can simulate "cloud off", "cloud hangs" and "reply lost".
 */
import 'reflect-metadata';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import { Client } from 'pg';
import type { NestExpressApplication } from '@nestjs/platform-express';

export const PG_URL = process.env.TEST_DATABASE_URL ?? 'postgres://rb@127.0.0.1:54329/rb_test';
export const PG_RESTORE_URL = process.env.TEST_RESTORE_DATABASE_URL ?? 'postgres://rb@127.0.0.1:54329/rb_restore';
export const SETUP_KEY = 'test-setup-key-0123456789abcdef';
const REPO = path.resolve(__dirname, '../../../..');
const PC_MAIN = path.join(REPO, 'apps/server/dist/main.js');

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(what: string, fn: () => Promise<T | false | undefined | null> | T | false | undefined | null, timeoutMs = 60_000, everyMs = 250): Promise<T> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as T;
    } catch (e) {
      last = e;
    }
    await sleep(everyMs);
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}

export async function resetDatabase(url = PG_URL): Promise<void> {
  const c = new Client({ connectionString: url });
  await c.connect();
  // A leftover connection that holds a lock would make DROP wait for ever (a CI run once hung here for 30+ minutes).
  // Fail with a clear message instead, naming who holds the database.
  await c.query("SET lock_timeout = '20s'");
  try {
    await c.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  } catch (e) {
    const who = await c.query("SELECT pid, application_name, state, left(query, 80) q FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()");
    await c.end();
    throw new Error(`resetDatabase could not drop the schema (${(e as Error).message}). Other connections: ${JSON.stringify(who.rows)}`);
  }
  await c.end();
}

export async function sql<T extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = [], url = PG_URL): Promise<T[]> {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(text, params)).rows as T[];
  } finally {
    await c.end();
  }
}

// ── JSON over HTTP ──────────────────────────────────────────────────────
export interface Reply<T = any> { status: number; body: T; headers: http.IncomingHttpHeaders }
export function request<T = any>(
  base: string, method: string, p: string, body?: unknown, headers: Record<string, string> = {}, timeoutMs = 30_000,
): Promise<Reply<T>> {
  return new Promise((resolve, reject) => {
    const u = new URL(p, base);
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      { method, hostname: u.hostname, port: u.port, path: u.pathname + u.search, timeout: timeoutMs,
        headers: { ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (d: Buffer) => chunks.push(d));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown = text;
          try { parsed = text ? JSON.parse(text) : null; } catch { /* keep text */ }
          resolve({ status: res.statusCode ?? 0, body: parsed as T, headers: res.headers });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// ── Cloud ───────────────────────────────────────────────────────────────
export interface CloudHandle {
  url: string;
  port: number;
  close(): Promise<void>;
  /** Owner (browser) session helpers */
  owner(cookie: string): {
    get<T = any>(p: string): Promise<Reply<T>>;
    post<T = any>(p: string, b?: unknown): Promise<Reply<T>>;
  };
  login(username: string, password: string): Promise<string>;
  setup(name: string, username: string, password: string): Promise<string>;
  pairingCode(cookie: string): Promise<string>;
}

export async function startCloud(opts: { port?: number; databaseUrl?: string } = {}): Promise<CloudHandle> {
  process.env.DATABASE_URL = opts.databaseUrl ?? PG_URL;
  process.env.DATABASE_SSL = 'off';
  process.env.SETUP_KEY = SETUP_KEY;
  process.env.COOKIE_INSECURE = '1';
  const { createApp } = await import('../main');
  const { DbService } = await import('../db/db.service');
  const app: NestExpressApplication = await createApp();
  await app.get(DbService).migrate();
  await app.listen(opts.port ?? 0, '127.0.0.1');
  const port = (app.getHttpServer().address() as net.AddressInfo).port;
  const url = `http://127.0.0.1:${port}`;
  const handle: CloudHandle = {
    url, port,
    close: () => app.close(),
    owner: (cookie) => ({
      get: (p) => request(url, 'GET', p, undefined, { cookie }),
      post: (p, b) => request(url, 'POST', p, b ?? {}, { cookie }),
    }),
    async login(username, password) {
      const r = await request(url, 'POST', '/api/owner/login', { username, password });
      if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.body)}`);
      const raw = ([] as string[]).concat(r.headers['set-cookie'] ?? [])[0] ?? '';
      return raw.split(';')[0];
    },
    async setup(name, username, password) {
      const r = await request(url, 'POST', '/api/setup/restaurant', { setupKey: SETUP_KEY, restaurantName: name, username, password });
      if (r.status !== 201 && r.status !== 200) throw new Error(`setup failed ${r.status} ${JSON.stringify(r.body)}`);
      return r.body.restaurantId as string;
    },
    async pairingCode(cookie) {
      const r = await request(url, 'POST', '/api/owner/pairing-codes', {}, { cookie });
      if (r.status !== 200) throw new Error(`pairing code failed ${r.status} ${JSON.stringify(r.body)}`);
      return r.body.code as string;
    },
  };
  return handle;
}

// ── Fault-injecting proxy (PC → cloud) ─────────────────────────────────
export type ProxyMode = 'pass' | 'down' | 'drop-reply' | 'hang' | 'slow';
export interface ProxyHandle {
  url: string;
  port: number;
  mode: ProxyMode;
  setTarget(port: number): void;
  requests: number;
  forwarded: number;
  /** Cut every open connection (used to release requests stuck in 'hang'). */
  dropConnections(): void;
  close(): Promise<void>;
}

export async function startProxy(targetPort: number, port = 0): Promise<ProxyHandle> {
  const state = { mode: 'pass' as ProxyMode, target: targetPort, requests: 0, forwarded: 0 };
  const sockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    state.requests++;
    if (state.mode === 'down') { req.socket.destroy(); return; }
    if (state.mode === 'hang') { return; } // never answer
    const chunks: Buffer[] = [];
    req.on('data', (d: Buffer) => chunks.push(d));
    req.on('end', () => {
      const forward = (): void => {
        const up = http.request(
          { host: '127.0.0.1', port: state.target, method: req.method, path: req.url, headers: { ...req.headers, connection: 'close' } },
          (ur) => {
            const out: Buffer[] = [];
            ur.on('data', (d: Buffer) => out.push(d));
            ur.on('end', () => {
              state.forwarded++;
              if (state.mode === 'drop-reply') { req.socket.destroy(); return; } // cloud processed it, PC never hears
              res.writeHead(ur.statusCode ?? 502, ur.headers);
              res.end(Buffer.concat(out));
            });
          },
        );
        up.on('error', () => req.socket.destroy());
        up.end(Buffer.concat(chunks));
      };
      if (state.mode === 'slow') setTimeout(forward, 4000); else forward();
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  const p = (server.address() as net.AddressInfo).port;
  return {
    url: `http://127.0.0.1:${p}`, port: p,
    get mode() { return state.mode; }, set mode(m: ProxyMode) { state.mode = m; },
    get requests() { return state.requests; }, get forwarded() { return state.forwarded; },
    setTarget(t: number) { state.target = t; },
    dropConnections() { for (const x of sockets) x.destroy(); },
    close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
  } as ProxyHandle;
}

// ── PC server (real NestJS process) ────────────────────────────────────
export interface PcHandle {
  url: string;
  dataDir: string;
  proc: ChildProcess;
  token: string;
  call<T = any>(method: string, p: string, body?: unknown): Promise<Reply<T>>;
  kill(signal?: NodeJS.Signals): Promise<void>;
  restart(): Promise<void>;
  logs(): string;
  pair(cloudUrl: string, code: string): Promise<Reply>;
  syncNow(): Promise<void>;
  status(): Promise<any>;
  waitSynced(timeoutMs?: number): Promise<any>;
}

let nextPort = 3950 + Math.floor(Math.random() * 400);

export async function startPc(name: string, existingDir?: string): Promise<PcHandle> {
  const dataDir = existingDir ?? fs.mkdtempSync(path.join(process.env.TEST_TMP ?? os.tmpdir(), `rb-pc-${name}-`));
  const port = nextPort++;
  const url = `http://127.0.0.1:${port}`;
  let log = '';
  const handle = { url, dataDir, token: '' } as PcHandle;

  const boot = async (): Promise<void> => {
    const proc = spawn('node', [PC_MAIN], {
      env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), JWT_SECRET: 'test-jwt-secret-0123456789', NODE_ENV: 'test' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout!.on('data', (d: Buffer) => { log += d.toString(); if (log.length > 200_000) log = log.slice(-100_000); });
    proc.stderr!.on('data', (d: Buffer) => { log += d.toString(); if (log.length > 200_000) log = log.slice(-100_000); });
    handle.proc = proc;
    const users = await waitFor('PC server to start', async () => {
      const r = await request(url, 'GET', '/api/auth/users').catch(() => null);
      return r && r.status === 200 ? r.body : false;
    }, 60_000, 300);
    const admin = (users as Array<{ id: string; role: string }>).find((u) => u.role === 'admin')!;
    const lr = await request(url, 'POST', '/api/auth/login', { userId: admin.id, pin: '0000' });
    if (lr.status !== 200) throw new Error(`PC login failed ${lr.status} ${JSON.stringify(lr.body)}`);
    handle.token = lr.body.token;
  };
  await boot();

  handle.call = (method, p, body) => request(url, method, p, body, { authorization: `Bearer ${handle.token}` });
  handle.kill = async (signal = 'SIGKILL') => {
    const proc = handle.proc;
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    await new Promise<void>((r) => { proc.once('exit', () => r()); proc.kill(signal); });
  };
  handle.restart = async () => { await handle.kill('SIGKILL'); await boot(); };
  handle.logs = () => log;
  handle.pair = (cloudUrl, code) => handle.call('POST', '/api/sync/pair', { cloudUrl, code });
  handle.syncNow = async () => { await handle.call('POST', '/api/sync/now'); };
  handle.status = async () => (await handle.call('GET', '/api/sync/status')).body.sync;
  handle.waitSynced = async (timeoutMs = 90_000) => {
    await handle.syncNow();
    return waitFor('PC to finish syncing', async () => {
      const s = await handle.status();
      return s.pendingChanges === 0 && s.state !== 'syncing' ? s : false;
    }, timeoutMs, 400);
  };
  return handle;
}

// ── Restaurant data on the PC ──────────────────────────────────────────
export interface Seeded { categoryId: string; itemIds: string[]; prices: number[] }

export async function seedMenu(pc: PcHandle, count = 3): Promise<Seeded> {
  const cat = await pc.call('POST', '/api/menu/categories', { name: `Mains ${Math.random().toString(36).slice(2, 6)}` });
  if (cat.status >= 300) throw new Error(`category: ${cat.status} ${JSON.stringify(cat.body)}`);
  const itemIds: string[] = []; const prices: number[] = [];
  for (let i = 0; i < count; i++) {
    const price = 10000 + i * 2500; // paise
    const it = await pc.call('POST', '/api/menu/items', {
      categoryId: cat.body.id, name: `Dish ${i + 1}`, basePrice: price, isVeg: i % 2 === 0, cgstRate: 250, sgstRate: 250,
    });
    if (it.status >= 300) throw new Error(`item: ${it.status} ${JSON.stringify(it.body)}`);
    itemIds.push(it.body.id); prices.push(price);
  }
  return { categoryId: cat.body.id, itemIds, prices };
}

/** Place an order, make its bill and pay it in cash. Returns what we expect the cloud to hold. */
export interface Sale { orderId: string; billId: string; total: number; paymentId: string; ms: { order: number; bill: number; pay: number } }
export async function sellOne(pc: PcHandle, menu: Seeded, n: number): Promise<Sale> {
  const t0 = Date.now();
  const o = await pc.call('POST', '/api/orders', {
    idempotencyKey: `test-${pc.dataDir}-${n}-${Date.now()}-${Math.random()}`, orderType: 'takeaway',
    items: [{ menuItemId: menu.itemIds[n % menu.itemIds.length], qty: 1 + (n % 3) }],
  });
  if (o.status >= 300) throw new Error(`order: ${o.status} ${JSON.stringify(o.body)}`);
  const t1 = Date.now();
  const orderId = (o.body.order ?? o.body).id as string;
  const b = await pc.call('POST', '/api/bills', { orderId });
  if (b.status >= 300) throw new Error(`bill: ${b.status} ${JSON.stringify(b.body)}`);
  const t2 = Date.now();
  const bill = b.body.bill ?? b.body;
  const total = (bill.grandTotal ?? bill.grand_total) as number;
  const p = await pc.call('POST', `/api/bills/${bill.id}/payments`, { method: 'cash', amount: total });
  if (p.status >= 300) throw new Error(`payment: ${p.status} ${JSON.stringify(p.body)}`);
  const pay = p.body.payment ?? p.body;
  const t3 = Date.now();
  return { orderId, billId: bill.id as string, total, paymentId: (pay.id ?? '') as string, ms: { order: t1 - t0, bill: t2 - t1, pay: t3 - t2 } };
}

export function removeDir(d: string): void {
  try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
}
