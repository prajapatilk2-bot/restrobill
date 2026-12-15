/**
 * Printer setup – shared by the server and the Admin "Printer Setup" screen.
 *
 * A "slot" is one place a ticket can go: the Kitchen (KOT) printer, the Bill (customer receipt) printer,
 * or an optional kitchen station (e.g. Tandoor, Drinks). Each slot has its own connection and paper size.
 */

import type { Bill, KotTicket } from './types';

export type ConnectionType =
  | 'network'   // LAN / Wi-Fi printer, raw port 9100
  | 'windows'   // printer installed in Windows (USB cable etc.) – raw data through the Windows print spooler
  | 'serial'    // COM port (also Bluetooth printers that show up as a COM port)
  | 'browser'   // any printer: print from the web browser (A4, laser, inkjet, driver-only printers)
  | 'screen';   // no printer: show on the Kitchen screen

export type PaperSize = '58' | '80' | 'a4';

export interface PrinterSlot {
  connection: ConnectionType;
  /** network */
  host: string;
  port: number;
  /** windows: the printer name exactly as Windows lists it */
  windowsPrinter: string;
  /** serial / Bluetooth */
  comPort: string;
  baudRate: number;
  /** paper width: 58 mm, 80 mm, or A4 (A4 only works with the browser connection) */
  paper: PaperSize;
  /** browser connection: open the print window by itself on the POS / Kitchen screen */
  autoBrowserPrint: boolean;
  /** 'text' = normal printer text (fast); 'picture' = the ticket is sent as a picture so ₹ always prints right */
  printStyle: 'text' | 'picture';
  /** text style: print the rupee sign as "Rs." (works on every printer) */
  rupeeAsRs: boolean;
  /** ESC/POS code page number (advanced; 0 = printer default) */
  codePage: number;
}

export interface PrinterStation {
  id: string;
  name: string;
  /** menu categories whose KOT lines are sent to this station's printer */
  categoryIds: string[];
  slot: PrinterSlot;
}

export interface PrinterSetup {
  /** true: the bill uses exactly the same printer (and paper) as the kitchen */
  sameForBoth: boolean;
  kitchen: PrinterSlot;
  bill: PrinterSlot;
  stations: PrinterStation[];
}

export type SlotKey = 'kitchen' | 'bill' | `station:${string}`;

export const DEFAULT_SLOT: PrinterSlot = {
  connection: 'network',
  host: '',
  port: 9100,
  windowsPrinter: '',
  comPort: '',
  baudRate: 9600,
  paper: '80',
  autoBrowserPrint: false,
  printStyle: 'text',
  rupeeAsRs: true,
  codePage: 0,
};

export const DEFAULT_PRINTER_SETUP: PrinterSetup = {
  sameForBoth: true,
  kitchen: { ...DEFAULT_SLOT },
  bill: { ...DEFAULT_SLOT },
  stations: [],
};

/** Characters per line for each paper size (thermal printers, normal text). */
export function charsPerLine(paper: PaperSize): number {
  return paper === '58' ? 32 : 48;
}

/** Dots across the paper (203 dpi thermal printers). */
export function dotsAcross(paper: PaperSize): number {
  return paper === '58' ? 384 : 576;
}

export const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];

/** Standard ESC/POS code pages offered in the "advanced" box. */
export const CODE_PAGES: { n: number; label: string }[] = [
  { n: 0, label: 'Printer default (PC437)' },
  { n: 2, label: 'Multilingual (PC850)' },
  { n: 16, label: 'Windows-1252' },
  { n: 19, label: 'Multilingual + Euro (PC858)' },
];

export type PrinterValidation = { ok: true; setup: PrinterSetup } | { ok: false; reason: string };

function cleanSlot(raw: unknown, where: string, allowScreen: boolean): { slot?: PrinterSlot; error?: string } {
  const r = (raw ?? {}) as Record<string, unknown>;
  const conn = r.connection;
  const allowed: ConnectionType[] = allowScreen
    ? ['network', 'windows', 'serial', 'browser', 'screen']
    : ['network', 'windows', 'serial', 'browser'];
  if (typeof conn !== 'string' || !allowed.includes(conn as ConnectionType)) {
    return { error: `${where}: choose how the printer is connected` };
  }
  const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : d);
  const paper = (['58', '80', 'a4'] as const).includes(r.paper as PaperSize) ? (r.paper as PaperSize) : '80';
  const slot: PrinterSlot = {
    connection: conn as ConnectionType,
    host: str(r.host, 100),
    port: num(r.port, 9100),
    windowsPrinter: str(r.windowsPrinter),
    comPort: str(r.comPort, 50),
    baudRate: num(r.baudRate, 9600),
    paper,
    autoBrowserPrint: r.autoBrowserPrint === true,
    printStyle: r.printStyle === 'picture' ? 'picture' : 'text',
    rupeeAsRs: r.rupeeAsRs !== false,
    codePage: Math.max(0, Math.min(255, num(r.codePage, 0))),
  };
  if (slot.paper === 'a4' && slot.connection !== 'browser') {
    return { error: `${where}: A4 paper can only be used with "Any printer (print from the browser)"` };
  }
  if (slot.connection === 'network') {
    if (!slot.host) return { error: `${where}: type the printer's IP address (or press "Find my printer")` };
    if (!/^[A-Za-z0-9.\-]+$/.test(slot.host)) return { error: `${where}: the printer address looks wrong` };
    if (slot.port < 1 || slot.port > 65535) return { error: `${where}: the port must be between 1 and 65535` };
  }
  if (slot.connection === 'windows' && !slot.windowsPrinter) {
    return { error: `${where}: pick the printer from the list` };
  }
  if (slot.connection === 'serial') {
    if (!slot.comPort) return { error: `${where}: pick the COM port` };
    if (!/^[A-Za-z0-9_./\-:]+$/.test(slot.comPort)) return { error: `${where}: the COM port name looks wrong` };
    if (!BAUD_RATES.includes(slot.baudRate)) return { error: `${where}: choose a baud rate from the list` };
  }
  return { slot };
}

/** Checks and cleans a setup coming from the screen. Used by the server (and by the screen before saving). */
export function validatePrinterSetup(raw: unknown): PrinterValidation {
  const r = (raw ?? {}) as Record<string, unknown>;
  const sameForBoth = r.sameForBoth !== false;
  const k = cleanSlot(r.kitchen, 'Kitchen printer', true);
  if (k.error) return { ok: false, reason: k.error };
  let bill = k.slot!;
  if (!sameForBoth) {
    const b = cleanSlot(r.bill, 'Bill printer', false);
    if (b.error) return { ok: false, reason: b.error };
    bill = b.slot!;
  } else if (bill.connection === 'screen') {
    return { ok: false, reason: 'The kitchen is set to "screen only", so the bill needs its own printer: untick "Use the same printer for both".' };
  }
  const stationsRaw = Array.isArray(r.stations) ? r.stations : [];
  if (stationsRaw.length > 12) return { ok: false, reason: 'At most 12 kitchen stations' };
  const stations: PrinterStation[] = [];
  const names = new Set<string>();
  for (const [i, sr] of stationsRaw.entries()) {
    const s = (sr ?? {}) as Record<string, unknown>;
    const name = typeof s.name === 'string' ? s.name.trim().slice(0, 40) : '';
    if (!name) return { ok: false, reason: `Station ${i + 1}: give it a name (for example Tandoor)` };
    if (names.has(name.toLowerCase())) return { ok: false, reason: `Two stations are called "${name}"` };
    names.add(name.toLowerCase());
    const sl = cleanSlot(s.slot, `Station "${name}"`, true);
    if (sl.error) return { ok: false, reason: sl.error };
    const categoryIds = Array.isArray(s.categoryIds) ? s.categoryIds.filter((x): x is string => typeof x === 'string') : [];
    const id = typeof s.id === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(s.id) ? s.id : `st-${i + 1}-${Date.now().toString(36)}`;
    stations.push({ id, name, categoryIds, slot: sl.slot! });
  }
  // a category can only belong to one station
  const seen = new Map<string, string>();
  for (const st of stations) {
    for (const c of st.categoryIds) {
      if (seen.has(c)) return { ok: false, reason: `A menu category is chosen for both "${seen.get(c)}" and "${st.name}". Pick it for one station only.` };
      seen.set(c, st.name);
    }
  }
  return { ok: true, setup: { sameForBoth, kitchen: k.slot!, bill, stations } };
}

// ─── Print jobs ──────────────────────────────────────────────────────────────

export interface PrintProblem {
  slot: string;
  /** "Kitchen printer", "Bill printer", "Tandoor printer" */
  label: string;
  failedCount: number;
  lastError: string | null;
  oldestAt: string | null;
}

export interface PrintHealth {
  problems: PrintProblem[];
  /** jobs waiting for a screen to print them in the browser */
  browserWaiting: number;
}

// ─── Printable documents (shown as a browser print page, or sent to a thermal printer) ─────────────

export interface ShopInfo {
  restaurantName: string;
  address: string;
  phone: string;
  gstin: string;
  upiId: string;
  timezone: string;
}

export type PrintDoc =
  | { kind: 'kot'; shop: ShopInfo; kot: KotTicket; stationName: string | null; reprint: boolean }
  | { kind: 'bill'; shop: ShopInfo; bill: Bill; reprint: boolean }
  | { kind: 'test'; shop: ShopInfo; at: string; paperLabel: string };

/** The ticket as the browser print page needs it. */
export interface PrintJobDoc {
  id: string;
  type: 'kot' | 'bill' | 'test';
  label: string | null;
  status: string;
  doc: PrintDoc;
  paper: PaperSize;
}
