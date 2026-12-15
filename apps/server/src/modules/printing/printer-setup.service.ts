import { Injectable, BadRequestException } from '@nestjs/common';
import {
  DEFAULT_PRINTER_SETUP, DEFAULT_SLOT, validatePrinterSetup,
  type PrinterSetup, type PrinterSlot, type PrinterStation,
} from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import { SettingsService } from '../settings/settings.service';

export interface ResolvedSlot {
  key: string;
  slot: PrinterSlot;
  /** plain name for messages: "Kitchen printer", "Bill printer", "Tandoor printer" */
  label: string;
}

@Injectable()
export class PrinterSetupService {
  private cache: PrinterSetup | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly settings: SettingsService,
  ) {}

  /** The saved setup. On the first run it is built from the old Settings fields so existing PCs keep printing. */
  get(): PrinterSetup {
    if (this.cache) return this.cache;
    const row = this.db.raw.prepare('SELECT config FROM printer_setup WHERE id=1').get() as { config: string } | undefined;
    if (row) {
      try {
        const v = validatePrinterSetup(JSON.parse(row.config));
        this.cache = v.ok ? v.setup : this.fromLegacy();
      } catch {
        this.cache = this.fromLegacy();
      }
      return this.cache;
    }
    this.cache = this.fromLegacy();
    return this.cache;
  }

  save(raw: unknown): PrinterSetup {
    const v = validatePrinterSetup(raw);
    if (!v.ok) throw new BadRequestException(v.reason);
    this.db.raw
      .prepare(
        `INSERT INTO printer_setup(id, config, updated_at) VALUES(1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET config=excluded.config, updated_at=excluded.updated_at`,
      )
      .run(JSON.stringify(v.setup), new Date().toISOString());
    this.cache = v.setup;
    return v.setup;
  }

  isConfigured(): boolean {
    const row = this.db.raw.prepare('SELECT 1 FROM printer_setup WHERE id=1').get();
    return !!row;
  }

  /** Find the printer for 'kitchen', 'bill' or 'station:<id>'. */
  resolve(key: string): ResolvedSlot {
    const s = this.get();
    if (key === 'bill') {
      return s.sameForBoth ? { key, slot: s.kitchen, label: 'Bill printer' } : { key, slot: s.bill, label: 'Bill printer' };
    }
    if (key.startsWith('station:')) {
      const st = s.stations.find((x) => `station:${x.id}` === key);
      if (st) return { key, slot: st.slot, label: `${st.name} printer` };
    }
    return { key: 'kitchen', slot: s.kitchen, label: 'Kitchen printer' };
  }

  stationForCategory(categoryId: string): PrinterStation | undefined {
    return this.get().stations.find((st) => st.categoryIds.includes(categoryId));
  }

  private fromLegacy(): PrinterSetup {
    const s = this.settings.get();
    const paper = s.printerWidth && s.printerWidth <= 36 ? '58' : '80';
    const slot: PrinterSlot = s.printerType === 'usb'
      ? { ...DEFAULT_SLOT, connection: 'windows', windowsPrinter: s.printerName || '', paper }
      : { ...DEFAULT_SLOT, connection: 'network', host: s.printerHost || '', port: s.printerPort || 9100, paper };
    return { ...DEFAULT_PRINTER_SETUP, sameForBoth: true, kitchen: slot, bill: { ...slot }, stations: [] };
  }
}
