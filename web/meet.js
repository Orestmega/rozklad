// «Жива лінія»: автобус і ти їдете двома гілками, що сходяться на зупинці, а далі — разом.
// Позиції рахує lib/trip.js, тут лише малюнок. Маркери рухаються щосекунди плавними CSS-переходами.
import { esc, clock, reduceMotion } from "./core.js";
import { vehicleSvg, vehicleKind, routeNo } from "./lib/vehicles.js";
import { positions } from "./lib/trip.js";
import { stopShort } from "./lib/week.js";

const PATHS = {
  bus: "M64 24H74C110 24 98 68 134 68",
  me: "M42 112H72C110 112 98 68 134 68",
  ride: "M134 68H262",
  walk: "M262 68H318",
};
const HOME = '<path d="M-6.5-.5 0-6l6.5 5.5M-4.6-1.8V6h9.2v-7.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';

const line = (k, cls) => `<path class="ln ${cls}" data-t="${k}" d="${PATHS[k]}" pathLength="1"/>`;
const marker = (kind) => `<g class="mk mk-bus"><g class="rot">${vehicleSvg(kind, 'x="-9" y="-19.5" width="18" height="39"')}</g></g>`;

/** Ключ схеми: поки він той самий, малюнок не перебудовується, а лише рухається. */
export const meetKey = (t) => [t.lessonId, t.routeId, t.board, t.building].join("|");

export function meetSvg(t, color) {
  const no = routeNo(t.route);
  return `<svg class="meet" viewBox="0 0 350 136" style="--c:${color}" role="img" aria-label="Автобус ${esc(no)} і твоя дорога сходяться на зупинці ${esc(stopShort(t.board))}">
    ${line("me", "dots")}${line("walk", "dots")}${line("bus", "thin")}${line("ride", "thick")}
    <g transform="translate(22 24)"><rect class="bullet" x="-20" y="-12" width="40" height="24" rx="12"/><text class="no" y="5">${esc(no)}</text></g>
    <g class="home" transform="translate(22 112)"><circle class="halo" r="14"/><circle r="14"/>${HOME}</g>
    <circle class="stop" cx="134" cy="68" r="7"/><circle class="stop" cx="262" cy="68" r="7"/>
    <g transform="translate(334 68)"><rect class="tile" x="-14" y="-14" width="28" height="28" rx="9"/><text class="letter" y="6">${esc(t.building)}</text></g>
    <text class="nm" x="146" y="94">${esc(stopShort(t.board))}</text><text class="tm" x="146" y="111" data-tm="dep"></text>
    <text class="nm mid" x="262" y="38">${esc(stopShort(t.alightAt))}</text><text class="tm mid" x="262" y="54" data-tm="alight"></text>
    <text class="tm mid" x="334" y="100" data-tm="arrive"></text>
    <g class="mk mk-me"><circle class="halo" r="12"/><circle class="dot" r="6"/></g>
    ${marker(vehicleKind(t.route))}
  </svg>`;
}

function place(svg, sel, branch, p) {
  const g = svg.querySelector(sel);
  const path = svg.querySelector(`[data-t="${branch}"]`);
  if (!path) return;
  const len = path.getTotalLength();
  const a = path.getPointAtLength(Math.max(0, p * len - 1)), b = path.getPointAtLength(Math.min(len, p * len + 1));
  const c = path.getPointAtLength(p * len);
  g.style.transform = `translate(${c.x.toFixed(1)}px, ${c.y.toFixed(1)}px)`;
  const rot = g.querySelector(".rot");
  if (rot) rot.style.transform = `rotate(${(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI + 90).toFixed(1)}deg)`;
}

/** Ставить маркери й час відповідно до моменту now. */
export function updateMeet(svg, t, now, color) {
  svg.style.setProperty("--c", color);
  const { bus, me } = positions(t, now);
  const first = !svg.classList.contains("ready");
  if (first && !reduceMotion.matches) {           // виїзд: автобус докочується від початку гілки до свого місця
    place(svg, ".mk-bus", bus[0] === "gone" ? "ride" : bus[0], 0);
    place(svg, ".mk-me", me[0], 0);
    void svg.getBoundingClientRect();
    svg.classList.add("ready", "arriving");
    setTimeout(() => svg.classList.remove("arriving"), 1300);
  }
  svg.classList.toggle("far", bus[0] === "bus" && bus[1] === 0);
  svg.classList.toggle("gone", bus[0] === "gone");
  svg.classList.toggle("together", me[0] === "ride");
  svg.classList.toggle("at-home", me[0] === "me" && me[1] === 0);
  place(svg, ".mk-bus", bus[0] === "gone" ? "ride" : bus[0], bus[1]);
  place(svg, ".mk-me", me[0], me[1]);
  for (const el of svg.querySelectorAll("[data-tm]")) {
    const v = clock(t[el.dataset.tm]);
    if (el.textContent !== v) el.textContent = v;
  }
}

/** Чекаємо на план: два вогники, автобус і ти, біжать назустріч і далі разом. */
export const ghostSvg = () => `<svg class="meet" viewBox="0 0 350 136" aria-hidden="true">
  ${[PATHS.bus, PATHS.me].map((d) => `<path class="ln bed" d="${d}H318"/>`).join("")}
  ${[PATHS.bus, PATHS.me].map((d) => `<path class="ln spark" d="${d}H318" pathLength="1"/>`).join("")}
  <rect class="spot" x="2" y="12" width="40" height="24" rx="12"/><circle class="spot" cx="22" cy="112" r="14"/><rect class="spot" x="320" y="54" width="28" height="28" rx="9"/>
  <circle class="stop" cx="134" cy="68" r="7"/><circle class="stop" cx="262" cy="68" r="7"/></svg>`;

/** Вільний день: автобус підʼїжджає, чекає на тебе, не дочікується і їде далі. */
export function idleSvg() {
  const still = reduceMotion.matches;
  const way = "M-30 24H74C110 24 98 68 134 68H392";
  return `<svg class="meet idle" viewBox="0 0 350 136" style="--c:var(--accent)" aria-hidden="true">
    <path class="ln thin" d="M-10 24H74C110 24 98 68 134 68H362" pathLength="1"/>
    ${line("me", "dots")}
    <circle class="stop" cx="134" cy="68" r="7"/>
    <g class="home" transform="translate(22 112)"><circle r="14"/>${HOME}</g>
    <g class="zzz"><text x="38" y="96">z</text><text x="47" y="86">z</text><text x="58" y="74">z</text></g>
    <g ${still ? 'transform="translate(134 68)"' : ""}>${still ? "" : `<animateMotion dur="11s" repeatCount="indefinite" rotate="auto" path="${way}" calcMode="spline" keyPoints="0;0.408;0.408;1;1" keyTimes="0;0.34;0.56;0.9;1" keySplines="0.2 0.6 0.3 1;0 0 1 1;0.6 0 0.8 0.5;0 0 1 1"/>`}
      <g transform="rotate(90)">${vehicleSvg("bus", 'x="-9" y="-19.5" width="18" height="39"')}</g></g>
  </svg>`;
}
