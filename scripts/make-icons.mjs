// Генерує PNG-іконки без залежностей: теплий градієнт і циферблат.
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x + 0.5, y + 0.5, size);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
const clamp = (v) => Math.max(0, Math.min(1, v));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy));
  return Math.hypot(px - ax - dx * t, py - ay - dy * t);
}
function icon(scale) {
  return (x, y, s) => {
    const u = x / s, v = y / s;
    let col = mix([10, 37, 64], [23, 81, 138], clamp((u * 0.6 + v) / 1.6));
    const cx = 0.5, cy = 0.5, R = 0.29 * scale, w = 0.045 * scale;
    const d = Math.hypot(u - cx, v - cy);
    const ring = Math.abs(d - R) - w / 2;
    const hand1 = segDist(u, v, cx, cy, cx, cy - R * 0.62) - w / 2;
    const hand2 = segDist(u, v, cx, cy, cx + R * 0.45, cy + R * 0.18) - w / 2;
    const dist = Math.min(ring, hand1, hand2);
    const a = clamp(0.5 - dist * s);
    col = mix(col, [255, 255, 255], a);
    const pip = clamp(0.5 - (d - 0.034 * scale) * s);
    col = mix(col, [255, 92, 138], pip);
    return [...col.map(Math.round), 255];
  };
}
const out = new URL("../web/icons/", import.meta.url);
writeFileSync(new URL("icon-192.png", out), png(192, icon(1)));
writeFileSync(new URL("icon-512.png", out), png(512, icon(1)));
writeFileSync(new URL("icon-512-maskable.png", out), png(512, icon(0.8)));
writeFileSync(new URL("apple-touch-icon.png", out), png(180, icon(1)));
console.log("icons ok");
