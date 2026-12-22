// Транспорт згори, носом догори: його повертають за курсом руху. Колір кузова — var(--c).
const GLASS = "#0b1c30";

// Світло фар видно лише вночі; три шматки різної довжини згасають поступово.
const beam = (y) => `<path class="v-beam" d="M5.6 4 ${5.6 - (4 - y) * 0.22} ${y}Q12 ${y - 5} ${18.4 + (4 - y) * 0.22} ${y}L18.4 4z"/>`;
const LIGHTS = `${beam(-6)}${beam(-13)}${beam(-20)}
  <rect x="5.6" y="3.4" width="4" height="1.8" rx=".9" fill="#fff4c9"/><rect x="14.4" y="3.4" width="4" height="1.8" rx=".9" fill="#fff4c9"/>`;
const FRONT = `<path d="M5.3 12C6.4 7.6 17.6 7.6 18.7 12l-.9 4.4c-3.5-1.4-8.1-1.4-11.6 0z" fill="${GLASS}" fill-opacity=".85"/>
  <path d="M7.6 11.2c1.4-1.3 4-1.8 6-1.5" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width=".9" stroke-linecap="round"/>`;
const SIDE = `<path d="M5 9a4 4 0 0 1 3-3.9v41.8A4 4 0 0 1 5 43z" fill="#fff" fill-opacity=".2"/>
  <path d="M19 9a4 4 0 0 0-3-3.9v41.8a4 4 0 0 0 3-3.9z" fill="${GLASS}" fill-opacity=".14"/>`;
const REAR = `<rect x="7" y="44.4" width="10" height="2" rx="1" fill="${GLASS}" fill-opacity=".6"/>`;

const BUS = `<path d="M3.2 11.4 1 12.6v3M20.8 11.4l2.2 1.2v3" fill="none" stroke="var(--c)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
  <rect class="v-body" x="3" y="3" width="18" height="46" rx="5.5"/>${SIDE}${FRONT}
  <rect x="8" y="20" width="8" height="6" rx="1.8" fill="#fff" fill-opacity=".34"/>
  <rect x="8" y="31" width="8" height="9" rx="1.8" fill="${GLASS}" fill-opacity=".2"/>
  <path d="M10.2 33.4v4.2M13.8 33.4v4.2" stroke="#fff" stroke-opacity=".4" stroke-width="1" stroke-linecap="round"/>${REAR}${LIGHTS}`;

const TROLLEY = `<path d="M10 31 8 57M14 31l2 26" stroke="${GLASS}" stroke-opacity=".55" stroke-width="1.1" stroke-linecap="round"/>${BUS}`;

const TRAM = `<rect class="v-body" x="4" y="3" width="16" height="22.5" rx="5"/><rect class="v-body" x="4" y="26.5" width="16" height="22.5" rx="5"/>
  <rect x="8" y="24" width="8" height="4" rx="1" fill="${GLASS}" fill-opacity=".55"/>
  <path d="M6 12C7 8 17 8 18 12l-.8 3.6c-3.2-1.2-7.2-1.2-10.4 0z" fill="${GLASS}" fill-opacity=".85"/>
  <rect x="8.5" y="32" width="7" height="8" rx="1.8" fill="#fff" fill-opacity=".3"/>${LIGHTS}`;

/** Вид транспорту за назвою маршруту: А10 — автобус, Тр22 — тролейбус, Т01 — трамвай. */
export function vehicleKind(route) {
  if (/^Тр/.test(route)) return "trolley";
  if (/^Т/.test(route)) return "tram";
  return "bus";
}

const SHAPES = { bus: BUS, trolley: TROLLEY, tram: TRAM };

/** Готовий <svg>; attrs — x/y/width/height для вкладення в інший SVG. */
export function vehicleSvg(kind = "bus", attrs = "") {
  return `<svg class="veh" viewBox="0 0 24 52" ${attrs} aria-hidden="true">${SHAPES[kind] ?? BUS}</svg>`;
}

/** Номер маршруту без літери: «А10» → «10». Тролейбуси й трамваї лишаємо з літерою, щоб не плутати. */
export const routeNo = (r) => String(r ?? "").replace(/^А0*/, "");
