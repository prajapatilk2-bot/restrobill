/**
 * Turning a report into a file: CSV, Excel (.xlsx) and PDF.
 *
 * These are written by hand, with no extra libraries, so the Windows installer stays small and nothing new has to be
 * trusted. Money is shown as rupees with two decimals; the numbers in CSV and Excel are real numbers (not text), so a
 * spreadsheet can add them up.
 */
import * as zlib from 'zlib';
import type { ReportColumn, ReportResult } from '@restrobill/shared';

const rupees = (paise: number): string => (paise / 100).toFixed(2);

/** How a cell is written for a person: money as 1234.50, percent as 12.5, text as it is. */
function plain(c: ReportColumn, v: string | number | undefined): string {
  if (v === undefined || v === null || v === '') return '';
  if (c.kind === 'money') return rupees(Number(v));
  if (c.kind === 'percent') return String(Number(v));
  return String(v);
}

function fileDate(r: ReportResult): string { return r.from === r.to ? r.from : `${r.from} to ${r.to}`; }

/** A plain name for the download: sales-by-day_2026-04-01_to_2026-04-07 */
export function fileName(r: ReportResult, ext: string): string {
  return `${r.kind}_${r.from}_to_${r.to}.${ext}`;
}

// ─── CSV ──────────────────────────────────────────────────────────────────────

function csvCell(s: string): string {
  // a cell that starts with = + - @ would be run as a formula by a spreadsheet: put a quote in front so it stays text
  const safe = /^[=+@]/.test(s) || (/^-/.test(s) && !/^-\d+(\.\d+)?$/.test(s)) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(r: ReportResult): Buffer {
  const lines: string[] = [];
  lines.push(csvCell(r.title));
  lines.push(csvCell(`${fileDate(r)} · ${r.source}`));
  lines.push('');
  lines.push(r.columns.map((c) => csvCell(c.kind === 'money' ? `${c.label} (Rs.)` : c.kind === 'percent' ? `${c.label} (%)` : c.label)).join(','));
  for (const row of r.rows) lines.push(r.columns.map((c) => csvCell(plain(c, row[c.key]))).join(','));
  if (Object.keys(r.totals).length) lines.push(r.columns.map((c) => csvCell(plain(c, r.totals[c.key]))).join(','));
  if (r.notes.length) { lines.push(''); for (const n of r.notes) lines.push(csvCell(n)); }
  // the byte-order mark makes Excel read the Hindi letters correctly
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}

// ─── XLSX ─────────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A minimal zip file: every file compressed with deflate. */
export function zip(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const packed = zlib.deflateRawSync(f.data);
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12); // 1980-01-01
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    parts.push(local, name, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(f.data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += local.length + name.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

const xml = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

function colName(i: number): string { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; }

export function toXlsx(r: ReportResult): Buffer {
  // style 1 = bold, 2 = money (0.00), 3 = bold money, 4 = whole number, 5 = bold whole number, 6 = title
  const rows: string[] = [];
  let n = 0;
  const textCell = (ref: string, s: string, style = 0): string => `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${xml(s)}</t></is></c>`;
  const numCell = (ref: string, v: number, style: number): string => `<c r="${ref}" s="${style}"><v>${v}</v></c>`;
  rows.push(`<row r="${++n}">${textCell(`A${n}`, r.title, 6)}</row>`);
  rows.push(`<row r="${++n}">${textCell(`A${n}`, `${fileDate(r)} · ${r.source}`)}</row>`);
  n++;
  rows.push(`<row r="${++n}">${r.columns.map((c, i) => textCell(`${colName(i)}${n}`, c.kind === 'money' ? `${c.label} (Rs.)` : c.kind === 'percent' ? `${c.label} (%)` : c.label, 1)).join('')}</row>`);
  const cells = (row: Record<string, string | number>, bold: boolean): string => r.columns.map((c, i) => {
    const ref = `${colName(i)}${n}`;
    const v = row[c.key];
    if (v === undefined || v === '') return '';
    if (c.kind === 'money') return numCell(ref, Math.round(Number(v)) / 100, bold ? 3 : 2);
    if (c.kind === 'int') return numCell(ref, Number(v), bold ? 5 : 4);
    if (c.kind === 'percent') return numCell(ref, Number(v), bold ? 3 : 2);
    return textCell(ref, String(v), bold ? 1 : 0);
  }).join('');
  for (const row of r.rows) { n++; rows.push(`<row r="${n}">${cells(row, false)}</row>`); }
  if (Object.keys(r.totals).length) { n++; rows.push(`<row r="${n}">${cells(r.totals, true)}</row>`); }
  if (r.notes.length) { n++; for (const note of r.notes) { n++; rows.push(`<row r="${n}">${textCell(`A${n}`, note)}</row>`); } }

  const widths = r.columns.map((c, i) => {
    const longest = Math.max(c.label.length, ...r.rows.slice(0, 200).map((row) => String(plain(c, row[c.key])).length));
    return `<col min="${i + 1}" max="${i + 1}" width="${Math.min(48, Math.max(10, longest + 3))}" customWidth="1"/>`;
  }).join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${widths}</cols><sheetData>${rows.join('')}</sheetData></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="1" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  return zip([
    { name: '[Content_Types].xml', data: Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>') },
    { name: '_rels/.rels', data: Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') },
    { name: 'xl/workbook.xml', data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xml(r.title.slice(0, 28).replace(/[\\/?*[\]:]/g, ' '))}" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>') },
    { name: 'xl/styles.xml', data: Buffer.from(styles) },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheet) },
  ]);
}

// ─── PDF ──────────────────────────────────────────────────────────────────────

/** Standard PDF fonts hold Latin letters only, so anything else (Hindi, the rupee sign) is written in plain letters. */
function latin(s: string): string {
  return s.replace(/₹/g, 'Rs.').replace(/[·•]/g, '-').replace(/[–—−]/g, '-').replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7e]/g, '?');
}
const pdfText = (s: string): string => latin(s).replace(/[\\()]/g, (c) => `\\${c}`);

export function toPdf(r: ReportResult): Buffer {
  const landscape = r.columns.length > 6;
  const W = landscape ? 842 : 595, H = landscape ? 595 : 842, M = 36;
  const size = r.columns.length > 9 ? 6.5 : 8;
  const charW = size * 0.6; // Courier is 0.6 em wide
  const maxChars = Math.floor((W - 2 * M) / charW);

  // widths in characters: each column as wide as its widest cell, shrunk to fit the page
  const cell = (c: ReportColumn, v: string | number | undefined): string => latin(plain(c, v));
  const head = (c: ReportColumn): string => latin(c.label);
  let widths = r.columns.map((c) => Math.max(head(c).length, ...[...r.rows, r.totals].map((row) => cell(c, row[c.key]).length), 3));
  const gap = 2;
  const need = (): number => widths.reduce((s, w) => s + w, 0) + gap * (widths.length - 1);
  while (need() > maxChars) {
    const i = widths.indexOf(Math.max(...widths));
    if (widths[i] <= 6) break;
    widths[i] -= 1;
  }
  widths = widths.map((w) => Math.max(3, w));
  const fit = (s: string, w: number, right: boolean): string => { const t = s.length > w ? `${s.slice(0, w - 1)}.` : s; return right ? t.padStart(w) : t.padEnd(w); };
  const rowText = (get: (c: ReportColumn) => string): string => r.columns.map((c, i) => fit(get(c), widths[i], c.kind !== 'text')).join(' '.repeat(gap));

  const lines: { text: string; bold?: boolean; big?: boolean }[] = [];
  lines.push({ text: r.title, bold: true, big: true });
  lines.push({ text: `${fileDate(r)}  -  ${r.source}` });
  lines.push({ text: '' });
  const header = rowText(head);
  const rule = '-'.repeat(Math.min(maxChars, header.length));
  const body: { text: string; bold?: boolean }[] = [];
  for (const row of r.rows) body.push({ text: rowText((c) => cell(c, row[c.key])) });
  if (Object.keys(r.totals).length) { body.push({ text: rule }); body.push({ text: rowText((c) => cell(c, r.totals[c.key])), bold: true }); }
  if (!r.rows.length) body.push({ text: 'Nothing to show for these days.' });
  const notes = r.notes.flatMap((n) => {
    const out: { text: string }[] = []; let rest = latin(n);
    while (rest.length > maxChars - 2) { let cut = rest.lastIndexOf(' ', maxChars - 2); if (cut < 20) cut = maxChars - 2; out.push({ text: rest.slice(0, cut) }); rest = rest.slice(cut).trimStart(); }
    out.push({ text: rest });
    return out;
  });

  const lead = size * 1.45;
  const perPage = Math.floor((H - 2 * M - 20) / lead);
  const pages: string[][] = [];
  let page: string[] = [];
  let used = 0;
  const y = (): number => H - M - used * lead;
  const push = (text: string, o: { bold?: boolean; big?: boolean } = {}): void => {
    if (used >= perPage) { pages.push(page); page = []; used = 0; }
    const fs = o.big ? size + 5 : size;
    page.push(`BT /${o.bold ? 'F2' : 'F1'} ${fs} Tf ${M} ${y().toFixed(1)} Td (${pdfText(text)}) Tj ET`);
    used += o.big ? 1.6 : 1;
  };
  for (const l of lines) push(l.text, l);
  push(header, { bold: true }); push(rule);
  for (const b of body) push(b.text, b);
  push('');
  for (const n of notes) push(n.text);
  pages.push(page);

  const objs: string[] = [];
  const add = (s: string): number => { objs.push(s); return objs.length; };
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('PAGES');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  pages.forEach((p, i) => {
    const footer = `BT /F1 7 Tf ${M} ${M / 2} Td (${pdfText(`RestroBill - page ${i + 1} of ${pages.length} - made ${r.generatedAt.slice(0, 16).replace('T', ' ')}`)}) Tj ET`;
    const content = `${p.join('\n')}\n${footer}`;
    const cNo = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${cNo} 0 R >>`));
  });
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
