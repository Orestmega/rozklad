// Імпорт GTFS Львова у Supabase: усі зупинки й маршрути (для вибору на карті) +
// рейси, розклад, календар і форми ЛИШЕ для маршрутів із моїх варіантів дороги.
// Запуск: SUPABASE_URL=… SUPABASE_SECRET_KEY=… node scripts/gtfs-import.mjs
import { inflateRawSync } from "node:zlib";

const URL_ZIP = "https://track.ua-gis.com/gtfs/lviv/static.zip";
const SB = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SECRET_KEY;
if (!SB || !KEY) throw new Error("Потрібні SUPABASE_URL і SUPABASE_SECRET_KEY");

// ---------- zip без залежностей ----------
function unzip(buf) {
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

// ---------- CSV ----------
function* csv(buf) {
  const s = buf.toString("utf8").replace(/^﻿/, "");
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

// ---------- Supabase REST ----------
const headers = { apikey: KEY, "Content-Type": "application/json" };
async function rest(method, path, body, extra = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { method, headers: { ...headers, ...extra }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}
async function insert(table, rows, chunk = 2000) {
  for (let i = 0; i < rows.length; i += chunk) {
    await rest("POST", table, rows.slice(i, i + chunk), { Prefer: "resolution=merge-duplicates,return=minimal" });
  }
}
const wipe = (table, col) => rest("DELETE", `${table}?${col}=not.is.null`, null, { Prefer: "return=minimal" });

// Спрощення ламаної (Дуглас-Пекер), допуск ~5 м.
function simplify(pts, eps = 0.00005) {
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

const toSec = (t) => { const [h, m, s] = t.split(":").map(Number); return h * 3600 + m * 60 + (s || 0); };
const toDate = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;

// ---------- Імпорт ----------
const res = await fetch(URL_ZIP);
if (!res.ok) throw new Error(`static.zip: HTTP ${res.status}`);
const files = unzip(Buffer.from(await res.arrayBuffer()));
const feed = [...csv(files["feed_info.txt"])][0] ?? {};
console.log("feed", feed.feed_version, feed.feed_start_date, "–", feed.feed_end_date);

const needed = new Set(await rest("POST", "rpc/needed_route_ids", {}));
console.log("потрібні маршрути:", [...needed].join(", ") || "(жодного)");

const routes = [...csv(files["routes.txt"])].map((r) => ({ route_id: r.route_id, short_name: r.route_short_name, long_name: r.route_long_name, type: Number(r.route_type) }));
const stops = [...csv(files["stops.txt"])].map((s) => ({ stop_id: s.stop_id, code: s.stop_code || null, name: s.stop_name, descr: s.stop_desc || null, lat: Number(s.stop_lat), lon: Number(s.stop_lon) }));
await insert("gtfs_routes", routes);
await insert("gtfs_stops", stops);

const trips = [...csv(files["trips.txt"])].filter((t) => needed.has(t.route_id))
  .map((t) => ({ trip_id: t.trip_id, route_id: t.route_id, service_id: t.service_id, direction_id: t.direction_id === "" ? null : Number(t.direction_id), shape_id: t.shape_id || null, headsign: t.trip_headsign || null }));
const tripIds = new Set(trips.map((t) => t.trip_id));
const stopTimes = [];
for (const st of csv(files["stop_times.txt"])) {
  if (tripIds.has(st.trip_id)) stopTimes.push({ trip_id: st.trip_id, stop_sequence: Number(st.stop_sequence), stop_id: st.stop_id, arrival_sec: toSec(st.arrival_time || st.departure_time) });
}
const services = new Set(trips.map((t) => t.service_id));
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const calendar = [...csv(files["calendar.txt"])].filter((c) => services.has(c.service_id))
  .map((c) => ({ service_id: c.service_id, days: DAYS.flatMap((d, i) => (c[d] === "1" ? [i + 1] : [])), start_date: toDate(c.start_date), end_date: toDate(c.end_date) }));
const shapeRoute = new Map(trips.filter((t) => t.shape_id).map((t) => [t.shape_id, t.route_id]));
const pts = new Map();
for (const s of csv(files["shapes.txt"])) {
  if (!shapeRoute.has(s.shape_id)) continue;
  (pts.get(s.shape_id) ?? pts.set(s.shape_id, []).get(s.shape_id)).push([Number(s.shape_pt_sequence), Number(s.shape_pt_lat), Number(s.shape_pt_lon)]);
}
const shapes = [...pts].map(([id, list]) => ({
  shape_id: id, route_id: shapeRoute.get(id),
  coords: simplify(list.sort((a, b) => a[0] - b[0]).map(([, la, lo]) => [la, lo])).map(([la, lo]) => [+la.toFixed(6), +lo.toFixed(6)]),
}));

await wipe("gtfs_stop_times", "trip_id");
await wipe("gtfs_trips", "trip_id");
await wipe("gtfs_shapes", "shape_id");
await wipe("gtfs_calendar", "service_id");
await insert("gtfs_trips", trips);
await insert("gtfs_stop_times", stopTimes, 5000);
await insert("gtfs_calendar", calendar);
await insert("gtfs_shapes", shapes, 50);
await insert("gtfs_meta", [
  { key: "feed_version", value: String(feed.feed_version ?? "") },
  { key: "feed_end_date", value: feed.feed_end_date ? toDate(feed.feed_end_date) : "" },
  { key: "imported_at", value: new Date().toISOString() },
]);
console.log(`ok: ${routes.length} маршрутів, ${stops.length} зупинок, ${trips.length} рейсів, ${stopTimes.length} часів, ${shapes.length} форм`);
