/**
 * What the printer actually prints. The bill and the kitchen ticket are checked line by line, because a wrong line on
 * paper is a wrong bill in a customer's hand.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const shared = require(path.join(__dirname, '../../../packages/shared/dist/index.js'));
const {
  buildLines, courseName, upiPayUrl, activeUpi, upiIdProblem,
  DEFAULT_BILL_LAYOUT, DEFAULT_KOT_LAYOUT, DEFAULT_PROFILE, DEFAULT_UPI,
} = shared;

const profile = {
  ...DEFAULT_PROFILE,
  name: 'Sharma Bhojnalaya', address: 'Main Road\nIndore', phone: '9876543210',
  gstin: '23ABCDE1234F1Z5', fssai: '11223344556677', footer: 'Thank you, come again',
};

const billItem = (over = {}) => ({
  id: 'i1', billId: 'b1', orderItemId: 'oi1', itemName: 'Paneer Masala', variantName: null,
  quantity: 2, unitPrice: 20000, lineTotal: 40000, cgstRate: 250, sgstRate: 250,
  cgstAmount: 1000, sgstAmount: 1000, igstAmount: 0, ...over,
});

const bill = (over = {}) => ({
  id: 'b1', billNumber: 'INV-2026-27-0001', orderType: 'dine_in', tableId: 't1', tableName: 'Table 4',
  customerName: null, customerMobile: null, status: 'finalized',
  subtotal: 40000, discountType: 'percent', discountValue: 0, discountAmount: 0, discountNote: null,
  offerDiscount: 0, offerNames: '', packagingAmount: 0, deliveryAmount: 0, serviceChargeAmount: 0,
  cgstAmount: 1000, sgstAmount: 1000, igstAmount: 0, roundOff: 0, grandTotal: 42000,
  complimentary: false, complimentaryAmount: 0, complimentaryReason: null,
  nonTax: false, interstate: false, pricesIncludeTax: false,
  splitGroup: null, splitPart: 1, splitOf: 1, refundedAmount: 0, paymentPlan: null,
  createdAt: '2026-04-01T08:15:00.000Z', items: [billItem()], payments: [], ...over,
});

const shop = (over = {}) => ({
  restaurantName: profile.name, address: profile.address, phone: profile.phone, gstin: profile.gstin,
  upiId: 'shop@okhdfcbank', timezone: 'Asia/Kolkata', profile,
  billLayout: DEFAULT_BILL_LAYOUT, kotLayout: DEFAULT_KOT_LAYOUT, ...over,
});

const textOf = (lines) => lines.filter((l) => l.t === 'text').map((l) => l.text).join('\n');
const images = (lines) => lines.filter((l) => l.t === 'image');

// ─── the bill ────────────────────────────────────────────────────────────────

test('the guest copy prints the shop, the items and the total', () => {
  const doc = { kind: 'bill', shop: shop(), bill: bill(), reprint: false, copy: 'customer' };
  const out = textOf(buildLines(doc, 48, true));
  assert.match(out, /Sharma Bhojnalaya/);
  assert.match(out, /Main Road/);
  assert.match(out, /GSTIN: 23ABCDE1234F1Z5/);
  assert.match(out, /FSSAI: 11223344556677/);
  assert.match(out, /Bill No:\s+INV-2026-27-0001/);
  assert.match(out, /2x Paneer Masala\s+Rs\.400\.00/);
  assert.match(out, /CGST \(2\.5%\):\s+Rs\.10\.00/);
  assert.match(out, /TOTAL:\s+Rs\.420\.00/);
  assert.match(out, /Thank you, come again/);
});

test('the guest copy hides the waiter and the table when the owner switches them off', () => {
  const layout = {
    ...DEFAULT_BILL_LAYOUT,
    customer: { ...DEFAULT_BILL_LAYOUT.customer, show: { ...DEFAULT_BILL_LAYOUT.customer.show, waiter: false, tableName: false, covers: false } },
  };
  const doc = {
    kind: 'bill', shop: shop({ billLayout: layout }), bill: bill(), reprint: false, copy: 'customer',
    extra: { orderTypeName: 'Dine-in', waiterName: 'Ravi', waiterCode: 'R1', covers: 4 },
  };
  const out = textOf(buildLines(doc, 48, true));
  assert.ok(!/Waiter/.test(out), 'the guest copy must not show the waiter');
  assert.ok(!/R1/.test(out), 'the guest copy must not show the waiter code');
  assert.ok(!/Table 4/.test(out), 'the guest copy must not show the table');
});

test('the shop copy shows the waiter code, the table and the number of people', () => {
  const doc = {
    kind: 'bill', shop: shop(), bill: bill(), reprint: false, copy: 'internal',
    extra: { orderTypeName: 'Dine-in', waiterName: 'Ravi', waiterCode: 'R1', covers: 4 },
  };
  const out = textOf(buildLines(doc, 48, true));
  assert.match(out, /Waiter:\s+R1 Ravi/);
  assert.match(out, /Table:\s+Table 4/);
  assert.match(out, /Covers:\s+4/);
});

test('a bill with no tax says so and prints no GST lines', () => {
  const doc = { kind: 'bill', shop: shop(), bill: bill({ nonTax: true, cgstAmount: 0, sgstAmount: 0, grandTotal: 40000 }), reprint: false };
  const out = textOf(buildLines(doc, 48, true));
  assert.match(out, /NOT A TAX INVOICE/);
  assert.ok(!/CGST/.test(out));
});

test('a free bill says there is nothing to pay', () => {
  const doc = { kind: 'bill', shop: shop(), bill: bill({ complimentary: true, complimentaryAmount: 40000, grandTotal: 0 }), reprint: false };
  const out = textOf(buildLines(doc, 48, true));
  assert.match(out, /COMPLIMENTARY - NOTHING TO PAY/);
});

test('a split part says which part it is', () => {
  const doc = { kind: 'bill', shop: shop(), bill: bill({ splitPart: 2, splitOf: 3 }), reprint: false };
  assert.match(textOf(buildLines(doc, 48, true)), /Part 2 of 3/);
});

test('the logo and the UPI QR go on the bill as pictures', () => {
  const png = 'data:image/png;base64,AAAA';
  const doc = {
    kind: 'bill', shop: shop({ profile: { ...profile, logo: png } }), bill: bill(), reprint: false, upiQr: 'data:image/png;base64,BBBB',
  };
  const pics = images(buildLines(doc, 48, true));
  assert.strictEqual(pics.length, 2);
  assert.strictEqual(pics[0].png, png);
  assert.strictEqual(pics[0].dots, DEFAULT_BILL_LAYOUT.logoDots);
  assert.strictEqual(pics[1].alt, 'UPI QR');
});

test('the owner can rename the total and the item heading', () => {
  const layout = { ...DEFAULT_BILL_LAYOUT, totalLabel: 'KUL JOD', itemsHeader: 'Saman' };
  const doc = { kind: 'bill', shop: shop({ billLayout: layout }), bill: bill(), reprint: false };
  const out = textOf(buildLines(doc, 48, true));
  assert.match(out, /KUL JOD:\s+Rs\.420\.00/);
  assert.match(out, /Saman/);
});

test('money prints as Rs. or as the rupee sign, as the printer needs', () => {
  const doc = { kind: 'bill', shop: shop(), bill: bill(), reprint: false };
  assert.match(textOf(buildLines(doc, 48, true)), /Rs\.420\.00/);
  assert.match(textOf(buildLines(doc, 48, false)), /₹420\.00/);
});

// ─── the kitchen ticket ──────────────────────────────────────────────────────

const kot = (over = {}) => ({
  id: 'k1', orderId: 'o1', tableId: 't1', tableName: 'Table 4', waiterName: 'Ravi',
  kotNumber: 17, kotSeries: '', isCancel: false, isUpdate: false, isReprint: false,
  orderType: 'Dine-in', waiterCode: 'R1', covers: 4, reason: null,
  printedAt: null, readyAt: null, createdAt: '2026-04-01T08:15:00.000Z',
  items: [
    { id: 'ki1', kotId: 'k1', orderItemId: 'oi1', itemName: 'Paneer Masala', variantName: 'Full', quantity: 2, instructions: 'Less spicy', course: 2, priority: false, addons: [{ name: 'Extra butter', qty: 1 }] },
    { id: 'ki2', kotId: 'k1', orderItemId: 'oi2', itemName: 'Tomato Soup', variantName: null, quantity: 2, instructions: null, course: 1, priority: true, addons: [] },
  ],
  ...over,
});

test('a new kitchen ticket carries everything a kitchen needs', () => {
  const doc = { kind: 'kot', shop: shop(), kot: kot(), stationName: 'Main kitchen', reprint: false };
  const out = textOf(buildLines(doc, 48, false));
  assert.match(out, /KOT #17/);
  assert.match(out, /Order:\s+Dine-in/);
  assert.match(out, /Table:\s+Table 4/);
  assert.match(out, /Waiter code:\s+R1/);
  assert.match(out, /Covers:\s+4/);
  assert.match(out, /Date:/);
  assert.match(out, /Time:/);
  assert.match(out, /2x Paneer Masala \(Full\)/);
  assert.match(out, /> Less spicy/);
  assert.match(out, /\+ 1x Extra butter/);
});

test('the urgent item comes first and the courses are named', () => {
  const doc = { kind: 'kot', shop: shop(), kot: kot(), stationName: null, reprint: false };
  const out = textOf(buildLines(doc, 48, false));
  const soup = out.indexOf('Tomato Soup');
  const paneer = out.indexOf('Paneer Masala');
  assert.ok(soup < paneer, 'the urgent item must be at the top');
  assert.match(out, /! 2x Tomato Soup/);
  assert.match(out, /-- MAIN COURSE --/);
  assert.strictEqual(courseName(1), 'STARTERS');
  assert.strictEqual(courseName(3), 'SWEET');
});

test('a ticket that adds items says UPDATE KOT, with the reason', () => {
  const doc = { kind: 'kot', shop: shop(), kot: kot({ isUpdate: true, reason: 'Guest asked for more' }), stationName: null, reprint: false };
  const out = textOf(buildLines(doc, 48, false));
  assert.match(out, /=== UPDATE KOT ===/);
  assert.match(out, /THESE ARE EXTRA/);
  assert.match(out, /Reason: Guest asked for more/);
});

test('a ticket that takes items off says CANCEL KOT and do not cook', () => {
  const doc = { kind: 'kot', shop: shop(), kot: kot({ isCancel: true, reason: 'Wrong table' }), stationName: null, reprint: false };
  const out = textOf(buildLines(doc, 48, false));
  assert.match(out, /=== CANCEL KOT ===/);
  assert.match(out, /DO NOT COOK THESE/);
  assert.match(out, /Reason: Wrong table/);
});

test('the owner can rename the words at the top of a kitchen ticket', () => {
  const layout = { ...DEFAULT_KOT_LAYOUT, cancelTitle: 'BAND KARO' };
  const doc = { kind: 'kot', shop: shop({ kotLayout: layout }), kot: kot({ isCancel: true }), stationName: null, reprint: false };
  assert.match(textOf(buildLines(doc, 48, false)), /=== BAND KARO ===/);
});

test('switching a line off keeps it off the kitchen ticket', () => {
  const layout = { ...DEFAULT_KOT_LAYOUT, show: { ...DEFAULT_KOT_LAYOUT.show, waiterCode: false, covers: false } };
  const doc = { kind: 'kot', shop: shop({ kotLayout: layout }), kot: kot(), stationName: null, reprint: false };
  const out = textOf(buildLines(doc, 48, false));
  assert.ok(!/Waiter code/.test(out));
  assert.ok(!/Covers/.test(out));
});

// ─── UPI ─────────────────────────────────────────────────────────────────────

test('the UPI link asks for the exact amount', () => {
  const url = upiPayUrl({ id: 'shop@okhdfcbank', name: 'Sharma Bhojnalaya', amountPaise: 42000, note: 'Bill 1', ref: 'RB-1' });
  assert.match(url, /^upi:\/\/pay\?/);
  assert.match(url, /pa=shop%40okhdfcbank/);
  assert.match(url, /am=420\.00/);
  assert.match(url, /cu=INR/);
});

test('the backup id is used when the owner moves to it', () => {
  const upi = { ...DEFAULT_UPI, enabled: true, primaryId: 'a@okhdfcbank', backupId: 'b@ybl' };
  assert.strictEqual(activeUpi(upi).id, 'a@okhdfcbank');
  assert.strictEqual(activeUpi({ ...upi, active: 'backup' }).id, 'b@ybl');
  // if the chosen one is empty, the other one is used rather than printing no QR at all
  assert.strictEqual(activeUpi({ ...upi, primaryId: '', active: 'primary' }).id, 'b@ybl');
  assert.strictEqual(activeUpi({ ...upi, enabled: false }), null);
});

test('a UPI id that is not name@bank is refused with a plain message', () => {
  assert.strictEqual(upiIdProblem('shop@okhdfcbank'), null);
  assert.ok(upiIdProblem('shop'));
  assert.ok(upiIdProblem('shop@'));
});
