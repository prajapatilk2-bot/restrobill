/**
 * First-install / re-install configuration. Everything here is plain Node so it can be tested on any computer.
 *  - picks the port (3000, or the next free one if 3000 is busy)
 *  - creates the random secrets ONCE (a re-install or update keeps them)
 *  - writes C:\ProgramData\RestroBill\.env and config.json
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import * as net from 'net';

export function isPortFree(port: number, host = '0.0.0.0'): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, host);
  });
}

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
  return out;
}

export function formatEnv(values: Record<string, string>): string {
  const head = [
    '# RestroBill settings. Created by the installer. Keep this file private: it holds the secret keys.',
    '# Changing PORT needs the RestroBill service to be restarted.',
  ];
  return head.concat(Object.entries(values).map(([k, v]) => `${k}=${v}`)).join('\r\n') + '\r\n';
}

export interface EnsureConfigOptions {
  dataDir: string;
  preferredPort?: number;
  portRange?: number;
  portFree?: (port: number) => Promise<boolean>;
  random?: (bytes: number) => string;
}

export interface EnsureConfigResult {
  port: number;
  /** true when the wanted port was busy and another one was chosen */
  portChanged: boolean;
  createdSecret: boolean;
  envPath: string;
}

export async function ensureConfig(opts: EnsureConfigOptions): Promise<EnsureConfigResult> {
  const portFree = opts.portFree ?? ((p: number) => isPortFree(p));
  const random = opts.random ?? ((n: number) => crypto.randomBytes(n).toString('hex'));
  const preferred = opts.preferredPort ?? 3000;
  const range = opts.portRange ?? 30;

  for (const d of ['', 'logs', 'backups', 'updates']) fs.mkdirSync(path.join(opts.dataDir, d), { recursive: true });
  const envPath = path.join(opts.dataDir, '.env');
  const env = fs.existsSync(envPath) ? parseEnv(fs.readFileSync(envPath, 'utf8')) : {};

  let createdSecret = false;
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32 || env.JWT_SECRET === 'restrobill-secret-change-in-prod') {
    env.JWT_SECRET = random(32);
    createdSecret = true;
  }
  if (!env.DOCTOR_KEY || env.DOCTOR_KEY.length < 24) env.DOCTOR_KEY = random(16);

  const wanted = Number.parseInt(env.PORT ?? '', 10) || preferred;
  let port = 0;
  for (let p = wanted; p < wanted + range; p++) {
    if (await portFree(p)) { port = p; break; }
  }
  if (!port) throw new Error(`No free port found from ${wanted} to ${wanted + range - 1}. Close other programs and try again.`);
  env.PORT = String(port);

  fs.writeFileSync(envPath, formatEnv(env), { mode: 0o600 });
  fs.writeFileSync(path.join(opts.dataDir, 'config.json'), JSON.stringify({ port, updatedAt: new Date().toISOString() }, null, 2));
  return { port, portChanged: port !== wanted, createdSecret, envPath };
}
