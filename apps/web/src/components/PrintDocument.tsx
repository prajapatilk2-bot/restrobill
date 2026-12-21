import React from 'react';
import { kotLabel, type PrintDoc, type PaperSize } from '@restrobill/shared';

/** ₹ for the browser (every Windows font has it). */
const rs = (paise: number): string => {
  const neg = paise < 0;
  const a = Math.abs(paise);
  return `${neg ? '-' : ''}₹${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
};

const PAGE: Record<PaperSize, { width: string; font: string; pad: string; page: string }> = {
  '58': { width: '54mm', font: '11px', pad: '1mm', page: '58mm auto' },
  '80': { width: '76mm', font: '13px', pad: '2mm', page: '80mm auto' },
  a4:   { width: '180mm', font: '15px', pad: '10mm', page: 'A4' },
};

/**
 * A clean print page for a KOT, bill or test page, in 58 mm, 80 mm or A4 layout.
 * The page size is set with @page so the browser's print dialog already has the right paper.
 */
export function PrintDocument({ doc, paper }: { doc: PrintDoc; paper: PaperSize }) {
  const L = PAGE[paper];
  const tz = doc.shop.timezone;
  const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: tz });
  return (
    <div data-testid="print-document" data-paper={paper} style={{ width: L.width, fontSize: L.font, padding: L.pad, margin: '0 auto', fontFamily: 'Arial, Helvetica, sans-serif', color: '#000' }}>
      <style>{`@page { size: ${L.page}; margin: ${paper === 'a4' ? '12mm' : '2mm'}; } .pd-row{display:flex;justify-content:space-between;gap:8px} .pd-line{border-top:1px dashed #000;margin:6px 0} .pd-c{text-align:center}`}</style>

      {doc.kind === 'kot' && (
        <>
          {(doc.reprint || doc.kot.isReprint) && <div className="pd-c"><b>*** REPRINT ***</b></div>}
          <div className="pd-c" style={{ fontSize: '1.2em' }}>
            <b>{doc.kot.isCancel ? '=== CANCEL KOT ===' : 'KOT'}</b>
          </div>
          <div className="pd-c" style={{ fontSize: '1.8em' }}><b>KOT #{kotLabel(doc.kot)}</b></div>
          {doc.stationName && <div className="pd-row"><span>Station:</span><b>{doc.stationName}</b></div>}
          <div className="pd-row"><span>{doc.kot.tableName ? 'Table:' : ''}</span><b>{doc.kot.tableName ?? 'TAKEAWAY'}</b></div>
          <div className="pd-row"><span>Waiter:</span><span>{doc.kot.waiterName}</span></div>
          <div className="pd-row"><span>Time:</span><span>{when(doc.kot.createdAt)}</span></div>
          <div className="pd-line" />
          {doc.kot.items.map((i) => (
            <div key={i.id} style={{ margin: '4px 0' }}>
              <div style={{ fontSize: '1.25em' }}><b>{i.quantity}× {i.itemName}{i.variantName ? ` (${i.variantName})` : ''}</b></div>
              {i.instructions && <div>› {i.instructions}</div>}
              {i.addons.map((a, n) => <div key={n}>+ {a.qty}× {a.name}</div>)}
            </div>
          ))}
          <div className="pd-line" />
        </>
      )}

      {doc.kind === 'bill' && (
        <>
          {doc.reprint && <div className="pd-c"><b>** DUPLICATE **</b></div>}
          <div className="pd-c" style={{ fontSize: '1.5em' }}><b>{doc.shop.restaurantName}</b></div>
          {doc.shop.address && <div className="pd-c">{doc.shop.address}</div>}
          {doc.shop.phone && <div className="pd-c">Ph: {doc.shop.phone}</div>}
          {doc.shop.gstin && <div className="pd-c">GSTIN: {doc.shop.gstin}</div>}
          <div className="pd-line" />
          <div className="pd-row"><span>Bill No:</span><b>{doc.bill.billNumber}</b></div>
          <div className="pd-row"><span>Date:</span><span>{when(doc.bill.createdAt)}</span></div>
          {doc.bill.tableName && <div className="pd-row"><span>Table:</span><span>{doc.bill.tableName}</span></div>}
          {doc.bill.customerName && <div className="pd-row"><span>Customer:</span><span>{doc.bill.customerName}</span></div>}
          <div className="pd-line" />
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={{ textAlign: 'left' }}>Item</th><th>Qty</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
            <tbody>
              {doc.bill.items.map((i) => (
                <tr key={i.id}>
                  <td>{i.itemName}{i.variantName ? ` (${i.variantName})` : ''}</td>
                  <td style={{ textAlign: 'center' }}>{i.quantity}</td>
                  <td style={{ textAlign: 'right' }}>{rs(i.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="pd-line" />
          <div className="pd-row"><span>Subtotal:</span><span>{rs(doc.bill.subtotal)}</span></div>
          {doc.bill.discountAmount > 0 && <div className="pd-row"><span>Discount{doc.bill.discountNote ? ` (${doc.bill.discountNote})` : ''}:</span><span>-{rs(doc.bill.discountAmount)}</span></div>}
          <div className="pd-row"><span>CGST ({(doc.bill.items[0]?.cgstRate ?? 250) / 100}%):</span><span>{rs(doc.bill.cgstAmount)}</span></div>
          <div className="pd-row"><span>SGST ({(doc.bill.items[0]?.sgstRate ?? 250) / 100}%):</span><span>{rs(doc.bill.sgstAmount)}</span></div>
          {doc.bill.serviceChargeAmount > 0 && <div className="pd-row"><span>Service Charge:</span><span>{rs(doc.bill.serviceChargeAmount)}</span></div>}
          {doc.bill.roundOff !== 0 && <div className="pd-row"><span>Round Off:</span><span>{rs(doc.bill.roundOff)}</span></div>}
          <div className="pd-line" />
          <div className="pd-row" style={{ fontSize: '1.3em' }}><b>TOTAL:</b><b>{rs(doc.bill.grandTotal)}</b></div>
          <div className="pd-line" />
          {doc.bill.payments.filter((p) => p.status === 'confirmed').map((p) => (
            <div key={p.id} className="pd-row"><span>Paid ({p.method.toUpperCase()}):</span><span>{rs(p.amount)}</span></div>
          ))}
          <div className="pd-c" style={{ marginTop: 8 }}>Thank you, visit again!</div>
          {doc.shop.upiId && <div className="pd-c">UPI: {doc.shop.upiId}</div>}
        </>
      )}

      {doc.kind === 'test' && (
        <>
          <div className="pd-c" style={{ fontSize: '1.8em' }}><b>TEST PRINT</b></div>
          <div className="pd-c">{doc.shop.restaurantName}</div>
          <div className="pd-c">{when(doc.at)}</div>
          <div className="pd-line" />
          <div className="pd-c">Printer is working correctly</div>
          <div className="pd-row"><span>Paper:</span><span>{doc.paperLabel}</span></div>
          <div className="pd-row"><span>Rupee sign:</span><span>{rs(12345)}</span></div>
          <div className="pd-line" />
        </>
      )}
    </div>
  );
}
