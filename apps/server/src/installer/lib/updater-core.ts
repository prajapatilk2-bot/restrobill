/**
 * Installs a downloaded update and ROLLS BACK by itself if the new version does not start.
 * Runs outside the RestroBill service (started by the Windows task scheduler), because the service has to be stopped.
 *
 *   stop service → back up the database → unpack the new version next to the old one → swap the folders
 *   → start the service → wait until the app answers
 *   → answers: done.   → does not answer: put the old folder and the old database back and start again.
 */
import * as fs from 'fs';
import * as path from 'path';
import { extractTarGz } from './tar';
import type { ServiceCtl } from './service-control';

export interface UpdateJob {
  packagePath: string;
  newVersion: string;
  oldVersion: string;
  appDir: string;
  dataDir: string;
}

export interface UpdateResult {
  ok: boolean;
  rolledBack: boolean;
  from: string;
  to: string;
  reason?: string;
  finishedAt: string;
}

export interface UpdaterDeps {
  ctl: ServiceCtl;
  /** true when the app answers HTTP 200 */
  waitHealthy: (timeoutMs: number) => Promise<boolean>;
  log: (msg: string) => void;
  healthTimeoutMs?: number;
  renameDelayMs?: number;
}

const DB_FILES = ['restrobill.db', 'restrobill.db-wal', 'restrobill.db-shm'];
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function renameRetry(src: string, dst: string, delayMs: number): Promise<void> {
  let last: unknown;
  for (let i = 0; i < 30; i++) {
    try { fs.renameSync(src, dst); return; } catch (e) { last = e; await sleep(delayMs); }   // antivirus can hold a file for a moment
  }
  throw new Error(`Could not move ${src}: ${(last as Error).message}`);
}

function rmrf(p: string): void { fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }

export function writeStatus(dataDir: string, state: string, extra: Record<string, unknown> = {}): void {
  const dir = path.join(dataDir, 'updates');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'update-status.json'), JSON.stringify({ state, at: new Date().toISOString(), ...extra }, null, 2));
}

function backupDb(dataDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const f of DB_FILES) {
    const src = path.join(dataDir, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(destDir, f));
  }
}

function restoreDb(dataDir: string, fromDir: string): void {
  for (const f of DB_FILES) rmrf(path.join(dataDir, f));
  for (const f of DB_FILES) {
    const src = path.join(fromDir, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dataDir, f));
  }
}

export async function applyUpdate(job: UpdateJob, deps: UpdaterDeps): Promise<UpdateResult> {
  const { ctl, log } = deps;
  const delay = deps.renameDelayMs ?? 500;
  const healthMs = deps.healthTimeoutMs ?? 90_000;
  const result = (ok: boolean, rolledBack: boolean, reason?: string): UpdateResult =>
    ({ ok, rolledBack, from: job.oldVersion, to: job.newVersion, reason, finishedAt: new Date().toISOString() });
  const finish = (r: UpdateResult): UpdateResult => {
    fs.mkdirSync(path.join(job.dataDir, 'updates'), { recursive: true });
    fs.writeFileSync(path.join(job.dataDir, 'updates', 'update-result.json'), JSON.stringify(r, null, 2));
    writeStatus(job.dataDir, r.ok ? 'done' : r.rolledBack ? 'rolled_back' : 'failed', { from: r.from, to: r.to, reason: r.reason });
    return r;
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dbBackup = path.join(job.dataDir, 'backups', `pre-update-${job.oldVersion}-${stamp}`);
  const newDir = `${job.appDir}.new`;
  const prevDir = `${job.appDir}.prev`;
  const failedDir = `${job.appDir}.failed`;

  writeStatus(job.dataDir, 'updating', { from: job.oldVersion, to: job.newVersion });
  try {
    log(`Unpacking ${job.newVersion} (before touching anything)`);
    rmrf(newDir);
    const files = extractTarGz(job.packagePath, newDir);
    const vf = path.join(newDir, 'version.json');
    const got = fs.existsSync(vf) ? (JSON.parse(fs.readFileSync(vf, 'utf8')) as { version?: string }).version : undefined;
    if (got !== job.newVersion) throw new Error(`The package says version ${got ?? 'unknown'}, not ${job.newVersion}.`);
    log(`Unpacked ${files} files`);
  } catch (e) {
    rmrf(newDir);
    log(`Nothing was changed: ${(e as Error).message}`);
    return finish(result(false, false, `The update package could not be used: ${(e as Error).message}`));
  }

  log('Stopping the service');
  await ctl.stop();
  log(`Backing up the database to ${dbBackup}`);
  backupDb(job.dataDir, dbBackup);

  try {
    rmrf(prevDir);
    await renameRetry(job.appDir, prevDir, delay);
    await renameRetry(newDir, job.appDir, delay);
  } catch (e) {
    // could not even swap: put things back
    if (!fs.existsSync(job.appDir) && fs.existsSync(prevDir)) await renameRetry(prevDir, job.appDir, delay);
    await ctl.start();
    return finish(result(false, true, `The folders could not be replaced: ${(e as Error).message}`));
  }

  log('Starting the new version');
  await ctl.start();
  const healthy = await deps.waitHealthy(healthMs);
  if (healthy) {
    log('The new version answers. Update finished.');
    rmrf(failedDir);
    return finish(result(true, false));
  }

  log('The new version did NOT start. Going back to the old version.');
  await ctl.stop();
  rmrf(failedDir);
  await renameRetry(job.appDir, failedDir, delay);
  await renameRetry(prevDir, job.appDir, delay);
  restoreDb(job.dataDir, dbBackup);
  await ctl.start();
  const back = await deps.waitHealthy(healthMs);
  log(back ? 'Old version is running again.' : 'WARNING: the old version did not answer either. Run RestroBill Doctor.');
  return finish(result(false, true, back
    ? 'The new version did not start, so RestroBill went back to the old version. Your data is safe.'
    : 'The new version did not start and the old version did not answer after going back. Run RestroBill Doctor.'));
}
