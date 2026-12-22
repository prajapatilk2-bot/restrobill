/**
 * The lists and rules the owner edits in Admin: order types, tax slabs, charges, payment modes, and the switches for
 * non-tax bills, free (complimentary) bills and refunds. Everything here has a sensible default, so a new restaurant
 * works without touching any of it.
 *
 * Money is always whole paise. A rate is in basis points: 250 = 2.50 %.
 */

export interface OrderTypeConfig {
  id: string;
  /** what the staff see, e.g. "Dine-in" */
  name: string;
  /** optional Hindi label printed next to the name */
  hindiName: string;
  enabled: boolean;
  /** letters in front of the bill number for this kind of order, e.g. "T" → INV-T-0001 ("" = plain numbers) */
  prefix: string;
  /** charge the guest a service charge on these orders */
  serviceChargeBps: number;
  /** packaging charge: a fixed amount for the bill, and/or an amount for each item */
  packagingFlat: number;
  packagingPerItem: number;
  /** delivery charge: a fixed amount for the bill */
  deliveryFlat: number;
  /** no tax on this kind of order at all (for example an order type used only for staff food) */
  noTax: boolean;
  /** this order needs a table */
  needsTable: boolean;
  /** stop taking new orders of this kind, without removing it */
  onHold: boolean;
  holdReason: string;
  /** can not be removed (dine-in and takeaway are part of the rest of the app) */
  isSystem?: boolean;
}

export const DEFAULT_ORDER_TYPES: OrderTypeConfig[] = [
  { id: 'dine_in', name: 'Dine-in', hindiName: '', enabled: true, prefix: '', serviceChargeBps: 0, packagingFlat: 0, packagingPerItem: 0, deliveryFlat: 0, noTax: false, needsTable: true, onHold: false, holdReason: '', isSystem: true },
  { id: 'takeaway', name: 'Takeaway', hindiName: '', enabled: true, prefix: 'T', serviceChargeBps: 0, packagingFlat: 0, packagingPerItem: 0, deliveryFlat: 0, noTax: false, needsTable: false, onHold: false, holdReason: '', isSystem: true },
  { id: 'delivery', name: 'Delivery', hindiName: '', enabled: true, prefix: 'D', serviceChargeBps: 0, packagingFlat: 0, packagingPerItem: 0, deliveryFlat: 0, noTax: false, needsTable: false, onHold: false, holdReason: '' },
];

export interface TaxSlab {
  id: string;
  name: string;
  /** both halves of GST, in basis points */
  cgstBps: number;
  sgstBps: number;
  /** used instead of CGST+SGST when the bill is for another state */
  igstBps: number;
  isDefault?: boolean;
}

export const DEFAULT_TAX_SLABS: TaxSlab[] = [
  { id: 'gst5', name: 'GST 5%', cgstBps: 250, sgstBps: 250, igstBps: 500, isDefault: true },
  { id: 'gst12', name: 'GST 12%', cgstBps: 600, sgstBps: 600, igstBps: 1200 },
  { id: 'gst18', name: 'GST 18%', cgstBps: 900, sgstBps: 900, igstBps: 1800 },
  { id: 'none', name: 'No tax', cgstBps: 0, sgstBps: 0, igstBps: 0 },
];

export type RoundOffRule = 'nearest' | 'up' | 'down' | 'none';

export interface TaxConfig {
  /** inclusive: the menu price already has tax in it. exclusive: tax is added on top (the usual). */
  pricesIncludeTax: boolean;
  /** show the "this bill is for another state (IGST)" switch on the POS */
  igstEnabled: boolean;
  /** service charge for every order type that does not set its own */
  serviceChargeBps: number;
  /** is the service charge itself taxed? */
  serviceChargeTaxable: boolean;
  /** are packaging and delivery charges taxed? */
  chargesTaxable: boolean;
  roundOff: RoundOffRule;
}

export const DEFAULT_TAX_CONFIG: TaxConfig = {
  pricesIncludeTax: false, igstEnabled: false, serviceChargeBps: 0, serviceChargeTaxable: false, chargesTaxable: false, roundOff: 'nearest',
};

export interface PaymentModeConfig {
  id: string;
  name: string;
  hindiName: string;
  enabled: boolean;
  /** cash counts in the cash drawer at day end */
  isCash: boolean;
  /** the cashier must type a reference number (UPI UTR, card last digits …) */
  needsReference: boolean;
  /** the cashier must confirm the money really arrived (UPI without a payment gateway) */
  needsConfirmation: boolean;
  isSystem?: boolean;
}

export const DEFAULT_PAYMENT_MODES: PaymentModeConfig[] = [
  { id: 'cash', name: 'Cash', hindiName: '', enabled: true, isCash: true, needsReference: false, needsConfirmation: false, isSystem: true },
  { id: 'upi', name: 'UPI', hindiName: '', enabled: true, isCash: false, needsReference: true, needsConfirmation: true, isSystem: true },
  { id: 'card', name: 'Card', hindiName: '', enabled: true, isCash: false, needsReference: false, needsConfirmation: true },
  { id: 'wallet', name: 'Wallet', hindiName: '', enabled: false, isCash: false, needsReference: false, needsConfirmation: true },
  { id: 'other', name: 'Other', hindiName: '', enabled: false, isCash: false, needsReference: true, needsConfirmation: true },
];

/** Bills with no tax at all, on their own number series. Off until the owner turns it on. */
export interface NonTaxConfig { enabled: boolean; prefix: string; label: string }
export const DEFAULT_NON_TAX: NonTaxConfig = { enabled: false, prefix: 'NT', label: 'Non-tax bill' };

/** Free (complimentary) bills and items. */
export interface ComplimentaryConfig { enabled: boolean; label: string; reasons: string[] }
export const DEFAULT_COMPLIMENTARY: ComplimentaryConfig = {
  enabled: true, label: 'Complimentary', reasons: ['Owner guest', 'Staff food', 'Guest complaint', 'Wrong order'],
};

/** Money given back. A refund never changes the original bill: it makes a credit note of its own. */
export interface RefundConfig { enabled: boolean; prefix: string; label: string; reasons: string[] }
export const DEFAULT_REFUND: RefundConfig = {
  enabled: true, prefix: 'CN', label: 'Credit note', reasons: ['Food returned', 'Wrong item billed', 'Guest complaint', 'Paid twice'],
};

/** Split a bill into parts. */
export interface SplitConfig { enabled: boolean; maxParts: number }
export const DEFAULT_SPLIT: SplitConfig = { enabled: true, maxParts: 10 };

export const BILLING_CONFIG_KEYS = {
  orderTypes: 'order_types',
  taxSlabs: 'tax_slabs',
  tax: 'tax_config',
  paymentModes: 'payment_modes',
  nonTax: 'non_tax',
  complimentary: 'complimentary',
  refund: 'refund',
  split: 'split',
} as const;

export interface BillingConfig {
  orderTypes: OrderTypeConfig[];
  taxSlabs: TaxSlab[];
  tax: TaxConfig;
  paymentModes: PaymentModeConfig[];
  nonTax: NonTaxConfig;
  complimentary: ComplimentaryConfig;
  refund: RefundConfig;
  split: SplitConfig;
}

export const DEFAULT_BILLING_CONFIG: BillingConfig = {
  orderTypes: DEFAULT_ORDER_TYPES,
  taxSlabs: DEFAULT_TAX_SLABS,
  tax: DEFAULT_TAX_CONFIG,
  paymentModes: DEFAULT_PAYMENT_MODES,
  nonTax: DEFAULT_NON_TAX,
  complimentary: DEFAULT_COMPLIMENTARY,
  refund: DEFAULT_REFUND,
  split: DEFAULT_SPLIT,
};
