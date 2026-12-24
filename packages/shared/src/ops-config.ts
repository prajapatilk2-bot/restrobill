/**
 * Phase 4 settings: holding tables and services, expenses, and reports. Every part is a setting in Admin with an on/off
 * switch and a sensible default; the code has no fixed lists.
 */

// ─── Holds ────────────────────────────────────────────────────────────────────

export interface HoldRules {
  /** may a table be held (kept back, no orders taken) */
  tables: boolean;
  /** may a whole service (takeaway, delivery, Swiggy, Zomato…) be put on hold */
  services: boolean;
  /** quick reasons to pick from (the person may also type their own) */
  reasons: string[];
  /** a hold lifts itself after this many minutes when the person does not choose a time (0 = it stays until lifted) */
  autoReleaseMinutes: number;
  /** a reason must be given */
  reasonRequired: boolean;
}

export const DEFAULT_HOLD_RULES: HoldRules = {
  tables: true,
  services: true,
  reasons: ['Reserved for a guest', 'Being cleaned', 'Out of order', 'Kitchen is full', 'Rider not available'],
  autoReleaseMinutes: 0,
  reasonRequired: true,
};

export interface Hold {
  id: string;
  kind: 'table' | 'service';
  targetId: string;
  targetName: string;
  reason: string;
  heldBy: string;
  heldByName: string;
  heldAt: string;
  /** when it lifts by itself (null = when somebody lifts it) */
  releaseAt: string | null;
  /** 'active' now; 'released' when lifted by a person; 'expired' when its time ran out */
  status: 'active' | 'released' | 'expired';
  releasedBy: string | null;
  releasedByName: string | null;
  releasedAt: string | null;
}

// ─── Expenses ─────────────────────────────────────────────────────────────────

export interface ExpenseCategory { id: string; name: string; hindiName: string; enabled: boolean }
export interface ExpenseVendor { id: string; name: string; phone: string; enabled: boolean }

export interface ExpenseConfig {
  enabled: boolean;
  categories: ExpenseCategory[];
  vendors: ExpenseVendor[];
  /** an expense above this amount (paise) waits for somebody with "approve expenses" (0 = never) */
  approveAbove: number;
  /** a photo of the bill is needed above this amount (paise) (0 = never) */
  photoAbove: number;
  /** a note must be written */
  noteRequired: boolean;
  /** may repeating expenses (rent, salary, gas) be set up */
  recurringEnabled: boolean;
}

export const DEFAULT_EXPENSE_CATEGORIES: ExpenseCategory[] = [
  { id: 'groceries', name: 'Groceries', hindiName: 'किराना', enabled: true },
  { id: 'vegetables', name: 'Vegetables and fruit', hindiName: 'सब्ज़ी', enabled: true },
  { id: 'milk', name: 'Milk and dairy', hindiName: 'दूध', enabled: true },
  { id: 'gas', name: 'Gas and fuel', hindiName: 'गैस', enabled: true },
  { id: 'rent', name: 'Rent', hindiName: 'किराया', enabled: true },
  { id: 'electricity', name: 'Electricity and water', hindiName: 'बिजली', enabled: true },
  { id: 'salary', name: 'Salary and wages', hindiName: 'वेतन', enabled: true },
  { id: 'repairs', name: 'Repairs', hindiName: 'मरम्मत', enabled: true },
  { id: 'cleaning', name: 'Cleaning', hindiName: 'सफाई', enabled: true },
  { id: 'other', name: 'Other', hindiName: 'अन्य', enabled: true },
];

export const DEFAULT_EXPENSE_CONFIG: ExpenseConfig = {
  enabled: true,
  categories: DEFAULT_EXPENSE_CATEGORIES,
  vendors: [],
  approveAbove: 500000, // ₹5000
  photoAbove: 0,
  noteRequired: false,
  recurringEnabled: true,
};

export type RecurringEvery = 'daily' | 'weekly' | 'monthly';

export interface Expense {
  id: string;
  /** the day it belongs to, in the shop's own time: 2026-04-01 */
  day: string;
  categoryId: string;
  categoryName: string;
  vendorId: string | null;
  vendorName: string | null;
  amount: number;
  /** the payment mode it was paid with (cash comes out of the drawer) */
  mode: string;
  modeName: string;
  note: string;
  /** a picture of the bill, as a small data URL (empty when none) */
  hasPhoto: boolean;
  photo?: string;
  status: 'approved' | 'pending' | 'rejected';
  createdBy: string;
  createdByName: string;
  createdAt: string;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  recurringId: string | null;
  voided: boolean;
  voidReason: string | null;
  voidedByName: string | null;
  voidedAt: string | null;
}

export interface RecurringExpense {
  id: string;
  categoryId: string;
  categoryName: string;
  vendorId: string | null;
  vendorName: string | null;
  amount: number;
  mode: string;
  note: string;
  every: RecurringEvery;
  /** the next day an expense will be made */
  nextDay: string;
  status: 'active' | 'stopped';
  createdByName: string;
  createdAt: string;
}

// ─── Reports ──────────────────────────────────────────────────────────────────

export interface ReportRules {
  /** a person is flagged on "Discounts, voids and refunds" when these are more than this share of their sales (basis points) */
  misuseWarnBps: number;
}

export const DEFAULT_REPORT_RULES: ReportRules = { misuseWarnBps: 1000 }; // 10%

export interface ReportKind {
  id: string;
  label: string;
  hint: string;
  /** the permission needed to see it */
  perm: string;
}

/** The reports, each limited by its own permission. */
export const REPORT_KINDS: readonly ReportKind[] = [
  { id: 'sales-by-day', label: 'Sales by day', hint: 'Bills, discounts, tax and money given back for each day.', perm: 'reports.sales' },
  { id: 'sales-by-item', label: 'Sales by item', hint: 'How many of each dish were sold and for how much.', perm: 'reports.sales' },
  { id: 'sales-by-category', label: 'Sales by category', hint: 'Starters, main course, drinks… what each group brought in.', perm: 'reports.sales' },
  { id: 'sales-by-staff', label: 'Sales by staff', hint: 'Who made how many bills and for how much.', perm: 'reports.staff' },
  { id: 'sales-by-order-type', label: 'Sales by kind of order', hint: 'Dine-in, takeaway, delivery… each on its own.', perm: 'reports.sales' },
  { id: 'sales-by-payment', label: 'Sales by payment mode', hint: 'Cash, UPI, card… money taken and given back.', perm: 'reports.sales' },
  { id: 'sales-by-tax', label: 'Sales by tax rate', hint: 'Taxable amount and tax at each rate.', perm: 'reports.gst' },
  { id: 'menu-performance', label: 'Menu performance', hint: 'Best sellers, slow sellers, and dishes that did not sell at all.', perm: 'reports.menu' },
  { id: 'staff-risk', label: 'Discounts, voids and refunds by staff', hint: 'Who gave discounts, free food, voided bills or gave money back.', perm: 'reports.staff' },
  { id: 'cashflow', label: 'Money by payment mode', hint: 'What came in, what went back out and what was spent, for each mode.', perm: 'reports.cashflow' },
  { id: 'expenses', label: 'Expenses', hint: 'Money spent, by category, vendor or day.', perm: 'reports.expenses' },
  { id: 'gst-summary', label: 'GST summary', hint: 'Tax collected, ready for your accountant. Credit notes are taken off.', perm: 'reports.gst' },
  { id: 'non-tax-bills', label: 'Bills with no tax', hint: 'Every bill made without tax, with who made it.', perm: 'reports.nonTax' },
  { id: 'staff-monthly', label: 'Monthly staff report', hint: 'Working days, hours, late, early exit, overtime, leaves and approvals per staff member.', perm: 'reports.staff' },
];

export interface ReportFilters {
  /** first day (2026-04-01), inclusive */
  from: string;
  /** last day, inclusive */
  to: string;
  /** where the bills were made: '' = everywhere, 'main' = the main server / cloud, 'shop-pc' = the shop PC in an emergency */
  source?: '' | 'main' | 'shop-pc';
  /** used by the expenses report: group by 'category' | 'vendor' | 'day' */
  groupBy?: string;
}

export interface ReportColumn {
  key: string;
  label: string;
  /** how to show and add the numbers up */
  kind: 'text' | 'int' | 'money' | 'percent';
  /** the total row adds this column up */
  total?: boolean;
}

export interface ReportResult {
  kind: string;
  title: string;
  from: string;
  to: string;
  source: string;
  columns: ReportColumn[];
  rows: Record<string, string | number>[];
  /** the total row (only the columns that add up) */
  totals: Record<string, string | number>;
  /** plain notes under the table (what is counted, what is not) */
  notes: string[];
  generatedAt: string;
}

export const OPS_CONFIG_KEYS = {
  holds: 'ops.holds',
  expenses: 'ops.expenses',
  reports: 'ops.reports',
} as const;

export interface OpsConfig {
  holds: HoldRules;
  expenses: ExpenseConfig;
  reports: ReportRules;
}

export const DEFAULT_OPS: OpsConfig = {
  holds: DEFAULT_HOLD_RULES,
  expenses: DEFAULT_EXPENSE_CONFIG,
  reports: DEFAULT_REPORT_RULES,
};
