/**
 * Which half of the system this process is.
 *
 *   local  – the billing PC. Working data is SQLite on that PC. This is the
 *            default, so an existing shop install behaves exactly as before.
 *   cloud  – the primary. Working data is still the in-process SQLite image
 *            (so none of the app's synchronous query code changes), but the
 *            SAFE STORE is PostgreSQL/Neon: a write is only reported as saved
 *            once PostgreSQL has it, and the SQLite image is rebuilt from
 *            PostgreSQL when the process starts.
 *
 * See docs/CLOUD_PRIMARY.md (option 3).
 */
export type AppRole = 'local' | 'cloud';

export interface CloudRoleConfig {
  role: AppRole;
  /** PostgreSQL connection string (cloud only). */
  databaseUrl: string;
  /** Which restaurant's rows this cloud owns. Every query is scoped to it. */
  restaurantId: string;
  /**
   * Letter that goes into bill numbers so the two sides can never produce the
   * same number. 'C' on the cloud, 'L' on the standby PC (stage C). Empty
   * string keeps the original INV-<fy>-<yy>-0001 format used by shops today.
   */
  billSeries: string;
  /**
   * Secret used to encrypt staff PIN hashes before they are stored (see
   * pin-vault.ts). Typed once into the cloud host's settings; never written to
   * the database.
   */
  pinPepper: string;
}

/** Used when RESTAURANT_ID is not set. Safe because every restaurant has its own cloud and its own database. */
export const DEFAULT_RESTAURANT_ID = '00000000-0000-4000-8000-000000000001';

export function readRole(env: NodeJS.ProcessEnv = process.env): AppRole {
  return (env.RESTROBILL_ROLE ?? '').trim().toLowerCase() === 'cloud' ? 'cloud' : 'local';
}

export function isCloud(env: NodeJS.ProcessEnv = process.env): boolean {
  return readRole(env) === 'cloud';
}

/**
 * Reads the cloud settings and refuses to start half-configured: a cloud that
 * cannot reach its safe store must not come up and start taking orders it
 * cannot keep.
 */
export function readCloudConfig(env: NodeJS.ProcessEnv = process.env): CloudRoleConfig {
  const role = readRole(env);
  const databaseUrl = (env.DATABASE_URL ?? '').trim();
  const restaurantId = (env.RESTAURANT_ID ?? '').trim();
  const series = (env.BILL_SERIES ?? '').trim().toUpperCase();

  if (role === 'cloud') {
    if (!databaseUrl) {
      throw new Error('RESTROBILL_ROLE=cloud needs DATABASE_URL (the PostgreSQL/Neon address).');
    }
    if (restaurantId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(restaurantId)) {
      throw new Error('RESTAURANT_ID must be a UUID. You can leave it out: one cloud serves one restaurant.');
    }
    const jwt = (env.JWT_SECRET ?? '').trim();
    if (jwt.length < 32 || jwt === 'restrobill-secret-change-in-prod') {
      throw new Error(
        'RESTROBILL_ROLE=cloud needs a strong JWT_SECRET (at least 32 characters, not the sample one). ' +
          'It is the secret that proves who is logged in. On Render it is made for you automatically.',
      );
    }
    if ((env.PIN_PEPPER ?? '').trim().length < 16) {
      throw new Error(
        'RESTROBILL_ROLE=cloud needs PIN_PEPPER (at least 16 characters). Staff PINs are ' +
          'encrypted with it before they are stored, so the database on its own cannot be ' +
          'used to guess a 4-digit PIN.',
      );
    }
  }

  return {
    role,
    databaseUrl,
    // One cloud serves ONE restaurant (its own database), so the id is only a label for the rows. Left out, a fixed one is used.
    restaurantId: restaurantId || DEFAULT_RESTAURANT_ID,
    billSeries: series || (role === 'cloud' ? 'C' : ''),
    pinPepper: (env.PIN_PEPPER ?? '').trim(),
  };
}
