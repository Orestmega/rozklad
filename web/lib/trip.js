// Поїздка для екрана «Сьогодні»: з відповіді сервера («коли виходити») — у точки на живій лінії.
// Чиста логіка без мережі й DOM (браузер і тести в Node). Час — мілісекунди епохи.
const MIN = 60000;
export const APPROACH = 15 * MIN; // за стільки до приїзду автобус зʼявляється на своїй гілці

/** Відповідь функції plan + мій варіант дороги (хвилини пішки) → поїздка або null, якщо їхати нічим. */
export function tripFrom(data, option) {
  const p = data?.plan, t = data?.target, r = p?.rec;
  if (!t || !r || (p.status !== "ok" && p.status !== "late")) return null;
  const walkFrom = ((option?.walk_from_min ?? 0) + (data.settings?.walkExtraMin ?? 0)) * MIN;
  return {
    lessonId: t.id, date: t.date, startTime: t.startTime, building: t.building,
    routeId: r.routeId, route: r.route, source: r.source, turn: !!r.turn, mode: p.mode,
    board: r.boardName, alightAt: data.route?.alightName ?? "",
    prepare: p.prepareAt ?? null, leave: r.leave, dep: r.dep, alight: Math.max(r.dep, r.arrive - walkFrom), arrive: r.arrive,
    margin: r.marginMin, late: p.status === "late" ? p.lateMin : 0,
  };
}

/**
 * Яку поїздку показувати. Щойно ти вийшов, сервер радить уже наступний автобус (на цей «не встигнути»),
 * тому розпочату поїздку тримаємо до кінця й лише уточнюємо її час за свіжими даними.
 */
export function currentTrip(saved, data, option, now) {
  const fresh = tripFrom(data, option);
  if (!saved || now < saved.leave || now >= saved.arrive) return fresh;
  if (fresh && fresh.lessonId !== saved.lessonId && fresh.date === saved.date) return fresh;
  const p = data?.plan ?? {};
  const same = [p.thisBus, p.rec, p.nextBus, p.lastOk].find((b) => b && b.routeId === saved.routeId && Math.abs(b.dep - saved.dep) <= 5 * MIN);
  const shift = same ? same.dep - saved.dep : 0;
  return { ...saved, dep: saved.dep + shift, alight: saved.alight + shift, arrive: saved.arrive + shift, source: same?.source ?? saved.source, turn: same?.turn ?? saved.turn };
}

/** wait → prepare → walk → ride → walk2 → done */
export function phase(t, now) {
  if (now < (t.prepare ?? 0)) return "wait";
  if (now < t.leave) return "prepare";
  if (now < t.dep) return "walk";
  if (now < t.alight) return "ride";
  if (now < t.arrive) return "walk2";
  return "done";
}

const part = (now, a, b) => (b <= a ? 1 : Math.max(0, Math.min(1, (now - a) / (b - a))));

/** Де на схемі автобус і де ти: { bus: [гілка, 0…1], me: [гілка, 0…1] }. */
export function positions(t, now) {
  const bus = now < t.dep ? ["bus", part(now, t.dep - APPROACH, t.dep)] : now < t.alight ? ["ride", part(now, t.dep, t.alight)] : ["gone", 1];
  const me = now < t.leave ? ["me", 0] : now < t.dep ? ["me", part(now, t.leave, t.dep)] : now < t.alight ? ["ride", part(now, t.dep, t.alight)] : ["walk", part(now, t.alight, t.arrive)];
  return { bus, me };
}

/** «через 5 хв», «через 2 год 10 хв», «зараз» */
export function inTime(ms) {
  const m = Math.ceil(ms / MIN);
  if (m <= 0) return "зараз";
  if (m < 60) return `через ${m} хв`;
  const h = Math.floor(m / 60);
  return `через ${h} год${m % 60 ? ` ${m % 60} хв` : ""}`;
}

/**
 * Найближчі відправлення без повторів: той самий автобус приходить і з GPS, і з розкладу.
 * Повертає [{ routeId, list: [{ dep, arr, live, turn }] }] у порядку маршрутів.
 */
export function nextByRoute(departures, routeIds, now, n = 2) {
  const live = departures.filter((d) => d.source === "gps");
  return routeIds.map((id) => {
    const mine = departures.filter((d) => d.routeId === id && d.dep >= now - 30000)
      .filter((d) => d.source === "gps" || !live.some((g) => g.routeId === id && (g.planned === d.planned || Math.abs(g.dep - d.dep) <= 3 * MIN)))
      .sort((a, b) => a.dep - b.dep || (b.arr ? 1 : 0) - (a.arr ? 1 : 0));
    const list = [];
    for (const d of mine) {
      if (list.some((x) => Math.abs(x.dep - d.dep) < MIN)) continue;
      list.push({ dep: d.dep, arr: d.arr ?? null, live: d.source === "gps", turn: !!d.turn, tripId: d.tripId });
      if (list.length === n) break;
    }
    return { routeId: id, list };
  });
}
