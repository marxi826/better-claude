'use strict';
// Draws the Better Claude icon (a terminal prompt with a spark) and writes
// assets/icon.png (256 px) and assets/icon.ico (16-256 px). No dependencies.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function roundRect(px, py, x0, y0, x1, y1, r) {
  const qx = Math.max(x0 + r - px, 0, px - (x1 - r));
  const qy = Math.max(y0 + r - py, 0, py - (y1 - r));
  return Math.hypot(qx, qy) <= r;
}

// Layers in a 256 x 256 design space; returns [r,g,b,a] for one sample point.
function sample(x, y) {
  if (!roundRect(x, y, 8, 8, 248, 248, 58)) return null;
  const edge = !roundRect(x, y, 11, 11, 245, 245, 55);
  let col = edge ? hex('#34313b') : mix(hex('#211f27'), hex('#111015'), y / 256);
  const orange = mix(hex('#f59a6c'), hex('#d4583a'), (x + y) / 400);
  // chevron
  const w = 15;
  if (segDist(x, y, 70, 78, 128, 128) <= w || segDist(x, y, 128, 128, 70, 178) <= w) col = orange;
  // cursor bar
  if (segDist(x, y, 146, 176, 190, 176) <= 13) col = hex('#ece9e4');
  // spark (astroid star)
  const sx = Math.abs(x - 188), sy = Math.abs(y - 74), r = 34;
  if (Math.pow(sx, 2 / 3) + Math.pow(sy, 2 / 3) <= Math.pow(r, 2 / 3)) col = mix(hex('#ffd0b8'), hex('#f0885f'), Math.min(1, Math.hypot(sx, sy) / r));
  return [...col, 255];
}

function render(size) {
  const ss = 5, scale = 256 / size, out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) {
      const s = sample((px + (i + 0.5) / ss) * scale, (py + (j + 0.5) / ss) * scale);
      if (s) { r += s[0]; g += s[1]; b += s[2]; a += 1; }
    }
    const o = (py * size + px) * 4, n = ss * ss;
    if (a) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; }
    out[o + 3] = Math.round((a / n) * 255);
  }
  return png(size, out);
}

const dir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(dir, { recursive: true });
const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = sizes.map(render);
fs.writeFileSync(path.join(dir, 'icon.png'), images[images.length - 1]);
const header = Buffer.alloc(6); header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const entries = sizes.map((s, i) => {
  const e = Buffer.alloc(16);
  e[0] = s === 256 ? 0 : s; e[1] = s === 256 ? 0 : s; e[2] = 0; e[3] = 0;
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(images[i].length, 8); e.writeUInt32LE(offset, 12);
  offset += images[i].length;
  return e;
});
fs.writeFileSync(path.join(dir, 'icon.ico'), Buffer.concat([header, ...entries, ...images]));
console.log('wrote', path.join(dir, 'icon.png'), 'and icon.ico');
