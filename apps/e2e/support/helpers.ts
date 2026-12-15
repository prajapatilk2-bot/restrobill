import { expect, type Page, type Browser, type BrowserContext } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const CONTROL = 'http://127.0.0.1:9101';

// ─── Fake network printer (TCP 9100) ─────────────────────────────────────────

export interface PrintedJob { id: number; at: string; text: string }

export const printer = {
  async jobs(): Promise<PrintedJob[]> {
    return (await fetch(`${CONTROL}/jobs`)).json() as Promise<PrintedJob[]>;
  },
  async history(): Promise<PrintedJob[]> {
    return (await fetch(`${CONTROL}/history`)).json() as Promise<PrintedJob[]>;
  },
  async reset(): Promise<void> { await fetch(`${CONTROL}/reset`, { method: 'POST' }); },
  async offline(): Promise<void> { await fetch(`${CONTROL}/offline`, { method: 'POST' }); },
  async online(): Promise<void> { await fetch(`${CONTROL}/online`, { method: 'POST' }); },

  /** Wait until a printed ticket matching the test appears on the fake printer's "paper". */
  async waitFor(what: string, match: (text: string) => boolean, timeoutMs = 20_000): Promise<PrintedJob> {
    let found: PrintedJob | undefined;
    await expect.poll(async () => {
      found = (await this.jobs()).find((j) => match(j.text));
      return !!found;
    }, { message: `printer should print: ${what}`, timeout: timeoutMs, intervals: [300] }).toBe(true);
    return found!;
  },

  /** All KOT numbers printed so far (original KOTs only, not reprints), in print order. */
  async kotNumbers(): Promise<number[]> {
    return (await this.history())
      .filter((j) => /--- KOT ---|CANCEL KOT/.test(j.text) && !/REPRINT/.test(j.text))
      .map((j) => Number(/KOT #(\d+)/.exec(j.text)?.[1]));
  },
};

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
