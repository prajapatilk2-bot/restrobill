/**
 * The Windows service (wrapped by NSSM) and the firewall rule. Everything goes through one small interface
 * so the update / doctor logic can be tested with a fake on any computer.
 * NOT TESTED on a real Windows PC from the Linux build machine – the Windows CI job does the real run.
 */
import { execFile } from 'child_process';

export const SERVICE_NAME = 'RestroBill';
export const FIREWALL_RULE = 'RestroBill (local network)';

export type ServiceState = 'running' | 'stopped' | 'missing' | 'other';

export interface ServiceSpec {
  nodeExe: string;
  script: string;
  appDir: string;
  dataDir: string;
  logDir: string;
}

export interface ServiceCtl {
  status(): Promise<ServiceState>;
  install(spec: ServiceSpec): Promise<void>;
  remove(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  openFirewall(port: number): Promise<void>;
  closeFirewall(): Promise<void>;
}

export type Runner = (cmd: string, args: string[], timeoutMs?: number) => Promise<{ code: number; stdout: string; stderr: string }>;

export const realRunner: Runner = (cmd, args, timeoutMs = 60_000) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException).code === 'number' ? ((err as unknown) as { code: number }).code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

export function parseScState(out: string): ServiceState {
  if (/1060|does not exist/i.test(out)) return 'missing';
  const m = /STATE\s*:\s*\d+\s+(\w+)/i.exec(out);
  if (!m) return 'other';
  if (m[1].toUpperCase() === 'RUNNING') return 'running';
  if (m[1].toUpperCase() === 'STOPPED') return 'stopped';
  return 'other';
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class NssmServiceCtl implements ServiceCtl {
  constructor(private readonly nssm: string, private readonly run: Runner = realRunner) {}

  async status(): Promise<ServiceState> {
    const r = await this.run('sc.exe', ['query', SERVICE_NAME]);
    return parseScState(r.stdout + r.stderr);
  }

  private async nssmCmd(...args: string[]): Promise<void> {
    const r = await this.run(this.nssm, args);
    if (r.code !== 0) throw new Error(`nssm ${args[0]} failed: ${(r.stdout + r.stderr).replace(/\0/g, '').trim().slice(0, 300)}`);
  }

  async install(spec: ServiceSpec): Promise<void> {
    if ((await this.status()) !== 'missing') await this.remove();
    // NSSM stores the parameters as one raw command line, so a path with spaces ("Program Files") MUST be quoted
    await this.nssmCmd('install', SERVICE_NAME, spec.nodeExe, `"${spec.script}"`);
    const set = (k: string, ...v: string[]) => this.nssmCmd('set', SERVICE_NAME, k, ...v);
    await set('AppDirectory', spec.appDir);
    await set('DisplayName', 'RestroBill');
    await set('Description', 'RestroBill restaurant billing server');
    await set('Start', 'SERVICE_AUTO_START');
    await set('AppEnvironmentExtra', `DATA_DIR=${spec.dataDir}`, 'RESTROBILL_INSTALLED=1');
    await set('AppStdout', `${spec.logDir}\\restrobill.log`);
    await set('AppStderr', `${spec.logDir}\\restrobill-error.log`);
    await set('AppRotateFiles', '1');
    await set('AppRotateOnline', '1');
    await set('AppRotateBytes', '5242880');
    await set('AppExit', 'Default', 'Restart');        // restart by itself after a crash
    await set('AppRestartDelay', '3000');
    await set('AppThrottle', '5000');
  }

  async remove(): Promise<void> {
    await this.stop().catch(() => undefined);
    await this.run(this.nssm, ['remove', SERVICE_NAME, 'confirm']);
    for (let i = 0; i < 20 && (await this.status()) !== 'missing'; i++) await sleep(500);
  }

  async start(): Promise<void> {
    if ((await this.status()) === 'running') return;
    await this.run(this.nssm, ['start', SERVICE_NAME]);
  }

  async stop(): Promise<void> {
    const st = await this.status();
    if (st === 'missing' || st === 'stopped') return;
    await this.run(this.nssm, ['stop', SERVICE_NAME]);
    for (let i = 0; i < 60; i++) {
      if ((await this.status()) !== 'running' && (await this.status()) !== 'other') return;
      await sleep(500);
    }
    // last resort: kill the process by service name
    await this.run('taskkill.exe', ['/F', '/FI', `SERVICES eq ${SERVICE_NAME}`]);
  }

  async openFirewall(port: number): Promise<void> {
    await this.closeFirewall();
    // only computers on the same local network may connect – not the internet
    await this.run('netsh.exe', [
      'advfirewall', 'firewall', 'add', 'rule', `name=${FIREWALL_RULE}`, 'dir=in', 'action=allow',
      'protocol=TCP', `localport=${port}`, 'remoteip=LocalSubnet', 'profile=any',
    ]);
  }

  async closeFirewall(): Promise<void> {
    await this.run('netsh.exe', ['advfirewall', 'firewall', 'delete', 'rule', `name=${FIREWALL_RULE}`]);
  }
}
