// Installer building blocks: signed updates, packing, first-install config, update with rollback, Doctor.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const L = '../dist/installer/lib/';
const { compareVersions } = require(L + 'semver');
const M = require(L + 'manifest');
const { writeTarGz, extractTarGz, TarError } = require(L + 'tar');
const { ensureConfig, parseEnv } = require(L + 'install-core');
const { applyUpdate } = require(L + 'updater-core');
const { runChecks, formatReport, autoFix } = require(L + 'doctor-core');
const { NssmServiceCtl, parseScState } = require(L + 'service-control');

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `rb-${n}-`));

// ── versions ───────────────────────────────────────────────────────────────
test('versions compare the way people expect', () => {
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0'), -1);
  assert.equal(compareVersions('v2.0.0', '1.99.99'), 1);
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0-beta.10'), -1);
  assert.throws(() => compareVersions('banana', '1.0.0'));
});

// ── signed manifest ────────────────────────────────────────────────────────
const manifestObj = (over = {}) => ({
  product: 'restrobill', version: '1.1.0', packageUrl: 'update-1.1.0.tgz', sha256: 'a'.repeat(64), size: 1234, notes: 'Fixes', publishedAt: '2026-01-01T00:00:00Z', ...over,
});

test('a correctly signed manifest is accepted; a changed byte, a wrong key or a missing signature is refused', () => {
  const { privateKeyPem, publicKeyPem } = M.generateKeyPair();
  const bytes = Buffer.from(JSON.stringify(manifestObj()));
  const sig = M.signManifest(bytes, privateKeyPem);
  assert.equal(M.verifyManifest(bytes, sig, publicKeyPem).version, '1.1.0');
  assert.equal(M.publicKeyFromPrivate(privateKeyPem).trim(), publicKeyPem.trim());

  const tampered = Buffer.from(JSON.stringify(manifestObj({ sha256: 'b'.repeat(64) })));
  assert.throws(() => M.verifyManifest(tampered, sig, publicKeyPem), /not signed correctly/);
  const other = M.generateKeyPair();
  assert.throws(() => M.verifyManifest(bytes, sig, other.publicKeyPem), /not signed correctly/);
  assert.throws(() => M.verifyManifest(bytes, '', publicKeyPem), /not signed correctly/);
  assert.throws(() => M.verifyManifest(bytes, 'not base64 !!', publicKeyPem), /not signed correctly/);
});

test('a validly signed but wrong manifest is still refused (other product, bad checksum, bad version)', () => {
  const { privateKeyPem, publicKeyPem } = M.generateKeyPair();
  const check = (over, re) => {
    const b = Buffer.from(JSON.stringify(manifestObj(over)));
    assert.throws(() => M.verifyManifest(b, M.signManifest(b, privateKeyPem), publicKeyPem), re);
  };
  check({ product: 'other' }, /different product/);
  check({ sha256: 'xyz' }, /checksum/);
  check({ version: 'one' }, /version/);
  check({ size: -5 }, /size/);
  const junk = Buffer.from('this is not json');
  assert.throws(() => M.verifyManifest(junk, M.signManifest(junk, privateKeyPem), publicKeyPem), /damaged/);
});

test('"newer" and "may update from" rules', () => {
  const m = { ...manifestObj({ minFromVersion: '1.0.5' }) };
  assert.equal(M.isNewer('1.1.0', '1.0.9'), true);
  assert.equal(M.isNewer('1.0.9', '1.0.9'), false);
  assert.equal(M.canUpdateFrom(m, '1.0.4'), false);
  assert.equal(M.canUpdateFrom(m, '1.0.5'), true);
  assert.equal(M.resolvePackageUrl('https://x.example/rel/manifest.json', 'update-1.1.0.tgz'), 'https://x.example/rel/update-1.1.0.tgz');
});

// ── tar ────────────────────────────────────────────────────────────────────
test('tar.gz round trip keeps files, empty folders and very long paths', () => {
  const src = tmp('tar-src'); const dst = tmp('tar-dst');
  const deep = path.join(src, 'node_modules', 'a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40), 'file.txt');
  fs.mkdirSync(path.dirname(deep), { recursive: true });
  fs.writeFileSync(deep, 'deep');
  fs.mkdirSync(path.join(src, 'empty'));
  fs.writeFileSync(path.join(src, 'a.txt'), 'hello ₹ world');
  fs.writeFileSync(path.join(src, 'big.bin'), Buffer.alloc(100_000, 7));
  const pkg = path.join(tmp('tar-pkg'), 'x.tgz');
  assert.equal(writeTarGz(src, pkg), 3);
  assert.equal(extractTarGz(pkg, dst), 3);
  assert.equal(fs.readFileSync(path.join(dst, 'a.txt'), 'utf8'), 'hello ₹ world');
  assert.equal(fs.readFileSync(path.join(dst, path.relative(src, deep)), 'utf8'), 'deep');
  assert.ok(fs.statSync(path.join(dst, 'empty')).isDirectory());
  assert.equal(fs.readFileSync(path.join(dst, 'big.bin')).length, 100_000);
});

test('tar: a package that tries to write outside the folder is refused', () => {
  const evil = Buffer.alloc(512 * 4, 0);
  const name = '../evil.txt';
  evil.write(name, 0); evil.write('0000644\0', 100); evil.write('00000000005\0', 124); evil.write('0', 156); evil.write('ustar\0', 257);
  let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : evil[i];
  evil.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  evil.write('hello', 512);
  const f = path.join(tmp('evil'), 'evil.tgz'); fs.writeFileSync(f, zlib.gzipSync(evil));
  const dest = path.join(tmp('evil-dst'), 'out');
  assert.throws(() => extractTarGz(f, dest), TarError);
  assert.equal(fs.existsSync(path.join(path.dirname(dest), 'evil.txt')), false);
});

// ── first install config ───────────────────────────────────────────────────
test('first install: random secrets are made once, port 3000 is used when free, and nothing changes on re-install', async () => {
  const dir = tmp('cfg');
  const a = await ensureConfig({ dataDir: dir, portFree: async () => true });
  assert.equal(a.port, 3000); assert.equal(a.createdSecret, true); assert.equal(a.portChanged, false);
  const env1 = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'));
  assert.match(env1.JWT_SECRET, /^[0-9a-f]{64}$/);
  assert.match(env1.DOCTOR_KEY, /^[0-9a-f]{32}$/);
  assert.notEqual(env1.JWT_SECRET, 'restrobill-secret-change-in-prod');
  for (const d of ['logs', 'backups', 'updates']) assert.ok(fs.existsSync(path.join(dir, d)));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).port, 3000);

  const b = await ensureConfig({ dataDir: dir, portFree: async () => true });
  const env2 = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'));
  assert.equal(b.createdSecret, false);
  assert.equal(env2.JWT_SECRET, env1.JWT_SECRET);          // update / re-install keeps the secret
  assert.equal(env2.DOCTOR_KEY, env1.DOCTOR_KEY);
});

test('port 3000 busy: another port is chosen automatically and remembered', async () => {
  const dir = tmp('cfg2');
  const r = await ensureConfig({ dataDir: dir, portFree: async (p) => p >= 3002 });
  assert.equal(r.port, 3002); assert.equal(r.portChanged, true);
  assert.equal(parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8')).PORT, '3002');
  await assert.rejects(() => ensureConfig({ dataDir: tmp('cfg3'), portFree: async () => false, portRange: 3 }), /No free port/);
});

test('a weak or default secret is replaced', async () => {
  const dir = tmp('cfg4');
  fs.writeFileSync(path.join(dir, '.env'), 'JWT_SECRET=restrobill-secret-change-in-prod\nPORT=3005\nMY_OWN=keep\n');
  const r = await ensureConfig({ dataDir: dir, portFree: async () => true });
  const env = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'));
  assert.equal(r.createdSecret, true);
  assert.match(env.JWT_SECRET, /^[0-9a-f]{64}$/);
  assert.equal(env.PORT, '3005');
  assert.equal(env.MY_OWN, 'keep');
});

// ── updates with rollback ──────────────────────────────────────────────────
function world(version) {
  const root = tmp('upd');
  const appDir = path.join(root, 'app'); const dataDir = path.join(root, 'data');
  fs.mkdirSync(path.join(appDir, 'apps'), { recursive: true }); fs.mkdirSync(path.join(dataDir, 'updates'), { recursive: true }); fs.mkdirSync(path.join(dataDir, 'backups'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'version.json'), JSON.stringify({ version }));
  fs.writeFileSync(path.join(appDir, 'marker.txt'), `code-${version}`);
  fs.writeFileSync(path.join(dataDir, 'restrobill.db'), 'ORIGINAL-DATA');
  return { root, appDir, dataDir };
}
function pack(version, extra = {}) {
  const dir = tmp('pk'); fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ version: version }));
  fs.writeFileSync(path.join(dir, 'marker.txt'), `code-${version}`);
  for (const [k, v] of Object.entries(extra)) fs.writeFileSync(path.join(dir, k), v);
  const f = path.join(tmp('pkf'), 'u.tgz'); writeTarGz(dir, f); return f;
}
class FakeCtl {
  constructor(w) { this.w = w; this.calls = []; this.stateOfApp = []; }
  async status() { return 'running'; }
  async install() {} async remove() {} async openFirewall() {} async closeFirewall() {}
  async start() { this.calls.push('start'); this.stateOfApp.push(fs.readFileSync(path.join(this.w.appDir, 'marker.txt'), 'utf8')); }
  async stop() { this.calls.push('stop'); }
}

test('update: the new version starts → it stays, the old folder is kept, the result says ok', async () => {
  const w = world('1.0.0'); const ctl = new FakeCtl(w);
  const r = await applyUpdate({ packagePath: pack('1.1.0'), newVersion: '1.1.0', oldVersion: '1.0.0', appDir: w.appDir, dataDir: w.dataDir },
    { ctl, log: () => undefined, waitHealthy: async () => true, renameDelayMs: 1 });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(path.join(w.appDir, 'marker.txt'), 'utf8'), 'code-1.1.0');
  assert.ok(fs.existsSync(`${w.appDir}.prev`));
  assert.deepEqual(ctl.calls, ['stop', 'start']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.dataDir, 'updates', 'update-result.json'), 'utf8')).ok, true);
  assert.ok(fs.readdirSync(path.join(w.dataDir, 'backups')).some((n) => n.startsWith('pre-update-1.0.0')));
});

test('ROLLBACK: the new version does not start → old program AND old database come back, service runs again', async () => {
  const w = world('1.0.0'); const ctl = new FakeCtl(w);
  let n = 0;
  const r = await applyUpdate({ packagePath: pack('1.1.0'), newVersion: '1.1.0', oldVersion: '1.0.0', appDir: w.appDir, dataDir: w.dataDir },
    {
      ctl, log: () => undefined, renameDelayMs: 1,
      // the "new version" changes the database while it fails to start
      waitHealthy: async () => { n++; if (n === 1) { fs.writeFileSync(path.join(w.dataDir, 'restrobill.db'), 'NEW-SCHEMA-BROKEN'); return false; } return true; },
    });
  assert.equal(r.ok, false); assert.equal(r.rolledBack, true);
  assert.match(r.reason, /went back to the old version/);
  assert.equal(fs.readFileSync(path.join(w.appDir, 'marker.txt'), 'utf8'), 'code-1.0.0');
  assert.equal(fs.readFileSync(path.join(w.dataDir, 'restrobill.db'), 'utf8'), 'ORIGINAL-DATA');
  assert.deepEqual(ctl.stateOfApp, ['code-1.1.0', 'code-1.0.0']);       // started new, then started old again
  const st = JSON.parse(fs.readFileSync(path.join(w.dataDir, 'updates', 'update-status.json'), 'utf8'));
  assert.equal(st.state, 'rolled_back');
});

test('a damaged / wrong package changes nothing and the service is never stopped', async () => {
  const w = world('1.0.0'); const ctl = new FakeCtl(w);
  const wrong = await applyUpdate({ packagePath: pack('9.9.9'), newVersion: '1.1.0', oldVersion: '1.0.0', appDir: w.appDir, dataDir: w.dataDir },
    { ctl, log: () => undefined, waitHealthy: async () => true, renameDelayMs: 1 });
  assert.equal(wrong.ok, false); assert.equal(wrong.rolledBack, false);
  const junk = path.join(tmp('junk'), 'j.tgz'); fs.writeFileSync(junk, 'not a package');
  const bad = await applyUpdate({ packagePath: junk, newVersion: '1.1.0', oldVersion: '1.0.0', appDir: w.appDir, dataDir: w.dataDir },
    { ctl, log: () => undefined, waitHealthy: async () => true, renameDelayMs: 1 });
  assert.equal(bad.ok, false);
  assert.deepEqual(ctl.calls, []);
  assert.equal(fs.readFileSync(path.join(w.appDir, 'marker.txt'), 'utf8'), 'code-1.0.0');
});

// ── Doctor ─────────────────────────────────────────────────────────────────
const healthy = () => ({
  service: async () => 'running', portOpen: async () => true,
  status: async () => ({ database: { level: 'ok', detail: 'OK' }, printer: { level: 'ok', detail: '10.0.0.5:9100 reachable' } }),
  info: async () => ({ version: '1.0.0', sync: { paired: true, state: 'synced', lastError: null, lastSuccessAt: null, pendingChanges: 0 }, whatsappConnected: true }),
  diskFreeBytes: async () => 50 * 1024 ** 3, testPrint: async () => ({ ok: true, message: 'Printed.' }),
});

test('Doctor: all green when everything works, and the report says so', async () => {
  const res = await runChecks(healthy(), { port: 3000, testPrint: true });
  assert.deepEqual(res.map((r) => r.id), ['service', 'port', 'database', 'disk', 'printer', 'cloud', 'whatsapp']);
  assert.ok(res.every((r) => r.light === 'green'), JSON.stringify(res));
  const txt = formatReport(res, { version: '1.0.0', computer: 'SHOP-PC', when: '2026-01-01 10:00' });
  assert.match(txt, /everything important is working/);
  assert.match(txt, /\[OK\s+\] RestroBill service/);
});

test('Doctor: stopped service / closed port / low disk / printer and cloud problems are red or amber with a fix offered', async () => {
  const p = { ...healthy(), service: async () => 'stopped', portOpen: async () => false, diskFreeBytes: async () => 300 * 1024 ** 2 };
  const res = await runChecks(p, { port: 3000, testPrint: true });
  const by = Object.fromEntries(res.map((r) => [r.id, r]));
  assert.equal(by.service.light, 'red'); assert.equal(by.service.fix, 'restart');
  assert.equal(by.port.light, 'red');
  assert.equal(by.disk.light, 'red');
  assert.equal(by.database.light, 'red');
  assert.match(formatReport(res, { version: '1', computer: 'x', when: 'now', logTail: 'last line' }), /there are problems[\s\S]*last line/);

  const p2 = { ...healthy(), testPrint: async () => ({ ok: false, message: 'The printer refused the connection.' }),
    info: async () => ({ version: '1', sync: { paired: true, state: 'retrying', lastError: 'Cannot reach the cloud', lastSuccessAt: null, pendingChanges: 4 }, whatsappConnected: false }) };
  const r2 = Object.fromEntries((await runChecks(p2, { port: 3000, testPrint: true })).map((r) => [r.id, r]));
  assert.equal(r2.printer.light, 'red'); assert.match(r2.printer.detail, /NOT printed/);
  assert.equal(r2.cloud.light, 'red');
  assert.equal(r2.whatsapp.light, 'amber');
});

test('Doctor auto-fix restarts the service and reopens the firewall', async () => {
  const calls = [];
  const ctl = { status: async () => 'running', install: async () => {}, remove: async () => {}, start: async () => calls.push('start'), stop: async () => calls.push('stop'),
    openFirewall: async (p) => calls.push(`firewall:${p}`), closeFirewall: async () => {} };
  const said = await autoFix(ctl, 3001);
  assert.deepEqual(calls, ['firewall:3001', 'stop', 'start']);
  assert.equal(said.length, 2);
});

// ── Windows service commands (checked with a fake command runner) ───────────
test('service install uses the right NSSM settings: auto start, restart after a crash, data folder, logs', async () => {
  const cmds = [];
  const run = async (cmd, args) => { cmds.push([cmd, ...args].join(' ')); return { code: 0, stdout: cmd === 'sc.exe' ? '[SC] OpenService FAILED 1060: The specified service does not exist' : '', stderr: '' }; };
  const ctl = new NssmServiceCtl('C:\\RB\\tools\\nssm.exe', run);
  await ctl.install({ nodeExe: 'C:\\RB\\node\\node.exe', script: 'C:\\RB\\app\\main.js', appDir: 'C:\\RB\\app', dataDir: 'C:\\ProgramData\\RestroBill', logDir: 'C:\\ProgramData\\RestroBill\\logs' });
  const all = cmds.join('\n');
  assert.match(all, /nssm\.exe install RestroBill C:\\RB\\node\\node\.exe "C:\\RB\\app\\main\.js"/);   // quoted: paths with spaces such as "Program Files" must survive
  assert.match(all, /set RestroBill Start SERVICE_AUTO_START/);
  assert.match(all, /set RestroBill AppExit Default Restart/);
  assert.match(all, /set RestroBill AppEnvironmentExtra DATA_DIR=C:\\ProgramData\\RestroBill RESTROBILL_INSTALLED=1/);
  await ctl.openFirewall(3001);
  assert.match(cmds.join('\n'), /add rule name=RestroBill \(local network\) dir=in action=allow protocol=TCP localport=3001 remoteip=LocalSubnet/);
  assert.equal(parseScState('STATE              : 4  RUNNING'), 'running');
  assert.equal(parseScState('STATE              : 1  STOPPED'), 'stopped');
  assert.equal(parseScState('FAILED 1060'), 'missing');
});

// ── updates served from a public downloads repository (the source repository can stay private) ──
test('the update package is found next to the manifest on a GitHub "latest" download link', () => {
  const manifestUrl = 'https://github.com/owner/restrobill-downloads/releases/latest/download/manifest.json';
  assert.equal(
    M.resolvePackageUrl(manifestUrl, 'restrobill-update-1.0.2.tgz'),
    'https://github.com/owner/restrobill-downloads/releases/latest/download/restrobill-update-1.0.2.tgz',
  );
  // a full address in the manifest is used as it is
  assert.equal(M.resolvePackageUrl(manifestUrl, 'https://cdn.example.com/a.tgz'), 'https://cdn.example.com/a.tgz');
});
