#!/usr/bin/env node
/**
 * Builds RestroBill-Setup.exe. Meant to run on a Windows machine (GitHub Actions "windows-latest") – no person needed.
 *
 *   node installer/build-windows.mjs --version 1.2.3 --out dist-installer
 *        [--public-key file.pem | --signing-key file.pem]   key whose signature the installed apps will trust
 *        [--update-url https://…/manifest.json]               where installed apps look for updates (can also be set later in Admin)
 *        [--nssm path\to\nssm.exe]  [--reuse-stage]  [--skip-installer]  [--sign]
 *
 * What goes into the installer (nothing is downloaded or compiled on the client PC):
 *   node\node.exe     portable Node 22 (checked against the official SHA-256)
 *   app\              the built server, the built web screens, production node_modules incl. the Windows better-sqlite3
 *   tools\nssm.exe    service wrapper
 *   RestroBill.exe, RestroBillDoctor.exe   shortcut launchers (compiled here)
 */
import { execFileSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const flag = (k) => argv.includes(`--${k}`);
const log = (m) => console.log(`[build] ${m}`);
const isWin = process.platform === 'win32';

const version = opt('version') ?? JSON.parse(fs.readFileSync(path.join(root, 'apps/server/package.json'), 'utf8')).version;
const out = path.resolve(opt('out', path.join(root, 'dist-installer')));
const stage = path.join(out, 'stage');
const nodeVersion = process.version.slice(1);            // the bundled Node is the SAME version that built better-sqlite3
if (!/^22\./.test(nodeVersion)) throw new Error(`Build with Node 22 (this is ${nodeVersion}) – the bundled runtime must match the native modules.`);

const sh = (cmd, opts = {}) => execSync(cmd, { stdio: 'inherit', cwd: root, ...opts });
const rm = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
const cp = (a, b) => fs.cpSync(a, b, { recursive: true, dereference: true });

async function download(url, dest) {
  log(`download ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

async function portableNode(destDir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-node-'));
  const name = `node-v${nodeVersion}-win-x64.zip`;
  await download(`https://nodejs.org/dist/v${nodeVersion}/${name}`, path.join(tmp, name));
  await download(`https://nodejs.org/dist/v${nodeVersion}/SHASUMS256.txt`, path.join(tmp, 'SHASUMS256.txt'));
  const want = fs.readFileSync(path.join(tmp, 'SHASUMS256.txt'), 'utf8').split('\n').find((l) => l.endsWith(` ${name}`))?.split(/\s+/)[0];
  const got = crypto.createHash('sha256').update(fs.readFileSync(path.join(tmp, name))).digest('hex');
  if (!want || want !== got) throw new Error(`Node download checksum mismatch (wanted ${want}, got ${got})`);
  log('Node checksum OK');
  // Windows' own bsdtar opens .zip files. Called by full path because "tar" found first on a runner can be Git's GNU tar.
  const winTar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(winTar, ['-xf', path.join(tmp, name), '-C', tmp], { stdio: 'inherit' });
  fs.mkdirSync(destDir, { recursive: true });
  cp(path.join(tmp, `node-v${nodeVersion}-win-x64`, 'node.exe'), path.join(destDir, 'node.exe'));
  cp(path.join(tmp, `node-v${nodeVersion}-win-x64`, 'LICENSE'), path.join(destDir, 'LICENSE'));
  rm(tmp);
}

function findCsc() {
  for (const p of ['C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', 'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe']) if (fs.existsSync(p)) return p;
  throw new Error('csc.exe (.NET Framework C# compiler) not found');
}

function findIscc() {
  const c = [process.env.ISCC, 'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe', 'C:\\Program Files\\Inno Setup 6\\ISCC.exe'].filter(Boolean);
  for (const p of c) if (fs.existsSync(p)) return p;
  throw new Error('Inno Setup (ISCC.exe) not found. Install it: choco install innosetup');
}

function signtool() {
  const base = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';
  const vers = fs.existsSync(base) ? fs.readdirSync(base).filter((d) => /^10\./.test(d)).sort().reverse() : [];
  for (const v of vers) { const p = path.join(base, v, 'x64', 'signtool.exe'); if (fs.existsSync(p)) return p; }
  return null;
}

async function main() {
  if (!isWin && !flag('skip-installer')) log('NOTE: not Windows – the installer itself can only be built on Windows');
  fs.mkdirSync(out, { recursive: true });

  if (!flag('reuse-stage')) {
    rm(stage);
    fs.mkdirSync(path.join(stage, 'app', 'apps', 'server'), { recursive: true });
    fs.mkdirSync(path.join(stage, 'tools'), { recursive: true });

    log('build shared, server, web');
    sh('pnpm --filter @restrobill/shared build');
    sh('pnpm --filter @restrobill/server build');
    sh('pnpm --filter @restrobill/web build');

    log('production dependencies (flat node_modules, Windows native modules)');
    const dep = path.join(out, '_deploy');
    rm(dep);
    sh(`pnpm --filter @restrobill/server --prod deploy --legacy --config.node-linker=hoisted "${dep}"`);
    cp(path.join(dep, 'node_modules'), path.join(stage, 'app', 'node_modules'));
    rm(path.join(stage, 'app', 'node_modules', '.bin'));
    rm(path.join(stage, 'app', 'node_modules', '@restrobill', 'shared', 'src'));
    rm(dep);

    cp(path.join(root, 'apps/server/dist'), path.join(stage, 'app', 'apps', 'server', 'dist'));
    cp(path.join(root, 'apps/server/package.json'), path.join(stage, 'app', 'apps', 'server', 'package.json'));
    cp(path.join(root, 'apps/web/dist'), path.join(stage, 'app', 'apps', 'web', 'dist'));
    // (apps/web/dist must sit at app/apps/web/dist: the server looks for it at ../../web/dist)

    const sqlite = path.join(stage, 'app', 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
    if (!fs.existsSync(sqlite)) throw new Error('better-sqlite3 native module is missing from the package');
    if (isWin) {
      const head = fs.readFileSync(sqlite).subarray(0, 2).toString('latin1');
      if (head !== 'MZ') throw new Error('better_sqlite3.node is not a Windows binary');
    }

    log('portable Node');
    if (isWin) await portableNode(path.join(stage, 'node'));
    else { fs.mkdirSync(path.join(stage, 'node'), { recursive: true }); fs.writeFileSync(path.join(stage, 'node', 'node.exe'), 'placeholder (not Windows)'); }

    const nssm = opt('nssm', process.env.NSSM_EXE);
    if (nssm && fs.existsSync(nssm)) cp(nssm, path.join(stage, 'tools', 'nssm.exe'));
    else if (isWin) throw new Error('Pass --nssm <path to nssm.exe> (or set NSSM_EXE).');
    else fs.writeFileSync(path.join(stage, 'tools', 'nssm.exe'), 'placeholder (not Windows)');

    if (isWin) {
      log('shortcut launchers');
      const csc = findCsc();
      const l = path.join(root, 'installer', 'launcher');
      execFileSync(csc, ['/nologo', '/target:winexe', '/optimize+', `/out:${path.join(stage, 'RestroBill.exe')}`, path.join(l, 'RestroBill.cs')], { stdio: 'inherit' });
      execFileSync(csc, ['/nologo', '/target:winexe', '/optimize+', `/win32manifest:${path.join(l, 'doctor.manifest')}`, '/main:DoctorLauncher',
        `/out:${path.join(stage, 'RestroBillDoctor.exe')}`, path.join(l, 'Doctor.cs'), path.join(l, 'RestroBill.cs')], { stdio: 'inherit' });
    }

    if (isWin) {
      log('check: the bundled Node can load the Windows database module');
      execFileSync(path.join(stage, 'node', 'node.exe'), ['-e', "const D=require('better-sqlite3'); const d=new D(':memory:'); d.exec('create table t(x)'); console.log('better-sqlite3 OK', process.version)"],
        { cwd: path.join(stage, 'app'), stdio: 'inherit' });
    }
  }

  // things that change per build (version, trusted update key, update address)
  fs.writeFileSync(path.join(stage, 'app', 'version.json'), JSON.stringify({ version, builtAt: new Date().toISOString(), commit: process.env.GITHUB_SHA ?? '' }, null, 2));
  let pub = null;
  if (opt('public-key')) pub = fs.readFileSync(opt('public-key'), 'utf8');
  else if (opt('signing-key')) pub = execFileSync(process.execPath, [path.join(root, 'apps/server/dist/installer/cli.js'), 'public-key', '--private', opt('signing-key')], { encoding: 'utf8' });
  if (pub) fs.writeFileSync(path.join(stage, 'app', 'update-public.pem'), pub);
  else log('WARNING: no update key – this installer cannot install updates');
  if (opt('update-url')) fs.writeFileSync(path.join(stage, 'app', 'update-url.txt'), opt('update-url'));
  else rm(path.join(stage, 'app', 'update-url.txt'));

  if (opt('signing-key')) {
    log('update package + signed manifest');
    execFileSync(process.execPath, [path.join(root, 'apps/server/dist/installer/cli.js'), 'pack', '--app-dir', path.join(stage, 'app'), '--out', path.join(out, 'update'),
      '--version', version, '--signing-key', opt('signing-key'), '--notes', opt('notes', '')], { stdio: 'inherit' });
  }

  if (flag('skip-installer')) { log('stage ready (installer skipped)'); return; }

  log('Inno Setup');
  const iscc = findIscc();
  const args = ['/Q', `/DAppVersion=${version}`, `/DStageDir=${stage}`, `/DOutDir=${out}`];
  if (flag('sign')) {
    const st = signtool();
    const pfx = process.env.CODE_SIGN_PFX_BASE64, pass = process.env.CODE_SIGN_PASSWORD;
    if (!st || !pfx) throw new Error('--sign needs signtool.exe and the secrets CODE_SIGN_PFX_BASE64 / CODE_SIGN_PASSWORD');
    const pfxFile = path.join(os.tmpdir(), 'rb-sign.pfx');
    fs.writeFileSync(pfxFile, Buffer.from(pfx, 'base64'));
    args.push('/DSign=1', `/Ssigntool="${st}" sign /f "${pfxFile}" /p "${pass ?? ''}" /fd sha256 /td sha256 /tr http://timestamp.digicert.com $f`);
    for (const exe of ['RestroBill.exe', 'RestroBillDoctor.exe']) execFileSync(st, ['sign', '/f', pfxFile, '/p', pass ?? '', '/fd', 'sha256', '/td', 'sha256', '/tr', 'http://timestamp.digicert.com', path.join(stage, exe)], { stdio: 'inherit' });
  } else log('NOT code-signed (Windows SmartScreen will show a warning – see docs/SMARTSCREEN.md)');
  execFileSync(iscc, [...args, path.join(root, 'installer', 'restrobill.iss')], { stdio: 'inherit' });
  log(`done: ${path.join(out, 'RestroBill-Setup.exe')}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
