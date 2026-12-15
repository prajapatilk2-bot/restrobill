#!/usr/bin/env node
/**
 * Starts the real RestroBill server on a brand-new EMPTY data folder.
 * Nothing is seeded: the tests have to create tables, menu, staff… through the screens.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const repo = path.resolve(__dirname, '..', '..', '..');
const dataDir = fs.mkdtempSync(path.join(process.env.E2E_TMP || os.tmpdir(), 'restrobill-e2e-'));
console.log(`e2e: empty data folder ${dataDir}`);
fs.writeFileSync(path.join(__dirname, '.last-data-dir'), dataDir);

const logFile = path.join(__dirname, 'server.log');
fs.writeFileSync(logFile, '');
const log = fs.createWriteStream(logFile, { flags: 'a' });

const child = spawn(process.execPath, [path.join(repo, 'apps/server/dist/main.js')], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    DATA_DIR: dataDir,
    PORT: process.env.E2E_PORT || '3100',
    JWT_SECRET: 'e2e-test-secret-not-for-production',
    SYNC_DISABLED: '1',
    // retry failed prints every 3 s (30 s in real life) so the tests do not wait long
    PRINT_RETRY_MS: '3000',
    // pretend this is a Windows PC with these printers / COM ports, so the pickers can be tested on Linux.
    // Nothing is sent to the real Windows print spooler in tests.
    RESTROBILL_PRINTER_SIMULATE: '1',
  },
});
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', (d) => { process.stdout.write(d); log.write(d); });
}
const stop = () => { child.kill('SIGTERM'); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
child.on('exit', (code) => process.exit(code ?? 0));
