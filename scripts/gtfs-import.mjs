// Імпорт GTFS Львова у Supabase: усі зупинки й маршрути (для вибору на карті) +
// рейси, розклад, календар і форми ЛИШЕ для маршрутів із моїх варіантів дороги.
// Запуск: SUPABASE_URL=… SUPABASE_SECRET_KEY=… node scripts/gtfs-import.mjs
import { STATIC_URL, unzip, csv, toSec, toDate, simplify } from "./gtfs-lib.mjs";

const SB = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SECRET_KEY;
if (!SB || !KEY) throw new Error("Потрібні SUPABASE_URL і SUPABASE_SECRET_KEY");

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

// ---------- Імпорт ----------
const res = await fetch(STATIC_URL);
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
