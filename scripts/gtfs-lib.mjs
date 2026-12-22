// Читання GTFS без залежностей: zip, CSV, час і дати. Спільне для нічного імпорту й локального демо.
import { inflateRawSync } from "node:zlib";

export const STATIC_URL = "https://track.ua-gis.com/gtfs/lviv/static.zip";

/** zip → { "stops.txt": Buffer, … } */
export function unzip(buf) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataAt, dataAt + size);
    files[name] = method === 8 ? inflateRawSync(raw) : raw;
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

/** Рядки CSV як обʼєкти за заголовком. */
export function* csv(buf) {
  const s = buf.toString("utf8").replace(/^\uFEFF/, "");
  let i = 0, header = null;
  const n = s.length;
  while (i < n) {
    const row = [];
    let field = "", q = false;
    for (; i < n; i++) {
      const c = s[i];
      if (q) {
        if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; i++; break; }
      else field += c;
    }
    row.push(field);
    if (row.length === 1 && row[0] === "") continue;
    if (!header) { header = row.map((h) => h.trim()); continue; }
    yield Object.fromEntries(header.map((h, k) => [h, row[k] ?? ""]));
  }
}

export const toSec = (t) => { const [h, m, s] = t.split(":").map(Number); return h * 3600 + m * 60 + (s || 0); };
export const toDate = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;

/** Спрощення ламаної (Дуглас-Пекер), допуск ~5 м. */
export function simplify(pts, eps = 0.00005) {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts.at(-1)];
  let max = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const [y, x] = pts[i], [y1, x1] = a, [y2, x2] = b;
    const d = Math.abs((y2 - y1) * x - (x2 - x1) * y + x2 * y1 - y2 * x1) / Math.hypot(y2 - y1, x2 - x1 || 1e-12);
    if (d > max) { max = d; idx = i; }
  }
  if (max <= eps) return [a, b];
  return [...simplify(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplify(pts.slice(idx), eps)];
}
