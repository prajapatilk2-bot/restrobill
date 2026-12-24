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
  /** Attendance settings */
  attendanceAccuracyMeters: number;
  attendanceGpsRequired: boolean;
  overtimeApprovalRequired: boolean;
  whatsappOnShiftChange: boolean;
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

// ─── Inventory (Phase 1 – Part 2) ───────────────────────────────────────────

export type InventoryUnit = 'kg' | 'g' | 'l' | 'ml' | 'piece' | 'pack';
export type MovementType = 'purchase' | 'usage' | 'adjustment' | 'wastage' | 'return';
export type NegativeStockPolicy = 'block' | 'warn' | 'allow';
export type DeductionMode = 'recipe_wise' | 'item_wise';
export type StockCountStatus = 'draft' | 'counted' | 'approved';
export type PurchaseStatus = 'ordered' | 'received' | 'partial';
export type StockDeductionTiming = 'at_kot' | 'at_bill';

export interface InventoryItem {
  id: UUID;
  name: string;
  sku: string | null;
  category: string | null;
  purchaseUnit: InventoryUnit;
  storageUnit: InventoryUnit;
  recipeUnit: InventoryUnit;
  /** storage units per 1 purchase unit (e.g. 1000 g per 1 kg) */
  purchaseToStorage: number;
  /** recipe units per 1 storage unit (e.g. 1000 g per 1 kg) */
  storageToRecipe: number;
  /** reorder threshold, in storage units */
  minStock: number;
  lowStockAlert: boolean;
  negativeStockPolicy: NegativeStockPolicy;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  deviceId: string;
}

export interface UnitConversion {
  id: UUID;
  fromUnit: InventoryUnit;
  toUnit: InventoryUnit;
  /** toUnit per 1 fromUnit */
  factor: number;
  deviceId: string;
}

export interface Supplier {
  id: UUID;
  name: string;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  address: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  deviceId: string;
}

export interface PurchaseItem {
  id: UUID;
  purchaseId: UUID;
  inventoryItemId: UUID;
  inventoryItemName: string;
  /** quantity in purchase units */
  quantity: number;
  unit: InventoryUnit;
  /** cost per purchase unit, paise */
  unitCost: Paise;
  batchNo: string | null;
  mfgDate: string | null;
  expiryDate: string | null;
  deviceId: string;
}

export interface Purchase {
  id: UUID;
  supplierId: UUID | null;
  purchaseDate: string;
  invoiceNo: string | null;
  /** total amount, paise */
  totalAmount: Paise;
  status: PurchaseStatus;
  receivedBy: UUID | null;
  receivedByName: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  deviceId: string;
  items: PurchaseItem[];
}

export interface StockBatch {
  id: UUID;
  inventoryItemId: UUID;
  inventoryItemName: string;
  /** quantity in storage units */
  quantity: number;
  unit: InventoryUnit;
  /** cost per storage unit, paise */
  costPerUnit: Paise;
  batchNo: string | null;
  mfgDate: string | null;
  expiryDate: string | null;
  receivedDate: string | null;
  deviceId: string;
}

export interface StockMovement {
  id: UUID;
  inventoryItemId: UUID;
  inventoryItemName: string;
  type: MovementType;
  /** quantity in storage units; negative = out */
  quantity: number;
  unit: InventoryUnit;
  reason: string | null;
  referenceType: string | null;
  referenceId: string | null;
  createdBy: UUID;
  createdByName: string | null;
  createdAt: string;
  deviceId: string;
}

export interface StockCountItem {
  id: UUID;
  stockCountId: UUID;
  inventoryItemId: UUID;
  inventoryItemName: string;
  /** expected quantity in storage units */
  expectedQty: number;
  /** counted quantity in storage units */
  countedQty: number | null;
  varianceQty: number | null;
  deviceId: string;
}

export interface StockCount {
  id: UUID;
  countDate: string;
  status: StockCountStatus;
  createdBy: UUID;
  createdByName: string | null;
  approvedBy: UUID | null;
  approvedByName: string | null;
  approvedAt: string | null;
  notes: string | null;
  createdAt: string;
  deviceId: string;
  items: StockCountItem[];
}

export interface Adjustment {
  id: UUID;
  inventoryItemId: UUID;
  inventoryItemName: string;
  /** quantity in storage units; positive = added, negative = removed */
  quantity: number;
  unit: InventoryUnit;
  reason: string | null;
  type: 'add' | 'reduce';
  createdBy: UUID;
  createdByName: string | null;
  createdAt: string;
  deviceId: string;
}

export interface WastageRecord {
  id: UUID;
  inventoryItemId: UUID;
  inventoryItemName: string;
  /** quantity in storage units */
  quantity: number;
  unit: InventoryUnit;
  reason: string | null;
  /** cost per storage unit, paise */
  costPerUnit: Paise;
  /** total cost, paise */
  totalCost: Paise;
  createdBy: UUID;
  createdByName: string | null;
  createdAt: string;
  deviceId: string;
}

export interface RecipeIngredient {
  id: UUID;
  recipeId: UUID;
  inventoryItemId: UUID;
  inventoryItemName: string;
  /** quantity in recipe units */
  quantity: number;
  unit: InventoryUnit;
  deviceId: string;
}

export interface Recipe {
  id: UUID;
  menuItemId: UUID;
  menuItemName: string;
  variantId: UUID | null;
  variantName: string | null;
  addonId: UUID | null;
  addonName: string | null;
  deductionMode: DeductionMode;
  yieldQty: number;
  yieldUnit: InventoryUnit;
  /** wastage percent, 0-100 */
  wastagePct: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  deviceId: string;
  ingredients: RecipeIngredient[];
}

export interface InventoryDayReportRow {
  inventoryItemId: UUID;
  inventoryItemName: string;
  unit: InventoryUnit;
  openingStock: number;
  purchases: number;
  used: number;
  wasted: number;
  adjusted: number;
  closingStock: number;
  /** expected - counted, storage units */
  expectedVsCounted: number | null;
  variancePaise: Paise;
}

export interface LowStockItem {
  inventoryItemId: UUID;
  inventoryItemName: string;
  currentStock: number;
  unit: InventoryUnit;
  minStock: number;
}

// ─── Inventory payloads for domain events ───────────────────────────────────

export interface StockDeductedPayload {
  inventoryItemId: UUID;
  quantity: number;
  unit: InventoryUnit;
  referenceType: string;
  referenceId: string;
  orderId?: UUID;
  billId?: UUID;
}

export interface StockLowPayload {
  inventoryItemId: UUID;
  inventoryItemName: string;
  currentStock: number;
  minStock: number;
  unit: InventoryUnit;
}

export interface PurchaseReceivedPayload {
  purchaseId: UUID;
  supplierId: UUID | null;
  totalAmount: Paise;
}

export interface StockAdjustedPayload {
  inventoryItemId: UUID;
  quantity: number;
  unit: InventoryUnit;
  reason: string | null;
}

export interface StockWastedPayload {
  inventoryItemId: UUID;
  quantity: number;
  unit: InventoryUnit;
  reason: string | null;
}

// ─── Shift types ──────────────────────────────────────────────────────────────

export type ShiftType = 'check_in' | 'check_out';

export interface ShiftTemplate {
  id: UUID;
  name: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  late_grace_minutes: number;
  early_exit_grace_minutes: number;
  overnight_allowed: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  deviceId: string;
}

export interface ShiftAssignment {
  id: UUID;
  staff_id: UUID;
  shift_template_id: UUID;
  date: string;
  start_override: string | null;
  end_override: string | null;
  is_week_off: boolean;
  location_id: UUID | null;
  created_at: string;
  updated_at: string;
  deviceId: string;
}

export interface Location {
  id: UUID;
  name: string;
  latitude: number;
  longitude: number;
  radius_meters: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  deviceId: string;
}

export interface QRCode {
  id: UUID;
  name: string;
  token_hash: string;
  location_id: UUID | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  deviceId: string;
  last_used_at: string | null;
}

export interface Punch {
  id: UUID;
  staff_id: UUID;
  type: ShiftType;
  qr_token_hash: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  created_at: string;
  device_id: string;
  client_punch_id: string | null;
  is_suspicious: boolean;
  suspicion_reason: string | null;
}

export interface Overtime {
  id: UUID;
  staff_id: UUID;
  start_time: string;
  end_time: string;
  hours: number;
  rate_multiplier: number;
  amount: number;
  status: 'pending' | 'approved' | 'rejected';
  approver_id: UUID | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
  deviceId: string;
}

export interface LeaveType {
  id: UUID;
  name: string;
  type: 'paid' | 'unpaid' | 'sick' | 'custom';
  is_active: boolean;
  created_at: string;
  updated_at: string;
  deviceId: string;
}

export interface ManualAttendance {
  id: UUID;
  staff_id: UUID;
  date: string;
  type: 'present' | 'half_day' | 'full_day' | 'absent' | 'leave';
  leave_type_id: UUID | null;
  reason: string | null;
  created_by: UUID;
  created_at: string;
  updated_at: string;
  deviceId: string;
}

export interface AttendanceAlert {
  id: UUID;
  staff_id: UUID;
  punch_id: UUID;
  type: 'outside_radius';
  status: 'pending' | 'resolved';
  resolution: 'punch_out' | 'official_work' | null;
  reason: string | null;
  created_at: string;
  resolved_at: string | null;
  resolved_by: UUID | null;
  deviceId: string;
}

// ─── Aggregator channels (Swiggy / Zomato) ──────────────────────────────────

export type AggregatorChannelType = 'swiggy' | 'zomato';

export type AggregatorOrderStatus =
  | 'received'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';

export type AggregatorEventType =
  | 'order_received'
  | 'order_acknowledged'
  | 'order_cancelled'
  | 'order_status_updated';

export interface AggregatorChannel {
  id: UUID;
  channel: AggregatorChannelType;
  name: string;
  api_key: string;
  api_secret: string;
  webhook_url: string;
  is_active: boolean;
  direct_to_kitchen: boolean;
  created_at: string;
  updated_at: string;
  deviceId: string;
}

export interface AggregatorOrderItem {
  channel_item_id: string;
  item_name: string;
  quantity: number;
  unit_price: number;  // paise
  total_price: number;  // paise
  cgst_rate: number;
  sgst_rate: number;
  instructions: string | null;
}

export interface AggregatorOrder {
  id: UUID;
  channel_order_id: string;
  channel: AggregatorChannelType;
  customer_name: string;
  customer_mobile: string;
  delivery_address: string;
  delivery_person: string | null;
  pickup_destination: string | null;
  source: string;  // 'aggregator'
  status: AggregatorOrderStatus;
  assigned_kitchen_section: string | null;
  total_amount: number;  // paise
  channel_order_data: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deviceId: string;
}

export interface IntegrationEvent {
  id: UUID;
  channel: AggregatorChannelType;
  event_type: AggregatorEventType;
  channel_order_id: string;
  payload: Record<string, unknown>;
  processed: boolean;
  created_at: string;
  deviceId: string;
}

export interface MenuChannelAvailability {
  menu_item_id: UUID;
  channel: AggregatorChannelType;
  is_available: boolean;
  updated_at: string;
  deviceId: string;
}
