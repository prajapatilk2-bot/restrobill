/**
 * Stage D in a real browser: the cloud dies in the middle of "Send Order", the waiter's screen moves to the shop PC by
 * itself, the order is made there once, and when the cloud is back everything is handed over and the screen returns.
 *
 * Three real parts, started here: the cloud (PostgreSQL), the shop PC (SQLite), a fake network printer.
 * Honest limits: everything runs on one machine over plain http. A real phone, real Wi-Fi, the real https -> http move from
 * Render to a shop PC, and a real Render wake-up are NOT tested here.
 */
import { test, expect, type Page } from '@playwright/test';
import * as crypto from 'crypto';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const rig = require('../../server/test/rig.js');
const { Cloud, Pc, FakePrinter, PEPPER, waitFor } = rig;

test.skip(!process.env.TEST_DATABASE_URL, 'needs TEST_DATABASE_URL (a PostgreSQL these tests may fill)');

const TIMING = { FAILOVER_AFTER_SEC: '4', FAILOVER_HEALTHY_SEC: '5' };

async function uiLogin(page: Page, base: string, name: string, pin: string): Promise<void> {
  await page.goto(`${base}/waiter/login`);
  await page.getByRole('button', { name: 'Load Staff List' }).click();
  const select = page.locator('select').first();
  await expect(select).toBeVisible();
  const option = select.locator('option', { hasText: new RegExp(`^${name} \\(`) });
  await select.selectOption({ value: (await option.first().getAttribute('value'))! });
  await page.getByPlaceholder('Enter PIN').fill(pin);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
  await page.waitForFunction(() => !!localStorage.getItem('token'));
}

/** A shop: cloud with staff, a table and a dish; a paired PC printing on the fake printer; the PC address set on the cloud. */
async function shop() {
  const printer = await new FakePrinter().start();
  const cloud = new Cloud({ env: TIMING });
  await cloud.start();
  const a0 = await cloud.adminToken('0000');
  await cloud.api('PATCH', '/api/auth/me/pin', { newPin: '482115' }, a0.token);
  const token = (await cloud.adminToken('482115')).token;
  const waiter = (await cloud.api('POST', '/api/auth/users', { name: 'Ravi', role: 'waiter', pin: '111111' }, token)).body;
  const table = (await cloud.api('POST', '/api/tables', { name: 'T1', capacity: 4 }, token)).body;
  const cat = (await cloud.api('POST', '/api/menu/categories', { name: 'Breads' }, token)).body;
  await cloud.api('POST', '/api/menu/items', { categoryId: cat.id, name: 'Butter Naan', basePrice: 6000, isVeg: true, cgstRate: 2.5, sgstRate: 2.5 }, token);

  const pc = new Pc({ env: { ...TIMING, STANDBY_MAX_BACKOFF_MS: '1000' } });
  await pc.start();
  const code = (await cloud.api('POST', '/api/standby/pairing-codes', null, token)).body.code;
  const pcT0 = (await pc.adminToken('0000')).token;
  const paired = await pc.api('POST', '/api/standby-pc/pair', { cloudUrl: cloud.url(''), code, secret: PEPPER, label: 'Counter PC' }, pcT0);
  expect(paired.status, JSON.stringify(paired.body)).toBeLessThan(300);
  const pcAdmin = await waitFor(async () => {
    const r = await pc.api('POST', '/api/auth/login', { userId: a0.adminId, pin: '482115' });
    return r.status < 300 ? r.body.token : null;
  }, 'the copy on the PC', 30_000);
  const slot = { connection: 'network', host: '127.0.0.1', port: printer.port, windowsPrinter: '', comPort: '', baudRate: 9600, paper: '80', autoBrowserPrint: false, printStyle: 'text', rupeeAsRs: true, codePage: 0 };
  await pc.api('PUT', '/api/print/setup', { sameForBoth: true, kitchen: slot, bill: { ...slot }, stations: [] }, pcAdmin);
  await waitFor(async () => (await pc.api('GET', '/api/menu/items', null, pcAdmin)).body?.some?.((i: { name: string }) => i.name === 'Butter Naan'), 'the menu on the PC');
  // where the screens go in an emergency (the owner sets it once on the cloud)
  await cloud.api('POST', '/api/failover/settings', { localUrl: pc.url('') }, token);
  return { printer, cloud, pc, token, waiter, table, adminId: a0.adminId as string, stop: async () => { await cloud.stop(); await pc.stop(); printer.stop(); } };
}

test('the cloud dies in the middle of "Send Order": the screen moves to the shop PC, the order is made ONCE, and it comes back', async ({ page }) => {
  const s = await shop();
  try {
    await uiLogin(page, s.cloud.url(''), 'Ravi', '111111');
    await expect(page.getByTestId('status-light')).toHaveAttribute('data-mode', 'ok');
    await expect(page.getByTestId('status-light')).toHaveText(/Cloud/);

    await page.getByRole('button', { name: /^T1\b/ }).click();
    const row = page.locator('div.bg-white.border.rounded-lg').filter({ hasText: 'Butter Naan' }).first();
    await row.getByRole('button', { name: 'ADD' }).click();
    await row.getByRole('button', { name: '+', exact: true }).click();

    // The cloud dies while "Send Order" is on its way.
    let keySent = '';
    await page.route('**/api/orders', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      keySent = (JSON.parse(route.request().postData() ?? '{}') as { idempotencyKey: string }).idempotencyKey;
      await s.cloud.stop();
      await route.abort('connectionfailed');
    }, { times: 1 });
    await page.getByRole('button', { name: /^Send Order/ }).click();

    // nothing is lost: the order waits on the phone, and the waiter is told not to take it again
    await expect(page.getByText(/Saved on this phone/)).toBeVisible();
    await expect(page.getByTestId('queue-banner')).toContainText('1 order');
    expect(keySent).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.getByTestId('waking-bar')).toBeVisible();

    // after the set time the screen moves to the shop PC BY ITSELF
    await page.waitForURL((u) => u.origin === new URL(s.pc.url('')).origin, { timeout: 30_000 });
    await expect(page.getByTestId('emergency-bar')).toContainText('EMERGENCY MODE');
    await expect(page.getByTestId('status-light')).toHaveText(/Emergency/);
    // the order came along (it is in this page's own list now)
    await expect(page.getByTestId('queue-banner')).toContainText('1 order');

    // staff log in on the PC with the same PIN (it works with the cloud gone); the waiting order is sent by itself
    await uiLogin(page, s.pc.url(''), 'Ravi', '111111');
    await expect(page.getByTestId('queue-banner')).toHaveCount(0, { timeout: 20_000 });
    const kot = await waitFor(async () => (await s.printer.jobs()).find((j: { text: string }) => /KOT #L1\b/.test(j.text)), 'KOT #L1 printed by the shop PC');
    expect(kot.text).toContain('2x Butter Naan');
    expect(kot.text).toMatch(/Table:\s+T1/);

    // the order on the PC has the identity the waiter's phone gave it
    const pcAdminTok = (await s.pc.api('POST', '/api/auth/login', { userId: s.adminId, pin: '482115' })).body.token;
    const pcOrders = (await s.pc.api('GET', '/api/orders', null, pcAdminTok)).body as { idempotencyKey: string }[];
    expect(pcOrders.filter((o) => o.idempotencyKey === keySent)).toHaveLength(1);

    // ── the cloud comes back ──
    await s.cloud.start();
    await expect(page.getByTestId('emergency-bar')).toContainText('Cloud is back', { timeout: 40_000 });
    // ...and the screen goes back by itself once everything is handed over
    await page.waitForURL((u) => u.origin === new URL(s.cloud.url('')).origin, { timeout: 60_000 });
    await expect(page.getByTestId('back-on-cloud')).toBeVisible();
    await expect(page.getByTestId('status-light')).toHaveAttribute('data-mode', 'ok', { timeout: 20_000 });

    // exactly ONE order on the cloud, with its L ticket, and nothing for the owner to settle
    const tok = (await s.cloud.adminToken('482115')).token;
    const orders = (await s.cloud.api('GET', '/api/orders', null, tok)).body as { idempotencyKey: string }[];
    expect(orders.filter((o) => o.idempotencyKey === keySent)).toHaveLength(1);
    expect((await s.cloud.api('GET', '/api/conflicts', null, tok)).body).toHaveLength(0);
    // and the kitchen got one ticket, not two
    await page.waitForTimeout(3000);
    expect((await s.printer.history()).filter((j: { text: string }) => /KOT #/.test(j.text))).toHaveLength(1);
  } finally {
    await s.stop();
  }
});

test('a slow cold start shows "Cloud is waking up" and does NOT move the screen or lose anything', async ({ page }) => {
  const s = await shop();
  try {
    await uiLogin(page, s.cloud.url(''), 'Ravi', '111111');
    await expect(page.getByTestId('status-light')).toHaveAttribute('data-mode', 'ok');
    // the cloud is asleep: it holds the request for 9 seconds before answering (longer than the 4 s switch time)
    await page.route('**/api/healthz**', async (route) => {
      await new Promise((r) => setTimeout(r, 9000));
      await route.continue();
    }, { times: 1 });
    await expect(page.getByTestId('waking-bar')).toContainText('Cloud is waking up', { timeout: 15_000 });
    await expect(page.getByTestId('use-local-now')).toBeVisible();
    // it wakes up: back to green, and the screen never left the cloud
    await expect(page.getByTestId('status-light')).toHaveAttribute('data-mode', 'ok', { timeout: 20_000 });
    expect(new URL(page.url()).origin).toBe(new URL(s.cloud.url('')).origin);
    await expect(page.getByTestId('waking-bar')).toHaveCount(0);
  } finally {
    await s.stop();
  }
});

test('"Use local server now" moves the screen to the shop PC at once', async ({ page }) => {
  const s = await shop();
  try {
    await uiLogin(page, s.cloud.url(''), 'Ravi', '111111');
    await page.route('**/api/healthz**', (route) => route.abort('connectionfailed'));
    await expect(page.getByTestId('use-local-now')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('use-local-now').click();
    await page.waitForURL((u) => u.origin === new URL(s.pc.url('')).origin, { timeout: 15_000 });
    await expect(page.getByTestId('emergency-bar')).toBeVisible();
    void crypto;
  } finally {
    await s.stop();
  }
});

test('the owner settles a price changed on the shop PC on the Conflicts screen; "Free or paid?" shows the outage', async ({ page }) => {
  const s = await shop();
  try {
    const pcAdmin = (await s.pc.api('POST', '/api/auth/login', { userId: s.adminId, pin: '482115' })).body.token;
    const items = (await s.pc.api('GET', '/api/menu/items', null, pcAdmin)).body as { id: string; name: string }[];
    const naan = items.find((i) => i.name === 'Butter Naan')!;

    await s.cloud.stop();
    await waitFor(async () => (await s.pc.api('GET', '/api/failover/local')).body.cloudReachable === false, 'the PC to notice the cloud is gone');
    await s.pc.api('PATCH', `/api/menu/items/${naan.id}`, { basePrice: 9000 }, pcAdmin);
    await s.cloud.start();
    await waitFor(async () => { const l = (await s.pc.api('GET', '/api/failover/local')).body; return l.cloudReachable && l.pendingUpload === 0; }, 'the change handed over', 40_000);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(s.cloud.url('/admin/login'));
    await page.getByRole('button', { name: 'Load Staff List' }).click();
    const select = page.locator('select').first();
    await select.selectOption({ value: (await select.locator('option', { hasText: /^Admin \(/ }).first().getAttribute('value'))! });
    await page.getByPlaceholder('Enter PIN').fill('482115');
    await page.getByRole('button', { name: 'Login', exact: true }).click();
    await page.waitForFunction(() => !!localStorage.getItem('token'));

    await page.goto(s.cloud.url('/admin/conflicts'));
    const row = page.getByTestId('conflict-row').first();
    await expect(row).toHaveAttribute('data-kind', 'edit');
    await expect(row).toContainText('Butter Naan');
    await expect(row.getByTestId('cloud-base_price')).toHaveText('₹60.00');
    await expect(row.getByTestId('pc-base_price')).toHaveText('₹90.00');
    await row.getByTestId('use-pc').click();
    await expect(page.getByText("The shop PC's version is used now")).toBeVisible();
    await expect(page.getByTestId('no-conflicts')).toBeVisible();
    const tok = (await s.cloud.adminToken('482115')).token;
    const price = ((await s.cloud.api('GET', '/api/menu/items', null, tok)).body as { name: string; basePrice: number }[]).find((i) => i.name === 'Butter Naan')!.basePrice;
    expect(price).toBe(9000);

    await page.goto(s.cloud.url('/admin/plan'));
    await expect(page.getByTestId('outages-7')).not.toHaveText('0', { timeout: 30_000 });
  } finally {
    await s.stop();
  }
});
