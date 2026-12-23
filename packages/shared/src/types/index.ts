/**
 * @restrobill/shared – canonical types
 * All money values are INTEGER PAISE (1 rupee = 100 paise).
 * Tax rates are stored as INTEGER BASIS POINTS (250 = 2.50 %).
 * IDs are UUID v4 strings.
 * Timestamps are ISO-8601 strings (UTC).
 */

// ─── Primitives ─────────────────────────────────────────────────────────────

/** Integer paise; never use float for money */
export type Paise = number;

/** Basis-point rate: 250 = 2.50 % */
export type BasisPoints = number;

/** UUID v4 string */
export type UUID = string;

// ─── Enums ───────────────────────────────────────────────────────────────────

export type UserRole = 'admin' | 'cashier' | 'waiter';

export type TableStatus = 'free' | 'occupied' | 'cleaning';

export type OrderStatus = 'placed' | 'completed' | 'cancelled';

/** The owner's own list of order types: 'dine_in' and 'takeaway' are always there, more can be added. */
export type OrderType = string;

export type BillStatus = 'finalized' | 'void';

/** The owner's own list of payment modes: 'cash' and 'upi' are always there, more can be added. */
export type PaymentMethod = string;

export type PaymentStatus = 'pending' | 'confirmed';

export type PrintJobStatus = 'queued' | 'printing' | 'done' | 'failed';

export type WhatsAppStatus = 'queued' | 'sent' | 'failed';

export type DiscountType = 'flat' | 'percent';

// ─── Entities ────────────────────────────────────────────────────────────────

export interface RestaurantSettings {
  restaurantName: string;
  address: string;
  phone: string;
  gstin: string;
  /** Basis points, e.g. 250 = 2.50 % */
  cgstRate: BasisPoints;
  /** Basis points */
  sgstRate: BasisPoints;
  /** Basis points */
  serviceChargeRate: BasisPoints;
  /** Max discount a cashier can apply, basis points (0 = unlimited); admin is always unlimited */
  cashierDiscountMaxBps: BasisPoints;
  upiId: string;
  upiName: string;
  currency: 'INR';
  timezone: string;
  /** MM-DD, default '04-01' */
  financialYearStart: string;
  printerType: 'network' | 'usb';
  /** IP/hostname for network printing */
  printerHost: string;
  printerPort: number;
  /** Characters per line: 32 for 2-inch, 48 for 3-inch */
  printerWidth: number;
  /** Windows printer name for USB mode (Devices & Printers, e.g. "EPSON TM-T82") */
  printerName: string;
  deviceId: string;
}

export interface User {
  id: UUID;
  name: string;
  /** the old, coarse role; what a person may really do is in `permissions` */
  role: UserRole;
  roleId?: string;
  roleName?: string;
  isWaiter?: boolean;
  /** what this person may do right now (role + own exceptions + the waiter switch) */
  permissions?: import('../permissions').Grants;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RestaurantTable {
  id: UUID;
  name: string;
  capacity: number;
  /** the part of the restaurant it is in: "Garden", "AC hall", "Roof" ('' = none) */
  section: string;
  status: TableStatus;
  currentOrderId: UUID | null;
  /** set while the table is held back: no orders are taken */
  hold: { id: UUID; reason: string; heldByName: string; heldAt: string; releaseAt: string | null } | null;
  updatedAt: string;
}

export interface MenuCategory {
  id: UUID;
  name: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
}

export interface MenuItem {
  id: UUID;
  categoryId: UUID;
  categoryName: string;
  name: string;
  description: string | null;
  /** Base price in paise */
  basePrice: Paise;
  isVeg: boolean;
  isAvailable: boolean;
  hasVariants: boolean;
  cgstRate: BasisPoints;
  sgstRate: BasisPoints;
  sortOrder: number;
  archivedAt: string | null;
  createdAt: string;
  variants: MenuVariant[];
  addons: MenuAddon[];
}

export interface MenuVariant {
  id: UUID;
  itemId: UUID;
  name: string;
  /** Added to base price, in paise */
  priceDelta: Paise;
}

export interface MenuAddon {
  id: UUID;
  itemId: UUID;
  name: string;
  price: Paise;
}

export interface Order {
  id: UUID;
  tableId: UUID | null;
  tableName: string | null;
  orderType: OrderType;
  status: OrderStatus;
  waiterUserId: UUID;
  waiterName: string;
  customerName: string | null;
  customerMobile: string | null;
  idempotencyKey: string;
  notes: string | null;
  /** how many people are eating (printed on the KOT and the bill if the owner wants it) */
  covers: number;
  createdAt: string;
  updatedAt: string;
  deviceId: string;
  items: OrderItem[];
}

export interface OrderItem {
  id: UUID;
  orderId: UUID;
  menuItemId: UUID;
  menuItemName: string;
  menuItemPrice: Paise;
  variantId: UUID | null;
  variantName: string | null;
  variantPriceDelta: Paise;
  /** unitPrice = menuItemPrice + variantPriceDelta */
  unitPrice: Paise;
  quantity: number;
  instructions: string | null;
  cgstRate: BasisPoints;
  sgstRate: BasisPoints;
  cancelledAt: string | null;
  /** which course it belongs to: 1 = starters, 2 = main, 3 = sweet … (0 = not set) */
  course: number;
  /** send it first */
  priority: boolean;
  addons: OrderItemAddon[];
}

export interface OrderItemAddon {
  id: UUID;
  orderItemId: UUID;
  addonId: UUID;
  addonName: string;
  addonPrice: Paise;
  quantity: number;
}

export interface KotTicket {
  id: UUID;
  orderId: UUID;
  tableId: UUID | null;
  tableName: string | null;
  waiterName: string;
  kotNumber: number;
  /** 'L' on a paired standby PC, so its numbers can never look like the cloud's. Empty everywhere else. */
  kotSeries?: string;
  isCancel: boolean;
  /** items added to an order the kitchen already has: the ticket says UPDATE */
  isUpdate: boolean;
  isReprint: boolean;
  /** which kind of order (dine-in, takeaway, delivery …) */
  orderType: string;
  /** the waiter's short code, so the kitchen knows whose order it is without reading a name */
  waiterCode: string;
  covers: number;
  /** why the items were cancelled or changed */
  reason: string | null;
  printedAt: string | null;
  /** set when the kitchen presses "Ready" on the Kitchen screen */
  readyAt: string | null;
  createdAt: string;
  items: KotItem[];
}

export interface KotItem {
  id: UUID;
  kotId: UUID;
  orderItemId: UUID;
  itemName: string;
  variantName: string | null;
  quantity: number;
  instructions: string | null;
  course: number;
  priority: boolean;
  addons: { name: string; qty: number }[];
}

export interface PrintJob {
  id: UUID;
  type: 'kot' | 'bill' | 'test';
  referenceId: UUID;
  status: PrintJobStatus;
  payload: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  completedAt: string | null;
  /** where it goes: 'kitchen', 'bill' or 'station:<id>' */
  slot: string | null;
  /** plain name of that printer, e.g. "Kitchen printer" */
  label: string | null;
  /** true while it waits for a screen to print it in the browser */
  waitingForBrowser: boolean;
}

export interface Bill {
  id: UUID;
  billNumber: string;
  orderId: UUID | null;
  tableId: UUID | null;
  tableName: string | null;
  customerName: string | null;
  customerMobile: string | null;
  items: BillItem[];
  subtotal: Paise;
  cgstAmount: Paise;
  sgstAmount: Paise;
  serviceChargeAmount: Paise;
  discountAmount: Paise;
  discountType: DiscountType | null;
  discountValue: number;
  discountNote: string | null;
  roundOff: Paise;
  grandTotal: Paise;
  status: BillStatus;
  createdBy: UUID;
  createdByName: string;
  voidedBy: UUID | null;
  voidReason: string | null;
  voidedAt: string | null;
  reissuedAsBillId: UUID | null;
  createdAt: string;
  payments: Payment[];
  /** which kind of order (dine-in, takeaway, delivery …) */
  orderType: string;
  packagingAmount: Paise;
  deliveryAmount: Paise;
  /** used instead of CGST + SGST when the guest is in another state */
  igstAmount: Paise;
  offerDiscount: Paise;
  offerNames: string;
  complimentary: boolean;
  /** what the free items would have cost */
  complimentaryAmount: Paise;
  complimentaryReason: string | null;
  nonTax: boolean;
  interstate: boolean;
  pricesIncludeTax: boolean;
  /** all parts of one split share this */
  splitGroup: string | null;
  splitPart: number;
  splitOf: number;
  refundedAmount: Paise;
  /** how this one bill is shared between guests, in paise */
  paymentPlan: Paise[] | null;
}

export interface BillItem {
  id: UUID;
  billId: UUID;
  orderItemId: UUID | null;
  igstAmount?: Paise;
  complimentary?: boolean;
  /** how many of this item are on this part of a split */
  portion?: number | null;
  itemName: string;
  variantName: string | null;
  quantity: number;
  /** includes variant price delta + addons */
  unitPrice: Paise;
  cgstRate: BasisPoints;
  sgstRate: BasisPoints;
  cgstAmount: Paise;
  sgstAmount: Paise;
  lineTotal: Paise;
}

export interface Payment {
  id: UUID;
  billId: UUID;
  method: PaymentMethod;
  amount: Paise;
  status: PaymentStatus;
  upiRef: string | null;
  confirmedBy: UUID | null;
  confirmedByName: string | null;
  confirmedAt: string | null;
  createdAt: string;
}

export interface WhatsAppQueueItem {
  id: UUID;
  billId: UUID;
  mobile: string;
  type: 'bill' | 'receipt';
  status: WhatsAppStatus;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

// ─── Pricing ─────────────────────────────────────────────────────────────────

export interface PricingLineItem {
  unitPrice: Paise;
  quantity: number;
  cgstRate: BasisPoints;
  sgstRate: BasisPoints;
}

export interface PricingInput {
  lines: PricingLineItem[];
  discountType: DiscountType | null;
  /** Paise if flat, BasisPoints if percent */
  discountValue: number;
  serviceChargeRate: BasisPoints;
}

export interface PricingResult {
  subtotal: Paise;
  discountAmount: Paise;
  taxableAmount: Paise;
  cgstAmount: Paise;
  sgstAmount: Paise;
  serviceChargeAmount: Paise;
  preTaxRoundTotal: Paise;
  roundOff: Paise;
  grandTotal: Paise;
}

// ─── API ─────────────────────────────────────────────────────────────────────

export interface AuthLoginRequest {
  userId: UUID;
  pin: string;
}

export interface AuthLoginResponse {
  token: string;
  user: User;
  /** true while the person still uses the PIN they were given (the default 0000) */
  requirePinChange?: boolean;
  /** set when the PIN is shorter than the restaurant's rule: the person must choose a new one of this length now */
  newPinLength?: number;
}

export interface WsMessage<T = unknown> {
  event: string;
  data: T;
}

// ─── Status ──────────────────────────────────────────────────────────────────

export type StatusLevel = 'ok' | 'warn' | 'error' | 'unknown';

export interface SystemStatus {
  server: { level: StatusLevel; detail: string };
  database: { level: StatusLevel; detail: string };
  printer: { level: StatusLevel; detail: string };
  whatsapp: { level: StatusLevel; detail: string };
  internet: { level: StatusLevel; detail: string };
  checkedAt: string;
}

/** How a KOT number is shown: `12` on the cloud or a PC that works alone, `L3` on a paired standby PC. */
export function kotLabel(k: { kotNumber: number; kotSeries?: string | null }): string {
  return `${k.kotSeries ?? ''}${k.kotNumber}`;
}
