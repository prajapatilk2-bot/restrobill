/**
 * Test rig: starts the REAL built server as separate processes.
 *   Cloud        - RESTROBILL_ROLE=cloud, PostgreSQL (TEST_DATABASE_URL)
 *   Pc           - the normal billing PC, SQLite, no cloud settings
 *   FakePrinter  - the e2e fake network printer (apps/e2e/support/fake-printer.js)
 *
 * Honest limit: a local PostgreSQL, not Neon; local processes, not Render. Nothing here can show how the real hosts behave.
 */
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');

const SERVER = path.join(__dirname, '..', 'dist', 'main.js');
const FAKE_PRINTER = path.join(__dirname, '..', '..', 'e2e', 'support', 'fake-printer.js');
const PEPPER = 'test-pepper-not-a-real-secret-0123456789';
const SETUP_KEY = 'test-setup-key-not-a-real-secret-abcdef';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

/** Accepts any success code: the app answers 200 for some writes and 201 for others. */
function assertOk(res, what) {
  assert.ok(res.status >= 200 && res.status < 300, `could not ${what}: HTTP ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

async function waitFor(fn, what, ms = 20_000, every = 250) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(every);
  }
  throw new Error(`Timed out waiting for: ${what}${last instanceof Error ? ` (${last.message})` : ''}`);
}

class Node {
  constructor(opts = {}) {
    this.dataDir = opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'rb-node-'));
    this.extraEnv = opts.env ?? {};
    // like a real server, the login secret stays the same across restarts (otherwise every login would be thrown away)
    this.jwtSecret = crypto.randomBytes(32).toString('hex');
    this.proc = null;
    this.log = [];
  }

  baseEnv() { return {}; }

  async start() {
    // a restarted server keeps its address (the shop PC was paired with that address)
    this.port = this.port ?? (await freePort());
    const env = { ...process.env };
    for (const k of ['RESTROBILL_ROLE', 'DATABASE_URL', 'RESTAURANT_ID', 'PIN_PEPPER', 'BILL_SERIES']) delete env[k];
    this.proc = spawn(process.execPath, [SERVER], {
      env: {
        ...env,
        DATA_DIR: this.dataDir,
        PORT: String(this.port),
        JWT_SECRET: this.jwtSecret,
        NODE_ENV: 'test',
        PRINT_RETRY_MS: '1000',
        ...this.baseEnv(),
        ...this.extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const grab = (b) => this.log.push(b.toString());
    this.proc.stdout.on('data', grab);
    this.proc.stderr.on('data', grab);

    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (this.proc.exitCode !== null) throw new Error(`The server exited with code ${this.proc.exitCode}:\n${this.log.join('')}`);
      try { if ((await fetch(this.url('/api/status'))).ok) return this; } catch { /* not up yet */ }
      await sleep(250);
    }
    throw new Error(`The server did not start in time:\n${this.log.join('')}`);
  }

  /** Stops the process the way a container replacement or a power cut would (no goodbye). */
  async stop() {
    if (!this.proc || this.proc.exitCode !== null || this.proc.signalCode !== null) return;
    const ended = new Promise((r) => this.proc.once('exit', r));
    this.proc.kill('SIGKILL');
    await ended;
  }

  get running() { return !!this.proc && this.proc.exitCode === null && this.proc.signalCode === null; }

  url(p) { return `http://127.0.0.1:${this.port}${p}`; }

  async api(method, p, body, token, headers) {
    const res = await fetch(this.url(p), {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    const text = await res.text();
    if (text) { try { json = JSON.parse(text); } catch { json = { raw: text }; } }
    return { status: res.status, body: json };
  }

  async adminToken(pin) {
    const users = await this.api('GET', '/api/auth/users');
    const admin = users.body.find((u) => u.role === 'admin');
    const r = await this.api('POST', '/api/auth/login', { userId: admin.id, pin, setupKey: SETUP_KEY });
    assertOk(r, 'log in as the admin');
    return { token: r.body.token, adminId: admin.id, requirePinChange: r.body.requirePinChange };
  }
}

class Cloud extends Node {
  constructor(opts) {
    super(opts);
    this.restaurantId = opts.restaurantId ?? crypto.randomUUID();
    this.databaseUrl = opts.databaseUrl ?? process.env.TEST_DATABASE_URL;
  }
  baseEnv() {
    return { RESTROBILL_ROLE: 'cloud', DATABASE_URL: this.databaseUrl, RESTAURANT_ID: this.restaurantId, PIN_PEPPER: PEPPER, SETUP_KEY };
  }
}

class Pc extends Node {
  baseEnv() {
    return { STANDBY_POLL_MS: '400', AGENT_POLL_MS: '250', RESTROBILL_PRINTER_SIMULATE: '0' };
  }
}

class FakePrinter {
  async start() {
    this.port = await freePort();
    this.controlPort = await freePort();
    this.proc = spawn(process.execPath, [FAKE_PRINTER], {
      env: { ...process.env, FAKE_PRINTER_PORT: String(this.port), FAKE_PRINTER_CONTROL_PORT: String(this.controlPort) },
      stdio: 'ignore',
    });
    await waitFor(async () => (await fetch(this.ctl('/health'))).ok, 'the fake printer', 15_000);
    return this;
  }
  ctl(p) { return `http://127.0.0.1:${this.controlPort}${p}`; }
  async jobs() { return (await fetch(this.ctl('/jobs'))).json(); }
  async history() { return (await fetch(this.ctl('/history'))).json(); }
  async reset() { await fetch(this.ctl('/reset'), { method: 'POST' }); }
  async offline() { await fetch(this.ctl('/offline'), { method: 'POST' }); }
  async online() { await fetch(this.ctl('/online'), { method: 'POST' }); }
  stop() { if (this.proc && this.proc.exitCode === null) this.proc.kill('SIGKILL'); }
}

async function psql(sql, url) {
  const { Client } = require(require.resolve('pg', { paths: [path.join(__dirname, '..')] }));
  const c = new Client({ connectionString: url ?? process.env.TEST_DATABASE_URL });
  await c.connect();
  try { return await c.query(sql); } finally { await c.end(); }
}

module.exports = { Node, Cloud, Pc, FakePrinter, PEPPER, SETUP_KEY, sleep, freePort, assertOk, waitFor, psql, SERVER };
