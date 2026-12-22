// Екран «Карта»: дорога до всіх моїх корпусів (або до одного), автобуси, що їдуть до моїх зупинок, і найближчі відправлення.
import { S, sb, ui, $, esc, icon, clock, seg, stepper, fold, foldButton, toast, reduceMotion } from "./core.js";
import { MapView, tailFrom } from "./map.js";
import { T, optionsOf, placeOf, stopName, shortNo, routeName, colorOf, loadConfig, loadLines, loadLive, departuresOf, reloadTransit, fetchAll } from "./transit.js";
import { nextByRoute } from "./lib/trip.js";
import { vehicleKind, routeNo } from "./lib/vehicles.js";
import { openSheet, updateSheet, closeSheet } from "./sheet.js";
import { plannedBus } from "./today.js";

const M = { view: null, timer: null, building: "", all: false, pick: null, edit: null, coming: 0, failed: false, stops: null };

const buildings = () => [...new Set(T.options.map((o) => o.building))];
/** Усі корпуси, де бувають пари або які вже позначено. */
const letters = () => [...new Set([...T.places.map((p) => p.code), ...S.lessons.map((l) => l.building)])].filter((x) => x && x !== "home").sort((a, b) => a.localeCompare(b, "uk"));
/** Корпус, на якому зосередились; порожньо — видно дорогу до всіх. */
const chosen = () => (buildings().includes(M.building) ? M.building : "");
/** Корпуси на карті: спершу той, де найближча пара. */
const shown = () => {
  const next = ui.nextBuilding?.();
  return buildings().filter((b) => !chosen() || b === chosen()).sort((a, b) => (b === next) - (a === next));
};
const shownOptions = () => shown().flatMap(optionsOf);

// ---------- Карта ----------
function scene() {
  const opts = shownOptions(), home = placeOf("home");
  const at = (id) => (id && T.stops.get(id) ? { ...T.stops.get(id), name: stopName(id) } : null);
  return {
    lines: T.lines.filter((x) => opts.some((o) => o.id === x.optionId)),
    home: home?.lat != null ? home : null,
    trips: shown().map((b) => {
      const list = optionsOf(b), main = list.find((o) => o.alight_stop_id) ?? list[0], place = placeOf(b);
      return { boardStop: at(main.board_stop_id), alightStop: at(main.alight_stop_id), walkTo: main.walk_to_min, building: place?.lat != null ? place : null };
    }),
  };
}

/**
 * Автобуси для карти: ті, що їдуть до моєї зупинки, і ті, що приїдуть наступними, хоч зараз іще прямують до кінцевої.
 * Решта — лише на прохання. next — найближчий на кожному маршруті до корпусу: його видно завжди.
 */
function buses() {
  const opts = shownOptions(), out = [], now = Date.now();
  const soon = opts.flatMap((o) => departuresOf(o.id)).filter((d) => d.vehicleId && d.dep > now - 30000).sort((a, b) => a.dep - b.dep);
  const eta = new Map(), first = new Map();    // машина → за скільки хвилин; маршрут → машина, що приїде першою
  for (const d of soon) {
    if (!eta.has(d.vehicleId)) eta.set(d.vehicleId, Math.round((d.dep - now) / 60000));
    if (!first.has(d.routeId)) first.set(d.routeId, d.vehicleId);
  }
  const way = (v) => T.lines.find((l) => l.routeId === v.routeId && opts.some((o) => o.id === l.optionId));
  for (const v of T.live.vehicles) {
    const mine = way(v), x = v.directionId == null || mine?.direction == null || v.directionId === mine.direction ? mine : null;
    const base = { id: v.id, main: mine?.alight != null, no: routeNo(v.route), kind: vehicleKind(v.route), lat: v.lat, lon: v.lon, bearing: v.bearing, speed: v.speed, fresh: v.fresh, eta: eta.get(v.id) ?? null, way: mine };
    const q = x?.line.project(v.lat, v.lon, { bearing: v.speed > 1 ? v.bearing : null });
    const left = q && q.d < 90 ? x.board - q.s : null;                    // метрів до моєї зупинки
    if (left != null && left > -40) out.push({ ...base, line: x.line, s: q.s, color: colorOf(v.routeId) });
    else if (first.get(v.routeId) === v.id) out.push({ ...base, line: null, turn: true, color: colorOf(v.routeId) });
    else if (M.all && M.view.inside(v.lat, v.lon)) out.push({ ...base, line: null, color: v.mine === false ? "#8595aa" : colorOf(v.routeId), eta: null, dim: true });
  }
  const coming = out.filter((b) => !b.dim && b.fresh && b.eta != null).sort((a, b) => a.eta - b.eta);
  // Виділяємо автобус із плану, а якщо його немає — найближчий із тих, що довезуть до корпусу.
  const plan = plannedBus(), mine = plan && soon.find((d) => d.routeId === plan.routeId && Math.abs(d.dep - plan.dep) < 90000)?.vehicleId;
  const hot = coming.find((b) => mine && b.id === mine) ?? coming.find((b) => b.main) ?? coming[0];
  if (hot) hot.hot = true;
  M.coming = coming.length;
  const seen = out.filter((b) => (b.line ? b.s >= tailFrom(b.way) : M.view.inside(b.lat, b.lon)));   // решта — в тумані
  const next = coming.filter((b) => b.main && first.get(b.way.routeId) === b.id);
  for (const b of next) b.next = true;
  return { list: seen, next };
}

const showBuses = () => { const b = buses(); M.view.setBuses(b.list, b.next); };

function draw({ fit = false, animate = false } = {}) {
  const v = M.view, s = scene();
  if (!v?.map) return;
  v.setScene(s);
  if (T.live) showBuses();
  if (fit) v.fit(animate);
}

export async function mountMap() {
  const el = $("#mapbox");
  if (!el || M.view) return;
  const view = M.view = new MapView(el, { onPick, edges: $("#mapedge") });
  M.failed = false;
  const gone = () => M.view !== view;
  if (T.live && Date.now() - T.live.now > 30000) T.live = null;      // давно бачені автобуси вже не там
  const live = loadLive(M.all);
  try {
    await view.mount();
    if (gone()) return view.destroy();
    if (!T.ready) await loadConfig();
    await loadLines();
  } catch (e) {
    console.warn("map", e);
    if (gone()) return;
    unmountMap();
    M.failed = true;
    return ui.render();
  }
  if (gone()) return view.destroy();
  draw({ fit: true });
  el.classList.add("on");
  ui.render();
  // Дозвіл на геолокацію не просимо без потреби: лише якщо вже дано або після кнопки.
  navigator.permissions?.query({ name: "geolocation" }).then((p) => p.state === "granted" && !gone() && view.locate()).catch(() => {});
  M.timer = setInterval(refresh, 10000);
  await live;          // дорогу видно й без автобусів: вони зʼявляться, щойно відповість місто
  if (gone() || !T.live) return;
  showBuses();
  ui.render();
}

async function refresh() {
  if (document.hidden || !M.view?.map) return;
  await loadLive(M.all);
  if (!M.view?.map || !T.live) return;
  showBuses();
  ui.render();
}

export function unmountMap() {
  clearInterval(M.timer);
  M.view?.destroy();
  M.view = null;
  M.pick = null;
}

// ---------- Панель ----------
function status() {
  const g = T.live?.gps;
  if (M.failed) return ["off", "Немає звʼязку"];
  if (!T.live) return ["wait", "Шукаю автобуси"];
  if (!g?.ok) return ["off", "Без GPS, час за розкладом"];
  if (!M.coming) return ["", "Зараз до тебе ніхто не їде"];
  return ["", "Автобуси наживо"];
}

function board(o) {
  const now = Date.now(), rows = nextByRoute(departuresOf(o.id), o.route_ids, now);
  return `<section class="stop-card" data-key="opt-${o.id}">
    <header><span class="bld" aria-label="Корпус ${esc(o.building)}">${esc(o.building)}</span><p><b>${esc(stopName(o.board_stop_id))}</b>${o.alight_stop_id ? `${icon("arrow")}${esc(stopName(o.alight_stop_id))}` : "<span>далі сам</span>"}</p>
      <button class="round small" data-action="opt-edit" data-id="${o.id}" aria-label="Змінити маршрут">${icon("edit")}</button></header>
    ${rows.map(({ routeId, list: [a, b] }) => `<div class="bus-row" data-key="${esc(routeId)}"><span class="no" style="--c:${colorOf(routeId)}">${esc(shortNo(routeId))}</span>
      ${!T.live ? '<span class="sk sk-text"></span>' : a ? `<p><b class="${a.live && !a.turn ? "live" : ""}">${a.dep - now < 45000 ? "зараз" : `${Math.round((a.dep - now) / 60000)} хв`}</b>${clock(a.dep)}${a.turn ? ", після розвороту" : a.live ? "" : ", за розкладом"}</p>${b ? `<em>далі ${clock(b.dep)}</em>` : ""}` : "<p>найближчим часом немає</p>"}</div>`).join("")}
  </section>`;
}

function places() {
  const row = (p, name) => `<div class="row"><p><b>${name}</b><small${p?.lat == null ? ' class="warn"' : ""}>${p?.lat == null ? "не позначено" : esc(p.address ?? "позначено на карті")}</small></p><button class="link" data-action="pick-place" data-code="${esc(p?.code ?? "home")}">${p?.lat == null ? "Позначити" : "Змінити"}</button></div>`;
  return `<div class="group">${row(placeOf("home") ?? { code: "home" }, "Дім")}${letters().map((code) => row(placeOf(code) ?? { code }, `Корпус ${esc(code)}`)).join("")}</div>
    <button class="btn soft" data-action="opt-new">${icon("plus")}Додати маршрут</button>`;
}

/** Поки карта вантажиться: дорога від дому до корпусів, якою біжить вогник. */
const WAY = ["M322 300C262 330 226 296 214 246S176 178 150 152S116 116 92 84", "M322 300C330 232 296 214 284 170S250 118 214 100"];
const mapWait = () => `<svg class="map-wait ghost" data-key="wait" viewBox="0 0 390 380" aria-hidden="true">
  ${WAY.map((d) => `<path class="ln bed" d="${d}"/>`).join("")}${WAY.map((d, i) => `<path class="ln spark" d="${d}" pathLength="1" style="animation-delay:${i * 0.35}s"/>`).join("")}
  <circle class="spot" cx="322" cy="300" r="15"/><rect class="spot" x="77" y="69" width="30" height="30" rx="10"/><rect class="spot" x="199" y="85" width="30" height="30" rx="10"/></svg>`;

export function renderMap() {
  const list = buildings(), [cls, text] = status(), empty = T.ready && !T.options.length;
  return `<header class="top"><h1>Карта</h1>${list.length > 1 ? seg("map-bld", [["", "Усі"], ...list.map((x) => [x, x])], chosen()) : ""}</header>
    <div class="mapwrap${M.failed ? " failed" : ""}" data-key="mapwrap">
      ${M.failed ? `<div class="empty">${icon("map")}<b>Карта не завантажилась</b><button class="btn soft" data-action="map-retry">Спробувати ще</button></div>` : `<div id="mapbox" class="map" data-key="mapbox" data-keep></div>${mapWait()}<div id="mapedge" class="edges" data-key="mapedge" data-keep></div>`}
      <button class="round map-me" data-action="map-me" aria-label="Показати, де я">${icon("target")}</button>
      <a class="osm" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>
      ${M.pick ? `<div class="pickbar" data-key="pickbar"><p>${esc(M.pick.label)}</p><button data-action="pick-cancel">Скасувати</button></div>` : ""}
    </div>
    ${empty ? "" : `<p class="status" data-key="status"><i class="${cls}"></i>${text}<button class="link" data-action="map-all">${M.all ? "Лише мої" : "Усі автобуси"}</button></p>`}
    ${empty ? `<div class="empty" data-key="empty">${icon("bus")}<b>Ще немає маршрутів</b><p>Познач дім і додай, як ти їздиш до корпусу. Далі я рахуватиму, коли виходити.</p></div>${places()}`
      : `<div class="boards" data-key="boards">${T.ready ? shownOptions().map(board).join("") : '<div class="sk sk-board"></div>'.repeat(2)}</div>
    ${foldButton("places", "Дім, корпуси, новий маршрут")}
    ${fold("places", places())}`}
    <p class="foot">${esc(T.live?.attribution ?? "Відкриті дані Львівської міської ради, CC BY 4.0")}</p>`;
}

// ---------- Маршрут у шторці ----------
function optionSheet() {
  const e = M.edit;
  const stopRow = (k, title, empty) => `<div class="row"><p><b>${title}</b><small>${esc(e[k] ? stopName(e[k]) : empty)}</small></p>${k === "alight_stop_id" && e[k] ? '<button class="link" data-action="opt-alight-clear">Прибрати</button>' : ""}<button class="link" data-action="opt-pick" data-v="${k}">${e[k] ? "Змінити" : "Вибрати"}</button></div>`;
  return `<h2>${e.id ? `Дорога до корпусу ${esc(e.building)}` : "Новий маршрут"}</h2>
    <div class="group">
      <div class="row"><p><b>Корпус</b></p>${seg("opt-bld", letters().map((x) => [x, x]), e.building)}</div>
      ${stopRow("board_stop_id", "Сідаю", "вибери на карті")}
      ${stopRow("alight_stop_id", "Виходжу", "можна не задавати: покажу лише підʼїзд")}
      <div class="row"><p><b>Пішки до зупинки</b><small>хвилин</small></p>${stepper("opt-step", "walk_to_min", e.walk_to_min)}</div>
      <div class="row"><p><b>Від зупинки до аудиторії</b><small>хвилин</small></p>${stepper("opt-step", "walk_from_min", e.walk_from_min)}</div>
    </div>
    <div class="chips">${e.route_ids.map((r) => `<button class="no big" style="--c:${colorOf(r)}" data-action="opt-route-del" data-v="${esc(r)}" data-key="${esc(r)}" aria-label="Прибрати маршрут ${esc(shortNo(r))}">${esc(shortNo(r))}${icon("x")}</button>`).join("")}
      <label class="add">${icon("plus")}Маршрут<select id="route-add" aria-label="Додати маршрут"><option value="">Вибери маршрут</option>${[...T.routes.values()].filter((r) => !e.route_ids.includes(r.route_id)).sort((a, b) => a.short_name.localeCompare(b.short_name, "uk", { numeric: true })).map((r) => `<option value="${esc(r.route_id)}">${esc(r.short_name)}, ${esc(r.long_name ?? "")}</option>`).join("")}</select></label></div>
    <button class="btn" data-action="opt-save"${e.board_stop_id && e.route_ids.length && e.building ? "" : " disabled"}>Зберегти</button>
    ${e.id ? '<button class="btn soft danger" data-action="opt-delete">Видалити маршрут</button>' : ""}
    <p class="foot">Розклад нового маршруту підтягнеться вночі, живі автобуси видно одразу.</p>`;
}
const editSheet = () => openSheet(optionSheet, () => { M.edit = null; });

/** Маршрути чи місця змінилися: тут або, поки застосунок був закритий, на іншому пристрої (тоді без повідомлення). */
export async function apply(ok) {
  if (!ok && (M.edit || M.pick || !M.view?.map)) return;
  await reloadTransit();
  await loadLive(M.all);
  draw({ fit: true, animate: true });
  ui.render();
  if (ok) toast(ok, true);
}

async function saveOption() {
  const e = M.edit;
  const row = { building: e.building, board_stop_id: e.board_stop_id, alight_stop_id: e.alight_stop_id, route_ids: e.route_ids, walk_to_min: e.walk_to_min, walk_from_min: e.walk_from_min };
  const { error } = e.id ? await sb.from("commute_options").update(row).eq("id", e.id) : await sb.from("commute_options").insert(row);
  if (error) return toast("Не вдалося зберегти");
  M.building = e.building;
  closeSheet();
  apply("Маршрут збережено");
}

// ---------- Вибір на карті ----------
function startPick(pick) {
  if (!M.view?.map) return toast("Карта ще завантажується");
  M.pick = pick;
  closeSheet({ silent: true });
  ui.render();
  $(".mapwrap")?.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "center" });
  if (pick.kind === "place") return M.view.startPick("point");
  (M.stops ? Promise.resolve(M.stops) : fetchAll(() => sb.from("gtfs_stops").select("stop_id,name,lat,lon").order("stop_id")).then((x) => (M.stops = x)))
    .then((all) => M.pick === pick && M.view?.startPick("stop", all), () => toast("Не вдалося завантажити зупинки"));
}

function endPick() {
  M.pick = null;
  M.view?.stopPick();
  draw({ fit: true, animate: true });
  ui.render();
}

async function onPick(x) {
  const p = M.pick;
  if (!p) return;
  if (p.kind !== "place") {
    T.stops.set(x.stop_id, x);
    M.edit[p.kind] = x.stop_id;
    endPick();
    return editSheet();
  }
  const prev = placeOf(p.code);
  const { error } = await sb.from("places").upsert({ code: p.code, name: prev?.name ?? (p.code === "home" ? "Дім" : `Корпус ${p.code}`), address: null, lat: x.lat, lon: x.lon });
  endPick();
  if (error) return toast("Не вдалося зберегти");
  apply(p.code !== "home" ? `Корпус ${p.code} позначено` : prev?.lat == null ? "Дім позначено" : "Дім перенесено");
}

// ---------- Дії ----------
export const mapActions = {
  "map-bld": (t) => { M.building = t.dataset.v; draw({ fit: true, animate: true }); ui.render(); },
  "map-all": async () => { M.all = !M.all; ui.render(); await refresh(); },
  "map-retry": () => { M.failed = false; ui.render(); mountMap(); },
  "map-bus": (t) => M.view?.map && M.view.goBus(t.dataset.v),
  "map-me": () => M.view?.map && M.view.locate((c) => {
    if (!c) toast("Не бачу, де ти: дозволь геолокацію");
    else if (!M.view.goTo(c)) toast("Ти далеко від маршруту");
  }),
  "opt-edit": (t) => { M.edit = structuredClone(T.options.find((o) => o.id === Number(t.dataset.id))); editSheet(); },
  "opt-new": () => { M.edit = { building: chosen() || (ui.nextBuilding?.() ?? letters()[0]), board_stop_id: null, alight_stop_id: null, route_ids: [], walk_to_min: 5, walk_from_min: 5 }; editSheet(); },
  "opt-bld": (t) => { M.edit.building = t.dataset.v; updateSheet(); },
  "opt-step": (t) => { const f = t.dataset.f; M.edit[f] = Math.max(0, Math.min(60, M.edit[f] + Number(t.dataset.d))); updateSheet(); },
  "opt-alight-clear": () => { M.edit.alight_stop_id = null; updateSheet(); },
  "opt-route-del": (t) => { M.edit.route_ids = M.edit.route_ids.filter((r) => r !== t.dataset.v); updateSheet(); },
  "opt-save": saveOption,
  "opt-delete": async () => {
    const { error } = await sb.from("commute_options").delete().eq("id", M.edit.id);
    if (error) return toast("Не вдалося видалити");
    closeSheet();
    apply("Маршрут видалено");
  },
  "opt-pick": (t) => startPick({ kind: t.dataset.v, label: t.dataset.v === "board_stop_id" ? "Торкнись зупинки, де сідаєш" : "Торкнись зупинки, де виходиш" }),
  "pick-place": (t) => startPick({ kind: "place", code: t.dataset.code, label: t.dataset.code === "home" ? "Торкнись місця, де твій дім" : `Торкнись місця корпусу ${t.dataset.code}` }),
  "pick-cancel": () => { endPick(); if (M.edit) editSheet(); },
};
export function addRoute(id) {
  if (!M.edit || !id) return;
  M.edit.route_ids = [...M.edit.route_ids, id];
  updateSheet();
}
