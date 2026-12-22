// Підставний клієнт Supabase для демо: таблиці в памʼяті, функції plan і transit рахують усе «наживо».
import { G, WEEK, OPTIONS } from "./fake-data.js";
import { planTrip, activeSettings } from "./lib/leave.js";
import { Line, pickLine } from "./lib/geo.js";
import { kyivToday, mondayOf, addDays } from "./lib/timetable.js";

const q = new URLSearchParams(location.search);
const scene = q.get("scene") || "day", lag = Number(q.get("lag")) || 0;   // lag — повільна мережа, мс
if (q.get("theme")) localStorage.setItem("rozklad-theme", q.get("theme"));
for (const k of ["rozklad-cache-v2", "rozklad-trip", "rozklad-plan", "rozklad-config", "rozklad-seen-new", "rozklad-lines-v1"]) localStorage.removeItem(k);

const MIN = 60000, now0 = Date.now(), today = kyivToday(), mon = mondayOf(today);
const hhmm = (ms) => new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
const dow = ((new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7) + 1;

// ---------- Розклад ----------
const db = { lessons: [], attendance_rules: [], day_settings: [], widget_tokens: [], push_subscriptions: [], commute_options: structuredClone(OPTIONS) };
const put = (l, date) => db.lessons.push({ ...l, date, id: `${date}|${l.rule_key}`, removed_at: null });
if (scene !== "empty") for (const l of WEEK) for (const w of [-7, 0, 7]) if (w <= 0 || l.dow === 1) put(l, addDays(mon, w + l.dow - 1));
const rule = (k, attend) => db.attendance_rules.push({ rule_key: k, attend, auto: false });
const fresh = scene === "many" ? 9 : scene === "new" ? WEEK.length : 1;
const isNew = new Set(WEEK.filter((l) => scene === "new" || l.type !== "ПрС").slice(0, fresh).map((l) => l.rule_key));
for (const l of WEEK) if (!isNew.has(l.rule_key)) rule(l.rule_key, scene !== "idle" && (l.subgroup === "" || l.subgroup === "1" || l.subgroup === "спец"));

// Сьогоднішні пари підлаштовано під сцену: за скільки хвилин перша.
const lead = { day: 118, new: 118, soon: 48, walk: 38, ride: 24, late: 14 }[scene];
let first = null;
if (lead) {
  db.lessons = db.lessons.filter((l) => l.date !== today);
  const start = now0 + lead * MIN;
  const mk = (i, subject, room, building, type) => {
    const s = start + i * 100 * MIN;
    const l = { dow, pair: i + 3, start_time: hhmm(s) + ":00", end_time: hhmm(s + 80 * MIN) + ":00", subject, type, teacher: "доцент Павлик Михайло Романович", subgroup: "", room, building, rule_key: `demo|${i}` };
    put(l, today); if (scene !== "new") rule(l.rule_key, true);
    return { ...l, start: s };
  };
  first = mk(0, "Мова програмування Java", "324/Т", "Т", "Лаб");
  mk(1, "Основи паралельних і розподілених обчислень", "2/Б", "Б", "Л");
  mk(2, "Вбудовані і мобільні операційні системи", "204/Б", "Б", "Л");
}
db.user_settings = [{ subgroup: 1, profile: "winter", profiles: { winter: { prep_min: 25, buffer_min: 5, bus_warn_min: 3, walk_extra_min: 2 } } }];
db.timetable_fetches = scene === "empty" ? [] : [{ fetched_at: new Date(now0 - 3 * 3600e3).toISOString(), week_start: mon, status: "ok" }];
const stop = new Map(G.stops.map((s) => [s.stop_id, s]));
const near = stop.get("4817");
db.places = [
  { code: "home", name: "Дім", address: "вигадана адреса", lat: near.lat + 0.0021, lon: near.lon + 0.0016 },
  { code: "Б", name: "Корпус Б", address: "вул. Драгоманова, 50", lat: 49.8321563, lon: 24.0273681 },
  { code: "Т", name: "Корпус Т", address: "вул. Генерала Тарнавського, 107", lat: 49.8276162, lon: 24.0415295 },
  { code: "Е", name: "Корпус Е", address: null, lat: null, lon: null },
];
if (scene === "new") { db.places = db.places.filter((p) => p.code !== "home"); db.commute_options = []; }
db.gtfs_routes = G.routes; db.gtfs_stops = G.stops; db.gtfs_shapes = G.shapes; db.gtfs_trips = G.trips; db.gtfs_stop_times = G.times;

// ---------- Автобуси: їдуть лінією ~19 км/год ----------
const name = new Map(G.routes.map((r) => [r.route_id, r.short_name]));
const lines = G.shapes.map((s) => { const t = G.trips.find((x) => x.shape_id === s.shape_id); return { ...s, t, line: new Line(s.coords), stops: G.times.filter((x) => x.trip_id === t.trip_id).map((x) => x.stop_id) }; });
const SPEED = 5.2;
// А53 ходить рідко, і його кінцева близько: наступний автобус зазвичай іще їде туди, щоб розвернутися. А37 — рідко й здалеку.
const GAP = { 2464: 7000, 126: 9400 };
const fleet = lines.flatMap((l, k) => { const gap = GAP[l.route_id] ?? 2700; return Array.from({ length: Math.round(l.line.length / gap) }, (_, i) => ({ id: `${l.shape_id}-${i}`, l, s0: i * gap + ((k * 731) % 1900) })); });
// Рейс, як у міста: машина_коло_напрямок. Наступний рейс тієї самої машини їде назад.
const tripId = (b, next = false) => { const n = 900 + fleet.indexOf(b), d = b.l.t.direction_id; return next ? `${n}_${d ? 2 : 1}_${d ? 0 : 1}` : `${n}_1_${d}`; };
const at = (b, t) => { const s = (b.s0 + ((t - now0) / 1000) * SPEED) % b.l.line.length; return s + Math.sin(s / 160) * 24; };
const jitter = () => (Math.random() - 0.5) * 0.00009;
const step = () => Math.floor(Date.now() / 10000) * 10000;

function vehicles(all) {
  const t = step();
  return fleet.map((b) => {
    const p = b.l.line.at(at(b, t));
    return { id: b.id, tripId: tripId(b), routeId: b.l.route_id, directionId: b.l.t.direction_id, lat: p.lat + jitter(), lon: p.lon + jitter(), bearing: p.heading, speed: SPEED, route: name.get(b.l.route_id), fresh: !b.id.endsWith("-3"), age: 6, mine: true };
  }).concat(all ? lines.slice(0, 3).map((l, i) => { const p = l.line.at(l.line.length * 0.6 + i * 700); return { id: "x" + i, tripId: null, routeId: "0", directionId: 0, lat: p.lat + 0.0012, lon: p.lon, bearing: 40, speed: 0, route: ["Т02", "Тр22", "А10"][i], fresh: true, age: 9, mine: false }; }) : []);
}

function departures(o, from, to) {
  const out = [], t = Date.now();
  for (const id of o.route_ids) {
    const p = pickLine(lines.filter((l) => l.route_id === id), stop.get(o.board_stop_id), o.alight_stop_id && stop.get(o.alight_stop_id));
    if (!p) continue;
    const ride = p.alight ? ((p.alight - p.board) / 4.6) * 1000 : null;
    const live = fleet.filter((b) => b.l.route_id === id)
      .map((b) => ({ b, left: p.board - at(b, t) + (b.l.shape_id === p.shape.shape_id ? 0 : b.l.line.length) }))   // зворотні спершу доїдуть до кінцевої
      .filter((x) => x.left > 0 && x.left < 9000).sort((a, b) => a.left - b.left);
    let last = t;
    for (const { b, left } of live) { last = t + (left / SPEED) * 1000; out.push({ tripId: tripId(b, b.l.shape_id !== p.shape.shape_id), route: name.get(id), routeId: id, dep: last, arr: ride && last + ride, planned: last - MIN, source: "gps", turn: b.l.shape_id !== p.shape.shape_id }); }
    for (let d = last + 9 * MIN; d < to; d += 9 * MIN) out.push({ tripId: "s" + d, route: name.get(id), routeId: id, dep: d, arr: ride && d + ride, planned: d, source: "schedule" });
  }
  return out.filter((d) => d.dep >= from && d.dep <= to).sort((a, b) => a.dep - b.dep);
}

const fn = {
  transit: (all) => ({ now: Date.now(), attribution: "Відкриті дані Львівської міської ради, CC BY 4.0", gps: { ok: true, age: 4 }, vehicles: vehicles(all), options: db.commute_options.map((o) => ({ id: o.id, departures: departures(o, Date.now() - MIN, Date.now() + 180 * MIN).slice(0, 8) })) }),
  plan: () => {
    const t = Date.now(), l = first && db.attendance_rules.find((r) => r.rule_key === first.rule_key)?.attend && first.start > t ? first : null;
    const settings = activeSettings(db.user_settings[0]);
    if (!l) return { now: t, settings, target: null, plan: null };
    const opts = db.commute_options.filter((o) => o.building === l.building && o.alight_stop_id);
    if (!opts.length) return { now: t, settings, target: { id: "new", date: today, startTime: l.start_time.slice(0, 5), building: l.building, subject: l.subject }, plan: { status: "noroute" } };
    const plan = planTrip({ now: t, lessonStart: l.start, settings, gpsFresh: true, options: opts.map((o) => ({ id: o.id, routes: o.route_ids.map((id) => ({ id, short: name.get(id) })), walkToMin: o.walk_to_min, walkFromMin: o.walk_from_min, boardName: stop.get(o.board_stop_id).name, departures: departures(o, t - MIN, l.start) })) });
    return { now: t, settings, target: { id: `${today}|${l.rule_key}`, date: today, startTime: l.start_time.slice(0, 5), building: l.building, subject: l.subject }, plan, route: { alightName: stop.get(opts[0]?.alight_stop_id)?.name } };
  },
};

// Сцени «дорогою»: поїздку вже почато.
if (scene === "walk" || scene === "ride") {
  const dep = now0 + (scene === "walk" ? 3.2 : -5) * MIN;
  localStorage.setItem("rozklad-trip", JSON.stringify({ lessonId: `${today}|demo|0`, date: today, startTime: first.start_time.slice(0, 5), building: "Т", routeId: "126", route: name.get("126"), source: "gps", mode: "gps", board: stop.get("4817").name, alightAt: stop.get("4979").name, prepare: dep - 32 * MIN, leave: dep - 7 * MIN, dep, alight: dep + 13 * MIN, arrive: dep + 21 * MIN, margin: 6, late: 0 }));
}

// ---------- Запити ----------
const KEYS = { attendance_rules: ["rule_key"], day_settings: ["dow"], places: ["code"], user_settings: [] };
class Query {
  constructor(t) { this.t = t; this.f = []; this.op = "select"; }
  select() { return this; }
  eq(k, v) { this.f.push((r) => r[k] === v); return this; }
  neq(k, v) { this.f.push((r) => r[k] !== v); return this; }
  gte(k, v) { this.f.push((r) => r[k] >= v); return this; }
  lte(k, v) { this.f.push((r) => r[k] <= v); return this; }
  is(k, v) { this.f.push((r) => (r[k] ?? null) === v); return this; }
  in(k, v) { this.f.push((r) => v.includes(r[k])); return this; }
  order(k, o) { (this.o ??= []).push([k, o?.ascending === false ? -1 : 1]); return this; }
  limit(n) { this.n = [0, n - 1]; return this; }
  range(a, b) { this.n = [a, b]; return this; }
  maybeSingle() { this.one = true; return this; }
  upsert(v) { this.op = "upsert"; this.v = [v].flat(); return this; }
  insert(v) { this.op = "insert"; this.v = [v].flat(); return this; }
  update(v) { this.op = "update"; this.v = v; return this; }
  delete() { this.op = "delete"; return this; }
  run() {
    const rows = (db[this.t] ??= []), hit = (r) => this.f.every((f) => f(r));
    if (this.op === "upsert") for (const v of this.v) { const i = rows.findIndex((r) => KEYS[this.t].every((k) => r[k] === v[k])); i < 0 ? rows.push({ ...v }) : Object.assign(rows[i], v); }
    if (this.op === "insert") for (const v of this.v) rows.push({ id: Date.now() % 1e6, created_at: new Date().toISOString(), revoked_at: null, enabled: true, ...v });
    if (this.op === "update") rows.filter(hit).forEach((r) => Object.assign(r, this.v));
    if (this.op === "delete") db[this.t] = rows.filter((r) => !hit(r));
    if (this.op !== "select") return { data: null, error: null };
    let d = rows.filter(hit);
    if (this.o) d = [...d].sort((a, b) => { for (const [k, s] of this.o) { if (a[k] < b[k]) return -s; if (a[k] > b[k]) return s; } return 0; });
    if (this.n) d = d.slice(this.n[0], this.n[1] + 1);
    return { data: structuredClone(this.one ? d[0] ?? null : d), error: null };
  }
  then(ok) { return new Promise((r) => setTimeout(r, 60 + lag)).then(() => ok(this.run())); }
}

// ---------- Вхід ----------
// Пароль demo-pass підходить завжди; пошта demo@example.com уже зайнята. &closed=1 — реєстрацію закрито.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let session = scene === "login" ? null : { user: { email: "demo@example.com" } };
const heard = [], no = (code) => ({ data: {}, error: { code, status: 400, message: code } });
const enter = (email) => { session = { user: { email } }; for (const f of heard) f("SIGNED_IN", session); return { data: { session }, error: null }; };

export function createClient() {
  return {
    from: (t) => new Query(t),
    rpc: async () => { await wait(60 + lag); return q.has("closed") ? { data: null, error: { code: "PGRST202" } } : { data: true, error: null }; },
    functions: { invoke: async (n) => { await wait(250 + lag); return { data: n.startsWith("transit") ? fn.transit(n.includes("all=1")) : n === "plan" ? fn.plan() : { ok: true, results: [] }, error: null }; } },
    auth: {
      getSession: () => (scene === "load" ? new Promise(() => {}) : Promise.resolve({ data: { session } })),
      onAuthStateChange: (f) => heard.push(f), signOut: async () => {},
      signInWithPassword: async ({ email, password }) => { await wait(700); return password === "demo-pass" ? enter(email) : no("invalid_credentials"); },
      signUp: async ({ email }) => { await wait(700); return email === "demo@example.com" ? no("user_already_exists") : enter(email); },
      updateUser: async ({ password }) => { await wait(700); return password === "demo-pass" ? no("same_password") : { data: { user: session.user }, error: null }; },
    },
  };
}
