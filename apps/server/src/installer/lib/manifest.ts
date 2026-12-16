/**
 * Signed update manifest.
 *
 * manifest.json      – what the newest version is, where the package is, and its SHA-256
 * manifest.json.sig  – Ed25519 signature (base64) over the EXACT bytes of manifest.json
 *
 * The app only trusts a manifest whose signature verifies with the public key that is built into the installer.
 * The package itself is protected too: its SHA-256 is inside the signed manifest.
 * A client PC never needs to read a private GitHub repository: the three files can be on any HTTPS address.
 */
import * as crypto from 'crypto';
import { compareVersions, parseVersion } from './semver';

export interface UpdateManifest {
  /** product name, must be "restrobill" */
  product: string;
  version: string;
  /** address of the package (absolute, or relative to the manifest address) */
  packageUrl: string;
  sha256: string;
  size: number;
  notes: string;
  publishedAt: string;
  /** oldest installed version that may update straight to this one (optional) */
  minFromVersion?: string;
}

export class ManifestError extends Error {}

export function signManifest(manifestBytes: Buffer, privateKeyPem: string): string {
  return crypto.sign(null, manifestBytes, crypto.createPrivateKey(privateKeyPem)).toString('base64');
}

/** Public key (PEM) belonging to a private key (PEM). Used by the build so no public key needs to be committed. */
export function publicKeyFromPrivate(privateKeyPem: string): string {
  return crypto.createPublicKey(crypto.createPrivateKey(privateKeyPem)).export({ type: 'spki', format: 'pem' }).toString();
}

export function generateKeyPair(): { privateKeyPem: string; publicKeyPem: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

/** Checks the signature FIRST, and only then reads the JSON. Throws ManifestError with a plain reason. */
export function verifyManifest(manifestBytes: Buffer, signatureB64: string, publicKeyPem: string): UpdateManifest {
  let ok = false;
  try {
    const sig = Buffer.from(signatureB64.trim(), 'base64');
    ok = sig.length === 64 && crypto.verify(null, manifestBytes, crypto.createPublicKey(publicKeyPem), sig);
  } catch {
    ok = false;
  }
  if (!ok) throw new ManifestError('The update information is not signed correctly. It was NOT used.');

  let m: Partial<UpdateManifest>;
  try { m = JSON.parse(manifestBytes.toString('utf8')) as Partial<UpdateManifest>; } catch { throw new ManifestError('The update information is damaged.'); }
  if (m.product !== 'restrobill') throw new ManifestError('The update information is for a different product.');
  if (typeof m.version !== 'string' || !parseVersion(m.version)) throw new ManifestError('The update has no valid version number.');
  if (typeof m.packageUrl !== 'string' || !m.packageUrl) throw new ManifestError('The update has no package address.');
  if (typeof m.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(m.sha256)) throw new ManifestError('The update has no valid checksum.');
  if (typeof m.size !== 'number' || !Number.isInteger(m.size) || m.size <= 0 || m.size > 1_500_000_000) throw new ManifestError('The update has no valid size.');
  if (m.minFromVersion !== undefined && !parseVersion(m.minFromVersion)) throw new ManifestError('The update has a bad minimum version.');
  return {
    product: m.product, version: m.version, packageUrl: m.packageUrl, sha256: m.sha256.toLowerCase(), size: m.size,
    notes: typeof m.notes === 'string' ? m.notes.slice(0, 2000) : '', publishedAt: typeof m.publishedAt === 'string' ? m.publishedAt : '',
    minFromVersion: m.minFromVersion,
  };
}

export function isNewer(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

/** Can this installed version update straight to the manifest's version? */
export function canUpdateFrom(m: UpdateManifest, current: string): boolean {
  return !m.minFromVersion || compareVersions(current, m.minFromVersion) >= 0;
}

export function sha256File(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function resolvePackageUrl(manifestUrl: string, packageUrl: string): string {
  return new URL(packageUrl, manifestUrl).toString();
}
