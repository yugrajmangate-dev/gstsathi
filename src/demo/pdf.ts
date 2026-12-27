// A minimal PDF writer with no dependencies: one page, the standard Helvetica fonts,
// text, lines and filled rectangles. It renders the demo invoices as real PDF files
// that a browser can show and a vision model can read.
import { round2 } from '../core/money.js';

export type Rgb = [number, number, number];

export interface TextOptions {
  size?: number;
  bold?: boolean;
  color?: Rgb;
  align?: 'left' | 'right' | 'center';
}

// Advance widths in 1/1000 em, from the Helvetica and Helvetica-Bold font metrics.
const LOWER = {
  regular: [556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500],
  bold: [556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500],
};
const UPPER = {
  regular: [667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611],
  bold: [722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611],
};
const PUNCTUATION: Record<'regular' | 'bold', Record<string, number>> = {
  regular: { ' ': 278, '!': 278, '"': 355, '#': 556, '&': 667, "'": 191, '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278, ':': 278, ';': 278, '@': 1015, '%': 889, '_': 556 },
  bold: { ' ': 278, '!': 333, '"': 474, '#': 556, '&': 722, "'": 238, '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278, ':': 333, ';': 333, '@': 975, '%': 889, '_': 556 },
};

function charWidth(c: string, weight: 'regular' | 'bold'): number {
  const code = c.charCodeAt(0);
  if (code >= 48 && code <= 57) return 556;
  if (code >= 97 && code <= 122) return LOWER[weight][code - 97]!;
  if (code >= 65 && code <= 90) return UPPER[weight][code - 65]!;
  return PUNCTUATION[weight][c] ?? 556;
}

export function textWidth(text: string, size: number, bold = false): number {
  const weight = bold ? 'bold' : 'regular';
  let units = 0;
  for (const c of text) units += charWidth(c, weight);
  return (units * size) / 1000;
}

// The standard fonts here cover printable ASCII only.
const ascii = (s: string) => s.replace(/₹/g, 'Rs.').replace(/[^\x20-\x7e]/g, '?');
const escape = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
const num = (n: number) => round2(n).toString();
const color = (c: Rgb) => c.map(num).join(' ');

export class PdfPage {
  private readonly ops: string[] = [];

  // A4 portrait in points by default.
  constructor(
    readonly width = 595.28,
    readonly height = 841.89,
  ) {}

  // Positions are measured from the top-left corner; `top` is the text baseline.
  text(x: number, top: number, value: string, { size = 10, bold = false, color: c = [0, 0, 0], align = 'left' }: TextOptions = {}) {
    const s = ascii(value);
    const w = textWidth(s, size, bold);
    const left = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
    this.ops.push(`${color(c)} rg BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${num(left)} ${num(this.height - top)} Td (${escape(s)}) Tj ET`);
  }

  line(x1: number, top1: number, x2: number, top2: number, { width = 0.6, color: c = [0.78, 0.8, 0.84] as Rgb } = {}) {
    this.ops.push(`${color(c)} RG ${num(width)} w ${num(x1)} ${num(this.height - top1)} m ${num(x2)} ${num(this.height - top2)} l S`);
  }

  rect(x: number, top: number, w: number, h: number, fill: Rgb) {
    this.ops.push(`${color(fill)} rg ${num(x)} ${num(this.height - top - h)} ${num(w)} ${num(h)} re f`);
  }

  toPdf(title: string): Buffer {
    const content = this.ops.join('\n');
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(this.width)} ${num(this.height)}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
      `<< /Title (${escape(ascii(title))}) /Producer (GSTSathi demo) >>`,
    ];
    let out = '%PDF-1.4\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(out.length);
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
    out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}
