import React from 'react';
import {
  buildLines, charsPerLine,
  type BillLayout, type BusinessProfile, type KotLayout, type PaperSize, type PrintDoc, type TicketLine,
} from '@restrobill/shared';
import type { Bill, KotTicket } from '@restrobill/shared';

/**
 * A ticket exactly as the printer will print it.
 *
 * The lines come from the same code the printer uses (`buildLines` in the shared package), so the preview in the bill
 * designer, the browser print page and the thermal printer can never drift apart.
 */
const PAPER: Record<PaperSize, { width: string; font: string; pad: string; page: string }> = {
  '58': { width: '54mm', font: '11px', pad: '1mm', page: '58mm auto' },
  '80': { width: '76mm', font: '13px', pad: '2mm', page: '80mm auto' },
  a4: { width: '180mm', font: '15px', pad: '10mm', page: 'A4' },
};

export function TicketLines({ lines, dots }: { lines: TicketLine[]; dots: number }) {
  return (
    <>
      {lines.map((l, i) => {
        if (l.t === 'divider') return <div key={i} style={{ borderTop: '1px dashed #000', margin: '4px 0' }} />;
        if (l.t === 'blank') return <div key={i} style={{ height: `${(l.n ?? 1) * 0.9}em` }} />;
        if (l.t === 'cut') return <div key={i} style={{ borderTop: '1px solid #999', margin: '6px 0 0' }} />;
        if (l.t === 'image') {
          return (
            <div key={i} style={{ textAlign: l.align === 'center' ? 'center' : 'left', margin: '3px 0' }}>
              <img src={l.png} alt={l.alt ?? ''} style={{ width: `${Math.round((Math.min(l.dots, dots) / dots) * 100)}%`, maxWidth: '100%' }} />
            </div>
          );
        }
        return (
          <div
            key={i}
            style={{
              whiteSpace: 'pre-wrap', textAlign: l.align === 'center' ? 'center' : 'left',
              fontWeight: l.bold || l.big ? 700 : 400, fontSize: l.big ? '1.35em' : undefined, lineHeight: 1.35,
            }}
          >
            {l.text === '' ? '\u00a0' : l.text}
          </div>
        );
      })}
    </>
  );
}

/** The whole ticket on its paper, ready to print (A4, 80 mm or 58 mm). */
export function TicketPreview({ doc, paper, testId }: { doc: PrintDoc; paper: PaperSize; testId?: string }) {
  const P = PAPER[paper];
  const chars = charsPerLine(paper === 'a4' ? '80' : paper);
  const lines = buildLines(doc, chars, false);
  return (
    <div
      data-testid={testId ?? 'print-document'} data-paper={paper}
      style={{
        width: P.width, fontSize: P.font, padding: P.pad, margin: '0 auto', color: '#000', background: '#fff',
        fontFamily: '"DejaVu Sans Mono", "Courier New", monospace', border: '1px solid #ddd',
      }}
    >
      <style>{`@page { size: ${P.page}; margin: ${paper === 'a4' ? '12mm' : '2mm'}; }`}</style>
      <TicketLines lines={lines} dots={paper === '58' ? 384 : 576} />
    </div>
  );
}

// ─── Make-believe tickets, for the designer's live preview ────────────────────

const NOW = '2026-04-01T13:45:00.000Z';

function sampleShop(profile: BusinessProfile, billLayout?: BillLayout, kotLayout?: KotLayout) {
  return {
    restaurantName: profile.name || 'Your Restaurant',
    address: profile.address, phone: profile.phone, gstin: profile.gstin,
    upiId: 'shopname@okhdfcbank', timezone: 'Asia/Kolkata',
    profile, billLayout, kotLayout,
  };
}

/** A pretend bill, so the owner sees the design with real-looking numbers. */
export function sampleBillDoc(profile: BusinessProfile, layout: BillLayout, copy: 'customer' | 'internal'): PrintDoc {
  const item = (id: string, name: string, qty: number, price: number) => ({
    id, billId: 'b1', orderItemId: id, itemName: name, variantName: null,
    quantity: qty, unitPrice: price, lineTotal: price * qty,
    cgstRate: 250, sgstRate: 250,
    cgstAmount: Math.round(price * qty * 0.025), sgstAmount: Math.round(price * qty * 0.025), igstAmount: 0,
  });
  const items = [item('i1', 'Paneer Butter Masala', 2, 24000), item('i2', 'Butter Naan', 4, 5000), item('i3', 'Masala Chai', 2, 3000)];
  const subtotal = items.reduce((t, i) => t + i.lineTotal, 0);
  const cgst = items.reduce((t, i) => t + i.cgstAmount, 0);
  const bill = {
    id: 'b1', billNumber: 'INV-2026-27-0042', orderType: 'dine_in',
    tableId: 't1', tableName: 'Table 4', customerName: 'Sharma ji', customerMobile: '9876543210',
    status: 'finalized', subtotal,
    discountType: 'percent' as const, discountValue: 1000, discountAmount: Math.round(subtotal * 0.1), discountNote: 'Regular guest',
    offerDiscount: 0, offerNames: '',
    packagingAmount: 0, deliveryAmount: 0, serviceChargeAmount: 0,
    cgstAmount: cgst, sgstAmount: cgst, igstAmount: 0, roundOff: 0,
    grandTotal: subtotal - Math.round(subtotal * 0.1) + cgst * 2,
    complimentary: false, complimentaryAmount: 0, complimentaryReason: null,
    nonTax: false, interstate: false, pricesIncludeTax: false,
    splitGroup: null, splitPart: 1, splitOf: 1, splitOfBillId: null,
    refundedAmount: 0, paymentPlan: null,
    createdByUserId: 'u1', createdByRole: 'cashier', createdAt: NOW, deviceId: 'dev',
    items, payments: [],
  } as unknown as Bill;

  return {
    kind: 'bill', shop: sampleShop(profile, layout), bill, reprint: false, copy,
    upiQr: null,
    extra: { orderTypeName: 'Dine-in', waiterName: 'Ravi', waiterCode: 'R1', covers: 4 },
  };
}

/** A pretend kitchen ticket: new work, extra items, or items the kitchen must stop. */
export function sampleKotDoc(profile: BusinessProfile, layout: KotLayout, kind: 'new' | 'update' | 'cancel'): PrintDoc {
  const kot = {
    id: 'k1', orderId: 'o1', tableId: 't1', tableName: 'Table 4', waiterName: 'Ravi',
    kotNumber: 17, kotSeries: '', isCancel: kind === 'cancel', isUpdate: kind === 'update', isReprint: false,
    orderType: 'Dine-in', waiterCode: 'R1', covers: 4,
    reason: kind === 'new' ? null : 'Guest changed the order',
    printedAt: NOW, readyAt: null, createdAt: NOW,
    items: [
      { id: 'ki1', kotId: 'k1', orderItemId: 'i1', itemName: 'Paneer Butter Masala', variantName: 'Full', quantity: 2, instructions: 'Less spicy', course: 2, priority: false, addons: [{ name: 'Extra butter', qty: 1 }] },
      { id: 'ki2', kotId: 'k1', orderItemId: 'i2', itemName: 'Tomato Soup', variantName: null, quantity: 2, instructions: null, course: 1, priority: true, addons: [] },
    ],
  } as unknown as KotTicket;
  return { kind: 'kot', shop: sampleShop(profile, undefined, layout), kot, stationName: 'Main kitchen', reprint: false };
}
