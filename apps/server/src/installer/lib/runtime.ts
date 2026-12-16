/** Real-world helpers for the installer tools: folder layout, HTTP, and the real Doctor probes. */
import * as fs from 'fs';
import * as os from 'os';
import * as net from 'net';
import * as path from 'path';
import * as http from 'http';
import type { DoctorProbes, DoctorInfo, StatusLike } from './doctor-core';
import { NssmServiceCtl, type ServiceCtl } from './service-control';
import { parseEnv } from './install-core';

export interface Layout {
  rootDir: string;      // C:\Program Files\RestroBill
  appDir: string;       // …\app
  nodeExe: string;
  nssmExe: string;
  serverScript: string;
  cliScript: string;
  dataDir: string;      // C:\ProgramData\RestroBill
}

export function layout(rootDir: string, dataDir: string): Layout {
  const appDir = path.join(rootDir, 'app');
  return {
    rootDir, appDir, dataDir,
    nodeExe: path.join(rootDir, 'node', 'node.exe'),
    nssmExe: path.join(rootDir, 'tools', 'nssm.exe'),
    serverScript: path.join(appDir, 'apps', 'server', 'dist', 'main.js'),
    cliScript: path.join(appDir, 'apps', 'server', 'dist', 'installer', 'cli.js'),
  };
}

export function readEnv(dataDir: string): Record<string, string> {
  const f = path.join(dataDir, '.env');
  return fs.existsSync(f) ? parseEnv(fs.readFileSync(f, 'utf8')) : {};
}

export function readPort(dataDir: string): number {
  try { const p = (JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')) as { port?: number }).port; if (p) return p; } catch { /* fall through */ }
  return Number.parseInt(readEnv(dataDir).PORT ?? '', 10) || 3000;
}

export function realCtl(l: Layout): ServiceCtl {
  return new NssmServiceCtl(l.nssmExe);
}

export function httpJson(url: string, opts: { method?: string; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: opts.method ?? 'GET', headers: opts.headers, timeout: opts.timeoutMs ?? 5000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: unknown = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = text; }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

export async function waitHealthy(port: number, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await httpJson(`http://127.0.0.1:${port}/api/status`, { timeoutMs: 4000 });
      if (r.status === 200) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

export function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.setTimeout(2500, () => { s.destroy(); resolve(false); });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

export function realProbes(l: Layout): DoctorProbes {
  const port = readPort(l.dataDir);
  const key = readEnv(l.dataDir).DOCTOR_KEY ?? '';
  const ctl = realCtl(l);
  return {
    service: () => ctl.status(),
    portOpen: () => portOpen(port),
    status: async () => {
      try { const r = await httpJson(`http://127.0.0.1:${port}/api/status`, { timeoutMs: 8000 }); return r.status === 200 ? (r.json as StatusLike) : null; } catch { return null; }
    },
    info: async () => {
      try { const r = await httpJson(`http://127.0.0.1:${port}/api/doctor/info`, { headers: { 'x-doctor-key': key } }); return r.status === 200 ? (r.json as DoctorInfo) : null; } catch { return null; }
    },
    diskFreeBytes: async () => {
      try { const s = fs.statfsSync(l.dataDir); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
    },
    testPrint: async () => {
      try {
        const r = await httpJson(`http://127.0.0.1:${port}/api/doctor/test-print`, { method: 'POST', headers: { 'x-doctor-key': key }, timeoutMs: 20_000 });
        return r.status < 300 ? (r.json as { ok: boolean; message: string }) : { ok: false, message: 'The app refused the test (is it the right version?).' };
      } catch (e) { return { ok: false, message: (e as Error).message }; }
    },
  };
}

export function logTail(dataDir: string, lines = 25): string {
  const out: string[] = [];
  for (const f of ['restrobill-error.log', 'restrobill.log']) {
    const p = path.join(dataDir, 'logs', f);
    if (!fs.existsSync(p)) continue;
    const all = fs.readFileSync(p, 'utf8').replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).filter(Boolean);
    out.push(`# ${f}`, ...all.slice(-lines));
  }
  return out.join('\n');
}

export function computerName(): string { return os.hostname(); }
