/**
 * A small, safe .tar.gz writer and reader (no system "tar", works the same on every PC).
 * Handles long file names with PAX headers, refuses paths that escape the target folder, ignores symlinks.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

const BLOCK = 512;

function octal(n: number, len: number): string {
  return n.toString(8).padStart(len - 1, '0') + '\0';
}

function header(name: string, size: number, type: '0' | '5' | 'x', mtime: number): Buffer {
  const b = Buffer.alloc(BLOCK, 0);
  b.write(name.slice(0, 100), 0, 'utf8');
  b.write(octal(type === '5' ? 0o755 : 0o644, 8), 100);
  b.write(octal(0, 8), 108);
  b.write(octal(0, 8), 116);
  b.write(octal(size, 12), 124);
  b.write(octal(mtime, 12), 136);
  b.write('        ', 148);                 // checksum placeholder (8 spaces)
  b.write(type, 156);
  b.write('ustar\0', 257);
  b.write('00', 263);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += b[i];
  b.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return b;
}

function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
  return Buffer.from(`${len}${body}`);
}

function pad(len: number): Buffer {
  return Buffer.alloc((BLOCK - (len % BLOCK)) % BLOCK, 0);
}

function* walk(dir: string, rel = ''): Generator<{ rel: string; abs: string; dir: boolean }> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    const abs = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) { yield { rel: r, abs, dir: true }; yield* walk(abs, r); }
    else if (e.isFile()) yield { rel: r, abs, dir: false };
  }
}

/** Packs the CONTENTS of srcDir (not the folder itself). Returns the number of files. */
export function writeTarGz(srcDir: string, destFile: string): number {
  const parts: Buffer[] = [];
  let files = 0;
  const mtime = Math.floor(Date.now() / 1000);
  for (const e of walk(srcDir)) {
    const name = e.dir ? `${e.rel}/` : e.rel;
    const long = Buffer.byteLength(name) > 100;
    const data = e.dir ? Buffer.alloc(0) : fs.readFileSync(e.abs);
    if (long) {
      const rec = paxRecord('path', name);
      parts.push(header('PaxHeader', rec.length, 'x', mtime), rec, pad(rec.length));
    }
    parts.push(header(name, data.length, e.dir ? '5' : '0', mtime), data, pad(data.length));
    if (!e.dir) files++;
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  fs.writeFileSync(destFile, zlib.gzipSync(Buffer.concat(parts), { level: 9 }));
  return files;
}

export class TarError extends Error {}

/** Unpacks into destDir (created if needed). Throws TarError on a path that would leave destDir. */
export function extractTarGz(file: string, destDir: string): number {
  const buf = zlib.gunzipSync(fs.readFileSync(file));
  fs.mkdirSync(destDir, { recursive: true });
  const root = path.resolve(destDir);
  let off = 0;
  let paxPath: string | null = null;
  let count = 0;
  while (off + BLOCK <= buf.length) {
    const h = buf.subarray(off, off + BLOCK);
    if (h.every((x) => x === 0)) break;
    const rawName = h.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = h.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const size = parseInt(h.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    off += BLOCK;
    const data = buf.subarray(off, off + size);
    off += Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x') {
      const m = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'));
      if (m) paxPath = m[1];
      continue;
    }
    if (type === 'g') continue;
    let name = paxPath ?? (prefix ? `${prefix}/${rawName}` : rawName);
    paxPath = null;
    if (type !== '0' && type !== '\0' && type !== '5') continue;      // links, devices … are ignored
    name = name.replace(/\\/g, '/');
    if (!name || name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw new TarError(`Unsafe path in package: ${name}`);
    const target = path.resolve(root, name);
    if (target !== root && !target.startsWith(root + path.sep)) throw new TarError(`Unsafe path in package: ${name}`);
    if (type === '5' || name.endsWith('/')) { fs.mkdirSync(target, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    count++;
  }
  return count;
}
