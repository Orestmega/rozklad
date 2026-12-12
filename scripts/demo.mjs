// Локальне демо без Supabase: dist/ + фейковий клієнт із розкладом із tests/fixtures. Лише для розробки.
import { cpSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { parseTimetable, ruleKey, lessonId, kyivToday, mondayOf, addDays } from "../supabase/functions/_shared/timetable.js";

const demo = new URL("../demo/", import.meta.url);
rmSync(demo, { recursive: true, force: true });
cpSync(new URL("../dist/", import.meta.url), demo, { recursive: true });

const html = new TextDecoder("windows-1251").decode(readFileSync(new URL("../tests/fixtures/fes31_2026-12-14.html", import.meta.url)));
const { days } = parseTimetable(html);
const mon = mondayOf(kyivToday());
const rows = [];
for (const shift of [0, 7]) for (const d of days) {
  const date = addDays(mon, d.dow - 1 + shift);
  for (const l of d.lessons) rows.push({ id: lessonId(date, l), date, dow: d.dow, pair: l.pair, start_time: l.start + ":00", end_time: l.end + ":00",
    subject: l.subject, type: l.type, teacher: l.teacher, subgroup: l.subgroup, subgroup_raw: l.subgroupRaw, room: l.room, building: l.building, rule_key: ruleKey(d.dow, l) });
}
const rules = rows.filter((r) => r.subgroup === "" || r.subgroup === "1").map((r) => ({ rule_key: r.rule_key, attend: true }))
  .concat(rows.filter((r) => r.subgroup === "2").map((r) => ({ rule_key: r.rule_key, attend: false })));
const db = {
  lessons: rows, attendance_rules: [...new Map(rules.map((r) => [r.rule_key, r])).values()], attendance_overrides: [],
  user_settings: { user_id: "demo", subgroup: 1 },
  timetable_fetches: [{ week_start: mon, status: "ok", fetched_at: new Date().toISOString() }, { week_start: addDays(mon, 7), status: "ok", fetched_at: new Date().toISOString() }],
};
// Транспорт: справжні місця/маршрути з бази, якщо задано SUPABASE_URL і SUPABASE_SECRET_KEY (демо не комітиться).
if (process.env.SUPABASE_SECRET_KEY) {
  const get = async (p) => (await fetch(`${process.env.SUPABASE_URL}/rest/v1/${p}`, { headers: { apikey: process.env.SUPABASE_SECRET_KEY } })).json();
  db.places = await get("places?select=code,name,address,lat,lon&order=code");
  db.commute_options = await get("commute_options?select=*&order=building");
  db.gtfs_routes = await get("gtfs_routes?select=route_id,short_name,long_name");
  const rids = [...new Set(db.commute_options.flatMap((o) => o.route_ids))];
  const sids = [...new Set(db.commute_options.flatMap((o) => [o.board_stop_id, o.alight_stop_id]))];
  db.gtfs_shapes = await get(`gtfs_shapes?select=shape_id,route_id,coords&route_id=in.(${rids})`);
  db.gtfs_stops = await get(`gtfs_stops?select=stop_id,name,lat,lon&stop_id=in.(${sids})`);
}
const now = Date.now();
const transit = {
  now, attribution: "Відкриті дані Львівської міської ради, CC BY 4.0", gps: { ok: true, age: 4 },
  vehicles: (db.gtfs_shapes ?? []).slice(0, 4).map((s, i) => { const c = s.coords[Math.floor(s.coords.length * (0.3 + i * 0.12))]; return { id: "v" + i, routeId: s.route_id, route: (db.gtfs_routes ?? []).find((r) => r.route_id === s.route_id)?.short_name, lat: c[0], lon: c[1], bearing: 90 * i, fresh: i !== 3 }; }),
  options: (db.commute_options ?? []).map((o) => ({ id: o.id, departures: o.route_ids.flatMap((r, k) => [3, 11, 19].map((m) => ({ routeId: r, dep: now + (m + k * 4) * 60000, arr: now + (m + k * 4 + 20) * 60000, source: m === 3 ? "gps" : "schedule" }))).sort((a, b) => a.dep - b.dep) })),
};
writeFileSync(new URL("fake-supabase.js", demo), `
const DB = ${JSON.stringify(db)};
const TRANSIT = ${JSON.stringify(transit)};
function q(table) {
  const res = { data: DB[table], error: null };
  const p = new Proxy({}, { get: (_, k) => k === "then" ? (ok) => ok(res) : () => p });
  return p;
}
export function createClient() {
  return {
    from: q,
    rpc: async () => ({ data: true, error: null }),
    functions: { invoke: async (name) => ({ data: name === "transit" ? TRANSIT : { results: [] }, error: null }) },
    auth: {
      getSession: async () => ({ data: { session: { user: { email: "demo@example.com" } } } }),
      onAuthStateChange: () => {}, signOut: async () => {},
    },
  };
}`);
const app = readFileSync(new URL("app.js", demo), "utf8").replace(/https:\/\/esm\.sh\/@supabase\/supabase-js@[\d.]+/, "./fake-supabase.js");
writeFileSync(new URL("app.js", demo), app);
writeFileSync(new URL("sw.js", demo), "// без кешу в демо\n");
console.log("demo ok:", rows.length, "lessons");
