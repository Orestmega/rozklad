// Чого живий фід міста не каже прямо. Рейс «501_3_1» — це машина 501, третє коло, напрямок 1:
// рейси однієї машини йдуть один за одним, і за номером видно, хто саме приїде наступним рейсом.
const ID = /^(.+)_(\d+)_([01])$/;
// Шлях до кінцевої місто зазвичай перебільшує: на останні зупинки кладе по 2 хв, хоч вони поруч (виміряно 22.12.2026).
// Тому стільки секунд знімаємо: краще зачекати на зупинці, ніж спізнитися на автобус.
const SLACK = 180;

/** Машина й порядок рейсу за день; null — номер іншого вигляду. */
export function runOf(tripId) {
  const m = ID.exec(tripId ?? "");
  return m ? { run: m[1], order: m[2] * 2 + Number(m[3]) } : null;
}

/** Рейс → машина: { id, turn }; turn — вона ще везе попередній рейс і спершу розвернеться. vehicles: [{ id, tripId }] */
export function carFinder(vehicles) {
  const cars = new Map(vehicles.map((v) => { const r = runOf(v.tripId); return [r?.run ?? v.tripId, { id: v.id, order: r?.order }]; }));
  return (tripId) => {
    const r = runOf(tripId), car = cars.get(r?.run ?? tripId);
    return car ? { id: car.id, turn: r != null && r.order > car.order } : null;
  };
}

/**
 * Рейс, що ще не почався, місто прогнозує так, ніби автобус рушає просто зараз, хоч та сама машина ще везе попередній.
 * Насправді раніше, ніж скінчиться попередній (мінус запас), він не рушить: відсуваємо на стільки всі його зупинки.
 * trips: [{ tripId, stops: [{ time }] }], час у секундах.
 */
export function chainTrips(trips, vehicles = []) {
  const now = new Map(), runs = new Map(), shift = new Map();
  for (const v of vehicles) { const r = runOf(v.tripId); if (r) now.set(r.run, r.order); }
  for (const t of trips) {
    const r = runOf(t.tripId), times = t.stops.map((s) => s.time).filter(Boolean);
    if (!r || !times.length) continue;
    if (!runs.has(r.run)) runs.set(r.run, []);
    runs.get(r.run).push({ id: t.tripId, order: r.order, from: Math.min(...times), to: Math.max(...times) });
  }
  for (const [run, list] of runs) {
    let free = -Infinity;      // коли машина звільниться
    for (const t of list.sort((a, b) => a.order - b.order)) {
      const d = t.order <= (now.get(run) ?? -1) ? 0 : Math.max(0, free - SLACK - t.from);
      if (d) shift.set(t.id, d);
      free = t.to + d;
    }
  }
  return trips.map((t) => (shift.has(t.tripId) ? { ...t, stops: t.stops.map((s) => (s.time ? { ...s, time: s.time + shift.get(t.tripId) } : s)) } : t));
}

const FASTEST = 5;            // м/с разом із зупинками й розворотом: швидше їде хіба кожен десятий (виміряно 22.12.2026: зазвичай 3,9)
export const HORIZON = 40 * 60_000;  // мс: так далеко вперед місто точно прогнозує всі зупинки рейсу

/**
 * Відправлення з моєї зупинки очима живих автобусів: хто саме приїде, чи не проїхав уже і чи встигне фізично.
 * departures: [{ tripId, routeId, dep, arr, source }]; vehicles: [{ id, tripId, lat, lon, age }]; now — коли їх бачили, мс;
 * roadOf(routeId) → { line, board }: моя дорога цим маршрутом від кінцевої.
 * Додає vehicleId і turn (автобус іще везе попередній рейс і спершу розвернеться).
 */
export function matchBuses(departures, vehicles, roadOf, now) {
  const carOf = carFinder(vehicles), out = [];
  for (const d of departures) {
    const car = carOf(d.tripId);
    if (!car) { out.push(d); continue; }
    if (d.source !== "gps") {
      // Рейс уже йде, а прогнозу для моєї зупинки немає: автобус її проїхав, хоч за планом мав би приїхати пізніше.
      if (car.turn || d.dep > now + HORIZON) out.push(d);
      continue;
    }
    let dep = d.dep;
    if (car.turn) {
      const v = vehicles.find((x) => x.id === car.id), road = roadOf(d.routeId), q = road?.line.project(v.lat, v.lon);
      if (q?.d < 300) dep = Math.max(dep, now - (v.age ?? 0) * 1000 + ((q.s + road.board) / FASTEST) * 1000);   // до кінцевої і звідти до мене
    }
    out.push({ ...d, dep, arr: d.arr == null ? null : d.arr + dep - d.dep, vehicleId: car.id, turn: car.turn });
  }
  return out.sort((a, b) => a.dep - b.dep);
}
