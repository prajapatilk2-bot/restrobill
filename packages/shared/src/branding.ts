/**
 * How the shop looks on paper: the business profile, what is printed on a bill, what is printed on a KOT, and the UPI
 * ids money is asked to. All of it is settings — the owner changes it in Admin, nothing is fixed in the code.
 */

/** The shop's own details. Each one can be shown or hidden on the bill (see BillLayout.show). */
export interface BusinessProfile {
  name: string;
  hindiName: string;
  address: string;
  phone: string;
  email: string;
  gstin: string;
  fssai: string;
  /** a line under the total, for example "Thank you, visit again!" */
  footer: string;
  /** extra lines the owner wants at the top (licence numbers, a slogan) */
  headerLines: string[];
  /** the logo as a data URL (PNG or JPEG). Empty = no logo. */
  logo: string;
}

export const DEFAULT_PROFILE: BusinessProfile = {
  name: '', hindiName: '', address: '', phone: '', email: '', gstin: '', fssai: '',
  footer: 'Thank you, visit again!', headerLines: [], logo: '',
};

/** Which parts of a bill are printed. Every one is a switch. */
export interface BillShow {
  logo: boolean;
  name: boolean;
  hindiName: boolean;
  address: boolean;
  phone: boolean;
  email: boolean;
  gstin: boolean;
  fssai: boolean;
  headerLines: boolean;
  billNumber: boolean;
  dateTime: boolean;
  orderType: boolean;
  tableName: boolean;
  /** the waiter's name or code on the bill */
  waiter: boolean;
  covers: boolean;
  customer: boolean;
  itemRate: boolean;
  hsn: boolean;
  taxBreakup: boolean;
  offers: boolean;
  savings: boolean;
  paymentLines: boolean;
  upiQr: boolean;
  footer: boolean;
  /** the "no tax" or "free" wording when the bill is one of those */
  specialMarks: boolean;
}

export const DEFAULT_BILL_SHOW: BillShow = {
  // fssai and the UPI QR print only when the owner has filled them in, so they are on from the start: a food bill
  // normally carries the FSSAI number, and a guest should be able to scan and pay.
  logo: true, name: true, hindiName: false, address: true, phone: true, email: false, gstin: true, fssai: true,
  headerLines: true, billNumber: true, dateTime: true, orderType: true, tableName: true, waiter: false, covers: false,
  customer: true, itemRate: true, hsn: false, taxBreakup: true, offers: true, savings: true, paymentLines: true,
  upiQr: true, footer: true, specialMarks: true,
};

/** One printed copy of the bill. The guest's copy and the shop's own copy can look different. */
export interface BillCopy {
  /** shown on the copy itself, for example "Customer copy" (empty = nothing printed) */
  title: string;
  show: BillShow;
  /** words at the very bottom of this copy */
  note: string;
}

/** The whole bill design. */
export interface BillLayout {
  /** what the guest gets */
  customer: BillCopy;
  /** a second copy for the shop; off by default */
  internalEnabled: boolean;
  internal: BillCopy;
  /** the words above the items table */
  itemsHeader: string;
  /** "TOTAL", "Grand Total", "कुल" … */
  totalLabel: string;
  /** how wide the logo is printed, in dots (a 80 mm printer is 576 dots wide) */
  logoDots: number;
}

export const DEFAULT_BILL_LAYOUT: BillLayout = {
  customer: { title: '', show: DEFAULT_BILL_SHOW, note: '' },
  internalEnabled: false,
  internal: {
    title: 'Shop copy',
    show: { ...DEFAULT_BILL_SHOW, waiter: true, covers: true, upiQr: false },
    note: '',
  },
  itemsHeader: 'Item',
  totalLabel: 'TOTAL',
  logoDots: 200,
};

/** What goes on a kitchen ticket. */
export interface KotLayout {
  show: {
    shopName: boolean;
    kotNumber: boolean;
    dateTime: boolean;
    orderType: boolean;
    tableName: boolean;
    /** the waiter's short code, so the kitchen knows whose order it is */
    waiterCode: boolean;
    waiterName: boolean;
    covers: boolean;
    course: boolean;
    priority: boolean;
    notes: boolean;
    addons: boolean;
    billNumber: boolean;
  };
  /** the words at the top of a normal, an added-to, and a cancelled ticket */
  newTitle: string;
  updateTitle: string;
  cancelTitle: string;
  /** print the dish names big, so the kitchen can read them from a distance */
  bigItems: boolean;
}

export const DEFAULT_KOT_LAYOUT: KotLayout = {
  show: {
    shopName: false, kotNumber: true, dateTime: true, orderType: true, tableName: true, waiterCode: true,
    waiterName: true, covers: true, course: true, priority: true, notes: true, addons: true, billNumber: false,
  },
  newTitle: 'KOT',
  updateTitle: 'UPDATE KOT',
  cancelTitle: 'CANCEL KOT',
  bigItems: true,
};

/**
 * Who may cancel or change an item after the kitchen has the ticket.
 *   waiter   - the waiter does it themselves (a reason is still needed)
 *   pos      - somebody on the POS must agree (the waiter's request waits on the POS screen)
 *   manager  - a manager's PIN is needed there and then
 */
export type KotChangePolicy = 'waiter' | 'pos' | 'manager';

export interface KotRules {
  policy: KotChangePolicy;
  /** a reason is always asked for; this is the ready-made list */
  reasons: string[];
  /** let waiters see their own running orders and ask for a change */
  waiterRequests: boolean;
}

export const DEFAULT_KOT_RULES: KotRules = {
  // The billing counter decides, which is how most shops work: a waiter asks, somebody at the counter takes the item
  // off, and the kitchen gets a CANCEL KOT with the reason. An owner who wants it tighter picks "manager's PIN".
  policy: 'pos',
  reasons: ['Guest changed the order', 'Wrong item sent', 'Item not available', 'Took too long'],
  waiterRequests: true,
};

/**
 * UPI. Two ids: the one normally used and a spare for when the first one stops working (the bank is down, the limit is
 * reached). Without a payment gateway nobody can tell whether a UPI app failed — only the cashier can see the money.
 */
export interface UpiConfig {
  enabled: boolean;
  primaryId: string;
  primaryName: string;
  backupId: string;
  backupName: string;
  /** which id is being used now ('primary' or 'backup') */
  active: 'primary' | 'backup';
  /** move to the backup id by itself after this many payments in a row did not come (0 = never) */
  autoSwitchAfter: number;
  /** print a QR for the exact amount on the bill */
  printQr: boolean;
  /** gateway: 'none' = the cashier confirms every UPI payment by looking at the bank app */
  gateway: 'none' | 'razorpay' | 'cashfree';
  /** which account / key id of the gateway (never the secret: that is a network secret, not a setting) */
  gatewayKeyId: string;
  /** the gateway tells us the money came: the POS then confirms the payment by itself */
  gatewayAutoConfirm: boolean;
}

export const DEFAULT_UPI: UpiConfig = {
  enabled: true, primaryId: '', primaryName: '', backupId: '', backupName: '', active: 'primary',
  autoSwitchAfter: 0, printQr: true, gateway: 'none', gatewayKeyId: '', gatewayAutoConfirm: false,
};

export const BRANDING_CONFIG_KEYS = {
  profile: 'branding.profile',
  billLayout: 'branding.billLayout',
  kotLayout: 'branding.kotLayout',
  kotRules: 'branding.kotRules',
  upi: 'branding.upi',
} as const;

export interface BrandingConfig {
  profile: BusinessProfile;
  billLayout: BillLayout;
  kotLayout: KotLayout;
  kotRules: KotRules;
  upi: UpiConfig;
}

export const DEFAULT_BRANDING: BrandingConfig = {
  profile: DEFAULT_PROFILE,
  billLayout: DEFAULT_BILL_LAYOUT,
  kotLayout: DEFAULT_KOT_LAYOUT,
  kotRules: DEFAULT_KOT_RULES,
  upi: DEFAULT_UPI,
};

/** The UPI link a QR stands for. Paise in, a link out; the amount is always exact. */
export function upiPayUrl(o: { id: string; name: string; amountPaise: number; note?: string; ref?: string }): string {
  const bits = [
    `pa=${encodeURIComponent(o.id)}`,
    `pn=${encodeURIComponent(o.name || o.id)}`,
    `am=${(o.amountPaise / 100).toFixed(2)}`,
    'cu=INR',
  ];
  if (o.note) bits.push(`tn=${encodeURIComponent(o.note.slice(0, 50))}`);
  if (o.ref) bits.push(`tr=${encodeURIComponent(o.ref.slice(0, 35))}`);
  return `upi://pay?${bits.join('&')}`;
}

/** Which UPI id money should be asked to right now. */
export function activeUpi(u: UpiConfig): { id: string; name: string; which: 'primary' | 'backup' } | null {
  const primary = { id: u.primaryId.trim(), name: u.primaryName.trim(), which: 'primary' as const };
  const backup = { id: u.backupId.trim(), name: u.backupName.trim(), which: 'backup' as const };
  if (!u.enabled) return null;
  const want = u.active === 'backup' ? backup : primary;
  if (want.id) return want;
  const other = u.active === 'backup' ? primary : backup;
  return other.id ? other : null;
}

/** A UPI id looks like name@bank. Returns what is wrong, or null. */
export function upiIdProblem(id: string): string | null {
  const v = id.trim();
  if (!v) return null;
  if (!/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z][a-zA-Z0-9.]{1,30}$/.test(v)) return 'A UPI id looks like name@bank, for example shopname@okicici.';
  return null;
}
