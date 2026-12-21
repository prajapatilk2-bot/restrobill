import type { DatabaseService } from '../database/database.service';
import { readCloudConfig } from './role';

/** True on a PC that has been paired with the cloud as its standby copy. */
export function isStandbyPaired(db: Pick<DatabaseService, 'raw'>): boolean {
  return !!db.raw.prepare("SELECT 1 FROM device_config WHERE key='standby_token'").get();
}

/**
 * The letter in front of bill numbers: 'C' on the cloud, 'L' on a PC paired as the cloud's standby copy, nothing on a PC
 * that works alone (its numbering carries on exactly as before). BILL_SERIES overrides.
 */
export function billSeries(db: Pick<DatabaseService, 'raw'>): string {
  const configured = readCloudConfig().billSeries;
  if (configured) return configured;
  return isStandbyPaired(db) ? 'L' : '';
}

/**
 * The letter in front of KOT numbers. The cloud keeps plain numbers (what the kitchen is used to); a paired standby PC
 * uses 'L', so a ticket it makes during an emergency never looks like one of the cloud's.
 */
export function kotSeries(db: Pick<DatabaseService, 'raw'>): string {
  if ((process.env.KOT_SERIES ?? '').trim()) return process.env.KOT_SERIES!.trim().toUpperCase();
  if (process.env.RESTROBILL_ROLE === 'cloud') return '';
  return isStandbyPaired(db) ? 'L' : '';
}
