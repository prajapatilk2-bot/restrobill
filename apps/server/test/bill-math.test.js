/**
 * The money sums, checked against hand-written numbers. Every amount is paise (whole numbers), so the tests compare
 * exact values — never "about equal".
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const shared = require(path.join(__dirname, '../../../packages/shared/dist/index.js'));
const { calculateBill, applyOffers, offerBlockedReason, emptyOffer, DEFAULT_TAX_CONFIG, DEFAULT_TAX_SLABS } = shared;

const gst5 = DEFAULT_TAX_SLABS.find((s) => s.id === 'gst5');
const line = (over = {}) => ({ quantity: 1, unitPrice: 20000, cgstBps: 250, sgstBps: 250, ...over });
const base = (over = {}) => ({ lines: [line()], tax: DEFAULT_TAX_CONFIG, defaultSlab: gst5, ...over });
const ctx = (over = {}) => ({ lines: [], orderTypeId: 'dine_in', now: new Date('2026-06-01T12:00:00'), ...over });

test('tax on top of the price: ₹200 at 5% GST is ₹210', () => {
  const r = calculateBill(base());
  assert.strictEqual(r.subtotal, 20000);
  assert.strictEqual(r.cgstAmount, 500);
  assert.strictEqual(r.sgstAmount, 500);
  assert.strictEqual(r.grandTotal, 21000);
});

test('prices that already include tax: ₹210 with 5% inside is ₹200 + ₹10', () => {
  const r = calculateBill(base({
    lines: [line({ unitPrice: 21000 })],
    tax: { ...DEFAULT_TAX_CONFIG, pricesIncludeTax: true },
  }));
  assert.strictEqual(r.subtotal, 20000);
  assert.strictEqual(r.cgstAmount, 500);
  assert.strictEqual(r.sgstAmount, 500);
  assert.strictEqual(r.grandTotal, 21000);
});

test('a discount is taken off before tax', () => {
  const r = calculateBill(base({ discountType: 'percent', discountValue: 1000 }));
  assert.strictEqual(r.discountAmount, 2000);
  assert.strictEqual(r.taxableAmount, 18000);
  assert.strictEqual(r.cgstAmount, 450);
  assert.strictEqual(r.grandTotal, 18900);
});

test('packing and delivery are added after tax unless the owner makes them taxable', () => {
  const plain = calculateBill(base({ charges: { packagingFlat: 1000, packagingPerItem: 500, deliveryFlat: 4000 } }));
  assert.strictEqual(plain.packagingAmount, 1500);
  assert.strictEqual(plain.deliveryAmount, 4000);
  assert.strictEqual(plain.cgstAmount, 500, 'tax is only on the food');
  assert.strictEqual(plain.grandTotal, 26500);

  const taxed = calculateBill(base({
    charges: { packagingFlat: 1000, packagingPerItem: 500, deliveryFlat: 4000 },
    tax: { ...DEFAULT_TAX_CONFIG, chargesTaxable: true },
  }));
  assert.strictEqual(taxed.cgstAmount, 500 + Math.round((5500 * gst5.cgstBps) / 10000));
});

test('IGST replaces CGST and SGST for a guest from another state', () => {
  const r = calculateBill(base({ interstate: true, tax: { ...DEFAULT_TAX_CONFIG, igstEnabled: true } }));
  assert.strictEqual(r.cgstAmount, 0);
  assert.strictEqual(r.sgstAmount, 0);
  assert.strictEqual(r.igstAmount, 1000);
  assert.strictEqual(r.grandTotal, 21000);
});

test('a non-tax bill has no tax at all', () => {
  const r = calculateBill(base({ noTax: true }));
  assert.strictEqual(r.totalTax, 0);
  assert.strictEqual(r.grandTotal, 20000);
});

test('a free (complimentary) line costs nothing but is still counted', () => {
  const r = calculateBill(base({ lines: [line(), line({ unitPrice: 8000, complimentary: true })] }));
  assert.strictEqual(r.complimentaryAmount, 8000);
  assert.strictEqual(r.subtotal, 20000);
  assert.strictEqual(r.grandTotal, 21000);
});

test('round-off: nearest, up, down and none', () => {
  const odd = { lines: [line({ unitPrice: 20050 })], defaultSlab: gst5 };
  const nearest = calculateBill({ ...odd, tax: { ...DEFAULT_TAX_CONFIG, roundOff: 'nearest' } });
  assert.strictEqual(nearest.beforeRounding, 21052);
  assert.strictEqual(nearest.grandTotal, 21100);
  assert.strictEqual(nearest.roundOff, 48);
  assert.strictEqual(calculateBill({ ...odd, tax: { ...DEFAULT_TAX_CONFIG, roundOff: 'up' } }).grandTotal, 21100);
  assert.strictEqual(calculateBill({ ...odd, tax: { ...DEFAULT_TAX_CONFIG, roundOff: 'down' } }).grandTotal, 21000);
  assert.strictEqual(calculateBill({ ...odd, tax: { ...DEFAULT_TAX_CONFIG, roundOff: 'none' } }).grandTotal, 21052);
});

test('service charge is a percent of the food, after the discount', () => {
  const r = calculateBill(base({ charges: { serviceChargeBps: 500 }, discountType: 'percent', discountValue: 1000 }));
  assert.strictEqual(r.serviceChargeAmount, 900);
  assert.strictEqual(r.grandTotal, 18000 + 900 + 900);
});

test('percent offer with a limit on how much it can take off', () => {
  const offer = { ...emptyOffer(), id: 'o1', name: '50% off', kind: 'percent', value: 5000, maxDiscount: 5000, enabled: true, autoApply: true };
  const { applied, total } = applyOffers([offer], ctx({ lines: [{ menuItemId: 'i1', categoryId: 'c1', quantity: 2, unitPrice: 20000 }] }), []);
  assert.strictEqual(applied.length, 1);
  assert.strictEqual(total, 5000, 'the limit holds');
});

test('buy one get one free gives back the cheaper portions', () => {
  const offer = { ...emptyOffer(), id: 'o2', name: 'BOGO', kind: 'bogo', buyItemId: 'i1', buyQty: 1, getQty: 1, getDiscountBps: 10000, enabled: true, autoApply: true };
  const { total } = applyOffers([offer], ctx({ lines: [{ menuItemId: 'i1', categoryId: 'c1', quantity: 2, unitPrice: 20000 }] }), []);
  assert.strictEqual(total, 20000);
});

test('an offer outside its hours, days or dates is not used', () => {
  const happy = { ...emptyOffer(), id: 'o3', name: 'Happy hour', kind: 'percent', value: 1000, startTime: '15:00', endTime: '18:00', enabled: true, autoApply: true };
  const withFood = { lines: [{ menuItemId: 'i1', categoryId: 'c1', quantity: 2, unitPrice: 20000 }] };
  assert.ok(offerBlockedReason(happy, ctx(withFood)), 'blocked at noon');
  assert.strictEqual(offerBlockedReason(happy, ctx({ ...withFood, now: new Date('2026-06-01T16:00:00') })), null);
});

test('a coupon offer is used only when the code is typed', () => {
  const coupon = { ...emptyOffer(), id: 'o4', name: 'FEST', kind: 'flat', value: 5000, couponCode: 'FEST', enabled: true, autoApply: false };
  assert.strictEqual(applyOffers([coupon], ctx({ lines: [{ menuItemId: 'i1', categoryId: 'c1', quantity: 2, unitPrice: 20000 }] }), []).applied.length, 0, 'no code typed, no offer');
  const withCode = applyOffers([coupon], ctx({ lines: [{ menuItemId: 'i1', categoryId: 'c1', quantity: 2, unitPrice: 20000 }], couponCodes: ['FEST'] }), []);
  assert.strictEqual(withCode.total, 5000);
});

test('offers that may not be stacked: only the best one is used', () => {
  const a = { ...emptyOffer(), id: 'a', name: 'A', kind: 'flat', value: 3000, enabled: true, autoApply: true, stackable: false };
  const b = { ...emptyOffer(), id: 'b', name: 'B', kind: 'flat', value: 5000, enabled: true, autoApply: true, stackable: false };
  const { applied } = applyOffers([a, b], ctx({ lines: [{ menuItemId: 'i1', categoryId: 'c1', quantity: 2, unitPrice: 20000 }] }), []);
  assert.strictEqual(applied.length, 1);
  assert.strictEqual(applied[0].offer.id, 'b');
});
