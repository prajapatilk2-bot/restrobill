/**
 * Sending finished printer bytes to a printer, and the helper lookups for the Printer Setup screen.
 * Every failure is turned into one plain sentence ("Not printed, because …") – no error codes for the owner.
 */
import * as net from 'net';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import type { PrinterSlot } from '@restrobill/shared';
import {
  RAW_PRINT_PS1, SERIAL_PRINT_PS1, LIST_PRINTERS_COMMAND, LIST_COM_COMMAND,
} from './windows-scripts';

export class PrintError extends Error {
  /**
   * Could any byte of the ticket have reached the printer? `false` only when it provably could not (the connection was
   * refused, the printer name does not exist...). When in doubt it stays `true`: the print agent then asks a person
   * instead of printing the same ticket a second time.
   */
  constructor(readonly plain: string, readonly maybeSent: boolean = true) {
    super(plain);
  }
}

const IS_WINDOWS = process.platform === 'win32';

/** For automated tests only: pretend a Windows PC with these printers / COM ports exists (nothing is really printed). */
export function simulated(): boolean {
  return process.env.RESTROBILL_PRINTER_SIMULATE === '1';
}
function simulatedDir(): string {
  const d = path.join(process.env.DATA_DIR ?? path.join(process.cwd(), 'data'), 'simulated-printers');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

// ─── Plain-language errors ───────────────────────────────────────────────────

function networkProblem(slot: PrinterSlot, err: NodeJS.ErrnoException): string {
  const where = `${slot.host}:${slot.port}`;
  switch (err.code) {
    case 'ECONNREFUSED':
      return `The printer at ${where} refused the connection. Check that it is switched on and that the port is 9100.`;
    case 'ETIMEDOUT':
    case 'PRINTER_TIMEOUT':
      return `The printer at ${where} did not answer. Check that it is switched on, has paper, and is on the same network (cable or Wi-Fi) as this PC.`;
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return `This PC cannot reach ${slot.host}. Check the network cable or Wi-Fi, and that the IP address is right.`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `The address "${slot.host}" was not found. Type the printer's IP address, for example 192.168.1.50, or press "Find my printer".`;
    default:
      return `The printer at ${where} could not be reached (${err.code ?? err.message}).`;
  }
}

function windowsProblem(slot: PrinterSlot, stderr: string): string {
  if (/OPEN:1801|OPEN:2|OPEN:1/.test(stderr)) {
    return `Windows could not find a printer called "${slot.windowsPrinter}". Is it still installed? Open "Printers & scanners" in Windows Settings, then pick the printer again.`;
  }
  if (/STARTDOC|STARTPAGE|WRITE/.test(stderr)) {
    return `Windows found "${slot.windowsPrinter}" but could not send to it. Check that it is switched on, connected by USB, has paper, and is not set to "Use printer offline".`;
  }
  return `Windows could not print to "${slot.windowsPrinter}" (${stderr.trim().slice(0, 120) || 'unknown reason'}).`;
}

// ─── Running PowerShell ──────────────────────────────────────────────────────

function powershell(args: string[], timeoutMs = 20_000): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const e = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
        if (e && (e.code === 'ENOENT')) return reject(new PrintError('PowerShell was not found on this PC, so Windows printers cannot be used.', false));
        resolve({ stdout: String(stdout), stderr: String(stderr), code: e ? (typeof e.code === 'number' ? e.code : 1) : 0 });
      },
    );
  });
}

function tempScript(name: string, content: string): string {
  const f = path.join(os.tmpdir(), `restrobill-${name}-${crypto.createHash('sha1').update(content).digest('hex').slice(0, 8)}.ps1`);
  if (!fs.existsSync(f)) fs.writeFileSync(f, content, 'utf8');
  return f;
}

// ─── Sending ─────────────────────────────────────────────────────────────────

export async function sendBytes(slot: PrinterSlot, bytes: Buffer): Promise<void> {
  switch (slot.connection) {
    case 'network': return sendNetwork(slot, bytes);
    case 'windows': return sendWindows(slot, bytes);
    case 'serial': return sendSerial(slot, bytes);
    default: throw new PrintError('This connection prints from the browser or the Kitchen screen, not from the server.');
  }
}

function sendNetwork(slot: PrinterSlot, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let finished = false;
    let connected = false;
    const done = (err?: NodeJS.ErrnoException): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.destroy();
      // before the connection was made nothing could have been sent
      if (err) reject(new PrintError(networkProblem(slot, err), connected)); else resolve();
    };
    const timer = setTimeout(() => done(Object.assign(new Error('timeout'), { code: 'PRINTER_TIMEOUT' })), 6000);
    socket.on('error', (e) => done(e as NodeJS.ErrnoException));
    socket.connect(slot.port, slot.host, () => {
      connected = true;
      socket.write(data, (err) => {
        if (err) return done(err as NodeJS.ErrnoException);
        // a short pause so the printer can take all the data before we hang up
        setTimeout(() => done(), 400);
      });
    });
  });
}

async function sendWindows(slot: PrinterSlot, data: Buffer): Promise<void> {
  if (simulated()) return writeSimulated(slot.windowsPrinter, data);
  if (!IS_WINDOWS) throw new PrintError('Windows printers can only be used when RestroBill runs on a Windows PC.', false);
  const file = path.join(os.tmpdir(), `esc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.prn`);
  fs.writeFileSync(file, data);
  try {
    const script = tempScript('rawprint', RAW_PRINT_PS1);
    const r = await powershell(['-File', script, '-PrinterName', slot.windowsPrinter, '-FilePath', file]);
    // OPEN / STARTDOC / STARTPAGE fail before any data is written; a WRITE failure may have sent part of it
    if (r.code !== 0) throw new PrintError(windowsProblem(slot, r.stderr), !/OPEN:|STARTDOC|STARTPAGE/.test(r.stderr));
  } finally {
    fs.promises.unlink(file).catch(() => undefined);
  }
}

async function sendSerial(slot: PrinterSlot, data: Buffer): Promise<void> {
  if (simulated()) return writeSimulated(slot.comPort, data);
  const problem = `The port ${slot.comPort} could not be opened. Is the Bluetooth/USB printer switched on and paired? Is another program using the port?`;
  if (IS_WINDOWS) {
    const file = path.join(os.tmpdir(), `esc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.prn`);
    fs.writeFileSync(file, data);
    try {
      const script = tempScript('serialprint', SERIAL_PRINT_PS1);
      const r = await powershell(['-File', script, '-PortName', slot.comPort, '-BaudRate', String(slot.baudRate), '-FilePath', file], 25_000);
      if (r.code !== 0) throw new PrintError(problem, !/SERIALOPEN:/.test(r.stderr));
    } finally {
      fs.promises.unlink(file).catch(() => undefined);
    }
    return;
  }
  // Linux / macOS: set the speed with stty, then write the bytes to the device
  await new Promise<void>((resolve, reject) => {
    const flag = process.platform === 'darwin' ? '-f' : '-F';
    execFile('stty', [flag, slot.comPort, String(slot.baudRate), 'raw', '-echo'], { timeout: 5000 }, (err) => (err ? reject(new PrintError(problem, false)) : resolve()));
  });
  try {
    await fs.promises.writeFile(slot.comPort, data);
  } catch {
    throw new PrintError(problem);
  }
}

function writeSimulated(name: string, data: Buffer): void {
  fs.appendFileSync(path.join(simulatedDir(), `${name.replace(/[^A-Za-z0-9_.-]/g, '_')}.bin`), data);
}

// ─── Lists for the Printer Setup screen ──────────────────────────────────────

export interface WindowsPrinterInfo { name: string; driver: string; port: string; status: string }

export async function listWindowsPrinters(): Promise<{ supported: boolean; printers: WindowsPrinterInfo[]; message: string }> {
  if (simulated()) {
    return {
      supported: true, message: '',
      printers: [
        { name: 'Simulated Receipt Printer', driver: 'Generic / Text Only', port: 'USB001', status: 'Normal' },
        { name: 'Simulated Office Laser', driver: 'PCL6', port: 'IP_192.168.1.20', status: 'Normal' },
      ],
    };
  }
  if (!IS_WINDOWS) {
    return { supported: false, printers: [], message: 'This list is only available when RestroBill runs on a Windows PC.' };
  }
  try {
    const r = await powershell(['-Command', LIST_PRINTERS_COMMAND]);
    if (r.code !== 0 && !r.stdout.trim()) {
      return { supported: true, printers: [], message: 'Windows did not give a list of printers. Open "Printers & scanners" in Windows Settings and check that your printer is installed.' };
    }
    const parsed: unknown = r.stdout.trim() ? JSON.parse(r.stdout) : [];
    const arr = (Array.isArray(parsed) ? parsed : [parsed]) as Record<string, unknown>[];
    const printers = arr.map((p) => ({
      name: String(p.Name ?? ''), driver: String(p.DriverName ?? ''), port: String(p.PortName ?? ''), status: String(p.PrinterStatus ?? ''),
    })).filter((p) => p.name);
    return {
      supported: true, printers,
      message: printers.length ? '' : 'No printers are installed in Windows yet. Install the printer first (Windows Settings → Printers & scanners → Add).',
    };
  } catch (e) {
    if (e instanceof PrintError) return { supported: false, printers: [], message: e.plain };
    return { supported: true, printers: [], message: 'Could not read the printer list from Windows.' };
  }
}

export interface ComPortInfo { port: string; name: string }

export async function listComPorts(): Promise<{ ports: ComPortInfo[]; message: string }> {
  if (simulated()) {
    return { ports: [{ port: 'COM3', name: 'Standard Serial over Bluetooth link (COM3)' }, { port: 'COM4', name: 'USB Serial Port (COM4)' }], message: '' };
  }
  try {
    if (IS_WINDOWS) {
      const r = await powershell(['-Command', LIST_COM_COMMAND]);
      const parsed: unknown = r.stdout.trim() ? JSON.parse(r.stdout) : [];
      const arr = (Array.isArray(parsed) ? parsed : [parsed]) as { port: string; name: string }[];
      const ports = arr.filter((p) => p.port).map((p) => ({ port: String(p.port), name: String(p.name) }));
      return { ports, message: ports.length ? '' : 'No COM ports found. For a Bluetooth printer: pair it in Windows first (Settings → Bluetooth), then look for the COM port under "More Bluetooth options → COM Ports".' };
    }
    const dev = fs.existsSync('/dev') ? fs.readdirSync('/dev') : [];
    const ports = dev.filter((n) => /^(ttyUSB|ttyACM|rfcomm|tty\.usb|tty\.Bluetooth|cu\.usb)/.test(n)).map((n) => ({ port: `/dev/${n}`, name: `/dev/${n}` }));
    return { ports, message: ports.length ? '' : 'No serial or Bluetooth ports were found on this computer.' };
  } catch {
    return { ports: [], message: 'Could not read the list of COM ports.' };
  }
}

// ─── Find my printer ─────────────────────────────────────────────────────────

export interface FoundPrinter { host: string; port: number; where: 'this PC' | 'network' }

function probe(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = new net.Socket();
    const done = (ok: boolean): void => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('error', () => done(false));
    s.connect(port, host, () => done(true));
  });
}

/** Looks for devices that answer on the printer port (default 9100) on this PC and on the local network. */
export async function findNetworkPrinters(port = 9100): Promise<{ found: FoundPrinter[]; scanned: number }> {
  const hosts = new Set<string>(['127.0.0.1']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const parts = i.address.split('.').map(Number);
      // scan the local /24 (up to 254 addresses) – the usual size of a restaurant's network
      for (let n = 1; n <= 254; n++) hosts.add(`${parts[0]}.${parts[1]}.${parts[2]}.${n}`);
    }
  }
  const all = [...hosts].slice(0, 1024);
  const found: FoundPrinter[] = [];
  let idx = 0;
  const worker = async (): Promise<void> => {
    while (idx < all.length) {
      const host = all[idx++];
      if (await probe(host, port, host === '127.0.0.1' ? 800 : 700)) {
        found.push({ host, port, where: host === '127.0.0.1' ? 'this PC' : 'network' });
      }
    }
  };
  await Promise.all(Array.from({ length: 96 }, worker));
  found.sort((a, b) => a.host.localeCompare(b.host, undefined, { numeric: true }));
  return { found, scanned: all.length };
}
