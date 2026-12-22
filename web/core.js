// Спільне для всіх екранів: клієнт бази, стан, дати, тема, сповіщення-плашки.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.0/es2022/supabase-js.bundle.mjs"; // одним файлом
import { CONFIG } from "./config.js";
import { kyivToday, mondayOf, addDays } from "./lib/timetable.js";
import { icon } from "./lib/icons.js";

export { CONFIG, kyivToday, mondayOf, addDays, icon };

export const sb = createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

/** Вхід, збережений на пристрої: видно одразу, без мережі, навіть коли ключ уже час оновити. */
const AUTH_KEY = `sb-${new URL(CONFIG.supabaseUrl).hostname.split(".")[0]}-auth-token`;
export function savedSession() {
  try {
    const s = JSON.parse(localStorage.getItem(AUTH_KEY));
    return s?.refresh_token ? s : null;
  } catch { return null; }
}

export const S = {
  session: null,
  tab: "today",
  lessons: [],        // цей і наступний тиждень
  past: [],           // раніше опубліковане: потрібне лише постійному розкладу
  rules: new Map(),   // rule_key → ходжу / не ходжу; немає запису — ще не вирішено
  settings: { subgroup: 1 },
  days: new Map(),    // день тижня → нагадування
  fetches: [],
  loadedAt: null,
  loaded: false,
  offline: false,
  syncing: false,
  open: new Set(),    // розгорнуті блоки
  login: { mode: "signin", open: false, email: "", peek: false, busy: false, error: "" },
};

/** Екрани не знають одне про одного: перемалювати сторінку просять тут. */
export const ui = { render() {}, go() {} };

// ---------- Дрібниці ----------
export const $ = (sel, root = document) => root.querySelector(sel);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function plural(n, one, few, many) {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return one;
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
  return many;
}

export function groupBy(list, key) {
  const m = new Map();
  for (const x of list) (m.get(x[key]) ?? m.set(x[key], []).get(x[key])).push(x);
  return m;
}

// ---------- Час і дати (Київ) ----------
export const hm = (t) => (t ?? "").slice(0, 5);
export const minutes = (t) => { const [h, m] = hm(t).split(":").map(Number); return h * 60 + m; };
const isoToDate = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const utc = (o) => { const f = new Intl.DateTimeFormat("uk-UA", { timeZone: "UTC", ...o }); return (iso) => f.format(isoToDate(iso)); };
export const fullDate = utc({ weekday: "long", day: "numeric", month: "long" });
export const shortDate = utc({ day: "numeric", month: "short" });
const kyivClock = new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" });
export const clock = (ms) => kyivClock.format(new Date(ms));
export const dowOf = (iso) => ((isoToDate(iso).getUTCDay() + 6) % 7) + 1;

export const DOW = ["", "понеділок", "вівторок", "середа", "четвер", "пʼятниця", "субота", "неділя"];
export const DOW2 = ["", "пн", "вт", "ср", "чт", "пт", "сб", "нд"];

export function nowMinutes() {
  const [h, m] = clock(Date.now()).split(":").map(Number);
  return h * 60 + m;
}
export function dayWord(iso) {
  const today = kyivToday();
  if (iso === today) return "Сьогодні";
  if (iso === addDays(today, 1)) return "Завтра";
  return cap(fullDate(iso));
}
export function stamp(ts) {
  const d = kyivToday(new Date(ts));
  const today = kyivToday();
  return `${d === today ? "сьогодні" : d === addDays(today, -1) ? "вчора" : shortDate(d)} о ${clock(new Date(ts))}`;
}

// ---------- Спільні шматки розмітки ----------
/** Цифри часу: змінена цифра виїжджає знизу, решта стоїть на місці. */
export const bigTime = (s) => `<span class="roll" aria-label="${s}">${[...s].map((c, i) => `<i data-key="${i}${c}" style="--i:${i}">${c}</i>`).join("")}</span>`;

export const seg = (action, options, value) => {
  const k = Math.max(0, options.findIndex(([v]) => String(v) === String(value)));
  return `<div class="seg" style="--n:${options.length};--k:${k}">${options.map(([v, t]) => `<button data-action="${action}" data-v="${esc(v)}" aria-pressed="${String(v) === String(value)}">${t}</button>`).join("")}</div>`;
};

/** Справжній перемикач iOS лежить невидимим поверх намальованого: на iPhone він ще й віддає в палець. */
export const toggle = (action, on, data = "", label = "") => `<label class="sw"><input type="checkbox" switch role="switch" data-action="${action}" ${data} aria-label="${esc(label)}" ${on ? "checked" : ""}><i></i></label>`;

export const stepper = (action, field, v) => `<div class="stepper"><button data-action="${action}" data-f="${field}" data-d="-1" aria-label="менше">${icon("minus")}</button><b>${v}</b><button data-action="${action}" data-f="${field}" data-d="1" aria-label="більше">${icon("plus")}</button></div>`;

export const fold = (key, html) => `<div class="fold" data-open="${S.open.has(key)}"><div>${html}</div></div>`;
export const foldButton = (key, text) => `<button class="more" data-action="fold" data-k="${key}" aria-expanded="${S.open.has(key)}">${text}${icon("chevron")}</button>`;

export function toast(msg, ok = false) {
  const el = $("#toast");
  el.innerHTML = `${icon(ok ? "check" : "alert")}<span></span>`;
  el.lastChild.textContent = msg;
  el.hidden = false;
  el.style.animation = "none"; void el.offsetWidth; el.style.animation = "";
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 2800);
}

// ---------- Тема ----------
const THEME_KEY = "rozklad-theme";
export const getTheme = () => localStorage.getItem(THEME_KEY) ?? "auto";
export function applyTheme(t = getTheme()) {
  const root = document.documentElement;
  if (t === "auto") delete root.dataset.theme; else root.dataset.theme = t;
  const bg = getComputedStyle(document.body).backgroundColor;
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) { m.content = bg; m.removeAttribute("media"); }
}
/** Нова тема розходиться колом від місця натискання. */
export function setTheme(t, x, y) {
  localStorage.setItem(THEME_KEY, t);
  const go = () => { applyTheme(t); ui.render(); };
  if (!document.startViewTransition || reduceMotion.matches) return go();
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  document.startViewTransition(go).ready.then(() => {
    document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 520, easing: "cubic-bezier(0.22, 1, 0.36, 1)", pseudoElement: "::view-transition-new(root)" },
    );
  }).catch(() => {});
}
