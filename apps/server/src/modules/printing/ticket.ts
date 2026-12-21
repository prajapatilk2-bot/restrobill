/**
 * A printable document (KOT, bill or test page) as plain data, plus the code that turns it into lines of text.
 * The same data is shown as a browser print page (58 mm / 80 mm / A4) or sent to a thermal printer.
 * Storing the data (not finished printer bytes) in the print queue means a ticket that failed on one printer
 * can still be sent to another printer, or printed in the browser, later.
 */
import type { PrintDoc, ShopInfo } from '@restrobill/shared';

export type { PrintDoc, ShopInfo };

export type TicketLine =
  | { t: 'text'; text: string; align?: 'left' | 'center'; bold?: boolean; big?: boolean }
  | { t: 'divider' }
  | { t: 'blank'; n?: number }
  | { t: 'cut' };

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

function kotLines(doc: Extract<PrintDoc, { kind: 'kot' }>, width: number): TicketLine[] {
  const { kot, shop } = doc;
  const L: TicketLine[] = [];
  if (doc.reprint || kot.isReprint) L.push(center('*** REPRINT ***', true), { t: 'blank' });
  L.push(kot.isCancel ? center('=== CANCEL KOT ===', true) : center('--- KOT ---', true), { t: 'blank' });
  L.push(center(`KOT #${kot.kotSeries ?? ''}${kot.kotNumber}`, true), { t: 'blank' });
  if (doc.stationName) L.push(text(twoCol(width, 'Station:', doc.stationName)));
  L.push(kot.tableName ? text(twoCol(width, 'Table:', kot.tableName)) : text('TAKEAWAY'));
  L.push(text(twoCol(width, 'Waiter:', kot.waiterName)));
  L.push(text(twoCol(width, 'Time:', new Date(kot.createdAt).toLocaleTimeString('en-IN', { timeZone: shop.timezone }))));
  L.push({ t: 'divider' });
  for (const item of kot.items) {
    const name = item.variantName ? `${item.itemName} (${item.variantName})` : item.itemName;
    L.push(text(`${item.quantity}x ${name}`, { bold: true }));
    if (item.instructions) L.push(text(`  > ${item.instructions}`));
    for (const a of item.addons) L.push(text(`  + ${a.qty}x ${a.name}`));
  }
  L.push({ t: 'divider' }, { t: 'cut' });
  return L;
}

function billLines(doc: Extract<PrintDoc, { kind: 'bill' }>, width: number, asRs: boolean): TicketLine[] {
  const { bill, shop } = doc;
  const m = (p: number): string => formatMoney(p, asRs);
  const L: TicketLine[] = [];
  if (doc.reprint) L.push(center('** DUPLICATE **', true), { t: 'blank' });
  L.push(center(shop.restaurantName, true, true));
  if (shop.address) L.push(center(shop.address));
  if (shop.phone) L.push(center(`Ph: ${shop.phone}`));
  if (shop.gstin) L.push(center(`GSTIN: ${shop.gstin}`));
  L.push({ t: 'divider' });
  L.push(text(twoCol(width, 'Bill No:', bill.billNumber)));
  L.push(text(twoCol(width, 'Date:', new Date(bill.createdAt).toLocaleString('en-IN', { timeZone: shop.timezone }))));
  if (bill.tableName) L.push(text(twoCol(width, 'Table:', bill.tableName)));
  if (bill.customerName) L.push(text(twoCol(width, 'Customer:', bill.customerName)));
  L.push({ t: 'divider' });
  L.push(text(`${'Item'.padEnd(Math.max(1, width - 14))} ${'Qty'.padEnd(5)} ${'Amt'.padStart(7)}`));
  L.push({ t: 'divider' });
  for (const item of bill.items) {
    const name = item.variantName ? `${item.itemName} (${item.variantName})` : item.itemName;
    L.push(text(itemRow(width, item.quantity, name, m(item.lineTotal))));
  }
  L.push({ t: 'divider' });
  L.push(text(twoCol(width, 'Subtotal:', m(bill.subtotal))));
  if (bill.discountAmount > 0) {
    const label = bill.discountNote ? `Discount (${bill.discountNote}):` : 'Discount:';
    L.push(text(twoCol(width, label, `-${m(bill.discountAmount)}`)));
  }
  L.push(text(twoCol(width, `CGST (${(bill.items[0]?.cgstRate ?? 250) / 100}%):`, m(bill.cgstAmount))));
  L.push(text(twoCol(width, `SGST (${(bill.items[0]?.sgstRate ?? 250) / 100}%):`, m(bill.sgstAmount))));
  if (bill.serviceChargeAmount > 0) L.push(text(twoCol(width, 'Service Charge:', m(bill.serviceChargeAmount))));
  if (bill.roundOff !== 0) L.push(text(twoCol(width, 'Round Off:', m(bill.roundOff))));
  L.push({ t: 'divider' });
  L.push(text(twoCol(width, 'TOTAL:', m(bill.grandTotal)), { bold: true }));
  L.push({ t: 'divider' });
  for (const pay of bill.payments) {
    if (pay.status === 'confirmed') L.push(text(twoCol(width, `Paid (${pay.method.toUpperCase()}):`, m(pay.amount))));
  }
  L.push({ t: 'blank' }, center('Thank you, visit again!'), { t: 'blank' });
  if (shop.upiId) L.push(center(`UPI: ${shop.upiId}`));
  L.push({ t: 'cut' });
  return L;
}

function testLines(doc: Extract<PrintDoc, { kind: 'test' }>, width: number, asRs: boolean): TicketLine[] {
  const ruler = '1234567890'.repeat(Math.ceil(width / 10)).slice(0, width);
  return [
    center('TEST PRINT', true, true),
    { t: 'blank' },
    center(doc.shop.restaurantName),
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
