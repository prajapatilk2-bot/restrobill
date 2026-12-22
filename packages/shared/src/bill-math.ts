/**
 * What a bill adds up to. One function, used by the server to make the bill and by the POS to show the same numbers
 * before it is made. Everything is whole paise; rates are basis points (250 = 2.50 %).
 *
 * The order of the sums:
 *   1. each line: price x quantity (a free line counts as 0, its value is reported separately)
 *   2. take off the discount and the offers, spread over the lines in proportion
 *   3. packaging, delivery and service charge
 *   4. tax on each line (and on the charges, if the owner set that)
 *   5. round off the total the way the owner chose
 */
import type { RoundOffRule, TaxConfig, TaxSlab } from './billing-config';

export interface BillMathLine {
  /** price for one, as it is on the menu (with tax inside it when prices include tax) */
  unitPrice: number;
  quantity: number;
  cgstBps: number;
  sgstBps: number;
  /** this line is free: the guest pays nothing for it */
  complimentary?: boolean;
  /** only this many of the quantity are being billed now (a split by portion) */
  portion?: number;
}

export interface BillMathInput {
  lines: BillMathLine[];
  discountType?: 'percent' | 'flat' | null;
  /** basis points when percent, paise when flat */
  discountValue?: number;
  /** already worked out by the offers engine, in paise */
  offerDiscount?: number;
  /** the whole bill is free */
  complimentary?: boolean;
  /** no tax at all on this bill (a non-tax bill, or an order type with tax switched off) */
  noTax?: boolean;
  /** the guest is in another state: one IGST line instead of CGST and SGST */
  interstate?: boolean;
  charges?: { packagingFlat?: number; packagingPerItem?: number; deliveryFlat?: number; serviceChargeBps?: number };
  tax: TaxConfig;
  /** used for tax on the charges */
  defaultSlab?: Pick<TaxSlab, 'cgstBps' | 'sgstBps'>;
}

export interface BillMathResult {
  /** the price of everything before anything is taken off (tax taken out when prices include tax) */
  subtotal: number;
  /** what the free lines would have cost */
  complimentaryAmount: number;
  discountAmount: number;
  offerDiscount: number;
  taxableAmount: number;
  packagingAmount: number;
  deliveryAmount: number;
  serviceChargeAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalTax: number;
  beforeRounding: number;
  roundOff: number;
  grandTotal: number;
  /** per line, for the bill items table */
  lines: { base: number; discount: number; taxable: number; cgst: number; sgst: number; igst: number; complimentary: boolean }[];
}

const bps = (amount: number, rate: number): number => Math.round((amount * rate) / 10000);

/** Takes the tax out of a price that already has it inside. */
const exTax = (gross: number, rate: number): number => (rate <= 0 ? gross : Math.round((gross * 10000) / (10000 + rate)));

export function roundTotal(amount: number, rule: RoundOffRule): number {
  switch (rule) {
    case 'none': return amount;
    case 'up': return Math.ceil(amount / 100) * 100;
    case 'down': return Math.floor(amount / 100) * 100;
    default: return Math.round(amount / 100) * 100;
  }
}

export function calculateBill(input: BillMathInput): BillMathResult {
  const tax = input.tax;
  const noTax = !!input.noTax;
  const charges = input.charges ?? {};

  // ── 1. the lines ──
  let subtotal = 0;
  let complimentaryAmount = 0;
  let billedItems = 0;
  const base: number[] = [];
  const free: boolean[] = [];
  for (const l of input.lines) {
    const qty = l.portion ?? l.quantity;
    const gross = Math.round(l.unitPrice * qty);
    const rate = noTax ? 0 : l.cgstBps + l.sgstBps;
    const net = tax.pricesIncludeTax ? exTax(gross, rate) : gross;
    const isFree = !!l.complimentary || !!input.complimentary;
    base.push(isFree ? 0 : net);
    free.push(isFree);
    if (isFree) complimentaryAmount += net; else { subtotal += net; billedItems += qty; }
  }

  // ── 2. discount and offers ──
  const dv = input.discountValue ?? 0;
  let discountAmount = 0;
  if (!input.complimentary && dv > 0) {
    discountAmount = input.discountType === 'percent' ? bps(subtotal, dv) : Math.min(dv, subtotal);
  }
  const offerDiscount = input.complimentary ? 0 : Math.min(input.offerDiscount ?? 0, Math.max(subtotal - discountAmount, 0));
  const takenOff = discountAmount + offerDiscount;
  const taxableAmount = subtotal - takenOff;

  // ── 3. charges ──
  const packagingAmount = input.complimentary ? 0 : (charges.packagingFlat ?? 0) + (charges.packagingPerItem ?? 0) * billedItems;
  const deliveryAmount = input.complimentary ? 0 : charges.deliveryFlat ?? 0;
  const serviceChargeAmount = input.complimentary ? 0 : bps(taxableAmount, charges.serviceChargeBps ?? 0);

  // ── 4. tax, line by line (so nothing drifts by a paisa) ──
  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;
  const lines: BillMathResult['lines'] = [];
  for (let i = 0; i < input.lines.length; i++) {
    const l = input.lines[i];
    const lineBase = base[i];
    const lineDiscount = subtotal > 0 ? Math.round((takenOff * lineBase) / subtotal) : 0;
    const lineTaxable = lineBase - lineDiscount;
    const c = noTax ? 0 : bps(lineTaxable, l.cgstBps);
    const s = noTax ? 0 : bps(lineTaxable, l.sgstBps);
    if (input.interstate && tax.igstEnabled) igstAmount += c + s; else { cgstAmount += c; sgstAmount += s; }
    lines.push({
      base: lineBase, discount: lineDiscount, taxable: lineTaxable,
      cgst: input.interstate && tax.igstEnabled ? 0 : c, sgst: input.interstate && tax.igstEnabled ? 0 : s,
      igst: input.interstate && tax.igstEnabled ? c + s : 0, complimentary: free[i],
    });
  }

  // tax on the charges, if the owner set that, at the rate of the default slab
  if (!noTax) {
    const slab = input.defaultSlab ?? { cgstBps: 0, sgstBps: 0 };
    let chargeBase = 0;
    if (tax.serviceChargeTaxable) chargeBase += serviceChargeAmount;
    if (tax.chargesTaxable) chargeBase += packagingAmount + deliveryAmount;
    if (chargeBase > 0) {
      const c = bps(chargeBase, slab.cgstBps);
      const s = bps(chargeBase, slab.sgstBps);
      if (input.interstate && tax.igstEnabled) igstAmount += c + s; else { cgstAmount += c; sgstAmount += s; }
    }
  }

  // ── 5. the total ──
  const totalTax = cgstAmount + sgstAmount + igstAmount;
  const beforeRounding = taxableAmount + packagingAmount + deliveryAmount + serviceChargeAmount + totalTax;
  const grandTotal = Math.max(roundTotal(beforeRounding, tax.roundOff), 0);
  return {
    subtotal, complimentaryAmount, discountAmount, offerDiscount, taxableAmount,
    packagingAmount, deliveryAmount, serviceChargeAmount,
    cgstAmount, sgstAmount, igstAmount, totalTax,
    beforeRounding, roundOff: grandTotal - beforeRounding, grandTotal, lines,
  };
}
