/**
 * A printable document (KOT, bill or test page) as plain data, plus the code that turns it into lines.
 *
 * The same lines are used three ways: sent to a thermal printer as text, drawn as a picture for a printer whose code
 * page cannot do ₹, and shown on screen — on the browser print page and in the live preview of the bill designer. One
 * piece of code, so what the owner sees while designing is exactly what the printer prints.
 *
 * Everything the owner chose in Admin (which lines are shown, the words, the logo, the QR) arrives here as settings.
 */
import type { BillCopy, BillLayout, BillShow, BusinessProfile, KotLayout } from './branding';
import { DEFAULT_BILL_LAYOUT, DEFAULT_KOT_LAYOUT, DEFAULT_PROFILE } from './branding';
import type { Bill, KotTicket } from './types';

export type TicketLine =
  | { t: 'text'; text: string; align?: 'left' | 'center'; bold?: boolean; big?: boolean }
  | { t: 'divider' }
  | { t: 'blank'; n?: number }
  /** a picture (the shop's logo, a UPI QR): a data URL, printed this many dots wide */
  | { t: 'image'; png: string; dots: number; align?: 'left' | 'center'; alt?: string }
  | { t: 'cut' };

/** What the shop is, as the printed documents need it. */
export interface ShopInfo {
  restaurantName: string;
  address: string;
  phone: string;
  gstin: string;
  upiId: string;
  timezone: string;
  /** everything the owner typed in Admin → Business profile */
  profile?: BusinessProfile;
  /** the bill design */
  billLayout?: BillLayout;
  /** the KOT design */
  kotLayout?: KotLayout;
}

export type PrintDoc =
  | { kind: 'kot'; shop: ShopInfo; kot: KotTicket; stationName: string | null; reprint: boolean }
  | {
    kind: 'bill'; shop: ShopInfo; bill: Bill; reprint: boolean;
    /** which copy this is; the guest's copy by default */
    copy?: 'customer' | 'internal';
    /** a QR for the exact amount of this bill, as a data URL */
    upiQr?: string | null;
    /** what the bill shows about the order it came from */
    extra?: { orderTypeName?: string; waiterName?: string; waiterCode?: string; covers?: number; offerNames?: string };
  }
  | { kind: 'test'; shop: ShopInfo; at: string; paperLabel: string };

/** Rupees for a printed line: "Rs.150.00" (works on every printer) or "₹150.00". */
export function formatMoney(paise: number, asRs: boolean): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const p2 = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${asRs ? 'Rs.' : '₹'}${rupees}.${p2}`;
}

function twoCol(width: number, left: string, right: string): string {
  const maxLeft = Math.max(1, width - right.length - 1);
  return `${left.substring(0, maxLeft).padEnd(maxLeft, ' ')} ${right}`;
}

function itemRow(width: number, qty: number, name: string, price: string): string {
  const qtyStr = `${qty}x `;
  const right = ` ${price}`;
  const nameWidth = Math.max(1, width - qtyStr.length - right.length);
  return `${qtyStr}${name.substring(0, nameWidth).padEnd(nameWidth, ' ')}${right}`;
}

const text = (s: string, o: { align?: 'left' | 'center'; bold?: boolean; big?: boolean } = {}): TicketLine => ({ t: 'text', text: s, ...o });
const center = (s: string, bold = false, big = false): TicketLine => text(s, { align: 'center', bold, big });

export function buildLines(doc: PrintDoc, width: number, asRs: boolean): TicketLine[] {
  switch (doc.kind) {
    case 'kot': return kotLines(doc, width);
    case 'bill': return billLines(doc, width, asRs);
    case 'test': return testLines(doc, width, asRs);
  }
}

// ─── KOT ──────────────────────────────────────────────────────────────────────

/** The kitchen ticket, in the shape kitchens expect: what to cook, for whom, when, and whether it changed. */
function kotLines(doc: Extract<PrintDoc, { kind: 'kot' }>, width: number): TicketLine[] {
  const { kot, shop } = doc;
  const k = shop.kotLayout ?? DEFAULT_KOT_LAYOUT;
  const show = k.show;
  const L: TicketLine[] = [];

  if (doc.reprint || kot.isReprint) L.push(center('*** REPRINT ***', true), { t: 'blank' });
  if (show.shopName && (shop.profile?.name || shop.restaurantName)) L.push(center(shop.profile?.name || shop.restaurantName, true));

  // the big word at the top: a new ticket, items added, or items taken off
  const title = kot.isCancel ? k.cancelTitle : kot.isUpdate ? k.updateTitle : k.newTitle;
  L.push(center(`${kot.isCancel || kot.isUpdate ? '===' : '---'} ${title} ${kot.isCancel || kot.isUpdate ? '===' : '---'}`, true, true));
  L.push({ t: 'blank' });

  if (show.kotNumber) L.push(center(`KOT #${kot.kotSeries ?? ''}${kot.kotNumber}`, true));
  if (doc.stationName) L.push(text(twoCol(width, 'Station:', doc.stationName)));
  if (show.orderType && kot.orderType) L.push(text(twoCol(width, 'Order:', kot.orderType)));
  if (show.tableName) L.push(kot.tableName ? text(twoCol(width, 'Table:', kot.tableName), { bold: true }) : text('NO TABLE'));
  if (show.waiterCode && kot.waiterCode) L.push(text(twoCol(width, 'Waiter code:', kot.waiterCode), { bold: true }));
  if (show.waiterName) L.push(text(twoCol(width, 'Waiter:', kot.waiterName)));
  if (show.covers && kot.covers > 0) L.push(text(twoCol(width, 'Covers:', String(kot.covers))));
  if (show.dateTime) {
    const d = new Date(kot.createdAt);
    L.push(text(twoCol(width, 'Date:', d.toLocaleDateString('en-IN', { timeZone: shop.timezone }))));
    L.push(text(twoCol(width, 'Time:', d.toLocaleTimeString('en-IN', { timeZone: shop.timezone }))));
  }
  L.push({ t: 'divider' });

  // items, in course order, the urgent ones first
  const items = [...kot.items].sort((a, b) => Number(b.priority) - Number(a.priority) || (a.course || 9) - (b.course || 9));
  let lastCourse = -1;
  for (const item of items) {
    if (show.course && (item.course || 0) !== lastCourse) {
      lastCourse = item.course || 0;
      if (lastCourse > 0) L.push(text(`-- ${courseName(lastCourse)} --`));
    }
    const name = item.variantName ? `${item.itemName} (${item.variantName})` : item.itemName;
    const mark = show.priority && item.priority ? '! ' : '';
    L.push(text(`${mark}${item.quantity}x ${name}`, { bold: true, big: k.bigItems }));
    if (show.notes && item.instructions) L.push(text(`  > ${item.instructions}`));
    if (show.addons) for (const a of item.addons) L.push(text(`  + ${a.qty}x ${a.name}`));
  }

  if (kot.reason) L.push({ t: 'divider' }, text(`Reason: ${kot.reason}`, { bold: true }));
  if (kot.isCancel) L.push(center('** DO NOT COOK THESE **', true));
  if (kot.isUpdate) L.push(center('** THESE ARE EXTRA **', true));
  L.push({ t: 'divider' }, { t: 'cut' });
  return L;
}

/** 1 = starters, 2 = main course, 3 = sweet; anything else is just "Course n". */
export function courseName(n: number): string {
  return n === 1 ? 'STARTERS' : n === 2 ? 'MAIN COURSE' : n === 3 ? 'SWEET' : `COURSE ${n}`;
}

// ─── Bill ─────────────────────────────────────────────────────────────────────

function billLines(doc: Extract<PrintDoc, { kind: 'bill' }>, width: number, asRs: boolean): TicketLine[] {
  const { bill, shop } = doc;
  const profile = shop.profile ?? { ...DEFAULT_PROFILE, name: shop.restaurantName, address: shop.address, phone: shop.phone, gstin: shop.gstin };
  const layout = shop.billLayout ?? DEFAULT_BILL_LAYOUT;
  const copy: BillCopy = doc.copy === 'internal' ? layout.internal : layout.customer;
  const show: BillShow = copy.show;
  const m = (p: number): string => formatMoney(p, asRs);
  const L: TicketLine[] = [];

  if (doc.reprint) L.push(center('** DUPLICATE **', true), { t: 'blank' });
  if (copy.title) L.push(center(copy.title, true), { t: 'blank' });

  // ── the shop at the top
  if (show.logo && profile.logo) L.push({ t: 'image', png: profile.logo, dots: layout.logoDots, align: 'center', alt: 'Logo' });
  if (show.name && profile.name) L.push(center(profile.name, true, true));
  if (show.hindiName && profile.hindiName) L.push(center(profile.hindiName, true));
  if (show.address && profile.address) for (const line of profile.address.split('\n')) L.push(center(line));
  if (show.phone && profile.phone) L.push(center(`Ph: ${profile.phone}`));
  if (show.email && profile.email) L.push(center(profile.email));
  if (show.gstin && profile.gstin) L.push(center(`GSTIN: ${profile.gstin}`));
  if (show.fssai && profile.fssai) L.push(center(`FSSAI: ${profile.fssai}`));
  if (show.headerLines) for (const line of profile.headerLines) if (line.trim()) L.push(center(line));

  // ── what kind of bill this is
  if (show.specialMarks) {
    if (bill.nonTax) L.push({ t: 'blank' }, center('NOT A TAX INVOICE', true));
    if (bill.complimentary) L.push({ t: 'blank' }, center('COMPLIMENTARY - NOTHING TO PAY', true));
    if (bill.splitOf > 1) L.push(center(`Part ${bill.splitPart} of ${bill.splitOf}`, true));
  }

  L.push({ t: 'divider' });
  if (show.billNumber) L.push(text(twoCol(width, 'Bill No:', bill.billNumber)));
  if (show.dateTime) L.push(text(twoCol(width, 'Date:', new Date(bill.createdAt).toLocaleString('en-IN', { timeZone: shop.timezone }))));
  if (show.orderType && doc.extra?.orderTypeName) L.push(text(twoCol(width, 'Order:', doc.extra.orderTypeName)));
  if (show.tableName && bill.tableName) L.push(text(twoCol(width, 'Table:', bill.tableName)));
  if (show.waiter && (doc.extra?.waiterCode || doc.extra?.waiterName)) {
    L.push(text(twoCol(width, 'Waiter:', [doc.extra.waiterCode, doc.extra.waiterName].filter(Boolean).join(' '))));
  }
  if (show.covers && (doc.extra?.covers ?? 0) > 0) L.push(text(twoCol(width, 'Covers:', String(doc.extra?.covers))));
  if (show.customer && bill.customerName) L.push(text(twoCol(width, 'Customer:', bill.customerName)));
  if (show.customer && bill.customerMobile) L.push(text(twoCol(width, 'Mobile:', bill.customerMobile)));

  // ── the items
  L.push({ t: 'divider' });
  L.push(text(`${layout.itemsHeader.padEnd(Math.max(1, width - 14))} ${'Qty'.padEnd(5)} ${'Amt'.padStart(7)}`));
  L.push({ t: 'divider' });
  for (const item of bill.items) {
    const name = item.variantName ? `${item.itemName} (${item.variantName})` : item.itemName;
    const qty = item.portion || item.quantity;
    L.push(text(itemRow(width, qty, name, item.complimentary ? 'FREE' : m(item.lineTotal))));
    if (show.itemRate && qty > 1 && !item.complimentary) L.push(text(`     @ ${m(item.unitPrice)}`));
  }

  // ── the money
  L.push({ t: 'divider' });
  L.push(text(twoCol(width, 'Subtotal:', m(bill.subtotal))));
  if (bill.discountAmount > 0) {
    const label = bill.discountNote ? `Discount (${bill.discountNote}):` : 'Discount:';
    L.push(text(twoCol(width, label, `-${m(bill.discountAmount)}`)));
  }
  if (show.offers && bill.offerDiscount > 0) {
    L.push(text(twoCol(width, `Offer${bill.offerNames ? ` (${bill.offerNames})` : ''}:`, `-${m(bill.offerDiscount)}`)));
  }
  if (bill.packagingAmount > 0) L.push(text(twoCol(width, 'Packing:', m(bill.packagingAmount))));
  if (bill.deliveryAmount > 0) L.push(text(twoCol(width, 'Delivery:', m(bill.deliveryAmount))));
  if (bill.serviceChargeAmount > 0) L.push(text(twoCol(width, 'Service Charge:', m(bill.serviceChargeAmount))));
  if (show.taxBreakup && !bill.nonTax) {
    if (bill.igstAmount > 0) {
      L.push(text(twoCol(width, `IGST (${((bill.items[0]?.cgstRate ?? 0) + (bill.items[0]?.sgstRate ?? 0)) / 100}%):`, m(bill.igstAmount))));
    } else {
      L.push(text(twoCol(width, `CGST (${(bill.items[0]?.cgstRate ?? 250) / 100}%):`, m(bill.cgstAmount))));
      L.push(text(twoCol(width, `SGST (${(bill.items[0]?.sgstRate ?? 250) / 100}%):`, m(bill.sgstAmount))));
    }
  }
  if (bill.roundOff !== 0) L.push(text(twoCol(width, 'Round Off:', m(bill.roundOff))));
  L.push({ t: 'divider' });
  L.push(text(twoCol(width, `${layout.totalLabel}:`, m(bill.grandTotal)), { bold: true, big: true }));
  L.push({ t: 'divider' });

  const saved = bill.discountAmount + bill.offerDiscount + bill.complimentaryAmount;
  if (show.savings && saved > 0) L.push(center(`You saved ${m(saved)}`, true), { t: 'divider' });

  // ── how it was paid
  if (show.paymentLines) {
    for (const pay of bill.payments) {
      if (pay.status === 'confirmed') {
        L.push(text(twoCol(width, `Paid (${pay.method.toUpperCase()}):`, m(pay.amount))));
        if (pay.upiRef) L.push(text(`  Ref: ${pay.upiRef}`));
      }
    }
    if (bill.refundedAmount > 0) L.push(text(twoCol(width, 'Given back:', `-${m(bill.refundedAmount)}`), { bold: true }));
  }

  // ── the bottom
  L.push({ t: 'blank' });
  if (show.upiQr && doc.upiQr) {
    L.push(center('Scan to pay'), { t: 'image', png: doc.upiQr, dots: 220, align: 'center', alt: 'UPI QR' });
    if (shop.upiId) L.push(center(shop.upiId));
    L.push({ t: 'blank' });
  }
  if (show.footer && profile.footer) L.push(center(profile.footer));
  if (copy.note) L.push(center(copy.note));
  L.push({ t: 'blank' }, { t: 'cut' });
  return L;
}

function testLines(doc: Extract<PrintDoc, { kind: 'test' }>, width: number, asRs: boolean): TicketLine[] {
  const ruler = '1234567890'.repeat(Math.ceil(width / 10)).slice(0, width);
  return [
    center('TEST PRINT', true, true),
    { t: 'blank' },
    center(doc.shop.profile?.name || doc.shop.restaurantName),
    center(new Date(doc.at).toLocaleString('en-IN', { timeZone: doc.shop.timezone })),
    { t: 'divider' },
    center('Printer is working correctly'),
    { t: 'divider' },
    text(twoCol(width, 'Paper:', doc.paperLabel)),
    text(`Line width check (${width} characters):`),
    text(ruler),
    { t: 'divider' },
    text('Rupee sign check:'),
    text(twoCol(width, 'As set in Printer Setup:', formatMoney(12345, asRs))),
    text(twoCol(width, 'As Rs.:', formatMoney(12345, true))),
    text(twoCol(width, 'As symbol:', formatMoney(12345, false))),
    text('If the symbol line shows strange letters,'),
    text('keep "Rs." or use "Text as picture".'),
    { t: 'divider' },
    center('Cut check: paper cuts below'),
    { t: 'cut' },
  ];
}
