// Printer rendering: the same ticket as normal printer text, as a picture, with and without "Rs.".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildLines, formatMoney } = require('../dist/modules/printing/ticket');
const { linesToEscPos } = require('../dist/modules/printing/escpos');
const { linesToRaster } = require('../dist/modules/printing/raster');
const { validatePrinterSetup, DEFAULT_SLOT } = require('@restrobill/shared');

const shop = { restaurantName: 'Test Cafe', address: '1 Road', phone: '123', gstin: '', upiId: 'a@upi', timezone: 'Asia/Kolkata' };
const bill = {
  id: 'b1', billNumber: 'INV-1', orderId: null, tableId: null, tableName: 'T1', customerName: null, customerMobile: null,
  items: [{ id: 'i', billId: 'b1', orderItemId: null, itemName: 'Masala Dosa', variantName: null, quantity: 2, unitPrice: 10000, cgstRate: 250, sgstRate: 250, cgstAmount: 500, sgstAmount: 500, lineTotal: 20000 }],
  subtotal: 20000, cgstAmount: 500, sgstAmount: 500, serviceChargeAmount: 0, discountAmount: 0, discountType: null, discountValue: 0, discountNote: null,
  roundOff: 0, grandTotal: 21000, status: 'finalized', createdBy: 'u', createdByName: 'U', voidedBy: null, voidReason: null, voidedAt: null,
  reissuedAsBillId: null, createdAt: '2026-03-10T08:00:00.000Z', payments: [],
};
const kot = {
  id: 'k1', orderId: 'o1', tableId: 't', tableName: 'T1', waiterName: 'Ravi', kotNumber: 7, isCancel: false, isReprint: false, printedAt: null, readyAt: null,
  createdAt: '2026-03-10T08:00:00.000Z', items: [{ id: 'x', kotId: 'k1', orderItemId: 'oi', itemName: 'Lassi', variantName: null, quantity: 2, instructions: 'less sugar', addons: [] }],
};
const text = (buf) => buf.toString('utf8').replace(/[\x00-\x09\x0b-\x1f]/g, '');

test('money: "Rs." or the rupee symbol', () => {
  assert.equal(formatMoney(24600, true), 'Rs.246.00');
  assert.equal(formatMoney(24600, false), '₹246.00');
  assert.equal(formatMoney(-2600, true), '-Rs.26.00');
});

test('KOT text: number, table, waiter, items; reprint and cancel are marked', () => {
  const t = text(linesToEscPos(buildLines({ kind: 'kot', shop, kot, stationName: 'Tandoor', reprint: true }, 48, true), { width: 48, codePage: 0 }));
  for (const s of ['*** REPRINT ***', '--- KOT ---', 'KOT #7', 'Station:', 'Tandoor', 'T1', 'Ravi', '2x Lassi', '> less sugar']) assert.ok(t.includes(s), s);
  const c = text(linesToEscPos(buildLines({ kind: 'kot', shop, kot: { ...kot, isCancel: true }, stationName: null, reprint: false }, 48, true), { width: 48, codePage: 0 }));
  assert.ok(c.includes('=== CANCEL KOT ==='));
});

test('bill text: Rs. by default, rupee symbol when switched off; 58 mm lines fit 32 characters', () => {
  const rs = text(linesToEscPos(buildLines({ kind: 'bill', shop, bill, reprint: false }, 48, true), { width: 48, codePage: 0 }));
  assert.match(rs, /TOTAL:\s+Rs\.210\.00/);
  const sym = text(linesToEscPos(buildLines({ kind: 'bill', shop, bill, reprint: false }, 48, false), { width: 48, codePage: 0 }));
  assert.match(sym, /TOTAL:\s+₹210\.00/);
  const narrow = buildLines({ kind: 'bill', shop, bill, reprint: false }, 32, true).filter((l) => l.t === 'text' && l.align !== 'center');
  for (const l of narrow) assert.ok(l.text.length <= 32, `too wide for 58 mm: "${l.text}" (${l.text.length})`);
});

test('code page is sent when set', () => {
  const b = linesToEscPos([{ t: 'text', text: 'x' }], { width: 48, codePage: 19 });
  assert.ok(b.includes(Buffer.from([0x1b, 0x74, 19])));
});

test('picture style: a raster picture (GS v 0), full paper width, cut at the end; contains black dots', () => {
  const lines = buildLines({ kind: 'bill', shop, bill, reprint: false }, 48, false);
  const r = linesToRaster(lines, { dots: 576, chars: 48 });
  assert.equal(r.widthDots, 576);
  assert.ok(r.heightDots > 300);
  const gsv0 = Buffer.from([0x1d, 0x76, 0x30, 0x00, 72, 0]); // 576 dots = 72 bytes per row
  assert.ok(r.bytes.includes(gsv0), 'raster header present');
  assert.ok(r.bytes.subarray(r.bytes.length - 6).equals(Buffer.from([0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x05])), 'ends with feed + cut');
  let dark = 0; for (const b of r.bytes) { for (let k = 0; k < 8; k++) if (b & (1 << k)) dark++; }
  assert.ok(dark > 2000, 'something was drawn');
  const small = linesToRaster(lines, { dots: 384, chars: 32 });
  assert.ok(small.bytes.includes(Buffer.from([0x1d, 0x76, 0x30, 0x00, 48, 0])), '58 mm = 48 bytes per row');
});

test('printer setup: plain-language checks', () => {
  const ok = validatePrinterSetup({ sameForBoth: true, kitchen: { ...DEFAULT_SLOT, host: '192.168.1.50' } });
  assert.equal(ok.ok, true);
  const noHost = validatePrinterSetup({ sameForBoth: true, kitchen: { ...DEFAULT_SLOT } });
  assert.equal(noHost.ok, false); assert.match(noHost.reason, /IP address/);
  const a4net = validatePrinterSetup({ sameForBoth: true, kitchen: { ...DEFAULT_SLOT, host: '1.2.3.4', paper: 'a4' } });
  assert.equal(a4net.ok, false); assert.match(a4net.reason, /A4/);
  const screenBill = validatePrinterSetup({ sameForBoth: true, kitchen: { ...DEFAULT_SLOT, connection: 'screen' } });
  assert.equal(screenBill.ok, false);
  const two = validatePrinterSetup({
    sameForBoth: false, kitchen: { ...DEFAULT_SLOT, connection: 'screen' },
    bill: { ...DEFAULT_SLOT, connection: 'browser', paper: 'a4' },
    stations: [{ name: 'Tandoor', categoryIds: ['c1'], slot: { ...DEFAULT_SLOT, host: '10.0.0.5' } }, { name: 'Drinks', categoryIds: ['c1'], slot: { ...DEFAULT_SLOT, host: '10.0.0.6' } }],
  });
  assert.equal(two.ok, false); assert.match(two.reason, /both/);
});

// ─── Pictures on paper: the shop's logo and the UPI QR ────────────────────────

const { decodePicture, bitmapToEscPos } = require('../dist/modules/printing/picture');

/** A tiny PNG made here, so the test never depends on a file: 4 black dots on white. */
function tinyPng() {
  const zlib = require('node:zlib');
  const crc = (buf) => {
    let c = ~0;
    for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
    return ~c >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, cr]);
  };
  const w = 8, h = 8;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 4);
    for (let x = 0; x < w; x++) {
      const dark = x < w / 2;
      row[1 + x * 4] = dark ? 0 : 255;
      row[2 + x * 4] = dark ? 0 : 255;
      row[3 + x * 4] = dark ? 0 : 255;
      row[4 + x * 4] = 255;
    }
    rows.push(row);
  }
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

test('a picture becomes printer dots, a whole number of bytes wide', async () => {
  const bm = await decodePicture(tinyPng(), 200);
  assert.equal(bm.width % 8, 0);
  assert.equal(bm.width, 200);
  assert.equal(bm.height, 200); // a square picture stays square
  // the left half was black, the right half white
  assert.ok(bm.pixels[10 * bm.width + 10] < 140);
  assert.ok(bm.pixels[10 * bm.width + bm.width - 10] > 140);
});

test('the picture is sent with the raster command, in slabs', async () => {
  const bm = await decodePicture(tinyPng(), 200);
  const bytes = bitmapToEscPos(bm, 'center');
  // GS v 0 appears once per slab of 200 rows
  const gs = bytes.toString('latin1').split('\x1dv0').length - 1;
  assert.equal(gs, 1);
  assert.match(bytes.toString('latin1').slice(0, 3), /\x1ba\x01/); // centred
});

test('a broken picture is left out and the rest of the ticket still prints', async () => {
  assert.equal(await decodePicture('not-a-picture', 200), null);
  const lines = [{ t: 'image', png: 'data:image/png;base64,AAAA', dots: 200 }, { t: 'text', text: 'TOTAL: Rs.10.00' }];
  const out = text(linesToEscPos(lines, { width: 48, codePage: 0, pictures: new Map() }));
  assert.match(out, /TOTAL: Rs\.10\.00/);
});
