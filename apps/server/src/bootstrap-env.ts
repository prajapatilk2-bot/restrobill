/**
 * MUST be the first import of main.ts.
 * Reads <DATA_DIR>\.env (created by the installer: secret keys, port) into the environment before anything else starts.
 * Real environment variables win over the file.
 */
import * as fs from 'fs';
import * as path from 'path';

const dataDir = process.env.DATA_DIR ?? path.join(process.cwd(), 'data');
const file = path.join(dataDir, '.env');
if (fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
}

// An installed PC must never run with a guessable secret.
if (process.env.RESTROBILL_INSTALLED === '1') {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32 || s === 'restrobill-secret-change-in-prod') {
    console.error(`RestroBill cannot start: the secret key in ${file} is missing or too weak. Run the RestroBill installer again (your data is kept).`);
    process.exit(1);
  }
}
