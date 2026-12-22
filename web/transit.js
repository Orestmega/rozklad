// Мої місця й варіанти дороги, лінії маршрутів і живі автобуси. Спільне для «Сьогодні» й «Карти».
import { sb, kyivToday } from "./core.js";
import { Line, pickLine } from "./lib/geo.js";
import { stopShort } from "./lib/week.js";
import { routeNo } from "./lib/vehicles.js";
import { matchBuses } from "./lib/runs.js";

export const T = {
  places: [],
  options: [],
  routes: new Map(),   // route_id → { short_name, long_name }
  stops: new Map(),    // stop_id → { name, lat, lon }
  lines: [],           // { optionId, routeId, direction, line, board, alight, stops }
  live: null,          // остання відповідь функції transit
  ready: false,        // є що показувати: щойно прочитане або збережене з минулого разу
  fresh: false,        // цього разу вже звірили з базою
};
const CONFIG_KEY = "rozklad-config";
const byId = (list, key) => new Map(list.map((x) => [x[key], x]));
try {
  const c = JSON.parse(localStorage.getItem(CONFIG_KEY));
  if (c) Object.assign(T, { places: c.places, options: c.options, routes: byId(c.routes, "route_id"), stops: byId(c.stops, "stop_id"), ready: true });
} catch { /* битий кеш — прочитаємо з бази */ }

// Один спокійний ряд кольорів: маршрути до корпусу розрізняються, «далі сам» — сірий.
const MAIN = ["#2f6fed", "#0f9d8a", "#7a5af0"];
const SIDE = "#6b7f96";

export const optionsOf = (building) => T.options.filter((o) => o.building === building);
export const placeOf = (code) => T.places.find((p) => p.code === code);
export const stopName = (id) => stopShort(T.stops.get(id)?.name ?? id);
export const routeName = (id) => T.routes.get(id)?.short_name ?? id;
export const shortNo = (id) => routeNo(routeName(id));

export function colorOf(id) {
  for (const o of T.options) {
    const i = o.alight_stop_id ? o.route_ids.indexOf(id) : -1;
    if (i >= 0) return MAIN[i % MAIN.length];
  }
  return SIDE;
}

/** Усі рядки запиту: база віддає щонайбільше 1000 за раз. */
export async function fetchAll(query) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query().range(from, from + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

/** Місця, маршрути й назви зупинок. Повертає true, якщо щось відрізняється від збереженого. */
export async function loadConfig() {
  const [p, o, r] = await Promise.all([
    sb.from("places").select("*").order("code"),
    sb.from("commute_options").select("*").order("building").order("priority").order("id"),
    T.fresh ? null : sb.from("gtfs_routes").select("route_id,short_name,long_name").order("route_id"),
  ]);
  const err = p.error ?? o.error ?? r?.error;
  if (err) throw err;
  T.places = p.data;
  T.options = o.data;
  if (r) T.routes = byId(r.data, "route_id");
  const mine = [...new Set(T.options.flatMap((x) => [x.board_stop_id, x.alight_stop_id]))].filter(Boolean), ids = mine.filter((id) => !T.fresh || !T.stops.has(id));
  if (ids.length) {
    const s = await sb.from("gtfs_stops").select("stop_id,name,lat,lon").in("stop_id", ids);
    for (const x of s.data ?? []) T.stops.set(x.stop_id, x);
  }
  T.ready = T.fresh = true;
  const now = JSON.stringify({ places: T.places, options: T.options, routes: [...T.routes.values()], stops: mine.flatMap((id) => T.stops.get(id) ?? []) });
  const changed = now !== localStorage.getItem(CONFIG_KEY);
  if (changed) try { localStorage.setItem(CONFIG_KEY, now); } catch { /* памʼять повна — не біда */ }
  return changed;
}

// ---------- Лінії маршрутів ----------
const LINES_KEY = "rozklad-lines-v1";
const signature = () => JSON.stringify(T.options.map((o) => [o.id, o.board_stop_id, o.alight_stop_id, o.route_ids]));

function build(shapes) {
  T.lines = [];
  for (const o of T.options) for (const id of o.route_ids) {
    const board = T.stops.get(o.board_stop_id), alight = o.alight_stop_id ? T.stops.get(o.alight_stop_id) : null;
    if (!board) continue;
    const hit = pickLine(shapes.filter((s) => s.route_id === id), board, alight);
    if (!hit) continue;
    let from = 0;
    const stops = (hit.shape.stops ?? []).flatMap((sid) => {
      const st = T.stops.get(sid);
      if (!st) return [];
      const q = hit.line.project(st.lat, st.lon, { from: Math.max(0, from - 60), first: true });
      from = q.s;
      return [{ ...st, name: stopShort(st.name), s: q.s }];
    });
    T.lines.push({ optionId: o.id, routeId: id, direction: hit.shape.direction_id ?? null, line: hit.line, board: hit.board, alight: hit.alight, stops });
  }
}

/** Лінії беремо раз на день: розклад міста оновлюється вночі. */
export async function loadLines() {
  const sig = signature(), day = kyivToday();
  try {
    const c = JSON.parse(localStorage.getItem(LINES_KEY));
    if (c?.sig === sig && c.day === day) {
      for (const s of c.stops) T.stops.set(s.stop_id, s);
      return build(c.shapes);
    }
  } catch { /* битий кеш — завантажимо знову */ }
  const ids = [...new Set(T.options.flatMap((o) => o.route_ids))];
  if (!ids.length) { T.lines = []; return; }
  const { data: raw, error } = await sb.from("gtfs_shapes").select("shape_id,route_id,coords").in("route_id", ids);
  if (error) throw error;
  // Напрямок і перелік зупинок — з одного рейсу на кожну форму маршруту.
  const trips = (await Promise.all(raw.map((s) => sb.from("gtfs_trips").select("trip_id,shape_id,direction_id").eq("shape_id", s.shape_id).limit(1)))).flatMap((x) => x.data ?? []);
  const times = trips.length ? await fetchAll(() => sb.from("gtfs_stop_times").select("trip_id,stop_sequence,stop_id").in("trip_id", trips.map((t) => t.trip_id)).order("trip_id").order("stop_sequence")) : [];
  const shapes = raw.map((s) => {
    const t = trips.find((x) => x.shape_id === s.shape_id);
    return { ...s, direction_id: t?.direction_id ?? null, stops: t ? times.filter((x) => x.trip_id === t.trip_id).map((x) => x.stop_id) : [] };
  });
  const need = [...new Set(shapes.flatMap((s) => s.stops))].filter((id) => !T.stops.has(id));
  for (let i = 0; i < need.length; i += 150) {
    const { data } = await sb.from("gtfs_stops").select("stop_id,name,lat,lon").in("stop_id", need.slice(i, i + 150));
    for (const x of data ?? []) T.stops.set(x.stop_id, x);
  }
  build(shapes);
  try {
    const used = new Set(shapes.flatMap((s) => s.stops));
    localStorage.setItem(LINES_KEY, JSON.stringify({ sig, day, shapes, stops: [...T.stops.values()].filter((s) => used.has(s.stop_id)) }));
  } catch { /* памʼять повна — не біда */ }
}

/** Живі автобуси й найближчі відправлення. all — увесь транспорт міста. */
export async function loadLive(all = false) {
  const { data, error } = await sb.functions.invoke(all ? "transit?all=1" : "transit", { method: "GET" });
  if (error || !data || data.error) return false;
  T.live = data;
  return true;
}

/** Найближчі відправлення мого варіанта дороги: який саме автобус приїде й коли він справді встигне. */
let seen = {};
export function departuresOf(optionId) {
  const { live, lines } = T;
  if (seen.live !== live || seen.lines !== lines) seen = { live, lines, by: new Map() };
  if (!seen.by.has(optionId)) {
    const o = live?.options.find((x) => x.id === optionId);
    seen.by.set(optionId, o ? matchBuses(o.departures, live.vehicles, (id) => lines.find((l) => l.optionId === optionId && l.routeId === id), live.now) : []);
  }
  return seen.by.get(optionId);
}

/** Зміни в маршрутах чи місцях: забути старі лінії й прочитати все знову. */
export async function reloadTransit() {
  localStorage.removeItem(LINES_KEY);
  await loadConfig();
  await loadLines();
}

export { Line };
