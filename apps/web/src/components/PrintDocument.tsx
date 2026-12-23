import React from 'react';
import type { PrintDoc, PaperSize } from '@restrobill/shared';
import { TicketPreview } from './TicketPreview';

/**
 * A clean print page for a KOT, bill or test page, in 58 mm, 80 mm or A4 layout.
 *
 * The lines are built by the same code the thermal printer uses, so what the browser prints is what the printer
 * prints: the owner's bill design, their logo and the UPI QR included.
 */
export function PrintDocument({ doc, paper }: { doc: PrintDoc; paper: PaperSize }) {
  return <TicketPreview doc={doc} paper={paper} />;
}
