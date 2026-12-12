// Транспорт для PWA і віджета: живі автобуси моїх маршрутів і найближчі відправлення з моїх зупинок.
// GPS — з провайдера (див. _shared/transit-provider.js); якщо даних немає або вони старші за 2 хв — розклад.
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { uaGisProvider } from "../_shared/transit-provider.js";
import { kyivToday } from "../_shared/timetable.js";
import { kyivEpoch, kyivSeconds } from "../_shared/kyivtime.js";

const provider = uaGisProvider;
const FRESH_SEC = 120;
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

// Кеш фідів на 10 с у межах екземпляра функції.
let cache: { at: number; data: any } | null = null;
async function feeds() {
  if (cache && Date.now() - cache.at < 10_000) return cache.data;
  const [v, t] = await Promise.allSettled([provider.fetchVehicles(), provider.fetchTripUpdates()]);
  const data = {
    vehicles: v.status === "fulfilled" ? v.value : null,
    trips: t.status === "fulfilled" ? t.value : null,
    error: [v, t].filter((x) => x.status === "rejected").map((x: any) => String(x.reason)).join("; ") || null,
  };
  cache = { at: Date.now(), data };
  return data;
}

async function userFrom(req: Request) {
  // Серверні виклики (cron, перевірки): єдиний користувач застосунку.
  const secret = Deno.env.get("CRON_SECRET");
  if (secret && req.headers.get("x-cron-secret") === secret) {
    const { data } = await admin.from("commute_options").select("user_id").limit(1).maybeSingle();
    return data?.user_id ?? null;
  }
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data } = await admin.auth.getUser(token);
  return data.user?.id ?? null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const userId = await userFrom(req);
  if (!userId) return json({ error: "unauthorized" }, 401);
  const all = new URL(req.url).searchParams.get("all") === "1";

  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  const today = kyivToday();
  const secOfDay = kyivSeconds();

  const { data: options, error } = await admin.from("commute_options").select("*").eq("user_id", userId).eq("enabled", true).order("priority");
  if (error) return json({ error: error.message }, 500);
  const routeIds = [...new Set(options.flatMap((o: any) => o.route_ids))];
  const stopIds = [...new Set(options.flatMap((o: any) => [o.board_stop_id, o.alight_stop_id]).filter(Boolean))];
  const [{ data: stops }, { data: routes }, f] = await Promise.all([
    admin.from("gtfs_stops").select("*").in("stop_id", stopIds.length ? stopIds : ["-"]),
    all ? admin.from("gtfs_routes").select("route_id,short_name,long_name") : admin.from("gtfs_routes").select("route_id,short_name,long_name").in("route_id", routeIds.length ? routeIds : ["-"]),
    feeds(),
  ]);
  const stopById = new Map((stops ?? []).map((s: any) => [s.stop_id, s]));
  const routeById = new Map((routes ?? []).map((r: any) => [r.route_id, r]));

  const gpsAge = f.vehicles ? nowSec - f.vehicles.timestamp : null;
  const rtAge = f.trips ? nowSec - f.trips.timestamp : null;
  const gpsOk = gpsAge !== null && gpsAge <= FRESH_SEC;
  const rtOk = rtAge !== null && rtAge <= FRESH_SEC;

  const vehicles = (f.vehicles?.vehicles ?? [])
    .filter((v: any) => (all ? nowSec - v.timestamp <= FRESH_SEC : routeIds.includes(v.routeId) && nowSec - v.timestamp <= 600))
    .map((v: any) => ({ ...v, mine: routeIds.includes(v.routeId), route: routeById.get(v.routeId)?.short_name ?? v.routeId, age: nowSec - v.timestamp, fresh: nowSec - v.timestamp <= FRESH_SEC }));

  // Прогнози з trip_updates: рейс → час на кожній зупинці.
  const rt = new Map<string, Map<string, number>>();
  if (rtOk) for (const t of f.trips.trips) {
    if (!routeIds.includes(t.routeId)) continue;
    rt.set(t.tripId, new Map(t.stops.filter((s: any) => s.time).map((s: any) => [s.stopId, s.time * 1000])));
  }

  const out = await Promise.all(options.map(async (o: any) => {
    const win = { routes: o.route_ids, day: today, from_sec: secOfDay - 30 * 60, to_sec: secOfDay + 3 * 3600 };
    const { data: sched } = o.alight_stop_id
      ? await admin.rpc("scheduled_departures", { board: o.board_stop_id, alight: o.alight_stop_id, ...win })
      : await admin.rpc("scheduled_board_departures", { board: o.board_stop_id, ...win });
    const seen = new Set<string>();
    const deps: any[] = [];
    for (const s of sched ?? []) {
      seen.add(s.trip_id);
      const planned = kyivEpoch(today, s.dep_sec);
      const ride = s.arr_sec != null ? (s.arr_sec - s.dep_sec) * 1000 : null;
      const live = rt.get(s.trip_id)?.get(o.board_stop_id);
      const liveArr = o.alight_stop_id ? rt.get(s.trip_id)?.get(o.alight_stop_id) : undefined;
      const dep = live ?? planned;
      deps.push({
        tripId: s.trip_id, route: routeById.get(s.route_id)?.short_name ?? s.route_id, routeId: s.route_id,
        dep, arr: liveArr ?? (ride != null ? dep + ride : null), planned, source: live ? "gps" : "schedule",
        delayMin: live ? Math.round((live - planned) / 60000) : null,
      });
    }
    // Рейси з прогнозом, яких немає в розкладному вікні.
    for (const [tripId, times] of rt) {
      if (seen.has(tripId) || !times.has(o.board_stop_id)) continue;
      const trip = f.trips.trips.find((t: any) => t.tripId === tripId);
      if (!o.route_ids.includes(trip.routeId)) continue;
      const dep = times.get(o.board_stop_id)!;
      deps.push({ tripId, route: routeById.get(trip.routeId)?.short_name ?? trip.routeId, routeId: trip.routeId, dep, arr: o.alight_stop_id ? (times.get(o.alight_stop_id) ?? null) : null, planned: null, source: "gps", delayMin: null });
    }
    const upcoming = deps.filter((d) => d.dep >= now - 60_000).sort((a, b) => a.dep - b.dep).slice(0, 8);
    return {
      id: o.id, building: o.building, note: o.note, walkToMin: o.walk_to_min, walkFromMin: o.walk_from_min,
      board: stopById.get(o.board_stop_id) ?? { stop_id: o.board_stop_id }, alight: o.alight_stop_id ? (stopById.get(o.alight_stop_id) ?? { stop_id: o.alight_stop_id }) : null,
      routes: o.route_ids.map((id: string) => ({ id, short: routeById.get(id)?.short_name ?? id, name: routeById.get(id)?.long_name ?? "" })),
      departures: upcoming,
    };
  }));

  return json({
    now, provider: provider.name, attribution: provider.attribution,
    gps: { ok: gpsOk, age: gpsAge, predictionsOk: rtOk, predictionsAge: rtAge, error: f.error },
    vehicles, options: out,
  });
});
