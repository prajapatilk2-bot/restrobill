/**
 * Who may do what. One list, used by the server (which enforces it) and by the screens (which only hide what is not
 * allowed). A key that is `ready: false` belongs to a feature that is not built yet: it can be shown, never relied on.
 */
import type { UserRole } from './types';

export interface PermissionDef {
  key: string;
  group: string;
  label: string;
  hint?: string;
  /** this action can carry a limit (percent of the bill in basis points and / or an amount in paise) */
  limits?: ('percent' | 'amount')[];
  ready?: boolean;
}

const d = (key: string, group: string, label: string, extra: Partial<PermissionDef> = {}): PermissionDef => ({ key, group, label, ready: true, ...extra });

export const PERMISSIONS: readonly PermissionDef[] = [
  // ── screens ──
  d('admin.open', 'Screens', 'Open Admin'),
  d('pos.open', 'Screens', 'Open the POS (cashier) screen'),
  d('waiter.app', 'Screens', 'Open the waiter app', { hint: 'Follows the "Is a waiter" switch of the person' }),
  d('kitchen.app', 'Screens', 'Use the kitchen screen (mark a ticket ready)'),
  // ── orders ──
  d('order.take', 'Orders', 'Take orders', { hint: 'Follows the "Is a waiter" switch of the person' }),
  d('order.modifyItem', 'Orders', 'Add items to a running order'),
  d('order.cancelItem', 'Orders', 'Cancel an item that was sent to the kitchen'),
  d('order.complete', 'Orders', 'Close an order'),
  d('kot.reprint', 'Orders', 'Print a kitchen ticket again'),
  // ── billing ──
  d('bill.view', 'Billing', 'See bills'),
  d('bill.create', 'Billing', 'Make a bill'),
  d('bill.discount', 'Billing', 'Give a discount', { limits: ['percent', 'amount'] }),
  d('bill.void', 'Billing', 'Cancel (void) or re-make a bill'),
  d('bill.reprint', 'Billing', 'Print a bill again'),
  d('payment.record', 'Billing', 'Take a payment'),
  d('bill.split', 'Billing', 'Split a bill'),
  d('bill.complimentary', 'Billing', 'Give a bill or item free (complimentary)', { limits: ['amount'] }),
  d('bill.refund', 'Billing', 'Refund', { limits: ['amount'] }),
  d('bill.nonTax', 'Billing', 'Make a non-tax bill'),
  // ── tables ──
  d('table.free', 'Tables', 'Mark a table free'),
  d('table.manage', 'Tables', 'Add, rename and remove tables'),
  d('table.hold', 'Tables', 'Hold a table, or lift the hold'),
  d('service.hold', 'Tables', 'Put a service on hold (takeaway, delivery, Swiggy, Zomato…)'),
  // ── menu ──
  d('menu.edit', 'Menu', 'Edit the menu (names, availability, categories)'),
  d('price.edit', 'Menu', 'Set and change prices and tax'),
  d('offers.manage', 'Menu', 'Manage offers'),
  d('offers.approve', 'Menu', 'Use an offer that needs a manager'),
  // ── money out ──
  d('expenses.add', 'Expenses', 'Add an expense', { limits: ['amount'] }),
  d('expenses.approve', 'Expenses', 'Approve or refuse expenses'),
  d('expenses.manage', 'Expenses', 'Cancel an expense, set up repeating expenses, categories and vendors'),
  // ── inventory ──
  d('inventory.view', 'Inventory', 'See stock, purchases and the day-end inventory report'),
  d('inventory.edit', 'Inventory', 'Add and edit stock items, suppliers and recipes'),
  d('inventory.purchase', 'Inventory', 'Receive purchases and adjust stock on goods in'),
  d('inventory.adjust', 'Inventory', 'Record wastage, counts and manual stock adjustments'),
  d('inventory.report', 'Inventory', 'See the day-end inventory report and low-stock alerts'),
  // ── staff shifts and attendance ──
  d('shifts.view', 'Staff', 'See shifts, rosters and attendance'),
  d('shifts.edit', 'Staff', 'Add and edit shifts, rosters and locations'),
  d('attendance.view', 'Staff', 'See punches and attendance records'),
  d('attendance.edit', 'Staff', 'Add and edit punches and manual attendance'),
  d('attendance.approve', 'Staff', 'Approve or refuse overtime and attendance changes'),
  d('attendance.report', 'Staff', 'See attendance and overtime reports'),
  d('attendance.alerts', 'Staff', 'See and respond to attendance alerts (outside radius)'),
  // ── aggregator channels (Swiggy / Zomato) ──
  d('aggregator.view', 'Staff', 'See aggregator orders and channel status'),
  d('aggregator.edit', 'Staff', 'Add and edit aggregator channels and settings'),
  d('aggregator.order_manage', 'Staff', 'Accept, reject and cancel aggregator orders'),
  // ── reports ──
  d('reports.dashboard', 'Reports', "See today's dashboard"),
  d('reports.cashflow', 'Reports', "See the day's money (cashflow)"),
  d('reports.sales', 'Reports', 'See sales reports (by day, item, category, kind of order, payment mode)'),
  d('reports.menu', 'Reports', 'See how each dish is selling (menu performance)'),
  d('reports.staff', 'Reports', 'See sales by staff and who gave discounts, voids and refunds'),
  d('reports.gst', 'Reports', 'See the tax and GST reports'),
  d('reports.expenses', 'Reports', 'See the expense report'),
  d('reports.nonTax', 'Reports', 'See the bills made with no tax'),
  d('reports.export', 'Reports', 'Download a report (CSV, Excel, PDF)'),
  d('cash.manage', 'Billing', 'Open and close the day (cash counting)'),
  d('audit.view', 'Reports', 'See the audit log (who changed what)'),
  // ── staff ──
  d('staff.manage', 'Staff', 'Add and edit staff, reset PINs'),
  d('roles.manage', 'Staff', 'Edit roles, permissions and approval rules'),
  d('salary.view', 'Staff', 'See salaries'),
  d('salary.request', 'Staff', 'Ask for a salary change'),
  d('salary.approve', 'Staff', 'Approve or reject salary changes'),
  d('approval.give', 'Staff', 'Approve actions of other people (manager PIN)'),
  // ── settings, one key per page ──
  d('settings.general', 'Settings', 'Restaurant, tax and UPI settings'),
  d('settings.printers', 'Settings', 'Printer setup'),
  d('settings.cloud', 'Settings', 'Cloud, shop PC and conflicts'),
  d('settings.system', 'Settings', 'Backups and updates'),
  d('print.queue', 'Settings', 'Print queue: print again, test print'),
  d('whatsapp.send', 'WhatsApp', 'Send bills by WhatsApp'),
  d('whatsapp.manage', 'WhatsApp', 'Connect and disconnect WhatsApp'),
];

export const PERMISSION_KEYS: readonly string[] = PERMISSIONS.map((p) => p.key);
export const permissionDef = (key: string): PermissionDef | undefined => PERMISSIONS.find((p) => p.key === key);

/** null / missing = no limit */
export interface Grant { allow: boolean; maxPercentBps?: number | null; maxAmount?: number | null }
export type Grants = Record<string, Grant>;

/** These follow the "Is a waiter" switch: ON gives them to anybody, OFF takes them away from everybody. */
export const ORDER_TAKING_KEYS: readonly string[] = ['waiter.app', 'order.take'];

export interface RoleTemplate { id: string; name: string; base: UserRole; isWaiter: boolean; grants: Grants }

const only = (...keys: string[]): Grants => Object.fromEntries(keys.map((k) => [k, { allow: true }]));
const allBut = (...keys: string[]): Grants => Object.fromEntries(PERMISSION_KEYS.filter((k) => !keys.includes(k)).map((k) => [k, { allow: true }]));

export const OWNER_ROLE_ID = 'role-owner';

/** The five roles every restaurant starts with. Owner always has everything; the others can be edited. */
export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  { id: OWNER_ROLE_ID, name: 'Owner', base: 'admin', isWaiter: true, grants: allBut() },
  {
    id: 'role-manager', name: 'Manager', base: 'cashier', isWaiter: true,
    grants: {
      ...allBut('roles.manage', 'salary.view', 'salary.approve', 'settings.cloud', 'settings.system', 'bill.nonTax', 'reports.nonTax'),
      'bill.complimentary': { allow: true, maxAmount: 200000 },   // free food up to ₹2000 on one bill
      'bill.refund': { allow: true, maxAmount: 500000 },          // give back up to ₹5000 on one bill
    },
  },
  {
    id: 'role-cashier', name: 'Cashier', base: 'cashier', isWaiter: false,
    grants: {
      ...only('admin.open', 'pos.open', 'kitchen.app', 'order.modifyItem', 'order.cancelItem', 'order.complete', 'kot.reprint', 'bill.view',
        'bill.create', 'bill.void', 'bill.reprint', 'payment.record', 'bill.split', 'table.free', 'menu.edit', 'reports.dashboard',
        'reports.cashflow', 'cash.manage', 'print.queue', 'whatsapp.send', 'expenses.add', 'table.hold', 'service.hold', 'reports.sales'),
      'bill.discount': { allow: true, maxPercentBps: 2000 },
      'inventory.view': { allow: true },
      'attendance.view': { allow: true },
    },
  },
  // A waiter may take an item off an order; whether they may do it once the KITCHEN has it is the owner's rule in
  // Admin -> Kitchen ticket (the waiter, the billing counter, or only with a manager's PIN).
  { id: 'role-waiter', name: 'Waiter', base: 'waiter', isWaiter: true, grants: only('waiter.app', 'order.take', 'order.modifyItem', 'order.cancelItem', 'kitchen.app') },
  { id: 'role-kitchen', name: 'Kitchen', base: 'waiter', isWaiter: false, grants: only('kitchen.app', 'kot.reprint') },
];

/** The role a person gets when they come from the old version that only knew admin / cashier / waiter. */
export const LEGACY_ROLE: Record<UserRole, string> = { admin: OWNER_ROLE_ID, cashier: 'role-cashier', waiter: 'role-waiter' };

/** Role template + the person's own exceptions + the "Is a waiter" switch. */
export function effectiveGrants(role: { id: string; grants: Grants } | null, overrides: Grants, isWaiter: boolean): Grants {
  const out: Grants = {};
  for (const key of PERMISSION_KEYS) {
    let g: Grant = role?.id === OWNER_ROLE_ID ? { allow: true } : role?.grants[key] ?? { allow: false };
    if (role?.id !== OWNER_ROLE_ID && overrides[key]) g = overrides[key];
    if (ORDER_TAKING_KEYS.includes(key)) g = { allow: isWaiter };
    out[key] = g;
  }
  return out;
}

/** Is this amount inside the person's limit? */
export function withinLimit(g: Grant, ctx: { percentBps?: number; amount?: number }): boolean {
  if (!g.allow) return false;
  if (g.maxPercentBps != null && (ctx.percentBps ?? 0) > g.maxPercentBps) return false;
  if (g.maxAmount != null && (ctx.amount ?? 0) > g.maxAmount) return false;
  return true;
}

// ─── Approval rules ──────────────────────────────────────────────────────────

/** none = just do it; pin = a manager types their PIN on this screen; approval = ask, a manager answers from their own screen */
export type ApprovalMode = 'none' | 'pin' | 'approval';
export interface ApprovalRule { mode: ApprovalMode; approver: string }
export type ApprovalRules = Record<string, ApprovalRule>;
export const DEFAULT_APPROVER = 'approval.give';
/** Opening a screen is not something a manager approves each time. */
export const canNeedApproval = (key: string): boolean =>
  !/\.(open|app|view)$|^reports\.|^settings\.|^approval\.|^salary\./.test(key);

export interface SecurityConfig { pinLength: number }
export const DEFAULT_SECURITY: SecurityConfig = { pinLength: 6 };

/** Plain reason why a new PIN is not good, or null when it is fine. */
export function pinProblem(pin: string, length: number): string | null {
  if (!/^\d+$/.test(pin)) return `The PIN must be ${length} digits.`;
  if (/^0+$/.test(pin)) return `Please choose a PIN other than ${pin}.`;
  if (pin.length !== length) return `The PIN must be ${length} digits.`;
  if ('0123456789'.startsWith(pin) || '123456789'.startsWith(pin)) return 'That PIN is too easy to guess. Please choose another one.';
  return null;
}

export type SalaryType = 'monthly' | 'daily' | 'hourly';
export interface Salary { amount: number; type: SalaryType }
export interface SalaryRequest {
  id: string; userId: string; userName: string; oldAmount: number | null; oldType: SalaryType | null; newAmount: number; newType: SalaryType;
  reason: string; status: 'pending' | 'approved' | 'rejected'; requestedBy: string; requestedAt: string; decidedBy: string | null; decidedAt: string | null; note: string | null;
}

export interface RoleInfo { id: string; name: string; base: UserRole; isSystem: boolean; isActive: boolean; isWaiterDefault: boolean; grants: Grants; staffCount: number }

export interface StaffMember {
  id: string; name: string; role: UserRole; phone: string; roleId: string; roleName: string; isWaiter: boolean; isActive: boolean;
  overrides: Grants; createdAt: string;
  /** a short code printed on the KOT, for example "R1" for Ravi */
  staffCode: string;
  /** only present for people who may see salaries */
  salary?: Salary | null;
}

export interface AuditEntry {
  id: string; at: string; userId: string | null; userName: string; action: string; entity: string; entityId: string;
  summary: string; before: unknown; after: unknown; reason: string | null; approvedByName: string | null;
}

export interface ApprovalRequest {
  id: string; action: string; actionLabel: string; summary: string; reason: string; status: 'pending' | 'approved' | 'rejected';
  requestedBy: string; requestedByName: string; createdAt: string; decidedByName: string | null; decidedAt: string | null; note: string | null; usedAt: string | null;
}

/**
 * Permissions added after the first release, with the roles that get them by default. When an older shop updates, its
 * stored roles are topped up with exactly these (once), so a new feature is not locked to everybody but the owner,
 * and anything the owner switched off earlier is never switched back on.
 */
export const LATER_ROLE_KEYS: readonly { id: string; roles: Record<string, Grants> }[] = [
  { id: 'phase3', roles: { 'role-waiter': only('order.cancelItem') } },
  {
    id: 'phase4',
    roles: {
      'role-manager': only('table.hold', 'service.hold', 'expenses.add', 'expenses.approve', 'expenses.manage', 'reports.sales', 'reports.menu',
        'reports.staff', 'reports.gst', 'reports.expenses', 'reports.export'),
      'role-cashier': only('table.hold', 'service.hold', 'reports.sales'),
    },
  },
  {
    id: 'phase5',
    roles: {
      'role-manager': only('inventory.view', 'inventory.edit', 'inventory.purchase', 'inventory.adjust', 'inventory.report'),
      'role-cashier': only('inventory.view'),
    },
  },
  {
    id: 'phase6',
    roles: {
      'role-manager': only('shifts.view', 'shifts.edit', 'attendance.view', 'attendance.edit', 'attendance.approve', 'attendance.report', 'attendance.alerts'),
      'role-cashier': only('attendance.view', 'attendance.alerts'),
    },
  },
  {
    id: 'phase7',
    roles: {
      'role-manager': only('aggregator.view', 'aggregator.edit', 'aggregator.order_manage'),
      'role-cashier': only('aggregator.view'),
      'role-kitchen': only('aggregator.view'),
    },
  },
];
