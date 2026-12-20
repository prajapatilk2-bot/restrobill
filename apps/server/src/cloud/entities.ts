import type Database from 'better-sqlite3';
import { ENTITY_SPECS } from './apply-doc';

type Db = Database.Database;
type Doc = Record<string, unknown>;

/**
 * Records that exist only on the cloud, so that work waiting for the shop PC (a ticket to print, a WhatsApp message
 * to send) and the cloud's own printer setup survive a container being replaced, exactly like orders and bills do.
 * They are never sent to the standby PC: the PC has its own print queue and its own printers.
 */
export const CLOUD_ONLY_TYPES = ['print_job', 'whatsapp_message', 'printer_setup'] as const;
export type CloudOnlyType = (typeof CLOUD_ONLY_TYPES)[number];

export function isCloudOnly(type: string): boolean {
  return (CLOUD_ONLY_TYPES as readonly string[]).includes(type);
}

export const CLOUD_BUILDERS: Record<CloudOnlyType, (db: Db, id: string) => Doc | null> = {
  print_job: (db, id) => (db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id) as Doc | undefined) ?? null,
  whatsapp_message: (db, id) => (db.prepare('SELECT * FROM whatsapp_queue WHERE id = ?').get(id) as Doc | undefined) ?? null,
  printer_setup: (db, id) => (db.prepare('SELECT * FROM printer_setup WHERE id = ?').get(Number(id)) as Doc | undefined) ?? null,
};

export const CLOUD_SPECS = {
  print_job: { table: 'print_jobs', idColumn: 'id' },
  whatsapp_message: { table: 'whatsapp_queue', idColumn: 'id' },
  printer_setup: { table: 'printer_setup', idColumn: 'id' },
};

/** Every entity type the cloud keeps in the safe store. */
export const ALL_SPECS = { ...ENTITY_SPECS, ...CLOUD_SPECS } as Record<string, (typeof ENTITY_SPECS)[keyof typeof ENTITY_SPECS]>;
