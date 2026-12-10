'use strict';
// A small PDF writer, just enough for reports: A4 pages, the two built-in Helvetica fonts, text, rectangles and lines.
// No dependency and no font files. Text is limited to what the built-in fonts can draw (Western European letters);
// anything else prints as "?".
const zlib = require('zlib');

const W = 595.28, H = 841.89; // A4 in points

// Glyph widths of Helvetica and Helvetica-Bold for characters 32..126, in 1/1000 em.
const REG = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];

// Characters outside Latin-1 that WinAnsi (the encoding of the built-in fonts) still has, and their byte.
const WIN = { '€': 0x80, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99 };
const WIN_WIDTH = { '…': 1000, '‘': 222, '’': 222, '“': 333, '”': 333, '•': 350, '–': 556, '—': 1000, '€': 556, '™': 1000 };

/** Make text safe for the built-in fonts: one byte per character, anything unknown becomes "?". */
function clean(s) {
  let out = '';
  for (const ch of String(s == null ? '' : s).replace(/\s+/g, ' ')) {
    const c = ch.codePointAt(0);
    if (c >= 32 && c <= 126) out += ch;
    else if (c >= 160 && c <= 255) out += ch;
    else if (WIN[ch]) out += ch;
    else out += '?';
  }
  return out;
}
const byteOf = (ch) => { const c = ch.charCodeAt(0); return WIN[ch] || c; };
const charWidth = (ch, bold) => {
  const c = ch.charCodeAt(0);
  if (c >= 32 && c <= 126) return (bold ? BOLD : REG)[c - 32];
  return WIN_WIDTH[ch] || 556;
};
const textWidth = (s, size, bold) => { let w = 0; for (const ch of clean(s)) w += charWidth(ch, bold); return (w * size) / 1000; };
const pdfString = (s) => {
  let out = '(';
  for (const ch of clean(s)) {
    const b = byteOf(ch);
    if (ch === '(' || ch === ')' || ch === '\\') out += '\\' + ch;
    else if (b < 32 || b > 126) out += '\\' + b.toString(8).padStart(3, '0');
    else out += ch;
  }
  return out + ')';
};
const num = (n) => (Math.round(n * 100) / 100).toString();
// colours are written as [r, g, b] with each 0 to 1
const rg = (c) => c.map(num).join(' ');

class Doc {
  constructor(opts = {}) {
    this.title = opts.title || 'Report';
    this.pages = [];
    this.cur = null;
  }
  addPage() { this.cur = []; this.pages.push(this.cur); return this.pages.length; }
  /** Top-left origin: y grows downwards, like a page of text. */
  text(x, y, s, o = {}) {
    const size = o.size || 10, bold = !!o.bold, color = o.color || [0.1, 0.1, 0.1];
    let tx = x;
    if (o.align === 'right') tx = x - textWidth(s, size, bold);
    else if (o.align === 'center') tx = x - textWidth(s, size, bold) / 2;
    this.cur.push(`BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${rg(color)} rg ${num(tx)} ${num(H - y)} Td ${pdfString(s)} Tj ET`);
  }
  rect(x, y, w, h, o = {}) {
    const ops = [];
    if (o.fill) ops.push(`${rg(o.fill)} rg`);
    if (o.stroke) ops.push(`${rg(o.stroke)} RG ${num(o.lineWidth || 0.6)} w`);
    ops.push(`${num(x)} ${num(H - y - h)} ${num(w)} ${num(h)} re ${o.fill && o.stroke ? 'B' : o.fill ? 'f' : 'S'}`);
    this.cur.push(ops.join(' '));
  }
  line(x1, y1, x2, y2, o = {}) {
    this.cur.push(`${rg(o.color || [0.75, 0.75, 0.75])} RG ${num(o.width || 0.6)} w ${num(x1)} ${num(H - y1)} m ${num(x2)} ${num(H - y2)} l S`);
  }
  /** Draw diagonal hatching inside a box (used for leave and holidays). */
  hatch(x, y, w, h, color) {
    this.cur.push(`q ${num(x)} ${num(H - y - h)} ${num(w)} ${num(h)} re W n ${rg(color)} RG 0.7 w`);
    for (let d = -h; d < w; d += 3.2) this.cur.push(`${num(x + d)} ${num(H - y - h)} m ${num(x + d + h)} ${num(H - y)} l S`);
    this.cur.push('Q');
  }
  width(s, size, bold) { return textWidth(s, size || 10, !!bold); }
  /** Split text into lines no wider than `width`. Words longer than a line are cut. */
  wrap(s, width, size, bold) {
    const words = clean(s).split(' ').filter(Boolean), lines = [];
    let line = '';
    const fits = (t) => textWidth(t, size, bold) <= width;
    for (let w of words) {
      while (!fits(w)) { // a very long word: cut it where it stops fitting
        let n = w.length;
        while (n > 1 && !fits(w.slice(0, n))) n--;
        if (line) { lines.push(line); line = ''; }
        lines.push(w.slice(0, n)); w = w.slice(n);
      }
      if (!line) line = w;
      else if (fits(line + ' ' + w)) line += ' ' + w;
      else { lines.push(line); line = w; }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [''];
  }
  /** Shorten to one line with an ellipsis. */
  fit(s, width, size, bold) {
    let t = clean(s);
    if (textWidth(t, size, bold) <= width) return t;
    while (t.length > 1 && textWidth(t + '…', size, bold) > width) t = t.slice(0, -1);
    return t.trimEnd() + '…';
  }

  /** The finished file as a Buffer. */
  build() {
    const objs = []; // index = object number - 1
    const add = (body) => { objs.push(body); return objs.length; };
    const catalog = add(null), pagesRoot = add(null);
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids = [];
    for (const ops of this.pages) {
      const data = zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
      const content = add({ stream: data, dict: '/Filter /FlateDecode' });
      kids.push(add(`<< /Type /Page /Parent ${pagesRoot} 0 R /MediaBox [0 0 ${num(W)} ${num(H)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`));
    }
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesRoot} 0 R >>`;
    objs[pagesRoot - 1] = `<< /Type /Pages /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
    const info = add(`<< /Title ${pdfString(this.title)} /Producer (Push) >>`);

    const parts = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
    const offsets = [];
    let pos = parts[0].length;
    objs.forEach((body, i) => {
      offsets.push(pos);
      let buf;
      if (body && body.stream) {
        buf = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n<< /Length ${body.stream.length} ${body.dict} >>\nstream\n`, 'latin1'), body.stream, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
      } else buf = Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`, 'latin1');
      parts.push(buf); pos += buf.length;
    });
    let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    offsets.forEach((o) => { xref += String(o).padStart(10, '0') + ' 00000 n \n'; });
    xref += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
    parts.push(Buffer.from(xref, 'latin1'));
    return Buffer.concat(parts);
  }
}

module.exports = { Doc, W, H, clean, textWidth };
