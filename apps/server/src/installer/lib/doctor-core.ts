/**
 * RestroBill Doctor: the checks behind the big green / red lines, the plain-text report, and the "Auto-fix".
 * Every probe is passed in, so this runs (and is tested) on any computer.
 */
import type { ServiceCtl, ServiceState } from './service-control';

export type Light = 'green' | 'amber' | 'red';
export type FixKind = 'restart' | 'firewall';

export interface CheckResult {
  id: string;
  title: string;
  light: Light;
  /** one plain sentence */
  detail: string;
  fix?: FixKind;
}

export interface StatusLike {
  database?: { level: string; detail: string };
  printer?: { level: string; detail: string };
  whatsapp?: { level: string; detail: string };
}

export interface DoctorInfo {
  version: string;
  sync?: { paired: boolean; state: string; lastError: string | null; lastSuccessAt: string | null; pendingChanges: number };
  whatsappConnected?: boolean;
}

export interface DoctorProbes {
  service(): Promise<ServiceState>;
  portOpen(): Promise<boolean>;
  status(): Promise<StatusLike | null>;
  info(): Promise<DoctorInfo | null>;
  diskFreeBytes(): Promise<number | null>;
  testPrint(): Promise<{ ok: boolean; message: string } | null>;
}

const GB = 1024 ** 3;

export async function runChecks(p: DoctorProbes, ctx: { port: number; testPrint: boolean }): Promise<CheckResult[]> {
  const out: CheckResult[] = [];

  const svc = await p.service();
  out.push(svc === 'running'
    ? { id: 'service', title: 'RestroBill service', light: 'green', detail: 'The service is running.' }
    : { id: 'service', title: 'RestroBill service', light: 'red', fix: 'restart',
        detail: svc === 'missing' ? 'The service is not installed. Run the RestroBill installer again.' : 'The service is not running.' });

  const open = await p.portOpen();
  out.push(open
    ? { id: 'port', title: `Port ${ctx.port} (staff phones and POS)`, light: 'green', detail: `Port ${ctx.port} is open and answering.` }
    : { id: 'port', title: `Port ${ctx.port} (staff phones and POS)`, light: 'red', fix: svc === 'running' ? 'firewall' : 'restart',
        detail: `Nothing answers on port ${ctx.port}.` });

  const status = open ? await p.status() : null;
  if (!status) {
    out.push({ id: 'database', title: 'Database', light: 'red', detail: 'Cannot check: the app is not answering.' });
  } else {
    const db = status.database;
    out.push(db?.level === 'ok'
      ? { id: 'database', title: 'Database', light: 'green', detail: 'The database is healthy.' }
      : { id: 'database', title: 'Database', light: 'red', detail: `Database problem: ${db?.detail ?? 'unknown'}. Do not delete anything; send the report to support.` });
  }

  const free = await p.diskFreeBytes();
  if (free === null) out.push({ id: 'disk', title: 'Disk space', light: 'amber', detail: 'Could not read the free disk space.' });
  else if (free < 0.5 * GB) out.push({ id: 'disk', title: 'Disk space', light: 'red', detail: `Only ${(free / GB).toFixed(1)} GB free. Free some space.` });
  else if (free < 2 * GB) out.push({ id: 'disk', title: 'Disk space', light: 'amber', detail: `${(free / GB).toFixed(1)} GB free. Getting low.` });
  else out.push({ id: 'disk', title: 'Disk space', light: 'green', detail: `${(free / GB).toFixed(0)} GB free.` });

  const pr = status?.printer;
  let printer: CheckResult;
  if (!status) printer = { id: 'printer', title: 'Printer', light: 'amber', detail: 'Cannot check: the app is not answering.' };
  else if (pr?.level === 'ok') printer = { id: 'printer', title: 'Printer', light: 'green', detail: `Printer is reachable (${pr.detail}).` };
  else if (pr?.level === 'warn') printer = { id: 'printer', title: 'Printer', light: 'amber', detail: `${pr.detail}. Set it up in Admin → Printer.` };
  else printer = { id: 'printer', title: 'Printer', light: 'red', detail: `Printer problem: ${pr?.detail ?? 'unknown'}. Is it switched on and connected?` };
  if (ctx.testPrint && status) {
    const t = await p.testPrint();
    if (t) printer = t.ok
      ? { id: 'printer', title: 'Printer', light: 'green', detail: `Test page sent. ${t.message}` }
      : { id: 'printer', title: 'Printer', light: 'red', detail: `Test page NOT printed: ${t.message}` };
  }
  out.push(printer);

  const info = status ? await p.info() : null;
  if (!info?.sync) out.push({ id: 'cloud', title: 'Cloud server', light: 'amber', detail: 'Cannot check the cloud link right now.' });
  else if (!info.sync.paired) out.push({ id: 'cloud', title: 'Cloud server', light: 'amber', detail: 'This PC is not linked to a cloud server (optional).' });
  else if (info.sync.state === 'synced' || info.sync.state === 'pending' || info.sync.state === 'syncing')
    out.push({ id: 'cloud', title: 'Cloud server', light: 'green', detail: `Linked. ${info.sync.pendingChanges} change(s) waiting to be sent.` });
  else out.push({ id: 'cloud', title: 'Cloud server', light: 'red', detail: `The cloud cannot be reached (${info.sync.lastError ?? info.sync.state}). Billing is not affected; data is sent later.` });

  out.push(info?.whatsappConnected
    ? { id: 'whatsapp', title: 'WhatsApp', light: 'green', detail: 'WhatsApp is connected.' }
    : { id: 'whatsapp', title: 'WhatsApp', light: 'amber', detail: 'WhatsApp is not connected (optional). Scan the QR in Admin → WhatsApp.' });

  return out;
}

export function formatReport(results: CheckResult[], meta: { version: string; computer: string; when: string; logTail?: string }): string {
  const mark = (l: Light): string => (l === 'green' ? 'OK     ' : l === 'amber' ? 'CHECK  ' : 'PROBLEM');
  const lines = [
    'RestroBill Doctor report',
    `Version : ${meta.version}`,
    `Computer: ${meta.computer}`,
    `Time    : ${meta.when}`,
    '',
    ...results.map((r) => `[${mark(r.light)}] ${r.title}: ${r.detail}`),
    '',
    results.some((r) => r.light === 'red') ? 'RESULT: there are problems. Please send this file to support.' : 'RESULT: everything important is working.',
  ];
  if (meta.logTail) lines.push('', '--- last lines of the log ---', meta.logTail.trim());
  return lines.join('\r\n') + '\r\n';
}

/** Restart the service and open the firewall for the local network again. Returns plain sentences. */
export async function autoFix(ctl: ServiceCtl, port: number, log: (m: string) => void = () => undefined): Promise<string[]> {
  const said: string[] = [];
  const say = (m: string): void => { said.push(m); log(m); };
  try { await ctl.openFirewall(port); say(`Opened port ${port} for your local network.`); } catch (e) { say(`Could not change the firewall: ${(e as Error).message}`); }
  try {
    await ctl.stop();
    await ctl.start();
    say('Restarted the RestroBill service.');
  } catch (e) { say(`Could not restart the service: ${(e as Error).message}`); }
  return said;
}
