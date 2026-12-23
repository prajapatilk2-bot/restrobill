/**
 * The report files. A CSV, an Excel file and a PDF are checked from the inside (the bytes), because a file that looks
 * right in a test but will not open on the owner's computer is worse than no file.
 */
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const { toCsv, toXlsx, toPdf, crc32, fileName } = require('../dist/modules/catalog/report-export');

const report = {
  kind: 'sales-by-day', title: 'Sales by day', from: '2026-04-01', to: '2026-04-02', source: 'Everywhere',
  columns: [
    { key: 'day', label: 'Day', kind: 'text' },
    { key: 'bills', label: 'Bills', kind: 'int', total: true },
    { key: 'total', label: 'Bill total', kind: 'money', total: true },
    { key: 'share', label: 'Share', kind: 'percent' },
  ],
  rows: [
    { day: '2026-04-01', bills: 3, total: 123450, share: 12.5 },
    { day: '=2026-04-02', bills: 1, total: 5000, share: 0 },
    { day: 'Tea, "special"', bills: 2, total: 1, share: 0 },
  ],
  totals: { day: 'Total', bills: 6, total: 128451 },
  notes: ['Cancelled (void) bills are not counted.', 'Hindi नमस्ते and ₹'],
  generatedAt: '2026-04-03T10:00:00.000Z',
};

/** Reads a zip the plain way: the list at the end, then each file, checking its size and its check number. */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'a zip ends with its list of files');
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    assert.strictEqual(buf.readUInt32LE(p), 0x02014b50);
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(off + 26), lelen = buf.readUInt16LE(off + 28);
    const raw = buf.slice(off + 30 + lnlen + lelen, off + 30 + lnlen + lelen + csize);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    assert.strictEqual(data.length, size, `${name}: size`);
    assert.strictEqual(crc32(data), crc, `${name}: check number`);
    files[name] = data.toString('utf8');
    p += 46 + nlen + elen + clen;
  }
  return files;
}

test('CSV: money as rupees with two decimals, a quote in front of anything that looks like a formula, commas and quotes kept', () => {
  const csv = toCsv(report).toString('utf8');
  assert.ok(csv.startsWith('\uFEFF'), 'the byte-order mark lets Excel read Hindi');
  assert.match(csv, /Day,Bills,Bill total \(Rs\.\),Share \(%\)/);
  assert.match(csv, /2026-04-01,3,1234\.50,12\.5/);
  assert.match(csv, /'=2026-04-02,1,50\.00,0/, 'a cell starting with = is made safe');
  assert.match(csv, /"Tea, ""special""",2,0\.01,0/);
  assert.match(csv, /Total,6,1284\.51,/);
  assert.match(csv, /Cancelled \(void\) bills are not counted\./);
});

test('Excel: a real zip whose files check out, with numbers (not text) in the money cells', () => {
  const files = unzip(toXlsx(report));
  assert.deepStrictEqual(Object.keys(files).sort(), ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
  const sheet = files['xl/worksheets/sheet1.xml'];
  assert.match(sheet, /<c r="C5" s="2"><v>1234\.5<\/v><\/c>/, 'money is a number in rupees');
  assert.match(sheet, /<c r="B5" s="4"><v>3<\/v><\/c>/, 'a count is a number');
  assert.match(sheet, /<c r="C8" s="3"><v>1284\.51<\/v><\/c>/, 'the total row is bold and a number');
  assert.match(sheet, />=2026-04-02</, 'a formula-looking word is kept as text');
  assert.match(sheet, /Hindi नमस्ते/);
  assert.match(files['xl/workbook.xml'], /<sheet name="Sales by day"/);
});

test('PDF: starts and ends properly, every object is where the list says, and the words are in it', () => {
  const pdf = toPdf(report);
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)[1]);
  assert.ok(text.slice(startxref).startsWith('xref'), 'startxref points at the list');
  const offsets = [...text.slice(startxref).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
  offsets.forEach((o, i) => assert.ok(text.slice(o).startsWith(`${i + 1} 0 obj`), `object ${i + 1} is where the list says`));
  assert.match(text, /Sales by day/);
  assert.match(text, /1234\.50/);
  assert.match(text, /Rs\./, 'the rupee sign is written as Rs. (a standard PDF font has no rupee sign)');
  assert.ok(!/\u20b9/.test(text));
});

test('PDF: a long report runs over several pages', () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({ day: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`, bills: i, total: i * 100, share: 0 }));
  const pdf = toPdf({ ...report, rows }).toString('latin1');
  const pages = (pdf.match(/\/Type \/Page /g) || []).length;
  assert.ok(pages >= 3, `expected several pages, got ${pages}`);
  assert.match(pdf, new RegExp(`page ${pages} of ${pages}`));
});

test('a file name says what is inside', () => {
  assert.strictEqual(fileName(report, 'csv'), 'sales-by-day_2026-04-01_to_2026-04-02.csv');
});
