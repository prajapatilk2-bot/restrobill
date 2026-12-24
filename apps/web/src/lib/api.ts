/**
 * API client – thin wrapper over fetch.
 * Token is stored in localStorage and injected into every request.
 * All money comes from the server as paise; we convert only at display time.
 */
import type {
  User, RestaurantSettings, RestaurantTable, MenuCategory, MenuItem,
  Order, Bill, Payment, KotTicket, PrintJob, SystemStatus, AuthLoginResponse,
  WhatsAppQueueItem, PrinterSetup, PrintHealth, PrintJobDoc,
  StaffMember, Salary, SalaryRequest, Grants, RoleInfo, ApprovalRules, AuditEntry, ApprovalRequest,
  BillingConfig, Offer, BillMathResult, BrandingConfig,
  Hold, OpsConfig, Expense, RecurringExpense, ReportResult, ReportFilters,
  InventoryItem, UnitConversion, Supplier, Purchase, StockBatch, StockMovement,
  StockCount, StockCountItem, Adjustment, WastageRecord, Recipe, InventoryDayReportRow,
  LowStockItem, DeductionMode, StockDeductionTiming, NegativeStockPolicy,
  ShiftTemplate, ShiftAssignment, Location, QRCode, Punch, Overtime,
  LeaveType, ManualAttendance, AttendanceAlert,
  AggregatorChannel, AggregatorOrder, AggregatorChannelType, AggregatorOrderStatus,
  AggregatorEventType, IntegrationEvent, MenuChannelAvailability,
} from '@restrobill/shared';

const BASE = '/api';

function getToken(): string | null {
  return localStorage.getItem('token');
}

/**
 * When the server says a manager must approve an action, the screen asks (PIN on this screen, or a request to a manager)
 * and the same request is sent again with the approval. The window is drawn by <ApprovalPrompt/> on every screen.
 */
export interface ApprovalNeed { action: string; actionLabel: string; mode: 'pin' | 'approval'; message: string; method: string; path: string; body: unknown }
type ApprovalHandler = (need: ApprovalNeed) => Promise<Record<string, string> | null>;
let approvalHandler: ApprovalHandler | null = null;
export function setApprovalHandler(h: ApprovalHandler | null): void { approvalHandler = h; }

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  extraHeaders: Record<string, string> = {},
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...extraHeaders };
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });

  // 401 = the saved login expired → log in again. (A wrong PIN on the login screen is also a 401: just show the message.)
  if (res.status === 401 && !path.startsWith('/auth/login')) {
    localStorage.removeItem('token');
    window.location.reload();
  }

  if (!res.ok) {
    const err = (await res.json().catch(() => ({ message: res.statusText }))) as { message?: string; code?: string; action?: string; actionLabel?: string; mode?: 'pin' | 'approval' };
    if (res.status === 403 && err.code === 'approval_required' && approvalHandler) {
      const granted = await approvalHandler({
        action: err.action ?? '', actionLabel: err.actionLabel ?? '', mode: err.mode ?? 'pin', message: err.message ?? '',
        method, path: `${BASE}${path}`, body: body ?? {},
      });
      if (granted) return request<T>(method, path, body, signal, granted);
      throw new ApiError('Not approved. Nothing was changed.', 403, 'not_approved');
    }
    throw new ApiError(err.message ?? res.statusText, res.status, err.code);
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
  login: (userId: string, pin: string, setupKey?: string) =>
    post<AuthLoginResponse>('/auth/login', setupKey ? { userId, pin, setupKey } : { userId, pin }),
  me: () => get<User>('/auth/me'),
  listUsers: () => get<User[]>('/auth/users'),
  createUser: (name: string, role: User['role'], pin: string) =>
    post<User>('/auth/users', { name, role, pin }),
  changeMyPin: (newPin: string) => patch<{ ok: boolean }>('/auth/me/pin', { newPin }),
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
  sections: () => get<string[]>('/tables/sections'),
  create: (name: string, capacity: number, section?: string) => post<RestaurantTable>('/tables', { name, capacity, section }),
  bulkCreate: (ts: { name: string; capacity: number }[]) =>
    post<RestaurantTable[]>('/tables/bulk', { tables: ts }),
  update: (id: string, name: string, capacity: number, section?: string) =>
    patch<RestaurantTable>(`/tables/${id}`, { name, capacity, section }),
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
  orderType?: string;
  customerName?: string;
  customerMobile?: string;
  notes?: string;
  /** how many people are eating (printed on the kitchen ticket) */
  covers?: number;
  items: {
    menuItemId: string;
    qty: number;
    variantId?: string;
    addons?: { addonId: string; qty: number }[];
    notes?: string;
    course?: number;
    priority?: boolean;
  }[];
};

export interface KotChangeRequest {
  id: string; orderId: string; orderItemId: string | null; itemName: string; tableName: string | null;
  kind: 'cancel' | 'note'; reason: string; note: string | null;
  status: 'pending' | 'done' | 'refused';
  requestedBy: string; requestedByName: string;
  decidedBy: string | null; decidedAt: string | null; decisionNote: string | null; createdAt: string;
}

export const orders = {
  list: (status?: string, mine?: boolean) =>
    get<Order[]>(`/orders?${new URLSearchParams({ ...(status ? { status } : {}), ...(mine ? { mine: 'true' } : {}) }).toString()}`),
  get: (id: string) => get<Order>(`/orders/${id}`),
  listByTable: (tableId: string) =>
    get<Order[]>(`/orders?tableId=${encodeURIComponent(tableId)}`),
  getActiveForTable: (tableId: string) =>
    get<Order | null>(`/orders/table/${tableId}/active`),
  place: (payload: PlaceOrderPayload) => post<Order>('/orders', payload),
  addItems: (orderId: string, items: PlaceOrderPayload['items']) =>
    post<Order>(`/orders/${orderId}/items`, { items }),
  cancelItems: (orderId: string, itemIds: string[], reason?: string) =>
    patch<Order>(`/orders/${orderId}/items/cancel`, { itemIds, reason }),
  complete: (orderId: string) => patch<Order>(`/orders/${orderId}/complete`),
  // a waiter asking for a change to an order the kitchen already has
  changes: (status?: 'pending' | 'done' | 'refused', orderId?: string) =>
    get<KotChangeRequest[]>(`/orders/changes/list?${new URLSearchParams({ ...(status ? { status } : {}), ...(orderId ? { orderId } : {}) }).toString()}`),
  requestChange: (orderId: string, body: { orderItemId?: string; kind?: 'cancel' | 'note'; reason: string; note?: string }) =>
    post<KotChangeRequest>(`/orders/${orderId}/change-request`, body),
  decideChange: (requestId: string, decision: 'done' | 'refused', note?: string) =>
    patch<KotChangeRequest>(`/orders/changes/${requestId}/${decision}`, { note }),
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
    orderType?: string;
    complimentary?: boolean;
    complimentaryReason?: string;
    complimentaryItemIds?: string[];
    nonTax?: boolean;
    interstate?: boolean;
    offerIds?: string[];
    couponCodes?: string[];
  }) => post<Bill>('/bills', data),
  /** What the bill would come to, before it is made. */
  quote: (data: Record<string, unknown>) => post<{
    math: BillMathResult;
    offers: { id: string; name: string; discount: number; needsApproval: boolean }[];
    nonTax: boolean; complimentary: boolean;
  }>('/bills/quote', data),
  /** Split by item: each part becomes its own bill. */
  split: (data: Record<string, unknown> & { parts: { orderItemId: string; portion: number }[][] }) => post<Bill[]>('/bills/split', data),
  /** Share one bill between guests. */
  paymentPlan: (id: string, body: { kind: 'equal' | 'percent' | 'amount'; values?: number[]; count?: number }) => post<Bill>(`/bills/${id}/payment-plan`, body),
  clearPaymentPlan: (id: string) => del<Bill>(`/bills/${id}/payment-plan`),
  voidBill: (id: string, reason: string) => post<Bill>(`/bills/${id}/void`, { reason }),
  reissue: (id: string, reason: string) => post<Bill>(`/bills/${id}/reissue`, { reason }),
  print: (id: string, reprint?: boolean) =>
    post(`/bills/${id}/print${reprint ? '?reprint=true' : ''}`),
};

// ─── Payments ─────────────────────────────────────────────────────────────────

export const payments = {
  listByBill: (billId: string) => get<Payment[]>(`/payments/bill/${billId}`),
  create: (billId: string, data: { amount: number; method: string; upiRef?: string }) =>
    post<Payment>(`/payments/bill/${billId}`, data),
  confirm: (paymentId: string, upiRef?: string) =>
    post<Payment>(`/payments/${paymentId}/confirm`, { upiRef }),
  getUpiQr: (billId: string, amountPaise: number) =>
    get<{ qrDataUrl: string; upiUrl: string; upiId: string; which: 'primary' | 'backup'; autoConfirm: boolean }>(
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

// ─── First-run wizard, backups and updates ────────────────────────────────────

export interface SetupInfo {
  version: string; installed: boolean; needsSetup: boolean; restaurantName: string; port: number;
  addresses: string[]; urls: { admin: string; pos: string; waiter: string; kitchen: string }; waiterQr: string;
  /** 'cloud' when this server is the cloud, 'local' for the billing PC */
  role?: 'cloud' | 'local';
  /** the cloud's very first login (default PIN) also needs the setup key from Render */
  setupKeyRequired?: boolean;
  /** how many digits a PIN must have */
  pinLength?: number;
}
export const setupApi = { info: () => get<SetupInfo>('/setup/info') };

export interface BackupInfo { name: string; bytes: number; createdAt: string; kind: 'auto' | 'manual' | 'safety' }
export interface UpdateStatus {
  currentVersion: string; installed: boolean; manifestUrl: string | null; lastCheckAt: string | null; lastCheckError: string | null;
  available: { version: string; notes: string; publishedAt: string } | null; state: string;
  lastResult: { ok: boolean; rolledBack: boolean; from: string; to: string; reason?: string; finishedAt: string } | null;
}
export const system = {
  info: () => get<{ version: string; installed: boolean; dataDir: string; uptimeSeconds: number }>('/system/info'),
  backups: () => get<BackupInfo[]>('/system/backups'),
  backupNow: () => post<BackupInfo>('/system/backups', {}),
  restore: (name: string) => post<{ restarting: boolean; safetyBackup: string }>('/system/backups/restore', { name }),
  update: () => get<UpdateStatus>('/system/update'),
  checkUpdate: () => post<UpdateStatus>('/system/update/check', {}),
  applyUpdate: () => post<{ started: boolean }>('/system/update/apply', {}),
  setUpdateUrl: (manifestUrl: string) => put<UpdateStatus>('/system/update/settings', { manifestUrl }),
};

// ─── Standby copy and print agent ─────────────────────────────────────────────

export interface StandbyStatus {
  role: 'local' | 'cloud'; paired: boolean; cloudUrl: string | null; label: string | null; pairedAt: string | null; paused: boolean;
  lastOkAt: string | null; lastError: string | null; behind: number | null; catchingUp: boolean; pinsLoaded: boolean;
}
export interface AgentStatus { enabled: boolean; lastPollAt: string | null; lastError: string | null; handled: number; waitingToReport: number }
export interface PcStandby { standby: StandbyStatus; agent: AgentStatus }
export interface StandbyDevice { id: string; label: string; createdAt: string; lastSeenAt: string | null; lastAfter: number; revoked: boolean }
export interface AgentSummary {
  printWaiting: number; printCheck: number; whatsappWaiting: number; whatsappCheck: number; oldestWaitingSec: number | null;
  devices: number; agentLastSeenAt: string | null;
}
export const standby = {
  // on the shop PC
  pc: () => get<PcStandby>('/standby-pc'),
  pair: (b: { cloudUrl: string; code: string; secret: string; label?: string; confirmReplace?: boolean }) => post<PcStandby>('/standby-pc/pair', b),
  unpair: () => post<PcStandby>('/standby-pc/unpair', {}),
  pause: (paused: boolean) => post<PcStandby>('/standby-pc/pause', { paused }),
  agent: (enabled: boolean) => post<PcStandby>('/standby-pc/agent', { enabled }),
  syncNow: () => post<{ applied: number; standby: StandbyStatus }>('/standby-pc/sync-now', {}),
  // on the cloud
  makeCode: () => post<{ code: string; expiresAt: string }>('/standby/pairing-codes', {}),
  devices: () => get<StandbyDevice[]>('/standby/devices'),
  removeDevice: (id: string) => del<{ ok: boolean }>(`/standby/devices/${id}`),
  agentSummary: () => get<AgentSummary>('/agent/summary'),
};

// ─── Emergency: conflicts, the shop PC address, outage numbers ────────────────

export interface Conflict {
  id: string; entityType: string; entityId: string; kind: 'edit' | 'table' | 'differs' | 'duplicate'; summary: string; status: string;
  cloudDoc: Record<string, unknown> | null; pcDoc: Record<string, unknown> | null; createdAt: string; resolvedAt: string | null;
}
export interface OutageStats { count: number; totalSeconds: number; longestSeconds: number; since: string }
export const failoverApi = {
  conflicts: (all = false) => get<Conflict[]>(`/conflicts${all ? '?all=1' : ''}`),
  conflictCount: () => get<{ open: number }>('/conflicts/count'),
  resolve: (id: string, choice: 'pc' | 'cloud') => post<{ ok: true }>(`/conflicts/${id}/resolve`, { choice }),
  settings: () => get<{ localUrl: string | null; reportedUrl: string | null }>('/failover/settings'),
  setLocalUrl: (localUrl: string) => post<{ localUrl: string | null; reportedUrl: string | null }>('/failover/settings', { localUrl }),
  stats: () => get<{ last7: OutageStats; last30: OutageStats }>('/failover/stats'),
};

// ─── Billing settings, offers, refunds, day-end money ─────────────────────────

export const billingConfigApi = {
  get: () => get<BillingConfig>('/billing-config'),
  save: <K extends keyof BillingConfig>(part: K, value: BillingConfig[K]) => put<BillingConfig>(`/billing-config/${part}`, { value }),
};

export const brandingApi = {
  get: () => get<BrandingConfig>('/branding'),
  save: <K extends keyof BrandingConfig>(part: K, value: BrandingConfig[K]) => put<BrandingConfig>(`/branding/${part}`, value),
  upiState: () => get<{ upi: BrandingConfig['upi']; failures: number }>('/branding/upi/state'),
  useUpi: (which: 'primary' | 'backup') => post<BrandingConfig['upi']>(`/branding/upi/use/${which}`),
  upiFailed: () => post<{ failures: number; switched: boolean; upi: BrandingConfig['upi'] }>('/branding/upi/failed'),
};

export const offersApi = {
  list: (all = false) => get<Offer[]>(`/offers${all ? '?all=true' : ''}`),
  add: (o: Partial<Offer>) => post<Offer>('/offers', o),
  edit: (id: string, o: Partial<Offer>) => put<Offer>(`/offers/${id}`, o),
  remove: (id: string) => del<{ ok: true }>(`/offers/${id}`),
};

export interface RefundRecord {
  id: string; refundNumber: string; billId: string; billNumber: string; amount: number; mode: string; modeName: string;
  reason: string; isFull: boolean; createdByName: string; approvedByName: string | null; createdAt: string;
  items: { billItemId: string; itemName: string; quantity: number; amount: number }[];
}

export const refundsApi = {
  list: (from?: string, to?: string) => get<RefundRecord[]>(`/refunds?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString()}`),
  forBill: (billId: string) => get<RefundRecord[]>(`/refunds/bill/${billId}`),
  create: (billId: string, body: { items?: { billItemId: string; quantity: number }[]; amount?: number; mode: string; reason: string }) =>
    post<RefundRecord>(`/refunds/bill/${billId}`, body),
};

export interface DayEnd {
  day: string; opening: number;
  modes: { mode: string; name: string; isCash: boolean; taken: number; givenBack: number; spent: number; net: number; counted: number | null; difference: number | null }[];
  bills: { count: number; sales: number; tax: number; discount: number; offers: number; complimentary: number; nonTax: number; voided: number; refunds: number };
  expenses: { total: number; count: number; waiting: number };
  expectedCash: number; countedCash: number | null; difference: number | null;
  closed: boolean; closedAt: string | null; closedByName: string | null; note: string | null;
}

export const cashflowApi = {
  today: () => get<{ day: string }>('/cashflow/today'),
  day: (day: string) => get<DayEnd>(`/cashflow/${day}`),
  setOpening: (day: string, opening: number) => post<DayEnd>(`/cashflow/${day}/opening`, { opening }),
  close: (day: string, counted: Record<string, number>, note?: string) => post<DayEnd>(`/cashflow/${day}/close`, { counted, note }),
};

// ─── Staff, roles, approvals, audit ───────────────────────────────────────────

export const staffApi = {
  list: () => get<StaffMember[]>('/staff'),
  create: (b: { name: string; phone?: string; roleId: string; isWaiter: boolean; pin: string; salary?: Salary | null; overrides?: Grants; staffCode?: string }) => post<StaffMember>('/staff', b),
  update: (id: string, b: { name?: string; phone?: string; roleId?: string; isWaiter?: boolean; overrides?: Grants; staffCode?: string }) => patch<StaffMember>(`/staff/${id}`, b),
  setActive: (id: string, active: boolean) => post<{ ok: true }>(`/staff/${id}/active`, { active }),
  setPin: (id: string, newPin: string) => post<{ ok: true }>(`/staff/${id}/pin`, { newPin }),
  requestSalary: (id: string, b: Salary & { reason: string }) => post<SalaryRequest>(`/staff/${id}/salary-requests`, b),
  salaryRequests: () => get<SalaryRequest[]>('/staff/salary-requests'),
  decideSalary: (id: string, approve: boolean, note?: string) => post<{ ok: true }>(`/staff/salary-requests/${id}/decide`, { approve, note }),
};

export const accessApi = {
  roles: () => get<RoleInfo[]>('/access/roles'),
  addRole: (b: { name: string; grants: Grants; isWaiterDefault?: boolean }) => post<RoleInfo>('/access/roles', b),
  editRole: (id: string, b: { name?: string; grants?: Grants; isWaiterDefault?: boolean }) => patch<RoleInfo>(`/access/roles/${id}`, b),
  removeRole: (id: string) => del<{ ok: true }>(`/access/roles/${id}`),
  rules: () => get<{ rules: ApprovalRules; pinLength: number }>('/access/rules'),
  setRules: (b: { rules?: ApprovalRules; pinLength?: number }) => put<{ rules: ApprovalRules; pinLength: number }>('/access/rules', b),
  audit: (q: { from?: string; to?: string; action?: string } = {}) => get<AuditEntry[]>(`/access/audit?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString()}`),
};

export const approvalsApi = {
  list: () => get<ApprovalRequest[]>('/approvals'),
  one: (id: string) => get<ApprovalRequest>(`/approvals/${id}`),
  approvers: (action: string) => get<{ id: string; name: string }[]>(`/approvals/approvers?action=${encodeURIComponent(action)}`),
  ask: (b: { action: string; method: string; path: string; body: unknown; reason: string }) => post<ApprovalRequest>('/approvals', b),
  decide: (id: string, approve: boolean, note?: string) => post<{ ok: true }>(`/approvals/${id}/decide`, { approve, note }),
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

// ─── Attendance ──────────────────────────────────────────────────────────────

export const attendance = {
  // shift templates
  listTemplates: () => get<ShiftTemplate[]>('/attendance/shift-templates'),
  createTemplate: (data: Partial<ShiftTemplate>) => post<ShiftTemplate>('/attendance/shift-templates', data),

  // shift assignments
  listAssignments: (staffId?: string, date?: string) => {
    let url = '/attendance/shift-assignments';
    const qs: string[] = [];
    if (staffId) qs.push(`staff_id=${encodeURIComponent(staffId)}`);
    if (date) qs.push(`date=${encodeURIComponent(date)}`);
    if (qs.length) url += '?' + qs.join('&');
    return get<ShiftAssignment[]>(url);
  },
  createAssignment: (data: any) => post<ShiftAssignment>('/attendance/shift-assignments', data),

  // locations
  listLocations: () => get<Location[]>('/attendance/locations'),
  createLocation: (data: any) => post<Location>('/attendance/locations', data),
  deleteLocation: (id: string) => del<void>(`/attendance/locations/${id}`),

  // qr codes
  listQRCodes: () => get<QRCode[]>('/attendance/qr-codes'),
  createQRCode: (data: any) => post<QRCode>('/attendance/qr-codes', data),
  revokeQRCode: (id: string) => post<void>(`/attendance/qr-codes/${id}/revoke`, {}),

  // punches
  listPunches: (staffId?: string, from?: string, to?: string) => {
    let url = '/attendance/punches';
    const qs: string[] = [];
    if (staffId) qs.push(`staff_id=${encodeURIComponent(staffId)}`);
    if (from) qs.push(`from=${encodeURIComponent(from)}`);
    if (to) qs.push(`to=${encodeURIComponent(to)}`);
    if (qs.length) url += '?' + qs.join('&');
    return get<Punch[]>(url);
  },
  createPunch: (data: any) => post<Punch>('/attendance/punches', data),

  // overtime
  listOvertime: (staffId?: string, status?: string) => {
    let url = '/attendance/overtime';
    const qs: string[] = [];
    if (staffId) qs.push(`staff_id=${encodeURIComponent(staffId)}`);
    if (status) qs.push(`status=${encodeURIComponent(status)}`);
    if (qs.length) url += '?' + qs.join('&');
    return get<Overtime[]>(url);
  },
  createOvertime: (data: any) => post<Overtime>('/attendance/overtime', data),
  approveOvertime: (id: string) => post<Overtime>(`/attendance/overtime/${id}/approve`, {}),
  overtimeByHours: (staffId: string, from?: string, to?: string) => {
    let url = `/attendance/overtime/hours?staff_id=${encodeURIComponent(staffId)}`;
    if (from) url += `&from=${encodeURIComponent(from)}`;
    if (to) url += `&to=${encodeURIComponent(to)}`;
    return get<{ hours: number; count: number }>(url);
  },
  overtimeByDay: (staffId: string, date: string) =>
    get<{ hours: number; count: number }>(`/attendance/overtime/day?staff_id=${encodeURIComponent(staffId)}&date=${encodeURIComponent(date)}`),

  // leave types
  listLeaveTypes: () => get<LeaveType[]>('/attendance/leave-types'),
  createLeaveType: (data: any) => post<LeaveType>('/attendance/leave-types', data),

  // manual attendance
  listManualAttendance: (staffId?: string) => {
    let url = '/attendance/manual-attendance';
    if (staffId) url += `?staff_id=${encodeURIComponent(staffId)}`;
    return get<ManualAttendance[]>(url);
  },
  createManualAttendance: (data: any) => post<ManualAttendance>('/attendance/manual-attendance', data),

  // alerts
  listAlerts: (staffId?: string, status?: string) => {
    let url = '/attendance/alerts';
    const qs: string[] = [];
    if (staffId) qs.push(`staff_id=${encodeURIComponent(staffId)}`);
    if (status) qs.push(`status=${encodeURIComponent(status)}`);
    if (qs.length) url += '?' + qs.join('&');
    return get<AttendanceAlert[]>(url);
  },
  respondToAlert: (id: string, resolution: 'punch_out' | 'official_work', reason?: string | null) =>
    post<void>(`/attendance/alerts/${id}/respond`, { resolution, reason }),
};

// ─── Aggregator channels (Swiggy / Zomato) ──────────────────────────────────

export const aggregator = {
  // channels
  listChannels: (channel?: AggregatorChannelType) => {
    let url = '/aggregator/channels';
    if (channel) url += `?channel=${encodeURIComponent(channel)}`;
    return get<AggregatorChannel[]>(url);
  },
  getChannel: (id: string) => get<AggregatorChannel>(`/aggregator/channels/${id}`),
  createChannel: (data: any) => post<AggregatorChannel>('/aggregator/channels', data),
  updateChannel: (id: string, data: any) => patch<AggregatorChannel>(`/aggregator/channels/${id}`, data),
  deleteChannel: (id: string) => del<void>(`/aggregator/channels/${id}`),

  // orders
  listOrders: (channel?: AggregatorChannelType) => {
    let url = '/aggregator/orders';
    if (channel) url += `?channel=${encodeURIComponent(channel)}`;
    return get<AggregatorOrder[]>(url);
  },
  getOrder: (id: string) => get<AggregatorOrder>(`/aggregator/orders/${id}`),
  acceptOrder: (id: string) => post<void>(`/aggregator/orders/${id}/accept`, {}),
  rejectOrder: (id: string, reason?: string | null) => post<void>(`/aggregator/orders/${id}/reject`, { reason }),
  cancelOrder: (id: string, reason?: string | null) => post<void>(`/aggregator/orders/${id}/cancel`, { reason }),

  // integration events
  listEvents: (channel?: AggregatorChannelType, processed?: boolean) => {
    let url = '/aggregator/events';
    const qs: string[] = [];
    if (channel) qs.push(`channel=${encodeURIComponent(channel)}`);
    if (processed !== undefined) qs.push(`processed=${processed}`);
    if (qs.length) url += '?' + qs.join('&');
    return get<IntegrationEvent[]>(url);
  },

  // menu channel availability
  listMenuAvailability: (menuItemId?: string) => {
    let url = '/aggregator/menu-availability';
    if (menuItemId) url += `?menu_item_id=${encodeURIComponent(menuItemId)}`;
    return get<MenuChannelAvailability[]>(url);
  },
  setMenuAvailability: (menuItemId: string, channel: AggregatorChannelType, isAvailable: boolean) =>
    post<MenuChannelAvailability>('/aggregator/menu-availability', { menu_item_id: menuItemId, channel, is_available: isAvailable }),
};

// ─── Formatting helpers (paise → display) ─────────────────────────────────────

export function rupeesDisplay(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  return `${neg ? '-' : ''}₹${(abs / 100).toFixed(2)}`;
}

// ─── Phase 4: holds, expenses, reports ────────────────────────────────────────

export const holdsApi = {
  active: () => get<Hold[]>('/holds'),
  history: () => get<Hold[]>('/holds/history'),
  holdTable: (id: string, reason: string, minutes?: number) => post<Hold>(`/holds/table/${id}`, { reason, minutes }),
  liftTable: (id: string) => request<Hold>('DELETE', `/holds/table/${id}`, {}),
  holdService: (id: string, reason: string, minutes?: number) => post<Hold>(`/holds/service/${id}`, { reason, minutes }),
  liftService: (id: string) => request<Hold>('DELETE', `/holds/service/${id}`, {}),
};

export const opsConfigApi = {
  get: () => get<OpsConfig>('/ops-config'),
  save: <K extends keyof OpsConfig>(part: K, value: OpsConfig[K]) => put<OpsConfig>(`/ops-config/${part}`, value),
};

export interface NewExpense { categoryId: string; vendorId?: string | null; amount: number; mode: string; note?: string; photo?: string; day?: string }

export const expensesApi = {
  list: (q: { from?: string; to?: string; status?: string } = {}) =>
    get<Expense[]>(`/expenses?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString()}`),
  one: (id: string) => get<Expense>(`/expenses/${id}`),
  add: (b: NewExpense) => post<Expense>('/expenses', b),
  decide: (id: string, approve: boolean, note?: string) => post<Expense>(`/expenses/${id}/decide`, { approve, note }),
  void: (id: string, reason: string) => post<Expense>(`/expenses/${id}/void`, { reason }),
  recurring: () => get<RecurringExpense[]>('/expenses/recurring'),
  addRecurring: (b: { categoryId: string; vendorId?: string | null; amount: number; mode: string; note?: string; every: string; startDay?: string }) =>
    post<RecurringExpense>('/expenses/recurring', b),
  stopRecurring: (id: string) => post<RecurringExpense>(`/expenses/recurring/${id}/stop`),
};

function reportQuery(f: Partial<ReportFilters>): string {
  return new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
}

export const reportsApi = {
  kinds: () => get<{ id: string; label: string; hint: string }[]>('/reports/kinds'),
  run: (kind: string, f: Partial<ReportFilters>) => get<ReportResult>(`/reports/${kind}?${reportQuery(f)}`),
  /** Downloads a report as a file (the login is sent with the request, so the address itself is no secret). */
  download: async (kind: string, f: Partial<ReportFilters>, format: 'csv' | 'xlsx' | 'pdf'): Promise<void> => {
    const res = await fetch(`${BASE}/reports/${kind}/export?${reportQuery({ ...f, format } as Partial<ReportFilters>)}`, { headers: { Authorization: `Bearer ${getToken() ?? ''}` } });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({ message: res.statusText }))) as { message?: string };
      throw new ApiError(err.message ?? res.statusText, res.status);
    }
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `${kind}.${format}`;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },
};
