/**
 * Turning a picture (the shop's logo, a UPI QR) into printer dots.
 *
 * A thermal printer only prints black dots, so a picture is first drawn small enough for the paper, then every dot is
 * decided black or white, and the rows are sent with the ESC/POS raster command (GS v 0) — the same command used for
 * "text as picture", so any printer that can print a ticket can print a logo.
 */
import { Readable } from 'stream';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const PImage = require('pureimage') as typeof import('pureimage');

export interface Bitmap {
  /** one byte per dot, 0 = black, 255 = white */
  pixels: Uint8Array;
  width: number;
  height: number;
}

/** Read a data URL (PNG or JPEG) and draw it `dots` wide, keeping its shape. */
export async function decodePicture(dataUrl: string, dots: number): Promise<Bitmap | null> {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  const isJpeg = /^data:image\/jpe?g/i.test(dataUrl);
  const bytes = Buffer.from(dataUrl.slice(comma + 1), 'base64');
  if (bytes.length === 0) return null;

  const stream = Readable.from(bytes);
  const img = isJpeg
    ? await PImage.decodeJPEGFromStream(stream)
    : await PImage.decodePNGFromStream(stream);

  // the picture must be a whole number of 8-dot bytes wide, and never wider than the paper
  const wide = Math.max(8, Math.min(dots, 576) & ~7);
  const high = Math.max(1, Math.round((img.height / img.width) * wide));
  const canvas = PImage.make(wide, high);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, wide, high);
  // pureimage has no smoothing, so a big picture is sampled down by hand (average of the dots it covers)
  const sx = img.width / wide;
  const sy = img.height / high;
  const out = new Uint8Array(wide * high);
  for (let y = 0; y < high; y++) {
    for (let x = 0; x < wide; x++) {
      let sum = 0;
      let n = 0;
      for (let j = Math.floor(y * sy); j < Math.min(img.height, Math.ceil((y + 1) * sy)); j++) {
        for (let i = Math.floor(x * sx); i < Math.min(img.width, Math.ceil((x + 1) * sx)); i++) {
          const p = (j * img.width + i) * 4;
          const a = img.data[p + 3] / 255;
          // anything see-through counts as white paper
          const grey = (img.data[p] * 0.3 + img.data[p + 1] * 0.59 + img.data[p + 2] * 0.11) * a + 255 * (1 - a);
          sum += grey;
          n++;
        }
      }
      out[y * wide + x] = n > 0 ? Math.round(sum / n) : 255;
    }
  }
  return { pixels: out, width: wide, height: high };
}

/** The ESC/POS bytes that print this picture (GS v 0), in slabs so no printer chokes on one tall picture. */
export function bitmapToEscPos(bm: Bitmap, align: 'left' | 'center' = 'center'): Buffer {
  const bytesPerRow = bm.width / 8;
  const out: Buffer[] = [];
  if (align === 'center') out.push(Buffer.from([0x1b, 0x61, 0x01]));
  const SLAB = 200;
  for (let top = 0; top < bm.height; top += SLAB) {
    const h = Math.min(SLAB, bm.height - top);
    const slab = Buffer.alloc(bytesPerRow * h);
    for (let row = 0; row < h; row++) {
      for (let x = 0; x < bm.width; x++) {
        if (bm.pixels[(top + row) * bm.width + x] < 140) slab[row * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    out.push(Buffer.from([0x1d, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, h & 0xff, h >> 8]), slab);
  }
  if (align === 'center') out.push(Buffer.from([0x1b, 0x61, 0x00]));
  return Buffer.concat(out);
}
