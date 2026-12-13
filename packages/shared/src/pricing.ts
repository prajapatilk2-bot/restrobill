/**
 * Pricing calculation – single source of truth.
 * Runs on the SERVER only. Exported here for type sharing.
 *
 * Rules:
 *  - All inputs in integer paise / basis points.
 *  - All outputs in integer paise.
 *  - Tax applied per line item then summed (avoids rounding drift).
 *  - Round-off brings grand total to nearest rupee (100 paise).
 */

import type { PricingInput, PricingResult } from './types';

export function calculatePricing(input: PricingInput): PricingResult {
  // ── 1. Subtotal ────────────────────────────────────────────────────────────
  const subtotal = input.lines.reduce(
    (sum, l) => sum + l.unitPrice * l.quantity,
    0,
  );

  // ── 2. Discount ───────────────────────────────────────────────────────────
  let discountAmount = 0;
  if (input.discountType === 'flat') {
    discountAmount = Math.min(input.discountValue, subtotal);
  } else if (input.discountType === 'percent') {
    // discountValue is basis points (e.g. 1000 = 10%)
    discountAmount = Math.round((subtotal * input.discountValue) / 10000);
  }

  const taxableAmount = subtotal - discountAmount;

  // ── 3. Tax per line (proportionally reduce by discount) ───────────────────
  let cgstAmount = 0;
  let sgstAmount = 0;
  for (const line of input.lines) {
    const lineTotal = line.unitPrice * line.quantity;
    // Distribute discount proportionally across lines
    const lineDiscount =
      subtotal > 0 ? Math.round((discountAmount * lineTotal) / subtotal) : 0;
    const lineTaxable = lineTotal - lineDiscount;
    cgstAmount += Math.round((lineTaxable * line.cgstRate) / 10000);
    sgstAmount += Math.round((lineTaxable * line.sgstRate) / 10000);
  }

  // ── 4. Service charge (on taxable amount, before tax) ─────────────────────
  const serviceChargeAmount = Math.round(
    (taxableAmount * input.serviceChargeRate) / 10000,
  );

  // ── 5. Round off to nearest rupee ────────────────────────────────────────
  const preTaxRoundTotal =
    taxableAmount + cgstAmount + sgstAmount + serviceChargeAmount;
  const roundedTotal = Math.round(preTaxRoundTotal / 100) * 100;
  const roundOff = roundedTotal - preTaxRoundTotal;

  return {
    subtotal,
    discountAmount,
    taxableAmount,
    cgstAmount,
    sgstAmount,
    serviceChargeAmount,
    preTaxRoundTotal,
    roundOff,
    grandTotal: roundedTotal,
  };
}
