import { expect, type Page, type Browser, type BrowserContext } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const CONTROL = 'http://127.0.0.1:9101';

// ─── Fake network printers (printer A: TCP 9100, printer B: TCP 9102) ─────────

export interface PrintedJob {
  id: number; at: string; text: string;
  /** the ticket was sent as a picture (GS v 0) */
  raster: boolean; rasterRows: number;
  /** the paper-cut command was received */
  cut: boolean; bytes: number;
}

export function createPrinter(controlPort: number) {
  const CONTROL = `http://127.0.0.1:${controlPort}`;
  const self = {
    async jobs(): Promise<PrintedJob[]> { return (await fetch(`${CONTROL}/jobs`)).json() as Promise<PrintedJob[]>; },
    async history(): Promise<PrintedJob[]> { return (await fetch(`${CONTROL}/history`)).json() as Promise<PrintedJob[]>; },
    async reset(): Promise<void> { await fetch(`${CONTROL}/reset`, { method: 'POST' }); },
    async offline(): Promise<void> { await fetch(`${CONTROL}/offline`, { method: 'POST' }); },
    async online(): Promise<void> { await fetch(`${CONTROL}/online`, { method: 'POST' }); },

    /** Wait until a printed ticket matching the test appears on the fake printer's "paper". */
    async waitFor(what: string, match: (text: string, job: PrintedJob) => boolean, timeoutMs = 20_000): Promise<PrintedJob> {
      let found: PrintedJob | undefined;
      await expect.poll(async () => {
        found = (await self.jobs()).find((j) => match(j.text, j));
        return !!found;
      }, { message: `printer should print: ${what}`, timeout: timeoutMs, intervals: [300] }).toBe(true);
      return found!;
    },

    /** Everything that came out of this printer containing some text (never cleared). */
    async everPrinted(match: (text: string) => boolean): Promise<PrintedJob[]> {
      return (await self.history()).filter((j) => match(j.text));
    },

    /** All KOT numbers printed so far (original KOTs only, not reprints), in print order. */
    async kotNumbers(): Promise<number[]> {
      return (await self.history())
        .filter((j) => /--- KOT ---|UPDATE KOT|CANCEL KOT/.test(j.text) && !/REPRINT/.test(j.text))
        .map((j) => Number(/KOT #(\d+)/.exec(j.text)?.[1]));
    },
  };
  return self;
}

export const printer = createPrinter(9101);
export const printerB = createPrinter(9103);

// ─── Money helpers (same rules as the server: paise, GST on discounted amount, round to rupee) ───

export const rs = (paise: number): string => `₹${(paise / 100).toFixed(2)}`;

export function billTotal(subtotalPaise: number, discountPaise = 0, cgstBps = 250, sgstBps = 250): number {
  const taxable = subtotalPaise - discountPaise;
  const pre = taxable + Math.round((taxable * cgstBps) / 10000) + Math.round((taxable * sgstBps) / 10000);
  return Math.round(pre / 100) * 100;
}

// ─── Logging in through the screen ───────────────────────────────────────────

export async function login(page: Page, app: 'admin' | 'pos' | 'waiter', name: string, pin: string): Promise<void> {
  await page.goto(`/${app}/login`);
  await page.getByRole('button', { name: 'Load Staff List' }).click();
  const select = page.locator('select').first();
  await expect(select).toBeVisible();
  const option = select.locator('option', { hasText: new RegExp(`^${name} \\(`) });
  await select.selectOption({ value: (await option.first().getAttribute('value'))! });
  await page.getByPlaceholder('Enter PIN').fill(pin);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
  // wait until the screen has really logged in (token saved) before the test moves on
  await page.waitForFunction(() => !!localStorage.getItem('token'));
  await expect(page).not.toHaveURL(/\/login/);
}

export async function newSession(browser: Browser, app: 'admin' | 'pos' | 'waiter', name: string, pin: string)
  : Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({ viewport: app === 'waiter' ? { width: 400, height: 800 } : { width: 1280, height: 900 } });
  const page = await context.newPage();
  await login(page, app, name, pin);
  return { page, context };
}

// ─── Waiter ordering through the screen ──────────────────────────────────────

/** Waiter app: open a table, add items by name (qty each) and send the order. */
export async function waiterOrder(page: Page, table: string, items: { name: string; qty: number }[]): Promise<void> {
  await page.goto('/waiter');
  await page.getByRole('button', { name: new RegExp(`^${table}\\b`) }).click();
  for (const it of items) {
    const row = page.locator('div.bg-white.border.rounded-lg').filter({ hasText: it.name }).first();
    await row.getByRole('button', { name: 'ADD' }).click();
    for (let i = 1; i < it.qty; i++) await row.getByRole('button', { name: '+', exact: true }).click();
  }
  await page.getByRole('button', { name: /^Send Order/ }).click();
  await expect(page.getByText('Order sent to kitchen!')).toBeVisible();
}

// ─── Server log (written by support/start-server.js) ─────────────────────────

export function serverLog(): string {
  const f = path.join(__dirname, 'server.log');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
}

// ─── Printer Setup screen helpers (Admin → Printers) ─────────────────────────

export interface SlotInput {
  connection?: 'network' | 'windows' | 'serial' | 'browser' | 'screen';
  host?: string; port?: number; paper?: '58' | '80' | 'a4';
  style?: 'text' | 'picture'; rupeeAsRs?: boolean; auto?: boolean;
}

export async function openPrinterSetup(page: Page): Promise<void> {
  await page.goto('/admin/printers');
  await expect(page.getByRole('heading', { name: 'Printer Setup' })).toBeVisible();
  await expect(page.getByTestId('kitchen-connection')).toBeVisible();
}

export async function fillSlot(page: Page, id: string, o: SlotInput): Promise<void> {
  if (o.connection) await page.getByTestId(`${id}-connection`).selectOption(o.connection);
  if (o.host !== undefined) await page.getByTestId(`${id}-host`).fill(o.host);
  if (o.port !== undefined) await page.getByTestId(`${id}-port`).fill(String(o.port));
  if (o.paper) await page.getByTestId(`${id}-paper`).selectOption(o.paper);
  if (o.style) await page.getByTestId(`${id}-style-${o.style}`).check();
  if (o.rupeeAsRs !== undefined) await page.getByTestId(`${id}-rs`).setChecked(o.rupeeAsRs);
  if (o.auto !== undefined) await page.getByTestId(`${id}-auto`).setChecked(o.auto);
}

export async function savePrinters(page: Page): Promise<void> {
  await page.getByTestId('save-printers').click();
  await expect(page.getByText('Printer setup saved').last()).toBeVisible();
}

/** Put the printers back to "one network printer (A), 80 mm, normal text" – the starting point of every printer test. */
export async function resetPrintersToBaseline(page: Page): Promise<void> {
  await openPrinterSetup(page);
  await page.getByTestId('same-for-both').setChecked(true);
  await fillSlot(page, 'kitchen', { connection: 'network', host: '127.0.0.1', port: 9100, paper: '80', style: 'text', rupeeAsRs: true });
  // remove any stations
  while (await page.getByTestId('station-card-0').count()) {
    await page.getByTestId('station-card-0').getByRole('button', { name: 'Remove' }).click();
  }
  await savePrinters(page);
}

/** Run at the start of a spec file so one spec never depends on how the previous one ended. */
export async function baselineBeforeAll(browser: Browser): Promise<void> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, 'admin', 'Admin', '482115');
  await resetPrintersToBaseline(page);
  await printer.reset();
  await printerB.reset();
  await ctx.close();
}

/**
 * True when the server under test runs as the CLOUD (RESTROBILL_ROLE=cloud). The cloud has no printer to reach: tickets for real
 * printers go to the agent on the shop PC. Specs that need paper coming out of a printer are skipped there; the three-part
 * tests in apps/server/test (cloud + shop PC + fake printer) cover printing through the agent.
 */
export const CLOUD = process.env.RESTROBILL_ROLE === 'cloud';

/** On the cloud: the kitchen tickets that exist and are waiting for the shop PC's agent (nothing prints on the cloud itself). */
export async function cloudKotJobs(request: import('@playwright/test').APIRequestContext): Promise<{ status: string; type: string }[]> {
  const users = (await (await request.get('/api/auth/users')).json()) as { id: string; role: string }[];
  const admin = users.find((u) => u.role === 'admin')!;
  const login = (await (await request.post('/api/auth/login', { data: { userId: admin.id, pin: '482115' } })).json()) as { token: string };
  const jobs = (await (await request.get('/api/print/jobs', { headers: { authorization: `Bearer ${login.token}` } })).json()) as { status: string; type: string }[];
  return jobs.filter((j) => j.type === 'kot');
}
