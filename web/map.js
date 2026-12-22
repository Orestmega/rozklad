// Карта: Leaflet + OpenStreetMap, але не все місто, а коридор навколо мого маршруту. Далі — туман кольору сторінки:
// мапа ніби лежить просто на екрані. Плитки поза коридором навіть не завантажуються.
// Автобуси — згори, носом за курсом, і їдуть уздовж справжньої лінії маршруту.
import { esc, icon, reduceMotion } from "./core.js";
import { vehicleSvg } from "./lib/vehicles.js";
import { metres } from "./lib/geo.js";

const LEAFLET = { js: "https://unpkg.com/leaflet@1.9.4/dist/leaflet-src.esm.js", css: "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" }; // їх зберігає й service worker
const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const CORRIDOR = 640;       // метрів від маршруту до повного туману
const CLEAR = 330;          // стільки біля маршруту видно повністю
const TAIL = 6000;          // метрів дороги перед моєю зупинкою, якою підʼїжджає автобус…
const TAIL_SIDE = 3000;     // …і те саме для маршрутів «далі сам»
const APPROACH = 900;       // стільки цієї дороги видно в кадрі одразу
const POLL = 10000;         // за стільки автобус доїжджає від минулої точки до нової

let L = null;
async function loadLeaflet() {
  if (L) return L;
  if (!document.querySelector("link[data-leaflet]")) {
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = LEAFLET.css; css.dataset.leaflet = "1";
    document.head.append(css);
  }
  L = await import(LEAFLET.js);
  return L;
}

/** Звідки видно дорогу до моєї зупинки, у метрах лінії. Якщо кінцева трохи далі — від самої кінцевої. */
export function tailFrom({ board, alight }) {
  const n = alight == null ? TAIL_SIDE : TAIL;
  return board < n * 1.2 ? 0 : board - n;
}

const ll = (p) => [p.lat, p.lon];
const smooth = (x) => x * x * (3 - 2 * x);
const inMin = (eta) => (eta == null ? "" : eta <= 0 ? "зараз" : `${eta} хв`);

/** Пішохідний шматок: легка дуга замість лінійки (справжніх стежок не знаємо й не вигадуємо). */
function arc(a, b) {
  const mx = (a.lat + b.lat) / 2 + (b.lon - a.lon) * 0.1, my = (a.lon + b.lon) / 2 - (b.lat - a.lat) * 0.1;
  return Array.from({ length: 17 }, (_, i) => {
    const t = i / 16, u = 1 - t;
    return [u * u * a.lat + 2 * u * t * mx + t * t * b.lat, u * u * a.lon + 2 * u * t * my + t * t * b.lon];
  });
}

export class MapView {
  constructor(el, { onPick, edges } = {}) {
    this.el = el;
    this.edges = edges;     // шар поверх карти: автобуси за краєм кадру
    this.onPick = onPick;
    this.buses = new Map();
    this.next = [];
    this.layers = {};
    this.paths = [];
    this.free = false;      // true — вибір місця: видно все місто
  }

  async mount() {
    await loadLeaflet();
    const map = this.map = L.map(this.el, {
      zoomControl: false, attributionControl: false, center: [49.832, 23.995], zoom: 13,
      zoomSnap: 0.25, wheelPxPerZoomLevel: 110, maxBoundsViscosity: 0.9, bounceAtZoomLimits: false,
    });
    const view = this;
    const Near = L.TileLayer.extend({
      _isValidTile(c) { return L.TileLayer.prototype._isValidTile.call(this, c) && view.#near(this._tileCoordsToBounds(c)); },
    });
    this.tiles = new Near(TILES, { maxZoom: 19, detectRetina: true, keepBuffer: 1 }).addTo(map);
    this.#fog();
    for (const k of ["lines", "stops", "places", "buses", "pick", "me"]) this.layers[k] = L.layerGroup().addTo(map);
    map.on("click", (e) => this.pickMode === "point" && this.onPick?.({ lat: e.latlng.lat, lon: e.latlng.lng }));
    map.on("zoomend moveend", () => this.pickMode === "stop" && this.#pickStops());
    map.on("zoom", () => this.#scale());
    map.on("zoomend", () => this.#place());
    map.on("movestart", () => this.edges.classList.add("moving"));
    map.on("moveend", () => {
      if (this.fitted) { this.fitted = false; this.#place(); }     // масштаб міг лишитися тим самим, а місце — ні
      this.#edge();
    });
    this.#scale();
    return this;
  }

  destroy() {
    this.stopLocate();
    cancelAnimationFrame(this.raf);
    this.map?.remove();
    this.map = null;
  }

  #scale() {
    const z = this.map.getZoom();
    this.el.style.setProperty("--vz", Math.max(0.62, Math.min(1.25, 0.72 + (z - 13) * 0.17)).toFixed(2));
    this.el.classList.toggle("far-out", z < 13.6);
  }

  // ---------- Туман ----------
  #fog() {
    const map = this.map;
    const pane = map.createPane("fog");
    pane.style.zIndex = 250;
    pane.style.pointerEvents = "none";
    // Готовий SVG-шар Leaflet сам їздить і масштабується разом із картою; малюємо в ньому своє.
    const r = this.fogLayer = L.svg({ pane: "fog", padding: 0.6 }).addTo(map);
    r._container.innerHTML = `<defs><mask id="fog-mask" class="all" maskUnits="userSpaceOnUse"><rect class="all" fill="#fff"/><g fill="none" stroke="#000" stroke-linecap="round" stroke-linejoin="round"></g></mask></defs><rect class="all fog" mask="url(#fog-mask)"/>`;
    r.on("update", () => this.#drawFog());
  }

  #drawFog() {
    const r = this.fogLayer, map = this.map;
    if (!r?._bounds || !map) return;
    const o = r._bounds.min, size = r._bounds.getSize();
    for (const el of r._container.querySelectorAll(".all")) {
      for (const [k, v] of [["x", o.x], ["y", o.y], ["width", size.x], ["height", size.y]]) el.setAttribute(k, v);
    }
    const g = r._container.querySelector("mask g");
    if (!this.paths.length) { g.innerHTML = ""; return; }
    const d = this.paths.map((p) => "M" + p.map((c) => { const q = map.latLngToLayerPoint(c); return `${q.x.toFixed(1)} ${q.y.toFixed(1)}`; }).join("L")).join("");
    const mpp = (156543.03 * Math.cos((this.paths[0][0][0] * Math.PI) / 180)) / 2 ** map.getZoom();
    const N = 14;
    let html = "", prev = 1;
    for (let i = 1; i <= N; i++) {             // край мʼякий: кожен вужчий штрих прибирає ще трохи туману
      const left = 1 - smooth(i / N);
      const w = (2 * (CORRIDOR - ((CORRIDOR - CLEAR) * i) / N)) / mpp;
      html += `<path d="${d}" stroke-width="${w.toFixed(1)}" stroke-opacity="${(1 - left / prev).toFixed(3)}"/>`;
      prev = left || 1e-6;
    }
    g.innerHTML = html;
  }

  #near(b) {
    if (this.free) return true;
    if (!this.dots) return false;
    const pad = CORRIDOR / 111000;
    const s = b.getSouth() - pad, n = b.getNorth() + pad, w = b.getWest() - pad * 1.55, e = b.getEast() + pad * 1.55;
    return this.dots.some(([la, lo]) => la > s && la < n && lo > w && lo < e);
  }

  /** Чи видно це місце крізь туман. */
  inside(lat, lon) {
    return !!this.dots?.some((d) => metres(d, [lat, lon]) < (CORRIDOR + CLEAR) / 2);
  }

  // ---------- Мій маршрут ----------
  /**
   * lines: [{ line, board, alight, stops: [{ name, lat, lon, s }] }] — board/alight у метрах уздовж лінії;
   * trips: [{ boardStop, alightStop, building, walkTo }] — дорога до кожного корпусу; home і решта — точки { name, lat, lon }.
   */
  setScene({ lines, trips, home }) {
    this.scene = { lines, trips, home };
    const g = this.layers.lines.clearLayers();
    const st = this.layers.stops.clearLayers();
    const pl = this.layers.places.clearLayers();
    const walks = [];
    for (const t of trips) {
      if (home && t.boardStop) walks.push(arc(home, t.boardStop));
      if (t.alightStop && t.building) walks.push(arc(t.alightStop, t.building));
    }
    const tails = lines.map((x) => x.line.slice(tailFrom(x), x.board));
    const rides = lines.filter((x) => x.alight != null).map((x) => x.line.slice(x.board, x.alight));
    this.paths = [...tails, ...rides, ...walks];

    // Точки кожні ~200 м: за ними вирішуємо, які плитки потрібні.
    this.dots = this.paths.flatMap((p) => p.flatMap((c, i) => {
      if (!i) return [c];
      const a = p[i - 1], n = Math.ceil(metres(a, c) / 200);
      return Array.from({ length: n }, (_, k) => [a[0] + ((c[0] - a[0]) * (k + 1)) / n, a[1] + ((c[1] - a[1]) * (k + 1)) / n]);
    }));

    const add = (pts, cls, weight, extra = {}) => L.polyline(pts, { className: cls, weight, lineCap: "round", lineJoin: "round", interactive: false, noClip: true, smoothFactor: 1, ...extra }).addTo(g);
    for (const p of tails) add(p, "ln-tail", 4);
    for (const p of rides) add(p, "ln-case", 11);
    for (const p of rides) add(p, "ln-ride", 6);
    for (const p of walks) add(p, "ln-walk", 4, { dashArray: "0.1 9" });

    const seen = new Set();
    for (const x of lines) for (const s of x.stops ?? []) {
      if (x.alight == null || s.s <= x.board + 40 || s.s >= x.alight - 40 || seen.has(s.stop_id)) continue;
      seen.add(s.stop_id);
      L.circleMarker(ll(s), { className: "st", radius: 2.2, stroke: false, fillOpacity: 1 }).bindTooltip(esc(s.name), { direction: "top", offset: [0, -6] }).addTo(st);
    }
    const pin = (p, cls, html, z = 400) => L.marker(ll(p), { icon: L.divIcon({ className: "pin " + cls, html, iconSize: [0, 0] }), zIndexOffset: z, keyboard: false, interactive: false }).addTo(pl);
    // Одна й та сама зупинка може бути в дорозі до різних корпусів: значок і підпис їй потрібні один раз.
    const once = (key) => { const met = new Set(); return trips.filter((t) => t[key] && !met.has(t[key].stop_id) && met.add(t[key].stop_id)); };
    const boards = once("boardStop"), alights = once("alightStop");
    const near = home && boards.map((t) => t.boardStop).sort((a, b) => metres(ll(home), ll(a)) - metres(ll(home), ll(b)))[0];
    this.marks = [
      home && { p: home, stop: near, el: pin(home, "home", `<b>${icon("home")}</b>`, 300).getElement() },
      ...trips.filter((t) => t.building).map((t) => ({ p: t.building, stop: t.alightStop, el: pin(t.building, "bld", `<b>${esc(t.building.code)}</b>`, 300).getElement() })),
    ].filter(Boolean);
    this.labels = [
      ...boards.map((t) => ({ p: t.boardStop, el: pin(t.boardStop, "stop board", `<i></i><span>${esc(t.boardStop.name)}<small>${t.walkTo} хв пішки</small></span>`, 500).getElement().querySelector("span") })),
      ...alights.map((t) => ({ p: t.alightStop, el: pin(t.alightStop, "stop", `<i></i><span>${esc(t.alightStop.name)}</span>`).getElement().querySelector("span") })),
    ];

    this.tiles.redraw();
    this.#drawFog();
    this.#place();
    if (!reduceMotion.matches) for (const p of this.el.querySelectorAll(".ln-ride")) {
      p.setAttribute("pathLength", "1"); p.classList.add("draw");
      setTimeout(() => { p.classList.remove("draw"); p.removeAttribute("pathLength"); }, 1300);
    }
  }

  /** Підписи зупинок і автобусів стають туди, де найменше закривають. */
  #place() {
    const map = this.map, s = this.scene;
    if (!map || !s || !this.labels) return;
    const px = (p) => map.latLngToContainerPoint(p);
    const box = (q, w, h) => [q.x - w / 2, q.y - h / 2, q.x + w / 2, q.y + h / 2];
    const over = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    // Дім і корпус здалеку злипаються зі своєю зупинкою: відсуваємо значок від неї.
    const taken = this.marks.map(({ p, stop, el }) => {
      const q = px(ll(p)), z = stop ? px(ll(stop)) : q.add([0, -99]);
      const dx = q.x - z.x, dy = q.y - z.y, d = Math.hypot(dx, dy), k = d < 32 ? 32 - d : 0;
      const o = [(d ? dx / d : 0) * k, (d ? dy / d : 1) * k];
      el.style.setProperty("--ox", `${o[0].toFixed(0)}px`);
      el.style.setProperty("--oy", `${o[1].toFixed(0)}px`);
      return box(q.add(o), 34, 34);
    }).concat(this.labels.map((l) => box(px(ll(l.p)), 22, 22)));
    const way = this.dots.map(px), size = map.getSize(), rim = size.x * 0.08;    // біля країв карта блідне
    const best = (spots, limit = Infinity) => {
      let win = null;
      for (const r of spots) {
        const hard = taken.reduce((n, t) => n + over(r, t) * 3, 0);
        const cost = hard + way.filter((q) => q.x > r[0] - 3 && q.x < r[2] + 3 && q.y > r[1] - 3 && q.y < r[3] + 3).length * 90
          + (Math.max(0, rim - r[0]) + Math.max(0, r[2] - size.x + rim)) * 90     // не за край екрана
          + (Math.max(0, size.y * 0.07 - r[1]) + Math.max(0, r[3] - size.y * 0.93)) * 40;   // і не в туман згори та знизу
        if (!win || cost < win.cost - 20) win = { r, cost, hard };
      }
      if (win.hard > limit) return null;     // чужий підпис важливіший за номер далекого автобуса
      taken.push(win.r);
      return win.r;
    };
    for (const { p, el } of this.labels) {
      // Найкраще рівно згори, праворуч, ліворуч чи знизу; коли тісно — навскіс, починаючи від зупинки.
      const q = px(ll(p)), w = el.offsetWidth, h = el.offsetHeight, g = 15;
      const spots = [[-w / 2, -g - h], [g, -h / 2], [-g - w, -h / 2], [-w / 2, g], [2, -g - h], [-2 - w, -g - h], [2, g], [-2 - w, g], [g, -h], [g, 0], [-g - w, -h], [-g - w, 0]];
      const seen = q.x > 0 && q.x < size.x;
      const r = best(spots.map(([x, y]) => {
        const l = seen ? Math.max(rim, Math.min(size.x - w - rim, q.x + x)) : q.x + x;    // біля краю підпис відсувається всередину
        return [l, q.y + y, l + w, q.y + y + h];
      }));
      el.style.translate = `${(r[0] - q.x).toFixed(0)}px ${(r[1] - q.y).toFixed(0)}px`;
    }
    const vz = parseFloat(this.el.style.getPropertyValue("--vz")) || 1;
    for (const b of [...this.buses.values()].sort((x, y) => y.hot - x.hot)) {
      const q = px(b.p), a = (b.h * Math.PI) / 180, el = b.el.querySelector(".tag");
      const up = (Math.abs(Math.cos(a)) * 24 + Math.abs(Math.sin(a)) * 10) * vz + 5, w = el.offsetWidth, h = 22;
      b.el.style.setProperty("--up", `${up.toFixed(0)}px`);
      const r = best([[q.x - w / 2, q.y - up - h, q.x + w / 2, q.y - up], [q.x - w / 2, q.y + up, q.x + w / 2, q.y + up + h]], b.hot ? Infinity : 500);
      el.dataset.side = !r ? "none" : r[1] < q.y ? "top" : "bottom";
    }
  }

  /** Показує мій шлях цілком і трохи дороги перед зупинкою: звідти приїде автобус. */
  fit(animate = false) {
    const s = this.scene;
    if (!s) return;
    const map = this.map;
    map.setMaxBounds(null);
    map.setMinZoom(0);
    const pts = [s.home, ...s.trips.flatMap((t) => [t.building, t.boardStop, t.alightStop])].filter(Boolean).map(ll);
    for (const x of s.lines) if (x.alight != null) pts.push(...x.line.slice(x.board - APPROACH, x.alight));
    if (!pts.length) return;
    this.fitted = true;
    const opt = { paddingTopLeft: [40, 52], paddingBottomRight: [40, 40], maxZoom: 15.5 };
    if (animate && !reduceMotion.matches) map.flyToBounds(pts, { ...opt, duration: 0.7 }); else map.fitBounds(pts, { ...opt, animate: false });
    const all = L.latLngBounds(this.dots);
    clearTimeout(this.lim);
    this.lim = setTimeout(() => {
      if (!this.map || this.free) return;
      map.setMinZoom(Math.min(map.getBoundsZoom(all), map.getZoom()) - 0.25);
      map.setMaxBounds(all.pad(0.18).extend(map.getBounds()));     // разом із цим кадром, щоб карта не поїхала сама
    }, animate ? 900 : 0);
  }

  // ---------- Автобуси ----------
  /**
   * list: [{ id, no, kind, color, line, s, lat, lon, bearing, speed, fresh, eta, hot, dim, turn, next }].
   * line + s — автобус тримається дороги; без line їде навпростець. turn — ще розвернеться на кінцевій.
   * next: найближчі автобуси [{ id, no, color, eta, way, s }] — їх видно завжди, хоч би міткою на краю кадру.
   */
  setBuses(list, next = []) {
    const now = performance.now();
    const seen = new Set();
    for (const v of list) {
      seen.add(v.id);
      let b = this.buses.get(v.id);
      if (b && b.line !== v.line) { this.#drop(v.id); b = null; }
      if (!b) {
        const m = L.marker([v.lat, v.lon], { icon: L.divIcon({ className: "bus", iconSize: [0, 0], html: `<i class="shade"></i><span class="body">${vehicleSvg(v.kind)}</span><b class="tag"><em></em>${icon("turn")}<u></u></b>` }), keyboard: false, interactive: false }).addTo(this.layers.buses);
        b = { m, line: v.line, s: v.s, s0: v.s, s1: v.s, p: [v.lat, v.lon], p0: [v.lat, v.lon], p1: [v.lat, v.lon], h: v.bearing ?? 0, h1: v.bearing ?? 0, t0: now, el: m.getElement() };
        b.body = b.el.querySelector(".body");
        this.buses.set(v.id, b);
        // Поки не прийшла наступна точка, котиться далі зі своєю швидкістю (обережно, щоб не перебігти).
        if (v.line && v.fresh) b.s1 = v.s + Math.min(110, (v.speed ?? 0) * 6);
      } else if (v.line) {
        b.s0 = b.s; b.t0 = now;
        // Назад автобус не їздить: якщо забігли вперед — чекаємо, поки наздожене. Великий розрив — стрибок.
        b.s1 = v.s < b.s && b.s - v.s < 160 ? b.s : v.s;
        if (Math.abs(b.s1 - b.s0) > 1500) b.s0 = b.s = b.s1;
      } else { b.p0 = b.p; b.p1 = [v.lat, v.lon]; b.h1 = v.bearing ?? b.h1; b.t0 = now; }
      b.el.style.setProperty("--c", v.color);
      b.el.classList.toggle("stale", !v.fresh);
      b.el.classList.toggle("hot", !!v.hot);
      b.hot = v.hot ? 1 : 0;
      b.el.classList.toggle("dim", !!v.dim);
      b.el.classList.toggle("turn", !!v.turn);
      b.el.classList.toggle("next", !!v.next);
      b.m.setZIndexOffset(v.hot ? 1200 : v.dim ? 600 : 900);
      b.el.querySelector("em").textContent = v.no;
      const u = b.el.querySelector("u"), eta = inMin(v.eta);
      if (u.textContent !== eta) u.textContent = eta;
    }
    for (const id of [...this.buses.keys()]) if (!seen.has(id)) this.#drop(id);
    this.next = next;
    this.#place();
    this.#edge();
    if (!this.raf) this.#run();
  }

  /** Найближчий автобус, якого в кадрі немає: мітка на краю, там, де його дорога виходить на екран. */
  #edge() {
    const map = this.map, box = this.edges;
    if (!map || !box) return;
    box.classList.remove("moving");
    const size = map.getSize(), mx = size.x * 0.05, my = size.y * 0.09;
    const px = (p) => map.latLngToContainerPoint(p);
    const inside = (q) => q.x > mx && q.x < size.x - mx && q.y > my && q.y < size.y - my;
    const base = this.el.getBoundingClientRect();
    const taken = [...this.el.querySelectorAll(".pin b, .pin i, .pin.stop span, .bus .tag")].map((e) => { const r = e.getBoundingClientRect(); return [r.left - base.left, r.top - base.top, r.right - base.left, r.bottom - base.top]; });
    const keep = new Set();
    for (const v of this.pickMode ? [] : this.next) {
      const b = this.buses.get(v.id), at = b && px(b.p);
      if (at && at.x > 6 && at.x < size.x - 6 && at.y > my / 2 && at.y < size.y - my / 2) continue;     // його й так видно
      const from = tailFrom(v.way), start = v.turn ? from : Math.max(from, v.s);
      let q = null;
      for (let s = start; s <= v.way.board && !q; s += 60) { const c = px(ll(v.way.line.at(s))); if (inside(c)) q = c; }
      const far = at ?? px(ll(v.way.line.at(start)));
      q ??= L.point(Math.max(mx, Math.min(size.x - mx, far.x)), Math.max(my, Math.min(size.y - my, far.y)));
      let el = [...box.children].find((e) => e.dataset.v === String(v.id));
      const fresh = !el;
      if (fresh) {
        el = document.createElement("button");
        el.className = "edge"; el.dataset.v = v.id; el.dataset.action = "map-bus";
        el.innerHTML = `<i></i><em></em>${icon("turn")}<u></u>`;
        box.append(el);
      }
      keep.add(el);
      const eta = inMin(v.eta), dx = far.x - q.x, dy = far.y - q.y;
      el.querySelector("em").textContent = v.no;
      el.querySelector("u").textContent = eta;
      el.setAttribute("aria-label", `Автобус ${v.no}: ${eta || "їде"}${v.turn ? ", ще розвернеться на кінцевій" : ""}. Показати на карті`);
      el.style.setProperty("--c", v.color);
      el.style.setProperty("--a", `${Math.round(Math.atan2(dy, dx) / (Math.PI / 2)) * 90}deg`);
      el.classList.toggle("right", dx > Math.abs(dy));
      el.classList.toggle("turn", !!v.turn);
      el.classList.toggle("here", Math.hypot(dx, dy) < 24);      // дорога починається просто тут: стрілка ні до чого
      const w = el.offsetWidth, h = el.offsetHeight, x = Math.max(10, Math.min(size.x - w - 10, q.x - w / 2));
      let win = null;
      for (const k of [0, -1, 1, -2, 2, -3, 3]) {
        const y = Math.max(my / 2, Math.min(size.y - h - my / 2, q.y - h / 2 + k * (h + 5))), r = [x, y, x + w, y + h];
        const cost = Math.abs(k) * 60 + taken.reduce((n, t) => n + Math.max(0, Math.min(r[2], t[2]) - Math.max(r[0], t[0])) * Math.max(0, Math.min(r[3], t[3]) - Math.max(r[1], t[1])), 0);
        if (!win || cost < win.cost) win = { r, cost };
      }
      taken.push(win.r);
      if (fresh) el.style.transition = "none";       // нова мітка зʼявляється одразу на місці
      el.style.translate = `${win.r[0].toFixed(0)}px ${win.r[1].toFixed(0)}px`;
      if (fresh) { el.offsetWidth; el.style.transition = ""; }
    }
    for (const el of [...box.children]) if (!keep.has(el)) el.remove();
  }

  /** До автобуса, якого не видно в кадрі. */
  goBus(id) {
    const v = this.next.find((x) => String(x.id) === id), b = this.buses.get(v?.id);
    if (v) this.map.flyTo(b ? b.p : ll(v.way.line.at(tailFrom(v.way))), this.map.getZoom(), { duration: reduceMotion.matches ? 0 : 0.6 });
  }

  #drop(id) {
    const b = this.buses.get(id);
    this.buses.delete(id);
    b.el?.classList.add("bye");
    setTimeout(() => b.m.remove(), 300);
  }

  #run() {
    const still = reduceMotion.matches;
    const step = (now) => {
      this.raf = this.map && this.buses.size ? requestAnimationFrame(step) : 0;
      if (!this.map || this.map._animatingZoom) return;
      for (const b of this.buses.values()) {
        const k = still ? 1 : Math.min(1, (now - b.t0) / POLL);
        let h;
        if (b.line) {
          b.s = b.s0 + (b.s1 - b.s0) * k;
          const q = b.line.at(b.s);
          b.p = [q.lat, q.lon];
          h = q.heading;
        } else {
          b.p = [b.p0[0] + (b.p1[0] - b.p0[0]) * k, b.p0[1] + (b.p1[1] - b.p0[1]) * k];
          h = b.h1;
        }
        b.h += (((h - b.h + 540) % 360) - 180) * (still ? 1 : 0.12);   // плавний поворот найкоротшим боком
        b.m.setLatLng(b.p);
        b.body.style.transform = `rotate(${b.h.toFixed(1)}deg)`;
      }
    };
    this.raf = requestAnimationFrame(step);
  }

  // ---------- Моя позиція (лише поки карта відкрита) ----------
  locate(onFirst) {
    if (!("geolocation" in navigator)) return onFirst?.(null);
    if (this.watch != null) return onFirst?.(this.me?.getLatLng() ?? null);
    this.watch = navigator.geolocation.watchPosition((p) => {
      const c = [p.coords.latitude, p.coords.longitude];
      if (!this.map) return;
      if (!this.me) this.me = L.marker(c, { icon: L.divIcon({ className: "pin me", html: "<i></i>", iconSize: [0, 0] }), zIndexOffset: 1500, keyboard: false, interactive: false }).addTo(this.layers.me);
      else this.me.setLatLng(c);
      onFirst?.(this.me.getLatLng());
      onFirst = null;
    }, () => { this.stopLocate(); onFirst?.(null); onFirst = null; }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 12000 });
  }
  stopLocate() {
    if (this.watch != null) navigator.geolocation.clearWatch(this.watch);
    this.watch = null;
  }
  /** true — показали; false — ти далеко від маршруту. */
  goTo(c) {
    const lim = this.map.options.maxBounds;
    if (lim && !lim.contains(c)) return false;
    this.map.flyTo(c, Math.max(15, this.map.getZoom()), { duration: reduceMotion.matches ? 0 : 0.6 });
    return true;
  }

  // ---------- Вибір на карті ----------
  /** mode: "point" — будь-яке місце, "stop" — зупинка. На цей час туман зникає й видно все місто. */
  startPick(mode, stops = []) {
    this.pickMode = mode;
    this.allStops = stops;
    this.free = true;
    clearTimeout(this.lim);
    this.map.setMaxBounds(null);
    this.map.setMinZoom(10);
    this.el.classList.add("picking");
    this.tiles.redraw();
    if (mode === "stop") {
      if (this.map.getZoom() < 15) this.map.setZoom(15);
      this.#pickStops();
    }
  }
  stopPick() {
    this.pickMode = null;
    this.free = false;
    this.el.classList.remove("picking");
    this.layers.pick.clearLayers();
    this.tiles.redraw();
  }
  #pickStops() {
    const g = this.layers.pick.clearLayers();
    if (this.map.getZoom() < 14) return;
    const b = this.map.getBounds().pad(0.2);
    for (const s of this.allStops) {
      if (!b.contains([s.lat, s.lon])) continue;
      L.marker([s.lat, s.lon], { icon: L.divIcon({ className: "pin pick", html: "<i></i>", iconSize: [30, 30] }), zIndexOffset: 2000 })
        .bindTooltip(esc(s.name), { direction: "top", offset: [0, -10] })
        .on("click", () => this.onPick?.(s)).addTo(g);
    }
  }
}
