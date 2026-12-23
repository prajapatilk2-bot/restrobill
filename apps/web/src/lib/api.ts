/**
 * API client – thin wrapper over fetch.
 * Token is stored in localStorage and injected into every request.
 * All money comes from the server as paise; we convert only at display time.
 */
import type {
  User, RestaurantSettings, RestaurantTable, MenuCategory, MenuItem,
  Order, Bill, Payment, KotTicket, PrintJob, SystemStatus, AuthLoginResponse,
  WhatsAppQueueItem, PrinterSetup, PrintHealth, PrintJobDoc,
  InventoryItem, UnitConversion, Supplier, Purchase, StockBatch, StockMovement,
  StockCount, StockCountItem, Adjustment, WastageRecord, Recipe, InventoryDayReportRow,
  LowStockItem, DeductionMode, StockDeductionTiming, NegativeStockPolicy,
} from '@restrobill/shared';

const BASE = '/api';

function getToken(): string | null {
  return localStorage.getItem('token');
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });

  if (res.status === 401) {
    localStorage.removeItem('token');
    window.location.reload();
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }));
    throw new Error((err as { message?: string }).message ?? res.statusText);
  }

  if (res.status === 204) return undefined as T;
  // Some calls (print, reprint) succeed with an empty body – that is not an error.
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const get  = <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, signal);
const post = <T>(path: string, body?: unknown)        => request<T>('POST', path, body);
const patch = <T>(path: string, body?: unknown)       => request<T>('PATCH', path, body);
const put   = <T>(path: string, body?: unknown)       => request<T>('PUT', path, body);
const del  = <T>(path: string)                        => request<T>('DELETE', path);

// ─── Auth ─────────────────────────────────────────────────────────────────────

export const auth = {
  login: (userId: string, pin: string) =>
    post<AuthLoginResponse>('/auth/login', { userId, pin }),
  me: () => get<User>('/auth/me'),
  listUsers: () => get<User[]>('/auth/users'),
  createUser: (name: string, role: User['role'], pin: string) =>
    post<User>('/auth/users', { name, role, pin }),
  updatePin: (id: string, newPin: string) =>
    patch<void>(`/auth/users/${id}/pin`, { newPin }),
  deactivateUser: (id: string) => del(`/auth/users/${id}`),
};

// ─── Settings ─────────────────────────────────────────────────────────────────

export const settings = {
  get: () => get<RestaurantSettings>('/settings'),
  update: (data: Partial<RestaurantSettings>) => patch<RestaurantSettings>('/settings', data),
};

// ─── Tables ───────────────────────────────────────────────────────────────────

export const tables = {
  list: () => get<RestaurantTable[]>('/tables'),
  create: (name: string, capacity: number) => post<RestaurantTable>('/tables', { name, capacity }),
  bulkCreate: (ts: { name: string; capacity: number }[]) =>
    post<RestaurantTable[]>('/tables/bulk', { tables: ts }),
  update: (id: string, name: string, capacity: number) =>
    patch<RestaurantTable>(`/tables/${id}`, { name, capacity }),
  delete: (id: string) => del(`/tables/${id}`),
  releaseTable: (tableId: string) => patch(`/orders/table/${tableId}/release`),
};

// ─── Menu ─────────────────────────────────────────────────────────────────────

export const menu = {
  listCategories: () => get<MenuCategory[]>('/menu/categories'),
  listItems: (includeArchived = false) =>
    get<MenuItem[]>(`/menu/items${includeArchived ? '?includeArchived=true' : ''}`),
  listWithItems: () => get<(MenuCategory & { items: MenuItem[] })[]>('/menu/categories?withItems=true'),
  getItem: (id: string) => get<MenuItem>(`/menu/items/${id}`),
  createItem: (data: Partial<MenuItem>) => post<MenuItem>('/menu/items', data),
  updateItem: (id: string, data: Partial<MenuItem>) => patch<MenuItem>(`/menu/items/${id}`, data),
  archiveItem: (id: string) => del(`/menu/items/${id}`),
  createCategory: (name: string) => post<MenuCategory>('/menu/categories', { name }),
  renameCategory: (id: string, name: string) => patch<MenuCategory>(`/menu/categories/${id}`, { name }),
};

// ─── Orders ───────────────────────────────────────────────────────────────────

export type PlaceOrderPayload = {
  idempotencyKey: string;
  tableId?: string;
  orderType?: 'dine_in' | 'takeaway';
  customerName?: string;
  customerMobile?: string;
  notes?: string;
  items: {
    menuItemId: string;
    qty: number;
    variantId?: string;
    addons?: { addonId: string; qty: number }[];
    notes?: string;
  }[];
};

export const orders = {
  list: (status?: string) =>
    get<Order[]>(`/orders${status ? `?status=${status}` : ''}`),
  get: (id: string) => get<Order>(`/orders/${id}`),
  listByTable: (tableId: string) =>
    get<Order[]>(`/orders?tableId=${encodeURIComponent(tableId)}`),
  getActiveForTable: (tableId: string) =>
    get<Order | null>(`/orders/table/${tableId}/active`),
  place: (payload: PlaceOrderPayload) => post<Order>('/orders', payload),
  addItems: (orderId: string, items: PlaceOrderPayload['items']) =>
    post<Order>(`/orders/${orderId}/items`, { items }),
  cancelItems: (orderId: string, itemIds: string[]) =>
    patch<Order>(`/orders/${orderId}/items/cancel`, { itemIds }),
  complete: (orderId: string) => patch<Order>(`/orders/${orderId}/complete`),
};

// ─── KOT ──────────────────────────────────────────────────────────────────────

export const kots = {
  listForOrder: (orderId: string) => get<KotTicket[]>(`/kots/order/${orderId}`),
  reprint: (kotId: string) => post(`/kots/${kotId}/reprint`),
  /** Kitchen screen: tickets not marked Ready yet */
  listOpen: () => get<KotTicket[]>('/kots/open'),
  markReady: (kotId: string) => post<KotTicket>(`/kots/${kotId}/ready`, {}),
};

// ─── Billing ──────────────────────────────────────────────────────────────────

export const billing = {
  listAll: () => get<Bill[]>('/bills'),
  listSince: (sinceIso: string) => get<Bill[]>(`/bills?since=${encodeURIComponent(sinceIso)}&limit=1000`),
  listByTable: (tableId: string) =>
    get<Bill[]>(`/bills?tableId=${encodeURIComponent(tableId)}`),
  get: (id: string) => get<Bill>(`/bills/${id}`),
  create: (data: {
    tableId?: string;
    orderId?: string;
    customerName?: string;
    customerMobile?: string;
    /** 'percent' → discountValue is basis points (10% = 1000). 'flat' → discountValue is paise. */
    discountType?: 'percent' | 'flat';
    discountValue?: number;
    discountNote?: string;
    manualItems?: { itemName: string; quantity: number; unitPrice: number; cgstRate: number; sgstRate: number }[];
  }) => post<Bill>('/bills', data),
  voidBill: (id: string, reason: string) => post<Bill>(`/bills/${id}/void`, { reason }),
  reissue: (id: string, reason: string) => post<Bill>(`/bills/${id}/reissue`, { reason }),
  print: (id: string, reprint?: boolean) =>
    post(`/bills/${id}/print${reprint ? '?reprint=true' : ''}`),
};

// ─── Payments ─────────────────────────────────────────────────────────────────

export const payments = {
  listByBill: (billId: string) => get<Payment[]>(`/payments/bill/${billId}`),
  create: (billId: string, data: { amount: number; method: string }) =>
    post<Payment>(`/payments/bill/${billId}`, data),
  confirm: (paymentId: string, upiRef?: string) =>
    post<Payment>(`/payments/${paymentId}/confirm`, { upiRef }),
  getUpiQr: (billId: string, amountPaise: number) =>
    get<{ qrDataUrl: string; upiUrl: string }>(
      `/payments/upi-qr?billId=${encodeURIComponent(billId)}&amount=${amountPaise}`,
    ),
  waiterQr: (url: string) =>
    get<string>(`/payments/waiter-qr?url=${encodeURIComponent(url)}`),
};

// ─── Print ────────────────────────────────────────────────────────────────────

export interface TestSlotResult { ok: boolean; message: string; mode: 'printer' | 'browser' | 'screen'; jobId?: string }
export interface BrowserWaitingJob { id: string; type: string; auto: boolean; slot: string | null; label: string | null; createdAt: string }

export const printing = {
  listJobs: (limit?: number) => get<PrintJob[]>(`/print/jobs${limit ? `?limit=${limit}` : ''}`),
  testPrint: () => post<PrintJob>('/print/test'),
  retry: (id: string) => post(`/print/jobs/${id}/retry`),
  health: () => get<PrintHealth>('/print/health'),
  // browser printing
  jobDoc: (id: string) => get<PrintJobDoc>(`/print/jobs/${id}/doc`),
  browserWaiting: () => get<BrowserWaitingJob[]>('/print/browser-waiting'),
  claim: (id: string) => post<{ claimed: boolean }>(`/print/jobs/${id}/claim`, {}),
  browserPrinted: (id: string) => post<PrintJob>(`/print/jobs/${id}/browser-printed`, {}),
  toBrowser: (id: string) => post<PrintJob>(`/print/jobs/${id}/browser`, {}),
  slotToBrowser: (slot: string) => post<PrintJob[]>(`/print/slots/${encodeURIComponent(slot)}/browser`, {}),
  // Printer Setup (admin)
  getSetup: () => get<{ setup: PrinterSetup; configured: boolean }>('/print/setup'),
  saveSetup: (setup: PrinterSetup) => put<{ setup: PrinterSetup; configured: boolean }>('/print/setup', setup),
  windowsPrinters: () => get<{ supported: boolean; printers: { name: string; driver: string; port: string; status: string }[]; message: string }>('/print/windows-printers'),
  comPorts: () => get<{ ports: { port: string; name: string }[]; message: string }>('/print/com-ports'),
  scan: () => post<{ found: { host: string; port: number; where: string }[]; scanned: number }>('/print/scan', {}),
  testSlot: (slot: unknown, label: string) => post<TestSlotResult>('/print/test-slot', { slot, label }),
};

// ─── Status ───────────────────────────────────────────────────────────────────

export const statusApi = {
  get: () => get<SystemStatus>('/status'),
};

// ─── WhatsApp ─────────────────────────────────────────────────────────────────

export const whatsapp = {
  status: () => get<{ connected: boolean }>('/whatsapp/status'),
  qr: () => get<{ qrDataUrl: string | null }>('/whatsapp/qr'),
  queue: (limit = 50) => get<WhatsAppQueueItem[]>(`/whatsapp/queue?limit=${limit}`),
  send: (billId: string, mobile: string, type: 'bill' | 'receipt') =>
    post('/whatsapp/send', { billId, mobile, type }),
  disconnect: () => post<{ disconnected: boolean }>('/whatsapp/disconnect', {}),
};

// ─── Cloud sync (admin only) ──────────────────────────────────────────────────

export interface CloudSyncStatus {
  paired: boolean;
  state: 'not_paired' | 'blocked' | 'syncing' | 'retrying' | 'pending' | 'synced';
  cloudUrl: string | null;
  restaurantName: string | null;
  pendingChanges: number;
  oldestPendingAt: string | null;
  deadLetters: number;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  nextRunAt: string | null;
  intervalMinutes: number;
  rejectedByCloudConfig: number;
}
export interface CloudBackupStatus {
  passwordSet: boolean;
  lastBackupAt: string | null;
  lastBackupOk: boolean | null;
  lastError: string | null;
  files: { name: string; bytes: number; modifiedAt: string }[];
}
export interface CloudDeadLetter {
  entity: string; entityId: string; reason: string | null; lastSeq: number; changedAt: string;
}

export const cloudSync = {
  status: () => get<{ sync: CloudSyncStatus; backup: CloudBackupStatus }>('/sync/status'),
  pair: (cloudUrl: string, code: string) => post<CloudSyncStatus>('/sync/pair', { cloudUrl, code }),
  unpair: () => post<CloudSyncStatus>('/sync/unpair', {}),
  now: () => post<CloudSyncStatus>('/sync/now', {}),
  setInterval: (intervalMinutes: number) => put<CloudSyncStatus>('/sync/settings', { intervalMinutes }),
  deadLetters: () => get<CloudDeadLetter[]>('/sync/dead-letters'),
  retryDeadLetters: () => post<{ requeued: number }>('/sync/dead-letters/retry', {}),
  setBackupPassword: (password: string) => put<CloudBackupStatus>('/sync/backup/password', { password }),
  backupNow: () => post<CloudBackupStatus>('/sync/backup/now', {}),
};

// ─── Inventory ──────────────────────────────────────────────────────────────

export const inventory = {
  // settings
  settings: () => get<{ inventoryEnabled: boolean; lowStockAlertsEnabled: boolean; stockDeductionTiming: StockDeductionTiming; negativeStockPolicy: NegativeStockPolicy; defaultDeductionMode: DeductionMode }>('/inventory/settings'),
  updateSettings: (data: Partial<{ inventoryEnabled: boolean; lowStockAlertsEnabled: boolean; stockDeductionTiming: StockDeductionTiming; negativeStockPolicy: NegativeStockPolicy; defaultDeductionMode: DeductionMode }>) => patch<void>('/inventory/settings', data),

  // items
  listItems: (active = true) => get<InventoryItem[]>(`/inventory/items?active=${active}`),
  getItem: (id: string) => get<InventoryItem>(`/inventory/items/${id}`),
  createItem: (data: Partial<InventoryItem>) => post<InventoryItem>('/inventory/items', data),
  updateItem: (id: string, data: Partial<InventoryItem>) => patch<InventoryItem>(`/inventory/items/${id}`, data),

  // conversions
  listConversions: () => get<UnitConversion[]>('/inventory/conversions'),
  upsertConversion: (fromUnit: string, toUnit: string, factor: number) => post<UnitConversion>('/inventory/conversions', { fromUnit, toUnit, factor }),

  // suppliers
  listSuppliers: (active = true) => get<Supplier[]>(`/inventory/suppliers?active=${active}`),
  getSupplier: (id: string) => get<Supplier>(`/inventory/suppliers/${id}`),
  createSupplier: (data: Partial<Supplier>) => post<Supplier>('/inventory/suppliers', data),
  updateSupplier: (id: string, data: Partial<Supplier>) => patch<Supplier>(`/inventory/suppliers/${id}`, data),

  // purchases
  listPurchases: () => get<Purchase[]>('/inventory/purchases'),
  getPurchase: (id: string) => get<Purchase>(`/inventory/purchases/${id}`),
  createPurchase: (data: any) => post<Purchase>('/inventory/purchases', data),
  receivePurchase: (id: string) => post<Purchase>(`/inventory/purchases/${id}/receive`),

  // stock
  listBatches: (item?: string) => get<StockBatch[]>(`/inventory/batches${item ? `?item=${encodeURIComponent(item)}` : ''}`),
  currentStock: (item: string) => get<{ itemId: string; quantity: number; unit: string }>(`/inventory/stock?item=${encodeURIComponent(item)}`),
  lowStock: () => get<LowStockItem[]>('/inventory/low-stock'),
  listMovements: (item?: string, from?: string, to?: string) => {
    let url = '/inventory/movements';
    const qs: string[] = [];
    if (item) qs.push(`item=${encodeURIComponent(item)}`);
    if (from) qs.push(`from=${encodeURIComponent(from)}`);
    if (to) qs.push(`to=${encodeURIComponent(to)}`);
    if (qs.length) url += '?' + qs.join('&');
    return get<StockMovement[]>(url);
  },
  deductStock: (body: any) => post('/inventory/deduct', body),
  restoreStock: (body: any) => post('/inventory/restore', body),

  // adjustments
  listAdjustments: () => get<Adjustment[]>('/inventory/adjustments'),
  createAdjustment: (data: any) => post<Adjustment>('/inventory/adjustments', data),

  // wastage
  listWastage: () => get<WastageRecord[]>('/inventory/wastage'),
  createWastage: (data: any) => post<WastageRecord>('/inventory/wastage', data),

  // counts
  listCounts: () => get<StockCount[]>('/inventory/counts'),
  createCount: (data: { countDate: string; notes?: string | null }) => post<StockCount>('/inventory/counts', data),
  recordCountItem: (countId: string, data: { inventoryItemId: string; countedQty: number }) => post<StockCountItem>(`/inventory/counts/${encodeURIComponent(countId)}/items`, data),
  approveCount: (countId: string) => post<StockCount>(`/inventory/counts/${encodeURIComponent(countId)}/approve`),

  // reports
  dayReport: (from: string, to: string) => get<InventoryDayReportRow[]>(`/inventory/reports/day?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),

  // recipes
  listRecipes: () => get<Recipe[]>('/inventory/recipes'),
  getRecipe: (id: string) => get<Recipe>(`/inventory/recipes/${id}`),
  createRecipe: (data: any) => post<Recipe>('/inventory/recipes', data),
  updateRecipe: (id: string, data: any) => patch<Recipe>(`/inventory/recipes/${id}`, data),

  // reservations
  reserveStock: (body: any) => post<{ reservationId: string }>('/inventory/reserve', body),
  releaseStock: (reservationId: string) => del(`/inventory/reserve/${encodeURIComponent(reservationId)}`),
};

// ─── Formatting helpers (paise → display) ─────────────────────────────────────

export function rupeesDisplay(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  return `${neg ? '-' : ''}₹${(abs / 100).toFixed(2)}`;
}
