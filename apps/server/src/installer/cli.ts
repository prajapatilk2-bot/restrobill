/**
 * Command line used ONLY by the installer, the updater task and the build/CI scripts. The owner never types these.
 *
 *   install   --app <installDir> --data <dataDir>          create config + secrets, install & start the service, open the firewall
 *   uninstall --app <installDir> --data <dataDir> [--delete-data]
 *   updater   --job <job.json>                              install a downloaded update (rolls back by itself)
 *   doctor-ui --app <installDir> --data <dataDir>           start the Doctor window server (prints its address)
 *   doctor    --app <installDir> --data <dataDir> [--test-print] [--report] [--fix]    plain-text check (also used by CI)
 *   pack      --app-dir <dir> --out <dir> --version <v> --signing-key <file> [--package-name <n>]   (build machine)
 *   make-keys --out <dir>                                   (owner, once)
 */
import * as fs from 'fs';
import * as path from 'path';
import { ensureConfig } from './lib/install-core';
import { applyUpdate, type UpdateJob } from './lib/updater-core';
import { runChecks, formatReport, autoFix } from './lib/doctor-core';
import { NssmServiceCtl, realRunner } from './lib/service-control';
import { layout, readPort, realCtl, realProbes, waitHealthy, logTail, computerName } from './lib/runtime';
import { writeTarGz } from './lib/tar';
import { signManifest, publicKeyFromPrivate, generateKeyPair, sha256File, type UpdateManifest } from './lib/manifest';
import { runDoctorServer, writeReport } from './doctor-server';
import { appVersion } from '../version';

function args(argv: string[]): { cmd: string; opt: Record<string, string>; flag: Set<string> } {
  const [cmd = '', ...rest] = argv;
  const opt: Record<string, string> = {}; const flag = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) continue;
    const k = rest[i].slice(2);
    if (rest[i + 1] !== undefined && !rest[i + 1].startsWith('--')) { opt[k] = rest[i + 1]; i++; } else flag.add(k);
  }
  return { cmd, opt, flag };
}

function need(o: Record<string, string>, k: string): string {
  if (!o[k]) { console.error(`missing --${k}`); process.exit(2); }
  return o[k];
}

async function install(root: string, data: string): Promise<void> {
  const l = layout(root, data);
  const cfg = await ensureConfig({ dataDir: data });
  const ctl = realCtl(l);
  let message = '';
  let ok = false;
  try {
    // only administrators and the service may read the secret keys
    try {
      await realRunner('icacls.exe', [cfg.envPath, '/inheritance:r', '/grant:r', '*S-1-5-18:F', '/grant:r', '*S-1-5-32-544:F']);
    } catch { /* not fatal */ }
    await ctl.install({ nodeExe: l.nodeExe, script: l.serverScript, appDir: l.appDir, dataDir: data, logDir: path.join(data, 'logs') });
    await ctl.openFirewall(cfg.port);
    await ctl.start();
    ok = await waitHealthy(cfg.port, 120_000);
    message = ok
      ? (cfg.portChanged ? `RestroBill is running. Port 3000 was busy, so it uses port ${cfg.port}.` : 'RestroBill is running.')
      : 'RestroBill was installed but did not start in time. Open "RestroBill Doctor" and press Auto-fix.';
  } catch (e) {
    message = `Install problem: ${(e as Error).message}`;
  }
  fs.writeFileSync(path.join(data, 'install-result.json'), JSON.stringify({ ok, port: cfg.port, portChanged: cfg.portChanged, message, at: new Date().toISOString() }, null, 2));
  console.log(JSON.stringify({ ok, port: cfg.port, message }));
}

async function uninstall(root: string, data: string, deleteData: boolean): Promise<void> {
  const l = layout(root, data);
  const ctl = realCtl(l);
  await ctl.stop().catch(() => undefined);
  await ctl.remove().catch(() => undefined);
  await ctl.closeFirewall().catch(() => undefined);
  if (deleteData) fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  console.log(JSON.stringify({ ok: true, deletedData: deleteData }));
}

async function updater(jobFile: string): Promise<void> {
  const job = JSON.parse(fs.readFileSync(jobFile, 'utf8')) as UpdateJob & { rootDir: string; port: number; nssm: string };
  const logFile = path.join(job.dataDir, 'updates', 'updater.log');
  const log = (m: string): void => { fs.appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`); };
  const ctl = new NssmServiceCtl(job.nssm);
  const r = await applyUpdate(job, { ctl, log, waitHealthy: (ms) => waitHealthy(job.port, ms) });
  log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
}

async function doctor(root: string, data: string, flag: Set<string>): Promise<void> {
  const l = layout(root, data);
  if (flag.has('fix')) console.log((await autoFix(realCtl(l), readPort(data))).join('\n'));
  const results = await runChecks(realProbes(l), { port: readPort(data), testPrint: flag.has('test-print') });
  const text = formatReport(results, { version: appVersion(), computer: computerName(), when: new Date().toLocaleString(), logTail: logTail(data) });
  if (flag.has('report')) console.log(`report: ${writeReport(data, text)}`);
  console.log(JSON.stringify({ results }));
  process.exit(results.some((r) => r.light === 'red') ? 1 : 0);
}

function pack(o: Record<string, string>): void {
  const appDir = path.resolve(need(o, 'app-dir'));
  const out = path.resolve(need(o, 'out'));
  const version = need(o, 'version');
  const key = fs.readFileSync(need(o, 'signing-key'), 'utf8');
  const pkgName = o['package-name'] ?? `restrobill-update-${version}.tgz`;
  fs.mkdirSync(out, { recursive: true });
  const pkgPath = path.join(out, pkgName);
  const files = writeTarGz(appDir, pkgPath);
  const bytes = fs.readFileSync(pkgPath);
  const manifest: UpdateManifest = {
    product: 'restrobill', version, packageUrl: pkgName, sha256: sha256File(bytes), size: bytes.length,
    notes: o.notes ?? '', publishedAt: new Date().toISOString(), ...(o['min-from'] ? { minFromVersion: o['min-from'] } : {}),
  };
  const mb = Buffer.from(JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(out, 'manifest.json'), mb);
  fs.writeFileSync(path.join(out, 'manifest.json.sig'), signManifest(mb, key));
  console.log(JSON.stringify({ package: pkgPath, files, sha256: manifest.sha256 }));
}

async function main(): Promise<void> {
  const { cmd, opt, flag } = args(process.argv.slice(2));
  switch (cmd) {
    case 'install': return install(need(opt, 'app'), need(opt, 'data'));
    case 'uninstall': return uninstall(need(opt, 'app'), need(opt, 'data'), flag.has('delete-data'));
    case 'updater': return updater(need(opt, 'job'));
    case 'doctor-ui': return runDoctorServer(need(opt, 'app'), need(opt, 'data'), { open: true });
    case 'doctor': return doctor(need(opt, 'app'), need(opt, 'data'), flag);
    case 'pack': return pack(opt);
    case 'make-keys': {
      const out = path.resolve(need(opt, 'out')); fs.mkdirSync(out, { recursive: true });
      const k = generateKeyPair();
      fs.writeFileSync(path.join(out, 'update-signing-PRIVATE.pem'), k.privateKeyPem, { mode: 0o600 });
      fs.writeFileSync(path.join(out, 'update-public.pem'), k.publicKeyPem);
      console.log(`Saved to ${out}. Keep update-signing-PRIVATE.pem secret (put it in the GitHub secret UPDATE_SIGNING_KEY).`);
      return;
    }
    case 'public-key': {
      process.stdout.write(publicKeyFromPrivate(fs.readFileSync(need(opt, 'private'), 'utf8')));
      return;
    }
    case 'version': console.log(appVersion()); return;
    default:
      console.error('unknown command');
      process.exit(2);
  }
}

main().catch((e: Error) => { console.error(e.message); process.exit(1); });
