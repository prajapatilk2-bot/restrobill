import * as crypto from 'crypto';
import * as bcrypt from 'bcryptjs';

/**
 * Staff PINs on the cloud.
 *
 * The app verifies a PIN with bcrypt, exactly as it does on the billing PC.
 * But the cloud's working copy is thrown away whenever the container is
 * replaced, so the bcrypt hashes have to be kept in PostgreSQL - and a bcrypt
 * hash of a 4-digit PIN is only 10,000 guesses away from the PIN itself.
 *
 * So the hash is encrypted before it is stored, with a key derived from a
 * secret (PIN_PEPPER) that the owner types into the cloud host's settings and
 * that is never written to the database. Someone who copies the database alone
 * gets nothing they can test guesses against.
 *
 * See docs/CLOUD_PRIMARY.md section 6a.
 */
const SALT = 'restrobill-pin-vault-v1';

export class PinVaultError extends Error {}

function keyFrom(pepper: string): Buffer {
  if (!pepper || pepper.trim().length < 16) {
    throw new PinVaultError('PIN_PEPPER must be at least 16 characters.');
  }
  return crypto.scryptSync(pepper.trim(), SALT, 32);
}

/** Encrypts one bcrypt hash for storage. Output is safe to keep in a database. */
export function sealPinHash(pinHash: string, pepper: string): string {
  const key = keyFrom(pepper);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(pinHash, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64')}.${enc.toString('base64')}.${tag.toString('base64')}`;
}

/** Turns a stored value back into the bcrypt hash. Throws if the secret is wrong. */
export function openPinHash(sealed: string, pepper: string): string {
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new PinVaultError('This stored PIN is not in a format this version understands.');
  }
  const key = keyFrom(pepper);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64'));
    decipher.setAuthTag(Buffer.from(parts[3], 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new PinVaultError(
      'The stored staff PINs could not be read. PIN_PEPPER is probably not the same secret that was used to save them.',
    );
  }
}

/**
 * A real bcrypt hash of a random secret: valid in shape, so the login code behaves normally, but no PIN anyone can
 * type will ever match it. Used for a staff member whose PIN has not arrived yet.
 */
export function unusablePinHash(): string {
  return bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 8);
}
