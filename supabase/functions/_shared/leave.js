// «Коли виходити»: чиста логіка без мережі й бази. Працює в Deno і Node (тести).
// Усі моменти — мілісекунди епохи (UTC), тож переведення годинника не впливає на арифметику.

const MIN = 60000;
export const RT_HORIZON_MIN = 45; // приблизно на стільки вперед ua-gis дає прогнози (перевірено 12.12.2026)

/**
 * @param {object} p
 * @param {number} p.now
 * @param {number} p.lessonStart              початок пари
 * @param {object} p.settings                 { prepMin, bufferMin, busWarnMin, walkExtraMin }
 * @param {Array}  p.options                  варіанти дороги до корпусу з висадкою:
 *   { id, routes: [{id, short}], walkToMin, walkFromMin, rideMin?, intervalMin?, boardName, departures: [{ routeId, route, dep, arr|null, source: 'gps'|'schedule', turn? }] }  // turn — автобус живий, але ще везе попередній рейс
 * @param {boolean} p.gpsFresh                чи свіжі дані GPS (≤ 2 хв)
 */
export function planTrip({ now, lessonStart, settings, options, gpsFresh }) {
  const extra = settings.walkExtraMin ?? 0;
  const needArrive = lessonStart - (settings.bufferMin ?? 0) * MIN;
  const all = [];
  for (const o of options) {
    let deps = o.departures ?? [];
    let estimated = false;
    // Немає ні GPS, ні розкладу — ручний інтервал (якщо задано): чесно позначаємо як оцінку.
    if (!deps.length && o.intervalMin) {
      estimated = true;
      deps = [];
      for (let t = now + o.walkToMin * MIN; t <= lessonStart; t += o.intervalMin * MIN) deps.push({ routeId: o.routes[0]?.id, route: o.routes.map((r) => r.short).join("/"), dep: t, arr: null, source: "interval" });
    }
    for (const d of deps) {
      const ride = d.arr != null && !o.rideMin ? d.arr - d.dep : (o.rideMin ?? null) * MIN;
      if (ride == null || Number.isNaN(ride)) continue;
      const arriveBuilding = d.dep + ride + (o.walkFromMin + extra) * MIN;
      const leave = d.dep - (o.walkToMin + extra) * MIN;
      all.push({
        optionId: o.id, routeId: d.routeId, route: d.route, boardName: o.boardName, source: estimated ? "interval" : d.source, turn: !!d.turn,
        dep: d.dep, arrive: arriveBuilding, leave, catchable: leave >= now - 30000, ok: arriveBuilding <= needArrive,
        marginMin: Math.floor((needArrive - arriveBuilding) / MIN),
      });
    }
  }
  all.sort((a, b) => a.dep - b.dep || a.arrive - b.arrive);
  const reachable = all.filter((x) => x.catchable);
  const thisBus = reachable[0] ?? null;
  const nextBus = reachable[1] ?? null;
  const okOnes = reachable.filter((x) => x.ok);
  const lastOk = okOnes.at(-1) ?? null;

  if (!all.length) return { status: "nodata", needArrive, thisBus, nextBus, lastOk, rec: null, mode: "nodata" };
  if (!lastOk) {
    const best = reachable.reduce((m, x) => (!m || x.arrive < m.arrive ? x : m), null);
    return { status: "late", needArrive, thisBus, nextBus, lastOk: null, rec: best, mode: best?.source ?? "nodata", lateMin: best ? Math.ceil((best.arrive - needArrive) / MIN) : null };
  }

  // Що радимо: останній автобус, яким ще встигаєш. Але якщо GPS працює, а цей автобус ще не видно
  // (лише розклад) і він має бути в зоні прогнозів — «невідомо»: радимо найпізніший підтверджений GPS.
  let rec = lastOk;
  let mode = lastOk.source === "gps" ? "gps" : gpsFresh ? "planned" : "schedule";
  let unconfirmedLater = null;
  if (gpsFresh && lastOk.source !== "gps" && lastOk.dep - now <= RT_HORIZON_MIN * MIN) {
    const confirmed = okOnes.filter((x) => x.source === "gps").at(-1);
    if (confirmed) { unconfirmedLater = lastOk; rec = confirmed; mode = "gps"; }
    else mode = "schedule";
  }
  if (lastOk.source === "interval") mode = "interval";
  const prepareAt = rec.leave - (settings.prepMin ?? 0) * MIN;
  // «Автобус наближається»: за busWarnMin хв до моменту, коли треба вийти, щоб на нього встигнути.
  const busWarnAt = rec.leave - (settings.busWarnMin ?? 0) * MIN;
  return { status: "ok", needArrive, thisBus, nextBus, lastOk, rec, mode, unconfirmedLater, prepareAt, busWarnAt, leaveAt: rec.leave };
}

/** Яку пару планувати: першу вибрану пару дня; пари після великої перерви — лише якщо ввімкнено. */
export function lessonsToPlan(dayLessons, { afterBreak = false, breakMin = 90 } = {}) {
  const sorted = [...dayLessons].sort((a, b) => a.start - b.start);
  const out = [];
  sorted.forEach((l, i) => {
    if (i === 0) return out.push(l);
    const gap = (l.start - sorted[i - 1].end) / MIN;
    if (afterBreak && gap >= breakMin) out.push(l);
  });
  return out;
}

/** Профіль «зима»/«літо» → налаштування для розрахунку. */
export function activeSettings(userSettings) {
  const profiles = userSettings?.profiles ?? {};
  const p = profiles[userSettings?.profile ?? "winter"] ?? {};
  return {
    prepMin: p.prep_min ?? 20,
    bufferMin: p.buffer_min ?? 5,
    busWarnMin: p.bus_warn_min ?? 3,
    walkExtraMin: p.walk_extra_min ?? 0,
  };
}
