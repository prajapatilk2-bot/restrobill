/**
 * ESC/POS buffer builder – no external dependencies.
 * Tested against Epson TM series and compatible printers.
 */

// ─── ESC/POS command constants ───────────────────────────────────────────────

const ESC = 0x1b;
const GS  = 0x1d;
const FS  = 0x1c;

export const CMD = {
  INIT:          Buffer.from([ESC, 0x40]),
  ALIGN_LEFT:    Buffer.from([ESC, 0x61, 0x00]),
  ALIGN_CENTER:  Buffer.from([ESC, 0x61, 0x01]),
  ALIGN_RIGHT:   Buffer.from([ESC, 0x61, 0x02]),
  BOLD_ON:       Buffer.from([ESC, 0x45, 0x01]),
  BOLD_OFF:      Buffer.from([ESC, 0x45, 0x00]),
  DOUBLE_HEIGHT: Buffer.from([ESC, 0x21, 0x10]),
  NORMAL_SIZE:   Buffer.from([ESC, 0x21, 0x00]),
  UNDERLINE_ON:  Buffer.from([ESC, 0x2d, 0x01]),
  UNDERLINE_OFF: Buffer.from([ESC, 0x2d, 0x00]),
  LF:            Buffer.from([0x0a]),
  PAPER_CUT:     Buffer.from([GS, 0x56, 0x41, 0x05]),
  /** Partial cut (safer for most printers) */
  PARTIAL_CUT:   Buffer.from([GS, 0x56, 0x42, 0x05]),
};

// ─── EscPosBuilder ───────────────────────────────────────────────────────────

export class EscPosBuilder {
  private parts: Buffer[] = [];

  constructor(private readonly width: number = 48) {
    this.parts.push(CMD.INIT);
  }

  get(): Buffer {
    return Buffer.concat(this.parts);
  }

  raw(buf: Buffer): this {
    this.parts.push(buf);
    return this;
  }

  lf(n = 1): this {
    this.parts.push(Buffer.alloc(n, 0x0a));
    return this;
  }

  line(text: string): this {
    this.parts.push(Buffer.from(text + '\n', 'utf8'));
    return this;
  }

  center(text: string): this {
    return this.raw(CMD.ALIGN_CENTER).line(text).raw(CMD.ALIGN_LEFT);
  }

  bold(text: string): this {
    return this.raw(CMD.BOLD_ON).line(text).raw(CMD.BOLD_OFF);
  }

  boldCenter(text: string): this {
    return this.raw(CMD.BOLD_ON).center(text).raw(CMD.BOLD_OFF);
  }

  bigCenter(text: string): this {
    return this.raw(CMD.DOUBLE_HEIGHT)
      .raw(CMD.BOLD_ON)
      .center(text)
      .raw(CMD.BOLD_OFF)
      .raw(CMD.NORMAL_SIZE);
  }

  divider(char = '-'): this {
    return this.line(char.repeat(this.width));
  }

  /**
   * Two-column row: left text + right text flush-right, padded to width.
   */
  twoCol(left: string, right: string): this {
    const maxLeft = this.width - right.length - 1;
    const paddedLeft = left.substring(0, maxLeft).padEnd(maxLeft, ' ');
    return this.line(`${paddedLeft} ${right}`);
  }

  /**
   * Three-column row: item (qty x name) + right-aligned price.
   */
  itemRow(qty: number, name: string, priceStr: string): this {
    const qtyStr = `${qty}x `;
    const right = ` ${priceStr}`;
    const nameWidth = this.width - qtyStr.length - right.length;
    const truncated = name.substring(0, nameWidth).padEnd(nameWidth, ' ');
    return this.line(`${qtyStr}${truncated}${right}`);
  }

  cut(): this {
    return this.lf(3).raw(CMD.PARTIAL_CUT);
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Format paise as rupee string: 15000 → "₹150.00" */
export function formatRupees(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const paise2 = abs % 100;
  return `${neg ? '-' : ''}Rs.${rupees}.${String(paise2).padStart(2, '0')}`;
}

// ─── Ticket lines → ESC/POS text ─────────────────────────────────────────────

import type { TicketLine } from './ticket';

/**
 * Normal (text) printing: the ticket lines as ESC/POS commands.
 * `pictures` holds the dots of each picture line (logo, QR), worked out before printing; a picture with no dots (the
 * printer could not be given one) is simply left out, and the rest of the ticket still prints.
 */
export function linesToEscPos(lines: TicketLine[], opts: { width: number; codePage: number; pictures?: Map<string, Buffer> }): Buffer {
  const b = new EscPosBuilder(opts.width);
  if (opts.codePage > 0) b.raw(Buffer.from([0x1b, 0x74, opts.codePage & 0xff])); // ESC t n
  for (const l of lines) {
    if (l.t === 'divider') b.divider();
    else if (l.t === 'blank') b.lf(l.n ?? 1);
    else if (l.t === 'cut') b.cut();
    else if (l.t === 'image') {
      const bytes = opts.pictures?.get(l.png);
      if (bytes) { b.raw(bytes); b.lf(1); }
    }
    else {
      if (l.big) b.raw(CMD.DOUBLE_HEIGHT);
      if (l.bold || l.big) b.raw(CMD.BOLD_ON);
      if (l.align === 'center') b.raw(CMD.ALIGN_CENTER);
      b.line(l.text);
      if (l.align === 'center') b.raw(CMD.ALIGN_LEFT);
      if (l.bold || l.big) b.raw(CMD.BOLD_OFF);
      if (l.big) b.raw(CMD.NORMAL_SIZE);
    }
  }
  return b.get();
}
