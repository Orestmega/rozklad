// Спільне ядро транспорту: варіанти дороги користувача + відправлення (GPS-прогноз або розклад) + живі автобуси.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.120.0";
import { uaGisProvider } from "./transit-provider.js";
import { kyivToday } from "./timetable.js";
import { kyivEpoch, kyivSeconds } from "./kyivtime.js";
import { carFinder, chainTrips, HORIZON } from "./runs.js";

export const provider = uaGisProvider;
export const FRESH_SEC = 120;

// Кеш фідів на 10 с у межах екземпляра функції. Зберігаємо сам запит: хто прийшов, поки він триває, чекає на нього ж.
let cache: { at: number; data: Promise<any> } | null = null;
export function feeds() {
  if (!cache || Date.now() - cache.at >= 10_000) cache = { at: Date.now(), data: load() };
  return cache.data;
}
async function load() {
  const [v, t] = await Promise.allSettled([provider.fetchVehicles(), provider.fetchTripUpdates()]);
  return {
    vehicles: v.status === "fulfilled" ? v.value : null,
    trips: t.status === "fulfilled" ? t.value : null,
    error: [v, t].filter((x) => x.status === "rejected").map((x: any) => String(x.reason)).join("; ") || null,
  };
}

export interface TransitOpts { all?: boolean; day?: string; fromSec?: number; toSec?: number; limit?: number; building?: string; withAlightOnly?: boolean }

export async function buildTransit(admin: SupabaseClient, userId: string, o: TransitOpts = {}) {
  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  const today = kyivToday();
  const day = o.day ?? today;
  const secOfDay = kyivSeconds();
  const fromSec = o.fromSec ?? secOfDay - 30 * 60;
  const toSec = o.toSec ?? secOfDay + 3 * 3600;

  let q = admin.from("commute_options").select("*").eq("user_id", userId).eq("enabled", true).order("priority");
  if (o.building) q = q.eq("building", o.building);
  const { data: optionsRaw, error } = await q;
  if (error) throw error;
  const options = (optionsRaw ?? []).filter((x: any) => !o.withAlightOnly || x.alight_stop_id);
  const routeIds = [...new Set(options.flatMap((x: any) => x.route_ids))] as string[];
  const stopIds = [...new Set(options.flatMap((x: any) => [x.board_stop_id, x.alight_stop_id]).filter(Boolean))];
  const [{ data: stops }, { data: routes }, f] = await Promise.all([
    admin.from("gtfs_stops").select("*").in("stop_id", stopIds.length ? stopIds : ["-"]),
    o.all ? admin.from("gtfs_routes").select("route_id,short_name,long_name") : admin.from("gtfs_routes").select("route_id,short_name,long_name").in("route_id", routeIds.length ? routeIds : ["-"]),
    feeds(),
  ]);
  const stopById = new Map((stops ?? []).map((s: any) => [s.stop_id, s]));
  const routeById = new Map((routes ?? []).map((r: any) => [r.route_id, r]));

  const gpsAge = f.vehicles ? nowSec - f.vehicles.timestamp : null;
  const rtAge = f.trips ? nowSec - f.trips.timestamp : null;
  const gpsOk = gpsAge !== null && gpsAge <= FRESH_SEC;
  const rtOk = rtAge !== null && rtAge <= FRESH_SEC;

  const vehicles = (f.vehicles?.vehicles ?? [])
    .filter((v: any) => (o.all ? nowSec - v.timestamp <= FRESH_SEC : routeIds.includes(v.routeId) && nowSec - v.timestamp <= 600))
    .map((v: any) => ({ ...v, mine: routeIds.includes(v.routeId), route: routeById.get(v.routeId)?.short_name ?? v.routeId, age: nowSec - v.timestamp, fresh: nowSec - v.timestamp <= FRESH_SEC }));

  // Прогнози з trip_updates — лише для сьогоднішніх рейсів.
  const rt = new Map<string, Map<string, number>>();
  const cars = f.vehicles?.vehicles ?? [], carOf = carFinder(cars);
  const bus = (tripId: string) => { const c = carOf(tripId); return { vehicleId: c?.id ?? null, turn: c?.turn ?? false }; };
  if (rtOk && day === today) for (const t of chainTrips(f.trips.trips.filter((x: any) => routeIds.includes(x.routeId)), cars)) {
    rt.set(t.tripId, new Map(t.stops.filter((s: any) => s.time).map((s: any) => [s.stopId, s.time * 1000])));
  }

  const out = await Promise.all(options.map(async (x: any) => {
    const win = { routes: x.route_ids, day, from_sec: fromSec, to_sec: toSec };
    const { data: sched } = x.alight_stop_id
      ? await admin.rpc("scheduled_departures", { board: x.board_stop_id, alight: x.alight_stop_id, ...win })
      : await admin.rpc("scheduled_board_departures", { board: x.board_stop_id, ...win });
    const seen = new Set<string>();
    const deps: any[] = [];
    for (const s of sched ?? []) {
      seen.add(s.trip_id);
      const planned = kyivEpoch(day, s.dep_sec);
      const ride = s.arr_sec != null ? (s.arr_sec - s.dep_sec) * 1000 : null;
      const ahead = rt.get(s.trip_id), live = ahead?.get(x.board_stop_id);
      if (!live && ahead?.size && planned < now + HORIZON) continue; // рейс іде наживо, а моєї зупинки попереду вже немає: проїхав раніше
      const liveArr = x.alight_stop_id ? ahead?.get(x.alight_stop_id) : undefined;
      const dep = live ?? planned;
      deps.push({
        tripId: s.trip_id, route: routeById.get(s.route_id)?.short_name ?? s.route_id, routeId: s.route_id,
        dep, arr: liveArr ?? (ride != null ? dep + ride : null), planned, source: live ? "gps" : "schedule", ...(live && bus(s.trip_id)),
        delayMin: live ? Math.round((live - planned) / 60000) : null,
      });
    }
    for (const [tripId, times] of rt) {
      if (seen.has(tripId) || !times.has(x.board_stop_id)) continue;
      const trip = f.trips.trips.find((t: any) => t.tripId === tripId);
      if (!x.route_ids.includes(trip.routeId)) continue;
      const dep = times.get(x.board_stop_id)!;
      deps.push({ tripId, route: routeById.get(trip.routeId)?.short_name ?? trip.routeId, routeId: trip.routeId, dep, arr: x.alight_stop_id ? (times.get(x.alight_stop_id) ?? null) : null, planned: null, source: "gps", ...bus(tripId), delayMin: null });
    }
    const upcoming = deps.filter((d) => d.dep >= now - 60_000).sort((a, b) => a.dep - b.dep).slice(0, o.limit ?? 8);
    return {
      id: x.id, building: x.building, note: x.note, walkToMin: x.walk_to_min, walkFromMin: x.walk_from_min,
      rideMin: x.ride_min, intervalMin: x.interval_min,
      board: stopById.get(x.board_stop_id) ?? { stop_id: x.board_stop_id }, alight: x.alight_stop_id ? (stopById.get(x.alight_stop_id) ?? { stop_id: x.alight_stop_id }) : null,
      routes: x.route_ids.map((id: string) => ({ id, short: routeById.get(id)?.short_name ?? id, name: routeById.get(id)?.long_name ?? "" })),
      departures: upcoming,
    };
  }));

  return {
    now, provider: provider.name, attribution: provider.attribution,
    gps: { ok: gpsOk, age: gpsAge, predictionsOk: rtOk, predictionsAge: rtAge, error: f.error },
    vehicles, options: out,
  };
}
