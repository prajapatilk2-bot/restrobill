/**
 * Encrypted backup file format (Node only; NOT exported from index.ts so the
 * web bundles never import node:crypto).
 *
 *   "RBCB1\n"  (6 bytes magic)
 *   salt       16 bytes   scrypt salt
 *   iv         12 bytes   AES-GCM nonce
 *   tag        16 bytes   AES-GCM auth tag
 *   ciphertext rest       AES-256-GCM( gzip( NDJSON ) )
 *
 * Key = scrypt(passphrase, salt, N=2^15, r=8, p=1, 32 bytes).
 */
import * as crypto from 'crypto';
import * as zlib from 'zlib';

const MAGIC = Buffer.from('RBCB1\n', 'utf8');
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return crypto.scryptSync(passphrase, salt, 32, SCRYPT);
}

export function encryptBackup(plainNdjson: Buffer, passphrase: string): Buffer {
  if (!passphrase || passphrase.length < 8) throw new Error('Backup password must be at least 8 characters');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  const body = Buffer.concat([cipher.update(zlib.gzipSync(plainNdjson)), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

export function decryptBackup(file: Buffer, passphrase: string): Buffer {
  if (file.length < MAGIC.length + 44 || !file.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Not a RestroBill backup file');
  }
  let o = MAGIC.length;
  const salt = file.subarray(o, (o += 16));
  const iv = file.subarray(o, (o += 12));
  const tag = file.subarray(o, (o += 16));
  const body = file.subarray(o);
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  decipher.setAuthTag(tag);
  try {
    return zlib.gunzipSync(Buffer.concat([decipher.update(body), decipher.final()]));
  } catch {
    throw new Error('Wrong backup password, or the file is damaged');
  }
}

export interface BackupManifest {
  kind: 'manifest';
  format: 1;
  restaurantId: string;
  restaurantName: string;
  createdAt: string;
  counts: Record<string, number>;
  /** sha256 over every data line (after the manifest line), joined with \n */
  dataSha256: string;
}

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}
