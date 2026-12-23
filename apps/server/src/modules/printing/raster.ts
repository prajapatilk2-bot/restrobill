/**
 * "Text as picture" printing.
 * The whole ticket is drawn as a black-and-white picture and sent with the ESC/POS raster command (GS v 0).
 * Because the printer only prints dots, the rupee sign ₹ always comes out right, whatever code page the printer has.
 * Pure JavaScript (pureimage + the DejaVu Sans Mono font) – nothing to install on the client's PC.
 */
import * as path from 'path';
import type { TicketLine } from './ticket';
import type { Bitmap } from './picture';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const PImage = require('pureimage') as typeof import('pureimage');

let fontsReady = false;
function loadFonts(): void {
  if (fontsReady) return;
  const dir = path.dirname(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf'));
  PImage.registerFont(path.join(dir, 'DejaVuSansMono.ttf'), 'RBMono').loadSync();
  PImage.registerFont(path.join(dir, 'DejaVuSansMono-Bold.ttf'), 'RBMonoBold').loadSync();
  fontsReady = true;
}

const ADVANCE = 0.602; // DejaVu Sans Mono: width of one character as a fraction of the font size

export interface RasterResult {
  bytes: Buffer;
  /** picture size, for tests */
  widthDots: number;
  heightDots: number;
}

export function linesToRaster(lines: TicketLine[], opts: { dots: number; chars: number; pictures?: Map<string, Bitmap> }): RasterResult {
  loadFonts();
  const { dots, chars } = opts;
  const px = Math.floor((dots / chars / ADVANCE) * 10) / 10;    // font size so that `chars` characters fill the paper
  const cell = px * ADVANCE;
  const lineH = Math.ceil(px * 1.3);

  type Row = { h: number; draw: (ctx: any, y: number) => void };
  const rows: Row[] = [];
  for (const l of lines) {
    if (l.t === 'blank') rows.push({ h: lineH * (l.n ?? 1), draw: () => undefined });
    else if (l.t === 'cut') rows.push({ h: lineH * 3, draw: () => undefined });
    else if (l.t === 'divider') {
      rows.push({ h: lineH, draw: (ctx, y) => { ctx.fillStyle = '#000'; ctx.fillRect(0, y + lineH / 2, dots, 2); } });
    } else if (l.t === 'image') {
      const bm = opts.pictures?.get(l.png);
      if (bm) {
        const x0 = l.align === 'center' ? Math.max(0, Math.floor((dots - bm.width) / 2)) : 0;
        rows.push({
          h: bm.height + 4,
          draw: (ctx, y) => {
            for (let yy = 0; yy < bm.height; yy++) {
              for (let xx = 0; xx < bm.width; xx++) {
                if (bm.pixels[yy * bm.width + xx] < 140) { ctx.fillStyle = '#000'; ctx.fillRect(x0 + xx, y + yy, 1, 1); }
              }
            }
          },
        });
      }
    } else {
      const size = l.big ? px * 1.6 : px;
      const h = Math.ceil(size * 1.3);
      rows.push({
        h,
        draw: (ctx, y) => {
          ctx.fillStyle = '#000';
          ctx.font = `${size}px ${l.bold || l.big ? 'RBMonoBold' : 'RBMono'}`;
          const w = Array.from(l.text).length * size * ADVANCE;
          const x = l.align === 'center' ? Math.max(0, (dots - w) / 2) : 0;
          ctx.fillText(l.text, x, y + size);
        },
      });
    }
  }
  const total = rows.reduce((n, r) => n + r.h, 0) + Math.ceil(cell);
  const img = PImage.make(dots, total);
  const ctx = img.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, dots, total);
  let y = 0;
  for (const r of rows) { r.draw(ctx, y); y += r.h; }

  // 1 bit per dot, 8 dots per byte, in slabs of 200 rows (some printers choke on one very tall picture)
  const bytesPerRow = dots / 8;
  const data = img.data;
  const out: Buffer[] = [Buffer.from([0x1b, 0x40])]; // ESC @
  const SLAB = 200;
  for (let top = 0; top < total; top += SLAB) {
    const h = Math.min(SLAB, total - top);
    const slab = Buffer.alloc(bytesPerRow * h);
    for (let row = 0; row < h; row++) {
      for (let x = 0; x < dots; x++) {
        const i = ((top + row) * dots + x) * 4;
        const dark = data[i] < 140; // red channel; text is black on white
        if (dark) slab[row * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    out.push(Buffer.from([0x1d, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, h & 0xff, h >> 8]), slab);
  }
  if (lines.some((l) => l.t === 'cut')) out.push(Buffer.from([0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x05])); // feed + partial cut
  return { bytes: Buffer.concat(out), widthDots: dots, heightDots: total };
}
