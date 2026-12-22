// Геометрія маршрутів: лінія в метрах, проєкція точки на неї, шматок лінії. Без залежностей (браузер і тести в Node).
// Місцева площина навколо початку лінії: у межах міста похибка — сантиметри.
const LAT_M = 110540;
const LON_M = 111320;
const rad = (d) => (d * Math.PI) / 180;

/** Відстань між [lat, lon] у метрах. */
export function metres(a, b) {
  return Math.hypot((b[1] - a[1]) * LON_M * Math.cos(rad((a[0] + b[0]) / 2)), (b[0] - a[0]) * LAT_M);
}

/** Найменший кут між двома курсами, 0…180. */
export function turn(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export class Line {
  /** @param {[number, number][]} coords точки [lat, lon] за напрямком руху */
  constructor(coords) {
    this.coords = coords;
    [this.lat0, this.lon0] = coords[0];
    this.kx = LON_M * Math.cos(rad(this.lat0));
    this.pts = coords.map(([la, lo]) => [(lo - this.lon0) * this.kx, (la - this.lat0) * LAT_M]);
    this.cum = [0];
    for (let i = 1; i < this.pts.length; i++) {
      this.cum.push(this.cum[i - 1] + Math.hypot(this.pts[i][0] - this.pts[i - 1][0], this.pts[i][1] - this.pts[i - 1][1]));
    }
    this.length = this.cum.at(-1);
  }

  #seg(s) {
    let lo = 0, hi = this.cum.length - 2;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.cum[m] <= s) lo = m; else hi = m - 1; }
    return lo;
  }

  #heading(i) {
    const [x1, y1] = this.pts[i], [x2, y2] = this.pts[i + 1];
    return ((Math.atan2(x2 - x1, y2 - y1) * 180) / Math.PI + 360) % 360;
  }

  /** Точка на відстані s від початку й курс руху в ній. */
  at(s) {
    const c = Math.max(0, Math.min(this.length, s));
    const i = this.#seg(c);
    const len = this.cum[i + 1] - this.cum[i] || 1;
    const k = (c - this.cum[i]) / len;
    const x = this.pts[i][0] + (this.pts[i + 1][0] - this.pts[i][0]) * k;
    const y = this.pts[i][1] + (this.pts[i + 1][1] - this.pts[i][1]) * k;
    return { lat: this.lat0 + y / LAT_M, lon: this.lon0 + x / this.kx, heading: this.#heading(i) };
  }

  /**
   * Найближче місце на лінії: { s — метри від початку, d — відстань убік }.
   * bearing відсікає зустрічний бік, якщо лінія двічі йде тією самою вулицею;
   * first — перший прохід повз це місце, навіть якщо пізніше лінія пройде трохи ближче.
   */
  project(lat, lon, { bearing = null, from = 0, first = false } = {}) {
    const px = (lon - this.lon0) * this.kx, py = (lat - this.lat0) * LAT_M;
    let best = { s: 0, d: Infinity }, score = Infinity;
    for (let i = 0; i < this.pts.length - 1; i++) {
      if (this.cum[i + 1] < from) continue;
      const [x1, y1] = this.pts[i], [x2, y2] = this.pts[i + 1];
      const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
      const k = l2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2)) : 0;
      const d = Math.hypot(px - x1 - dx * k, py - y1 - dy * k);
      const sc = d + (bearing != null && l2 && turn(bearing, this.#heading(i)) > 100 ? 80 : 0);
      const s = this.cum[i] + Math.sqrt(l2) * k;
      if (sc < score && !(first && s - best.s > 250 && sc > score - 25)) { score = sc; best = { s, d }; }
    }
    return best;
  }

  /** Шматок лінії між відстанями a і b (метри). */
  slice(a, b) {
    const s0 = Math.max(0, Math.min(a, b)), s1 = Math.min(this.length, Math.max(a, b));
    const p0 = this.at(s0), p1 = this.at(s1);
    const out = [[p0.lat, p0.lon]];
    for (let i = 0; i < this.cum.length; i++) if (this.cum[i] > s0 && this.cum[i] < s1) out.push(this.coords[i]);
    out.push([p1.lat, p1.lon]);
    return out;
  }
}

const NEAR_STOP = 90; // зупинка лежить не далі від лінії маршруту

/**
 * Лінія маршруту саме в мій бік: проходить посадку, а потім висадку.
 * Якщо в лінії є список зупинок (sh.stops), напрямок беремо з нього: зустрічний бік вулиці буває ближчим.
 */
export function pickLine(shapes, board, alight) {
  let best = null;
  for (const sh of shapes) {
    if (sh.stops?.length) {
      const i = sh.stops.indexOf(board.stop_id);
      if (i < 0 || (alight && sh.stops.indexOf(alight.stop_id, i + 1) < 0)) continue;
    }
    const line = new Line(sh.coords);
    const b = line.project(board.lat, board.lon, { first: true });
    if (b.d > NEAR_STOP) continue;
    let a = null, score = b.d;
    if (alight) {
      a = line.project(alight.lat, alight.lon, { from: b.s + 150, first: true });
      if (a.d > NEAR_STOP || a.s - b.s < 200) continue;
      score += a.d;
    }
    if (!best || score < best.score) best = { shape: sh, line, board: b.s, alight: a?.s ?? null, score };
  }
  return best;
}
