import * as fs from 'fs';
import * as path from 'path';

/** Folder that holds apps/, node_modules/ and version.json (the "app" folder of an installed PC). */
export const APP_ROOT = path.resolve(__dirname, '..', '..', '..');

export function appVersion(): string {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'version.json'), 'utf8')) as { version?: string };
    if (v.version) return v.version;
  } catch { /* not an installed copy */ }
  try {
    return (JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return '0.0.0';
  }
}

export function isInstalled(): boolean {
  return process.env.RESTROBILL_INSTALLED === '1';
}

export function dataDir(): string {
  return process.env.DATA_DIR ?? path.join(process.cwd(), 'data');
}
