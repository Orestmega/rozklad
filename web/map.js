// Карта: Leaflet + тайли OpenStreetMap (з підписом, без масового завантаження).
// Дім, корпуси, мої зупинки, лінії маршрутів, живі автобуси з плавним рухом, моя позиція (лише поки карта відкрита).
import { icon } from "./lib/icons.js";

const LEAFLET = "https://unpkg.com/leaflet@1.9.4/dist/";
let L = null;
export async function loadLeaflet() {
  if (L) return L;
  if (!document.querySelector("link[data-leaflet]")) {
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = LEAFLET + "leaflet.css"; css.dataset.leaflet = "1";
    document.head.append(css);
  }
  L = await import(LEAFLET + "leaflet-src.esm.js");
  return L;
}

export const ROUTE_COLORS = ["#2f80ed", "#ff5c8a", "#12b886", "#f59f00", "#7950f2"];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const reduce = matchMedia("(prefers-reduced-motion: reduce)");

export class MapView {
  constructor(el, { onPick } = {}) {
    this.el = el;
    this.onPick = onPick;
    this.buses = new Map();
    this.layers = {};
    this.pickMode = null;
  }

  async mount() {
    await loadLeaflet();
    this.map = L.map(this.el, { zoomControl: false, attributionControl: true, center: [49.833, 24.0], zoom: 13 });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    }).addTo(this.map);
    this.map.attributionControl.setPrefix(false);
    for (const k of ["shapes", "places", "stops", "buses", "pick", "me"]) this.layers[k] = L.layerGroup().addTo(this.map);
    this.map.on("click", (e) => this.pickMode === "point" && this.onPick?.({ lat: e.latlng.lat, lon: e.latlng.lng }));
    this.map.on("zoomend moveend", () => this.pickMode === "stop" && this.drawPickStops());
    return this;
  }

  destroy() {
    this.stopLocate();
    cancelAnimationFrame(this.raf);
    this.map?.remove();
    this.map = null;
  }

  pin(cls, html, size = [36, 36]) {
    return L.divIcon({ className: "pin " + cls, html, iconSize: size, iconAnchor: [size[0] / 2, size[1] / 2] });
  }

  setPlaces(places) {
    const g = this.layers.places.clearLayers();
    for (const p of places) {
      if (p.lat == null) continue;
      const home = p.code === "home";
      L.marker([p.lat, p.lon], { icon: this.pin(home ? "home" : "bld", home ? icon("home") : `<b>${esc(p.code)}</b>`, home ? [40, 40] : [38, 38]), zIndexOffset: 500, keyboard: false })
        .bindTooltip(esc(p.name + (p.address ? " · " + p.address : "")), { direction: "top", offset: [0, -18] }).addTo(g);
    }
  }

  setStops(stops) {
    const g = this.layers.stops.clearLayers();
    for (const s of stops) {
      L.marker([s.lat, s.lon], { icon: this.pin("stop " + (s.role ?? ""), icon("bus"), [28, 28]), zIndexOffset: 300, keyboard: false })
        .bindTooltip(esc(s.name), { direction: "top", offset: [0, -14] }).addTo(g);
    }
  }

  setShapes(shapes, colorOf) {
    const g = this.layers.shapes.clearLayers();
    for (const s of shapes) {
      L.polyline(s.coords, { color: colorOf(s.route_id), weight: 5, opacity: 0.55, lineCap: "round", lineJoin: "round", interactive: false }).addTo(g);
    }
  }

  fit(points) {
    const pts = points.filter((p) => p.lat != null).map((p) => [p.lat, p.lon]);
    if (pts.length) this.map.fitBounds(pts, { padding: [36, 36], maxZoom: 15 });
  }

  // Живі автобуси: плавний перехід від старої позиції до нової.
  setBuses(vehicles, colorOf) {
    const g = this.layers.buses;
    const seen = new Set();
    for (const v of vehicles) {
      seen.add(v.id);
      const html = `<span class="bus-dot" style="--c:${colorOf(v.routeId)}"><i style="transform:rotate(${v.bearing ?? 0}deg)"></i>${esc(v.mine === false ? String(v.route) : String(v.route).replace(/^[А-ЯA-Z]+/, ""))}</span>`;
      let b = this.buses.get(v.id);
      if (!b) {
        const m = L.marker([v.lat, v.lon], { icon: this.pin("busm" + (v.fresh ? "" : " stale") + (v.mine === false ? " other" : ""), html, [44, 30]), zIndexOffset: v.mine === false ? 700 : 800, keyboard: false }).addTo(g);
        b = { m, from: [v.lat, v.lon], to: [v.lat, v.lon], t0: 0 };
        this.buses.set(v.id, b);
      } else {
        b.m.setIcon(this.pin("busm" + (v.fresh ? "" : " stale") + (v.mine === false ? " other" : ""), html, [44, 30]));
        const cur = b.m.getLatLng();
        b.from = [cur.lat, cur.lng];
        b.to = [v.lat, v.lon];
        b.t0 = performance.now();
      }
    }
    for (const [id, b] of this.buses) if (!seen.has(id)) { g.removeLayer(b.m); this.buses.delete(id); }
    if (reduce.matches) { for (const b of this.buses.values()) b.m.setLatLng(b.to); return; }
    cancelAnimationFrame(this.raf);
    const DUR = 1600;
    const step = (now) => {
      let busy = false;
      for (const b of this.buses.values()) {
        const k = Math.min(1, (now - b.t0) / DUR);
        const e = 1 - (1 - k) ** 3;
        b.m.setLatLng([b.from[0] + (b.to[0] - b.from[0]) * e, b.from[1] + (b.to[1] - b.from[1]) * e]);
        if (k < 1) busy = true;
      }
      if (busy) this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  // Моя позиція — лише поки карта відкрита.
  locate() {
    if (!("geolocation" in navigator) || this.watch != null) return;
    this.watch = navigator.geolocation.watchPosition((p) => {
      const ll = [p.coords.latitude, p.coords.longitude];
      if (!this.me) this.me = L.marker(ll, { icon: this.pin("me", "<i></i>", [22, 22]), zIndexOffset: 900, keyboard: false }).addTo(this.layers.me);
      else this.me.setLatLng(ll);
    }, () => {}, { enableHighAccuracy: true, maximumAge: 15000 });
  }
  stopLocate() {
    if (this.watch != null) navigator.geolocation.clearWatch(this.watch);
    this.watch = null;
  }
  centerOnMe() {
    if (this.me) this.map.flyTo(this.me.getLatLng(), 16, { duration: reduce.matches ? 0 : 0.6 });
  }

  // Режими вибору: "point" (будь-яка точка) або "stop" (зупинка з GTFS).
  startPick(mode, allStops) {
    this.pickMode = mode;
    this.allStops = allStops ?? [];
    this.el.classList.add("picking");
    if (mode === "stop") this.drawPickStops();
  }
  stopPick() {
    this.pickMode = null;
    this.el.classList.remove("picking");
    this.layers.pick.clearLayers();
  }
  drawPickStops() {
    const g = this.layers.pick.clearLayers();
    if (this.map.getZoom() < 15) return;
    const b = this.map.getBounds().pad(0.2);
    for (const s of this.allStops) {
      if (!b.contains([s.lat, s.lon])) continue;
      L.marker([s.lat, s.lon], { icon: this.pin("pickstop", "", [18, 18]), zIndexOffset: 1000 })
        .bindTooltip(esc(s.name), { direction: "top", offset: [0, -10] })
        .on("click", () => this.onPick?.(s)).addTo(g);
    }
  }
}
