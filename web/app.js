import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.0";
import { CONFIG } from "./config.js";
import { kyivToday, mondayOf, addDays } from "./lib/timetable.js";
import { icon, subjectIcon } from "./lib/icons.js";
import { dotMatrix } from "./lib/dotmatrix.js";

const sb = createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

const CACHE_KEY = "rozklad-cache-v1";
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

const S = {
  session: null,
  tab: "today",
  weekOffset: 0,
  lessons: [],
  rules: new Map(),
  overrides: new Map(),
  settings: { subgroup: 1 },
  fetches: [],
  loadedAt: null,
  loaded: false,
  offline: false,
  syncing: false,
  login: { mode: null, email: "", busy: false, error: "" },
};

// ---------- Утиліти ----------
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const hm = (t) => (t ?? "").slice(0, 5);
const minutes = (t) => { const [h, m] = hm(t).split(":").map(Number); return h * 60 + m; };
const isoToDate = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fmt = (o) => new Intl.DateTimeFormat("uk-UA", { timeZone: "UTC", ...o });
const F = {
  weekday: fmt({ weekday: "long" }),
  dayMonth: fmt({ day: "numeric", month: "long" }),
  full: fmt({ weekday: "long", day: "numeric", month: "long" }),
  short: fmt({ weekday: "short" }),
  dayNum: fmt({ day: "numeric" }),
};
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const stamp = (ts) => new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(ts));

function kyivNowMinutes() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}
function plural(n, one, few, many) {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return one;
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
  return many;
}
function toast(msg, ok = false) {
  const el = $("#toast");
  el.innerHTML = `${icon(ok ? "check" : "alert")}<span></span>`;
  el.lastChild.textContent = msg;
  el.hidden = false;
  el.style.animation = "none"; void el.offsetWidth; el.style.animation = "";
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 2600);
}

// ---------- Тема ----------
const THEME_KEY = "rozklad-theme";
const getTheme = () => localStorage.getItem(THEME_KEY) ?? "auto";
const PALETTE_KEY = "rozklad-palette";
const PALETTES = [
  { id: "atlas", name: "Атлас", a: "#0a2540", b: "#17518a", dot: "#8fd3ff" },
  { id: "coral", name: "Корал", a: "#ff6a3d", b: "#d9305e", dot: "#ffffff" },
  { id: "forest", name: "Ліс", a: "#0f3d2e", b: "#1d6a4f", dot: "#a8f0c6" },
  { id: "lime", name: "Лайм", a: "#1b1e13", b: "#0e100a", dot: "#d4ff4f" },
  { id: "mono", name: "Графіт", a: "#000000", b: "#3a3a3a", dot: "#ffffff" },
];
const getPalette = () => localStorage.getItem(PALETTE_KEY) ?? "atlas";
function syncThemeColor() {
  const bg = getComputedStyle(document.body).backgroundColor;
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) { m.content = bg; m.removeAttribute("media"); }
}
function applyTheme(t) {
  const root = document.documentElement;
  if (t === "auto") delete root.dataset.theme; else root.dataset.theme = t;
  root.dataset.palette = getPalette();
  syncThemeColor();
}
function setLook(kind, value, x, y) {
  localStorage.setItem(kind === "palette" ? PALETTE_KEY : THEME_KEY, value);
  const t = getTheme();
  const go = () => { applyTheme(t); render({ keepScroll: true }); };
  if (!document.startViewTransition || reduceMotion.matches) return go();
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  document.startViewTransition(go).ready.then(() => {
    document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 520, easing: "cubic-bezier(0.22, 1, 0.36, 1)", pseudoElement: "::view-transition-new(root)" },
    );
  });
}

const SUBGROUP = { "": "уся група", "спец": "спец. підгрупа", "збірна": "збірна група" };
const subgroupLabel = (g) => SUBGROUP[g] ?? `підгрупа ${g}`;

// ---------- Відвідування ----------
function attendance(l) {
  if (S.overrides.has(l.id)) return { attend: S.overrides.get(l.id), source: "week" };
  if (S.rules.has(l.rule_key)) return { attend: S.rules.get(l.rule_key), source: "rule" };
  return { attend: null, source: "new", suggest: suggestFor(l) };
}
function suggestFor(l) {
  if (l.subgroup === "") return true;
  if (/^\d+$/.test(l.subgroup)) return Number(l.subgroup) === Number(S.settings.subgroup);
  return null;
}
const attends = (l) => attendance(l).attend === true;

async function setAttendance(l, attend, scope) {
  const prevRule = S.rules.get(l.rule_key);
  const prevOverride = S.overrides.get(l.id);
  const now = new Date().toISOString();
  let ops;
  if (scope === "rule") {
    S.rules.set(l.rule_key, attend);
    S.overrides.delete(l.id);
    ops = [
      sb.from("attendance_rules").upsert({ rule_key: l.rule_key, attend, updated_at: now }),
      sb.from("attendance_overrides").delete().eq("lesson_id", l.id),
    ];
  } else if (scope === "week") {
    S.overrides.set(l.id, attend);
    ops = [sb.from("attendance_overrides").upsert({ lesson_id: l.id, attend, updated_at: now })];
  } else {
    S.overrides.delete(l.id);
    ops = [sb.from("attendance_overrides").delete().eq("lesson_id", l.id)];
  }
  saveCache();
  render({ keepScroll: true });
  const err = (await Promise.all(ops)).find((r) => r.error)?.error;
  if (err) {
    prevRule === undefined ? S.rules.delete(l.rule_key) : S.rules.set(l.rule_key, prevRule);
    prevOverride === undefined ? S.overrides.delete(l.id) : S.overrides.set(l.id, prevOverride);
    saveCache();
    render({ keepScroll: true });
    toast("Не вдалося зберегти");
  }
}

// ---------- Дані ----------
const range = () => { const mon = mondayOf(kyivToday()); return { from: mon, to: addDays(mon, 13) }; };

function saveCache() {
  localStorage.setItem(CACHE_KEY, JSON.stringify({
    lessons: S.lessons, rules: [...S.rules], overrides: [...S.overrides],
    settings: S.settings, fetches: S.fetches, loadedAt: S.loadedAt,
  }));
}
function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (!c) return;
    Object.assign(S, { lessons: c.lessons, rules: new Map(c.rules), overrides: new Map(c.overrides), settings: c.settings, fetches: c.fetches, loadedAt: c.loadedAt, loaded: true });
  } catch { /* битий кеш ігноруємо */ }
}

async function loadData() {
  const { from, to } = range();
  try {
    const [l, r, o, s, f] = await Promise.all([
      sb.from("lessons").select("*").gte("date", from).lte("date", to).is("removed_at", null).order("date").order("pair"),
      sb.from("attendance_rules").select("rule_key,attend"),
      sb.from("attendance_overrides").select("lesson_id,attend").gte("lesson_id", from).lte("lesson_id", to + "~"),
      sb.from("user_settings").select("*").maybeSingle(),
      sb.from("timetable_fetches").select("*").gte("week_start", from).order("fetched_at", { ascending: false }).limit(40),
    ]);
    const err = [l, r, o, s, f].find((x) => x.error)?.error;
    if (err) throw err;
    S.lessons = l.data;
    S.rules = new Map(r.data.map((x) => [x.rule_key, x.attend]));
    S.overrides = new Map(o.data.map((x) => [x.lesson_id, x.attend]));
    if (s.data) S.settings = s.data;
    else await sb.from("user_settings").upsert({ subgroup: 1 });
    S.fetches = f.data;
    S.loadedAt = new Date().toISOString();
    S.offline = false;
    saveCache();
  } catch (e) {
    S.offline = true;
    console.warn("loadData", e);
  }
  const first = !S.loaded;
  S.loaded = true;
  render({ keepScroll: !first, animate: first });
}

async function syncTimetable() {
  if (S.syncing) return;
  S.syncing = true;
  render({ keepScroll: true });
  const { data, error } = await sb.functions.invoke("timetable-sync", { body: {} });
  S.syncing = false;
  if (error) toast("Сайт деканату не відповів, показую збережене");
  else if (data.results.some((x) => x.status === "error")) toast("Частину розкладу не оновлено");
  else toast("Розклад оновлено", true);
  await loadData();
}

function weekStatus(weekStart) {
  const forWeek = S.fetches.filter((f) => f.week_start === weekStart);
  return { last: forWeek[0], lastOk: forWeek.find((f) => f.status === "ok") };
}

// ---------- Рендер ----------
function render({ keepScroll = false, animate = false } = {}) {
  const view = $("#view");
  const y = scrollY;
  const tabbar = $("#tabbar");
  if (!S.session) {
    tabbar.hidden = true;
    view.innerHTML = renderLogin();
  } else {
    tabbar.hidden = false;
    const tabs = [...tabbar.querySelectorAll("a")];
    tabs.forEach((a) => (a.dataset.tab === S.tab ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
    tabbar.style.setProperty("--k", tabs.findIndex((a) => a.dataset.tab === S.tab));
    const page = S.loaded ? { today: renderToday, week: renderWeek, map: renderMap, settings: renderSettings }[S.tab] : renderSkeleton;
    view.innerHTML = page();
  }
  if (animate) { view.classList.remove("enter"); void view.offsetWidth; view.classList.add("enter"); }
  else if (keepScroll) view.classList.remove("enter");
  if (keepScroll) scrollTo(0, y);
}

function switchTab(tab) {
  if (tab === S.tab) return;
  S.tab = tab;
  render({ animate: true });
  scrollTo(0, 0);
}

function renderSkeleton() {
  const title = { today: "Сьогодні", week: "Тиждень", map: "Карта", settings: "Налаштування" }[S.tab];
  return `<p class="eyebrow">&nbsp;</p><h1>${title}</h1>
    <div class="sk sk-hero"></div>
    <div class="sk-group">${'<div class="sk sk-row"></div>'.repeat(3)}</div>`;
}

const LOGO = `<div class="logo"><svg viewBox="0 0 24 24"><circle class="ring" cx="12" cy="12" r="9"/><path class="hand2" d="M12 12V7"/><path class="hand" d="M12 12l3.5 2"/><circle class="pip" cx="12" cy="12" r="1.4"/></svg></div>`;

function renderLogin() {
  const L = S.login;
  const signup = L.mode === "signup";
  return `<section class="login">
    ${LOGO}
    <h1>${signup ? "Створи вхід" : "З поверненням"}</h1>
    <p class="lead">${signup ? "Придумай пароль від 8 символів. Обліковий запис буде лише один — твій." : "Увійди, щоб бачити свої пари."}</p>
    <form data-form="${signup ? "signup" : "signin"}">
      <input class="field" id="email" type="email" name="email" autocomplete="username" inputmode="email" placeholder="Пошта" value="${esc(L.email)}" required>
      <input class="field" id="password" type="password" name="password" autocomplete="${signup ? "new-password" : "current-password"}" minlength="8" placeholder="Пароль" required>
      <button class="btn" style="margin-top:6px" ${L.busy ? "disabled" : ""}>${L.busy ? `<span class="spinning">${icon("refresh")}</span>` : signup ? "Створити й увійти" : "Увійти"}</button>
    </form>
    ${L.error ? `<p class="err">${icon("alert")}${esc(L.error)}</p>` : ""}
  </section>`;
}

function statusLine(weekStart) {
  const { last, lastOk } = weekStatus(weekStart);
  let text;
  if (S.offline) text = `Офлайн · збережено ${S.loadedAt ? stamp(S.loadedAt) : "—"}`;
  else if (lastOk) text = `Оновлено ${stamp(lastOk.fetched_at)}`;
  else if (last) text = `Перевірено ${stamp(last.fetched_at)}`;
  else text = "Ще не оновлювалось";
  return `<p class="status"><i class="${S.offline ? "off" : ""}"></i>${text}</p>`;
}

const refreshBtn = () => `<button class="iconbtn ${S.syncing ? "spinning" : ""}" data-action="sync" aria-label="Оновити розклад">${icon("refresh")}</button>`;

function groupBy(list, key) {
  const m = new Map();
  for (const x of list) (m.get(x[key]) ?? m.set(x[key], []).get(x[key])).push(x);
  return m;
}

function transferNote(prev, next) {
  if (!prev.building || !next.building || prev.building === next.building) return "";
  const gap = minutes(next.start_time) - minutes(prev.end_time);
  const bt = [prev.building, next.building].sort().join("") === "БТ";
  const tight = bt ? gap < 20 : gap < 10;
  return `<div class="transfer ${tight ? "tight" : ""}">${icon("walk")}<span>Перехід ${esc(prev.building)} → ${esc(next.building)} · ${gap} хв${bt ? ", пішки ~15–20 хв" : ""}</span></div>`;
}

function renderLessonRow(l, showTime) {
  const a = attendance(l);
  const meta = [l.type, l.room, subgroupLabel(l.subgroup)].filter(Boolean).map(esc).join(" · ");
  const hint = a.suggest === true ? "Схоже, це твоє заняття" : a.suggest === false ? "Схоже, це інша підгрупа" : "Ходиш на це заняття?";
  return `<div class="row ${a.attend === false ? "off" : ""}">
    <div class="t">${showTime ? `${hm(l.start_time)}<small>${hm(l.end_time)}</small>` : ""}</div>
    <div>
      <div class="s">${a.source === "new" ? '<span class="newdot" title="нове"></span>' : subjectIcon(l.subject)}<span>${esc(l.subject)}</span></div>
      <div class="m">${meta}</div>
      ${l.teacher ? `<div class="teacher">${esc(l.teacher)}</div>` : ""}
      ${a.source === "week" ? `<div class="tag">${icon("dot")}лише цього тижня</div>` : ""}
    </div>
    <button class="switch" role="switch" aria-checked="${a.attend === null ? "mixed" : a.attend}" aria-label="Ходжу" data-action="toggle" data-id="${esc(l.id)}"></button>
    ${a.source === "new" ? `<div class="ask"><span class="hint">${hint}</span>
      <button class="pill solid" data-action="ask" data-id="${esc(l.id)}" data-v="1">${icon("check")}Ходжу</button>
      <button class="pill" data-action="ask" data-id="${esc(l.id)}" data-v="0">Не ходжу</button></div>` : ""}
  </div>`;
}

function renderDay(date, ls, today) {
  const attended = ls.filter(attends).sort((a, b) => a.pair - b.pair);
  const slots = [...groupBy(ls, "pair")].sort((a, b) => a[0] - b[0]);
  let html = "";
  let group = "";
  let prev = null;
  for (const [, items] of slots) {
    const mine = items.find(attends);
    const note = mine && prev ? transferNote(prev, mine) : "";
    if (note) { html += `<div class="group">${group}</div>${note}`; group = ""; }
    group += items.map((l, k) => renderLessonRow(l, k === 0)).join("");
    if (mine) prev = mine;
  }
  html += group ? `<div class="group">${group}</div>` : "";
  const n = attended.length;
  return `<section class="day" id="d-${date}">
    <h2><div>${cap(F.weekday.format(isoToDate(date)))}${date === today ? "<em>сьогодні</em>" : ""}</div><span>${F.dayMonth.format(isoToDate(date))} · ${n ? `${n} ${plural(n, "пара", "пари", "пар")}` : "вільно"}</span></h2>
    ${html}</section>`;
}

function renderWeek() {
  const today = kyivToday();
  const weekStart = addDays(mondayOf(today), 7 * S.weekOffset);
  const lessons = S.lessons.filter((l) => l.date >= weekStart && l.date <= addDays(weekStart, 6));
  const byDate = groupBy(lessons, "date");
  const newCount = lessons.filter((l) => attendance(l).source === "new").length;
  const strip = [0, 1, 2, 3, 4, 5].map((i) => {
    const d = addDays(weekStart, i);
    const c = new Set((byDate.get(d) ?? []).filter(attends).map((l) => l.pair)).size;
    if (i === 5 && !byDate.has(d)) return "";
    return `<a href="#d-${d}" data-action="jump" data-d="${d}" class="${d === today ? "today" : ""}" style="--c:${c}">${F.short.format(isoToDate(d))}<b>${F.dayNum.format(isoToDate(d))}</b><i></i></a>`;
  }).join("");
  const { lastOk } = weekStatus(weekStart);
  const empty = `<div class="empty">${icon("calendarOff")}<b>Розклад ще не опубліковано</b>
    <p>${lastOk ? `Останнє успішне оновлення ${stamp(lastOk.fetched_at)}` : "Сайт деканату поки нічого не віддає на цей тиждень."}</p></div>`;
  return `<p class="eyebrow">${F.dayMonth.format(isoToDate(weekStart))} – ${F.dayMonth.format(isoToDate(addDays(weekStart, 4)))}</p>
    <h1>Тиждень${newCount ? `<span class="count-badge" title="нових занять">${newCount}</span>` : ""}</h1>
    <div class="toolbar">
      <div class="seg" style="--n:2;--k:${S.weekOffset}">
        <button data-action="week" data-v="0" aria-pressed="${S.weekOffset === 0}">Цей</button>
        <button data-action="week" data-v="1" aria-pressed="${S.weekOffset === 1}">Наступний</button>
      </div>
      ${refreshBtn()}
    </div>
    ${statusLine(weekStart)}
    ${lessons.length ? `<nav class="days">${strip}</nav>${[...byDate].map(([d, ls]) => renderDay(d, ls, today)).join("")}` : empty}`;
}

function nextLesson() {
  const today = kyivToday();
  const now = kyivNowMinutes();
  const mine = S.lessons.filter(attends).sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time));
  const next = mine.find((l) => l.date > today || (l.date === today && minutes(l.end_time) > now));
  if (!next) return null;
  const sameDay = mine.filter((l) => l.date === next.date);
  return { l: next, sameDay, index: sameDay.indexOf(next), live: next.date === today && minutes(next.start_time) <= now };
}

function dayWord(date) {
  const today = kyivToday();
  if (date === today) return "Сьогодні";
  if (date === addDays(today, 1)) return "Завтра";
  return cap(F.full.format(isoToDate(date)));
}
function countdown(l, live) {
  const now = kyivNowMinutes();
  if (live) { const left = minutes(l.end_time) - now; return `До кінця ${left} хв`; }
  if (l.date !== kyivToday()) return null;
  const d = minutes(l.start_time) - now;
  const h = Math.floor(d / 60);
  return d < 60 ? `Через ${d} хв` : `Через ${h} год${d % 60 ? ` ${d % 60} хв` : ""}`;
}

function renderToday() {
  const today = kyivToday();
  const n = nextLesson();
  const newCount = S.lessons.filter((l) => attendance(l).source === "new").length;
  const head = `<p class="eyebrow">${F.full.format(isoToDate(today))}</p><h1>Сьогодні</h1>`;
  const nudge = newCount ? `<a class="tile solid" href="#week" style="margin-top:12px">
      <div class="badge">${icon("info")}</div>
      <div><b>${newCount} ${plural(newCount, "нове заняття", "нові заняття", "нових занять")}</b><span>Познач, на які ходиш</span></div>
      <span class="go">${icon("chevron")}</span></a>` : "";
  if (!n) {
    return `${head}${nudge}<div class="empty">${icon("sun")}<b>Найближчих пар немає</b>
      <p>${S.lessons.length ? "Відпочивай. Або вибери пари у «Тижні»." : "Розклад ще не опубліковано."}</p></div>`;
  }
  const { l, sameDay, index, live } = n;
  const meta = [l.type, l.room].filter(Boolean).map(esc).join(" · ");
  const rest = sameDay.slice(index + 1);
  const cd = countdown(l, live);
  return `${head}
    <section class="hero">
      <div class="top">${live ? '<span class="live"><i></i>Іде зараз</span>' : "<span>Наступна пара</span>"}<span class="when">${dayWord(l.date)}</span></div>
      <div class="time">${dotMatrix(hm(l.start_time))}${dotMatrix(hm(l.end_time), "end")}</div>
      ${cd ? `<div class="count">${cd}</div>` : ""}
      <div class="subj"><div class="badge">${subjectIcon(l.subject)}</div>
        <div><div class="name">${esc(l.subject)}</div><div class="meta">${meta}</div></div></div>
      <div class="track">${sameDay.map((_, k) => `<i class="${k === index ? "on" : k < index ? "done" : ""}"></i>`).join("")}</div>
    </section>
    ${nudge}
    <h2>Коли виходити</h2>
    <a class="tile" href="#map"><div class="badge">${icon("bus")}</div><div><b>Ще не налаштовано</b><span>Додай дім і зупинки — порахую, коли виходити</span></div><span class="go">${icon("chevron")}</span></a>
    ${rest.length ? `<h2>Далі ${dayWord(l.date) === "Сьогодні" ? "сьогодні" : ""}</h2><div class="group simple">${rest.map((x) => `<div class="row">${subjectIcon(x.subject)}
        <div><div class="s">${esc(x.subject)}</div><div class="m">${[x.type, x.room].filter(Boolean).map(esc).join(" · ")}</div></div><div class="t">${hm(x.start_time)}</div></div>`).join("")}</div>` : ""}`;
}

function renderMap() {
  return `<p class="eyebrow">Дім, зупинки, автобуси</p><h1>Карта</h1>
    <div class="empty">${icon("map")}<b>Скоро</b><p>Тут будуть твій дім, зупинки біля корпусів і живі автобуси.</p></div>`;
}

function renderSettings() {
  const g = Number(S.settings.subgroup);
  return `<p class="eyebrow">Версія ${esc(CONFIG.version)}</p><h1>Налаштування</h1>
    <h2>Навчання</h2>
    <div class="group set">
      <div class="row"><span>Група</span><span class="muted">ФЕС-31с</span></div>
      <div class="row"><span>Моя підгрупа</span>
        <div class="seg" style="--n:2;--k:${g - 1}">${[1, 2].map((v) => `<button data-action="subgroup" data-v="${v}" aria-pressed="${g === v}">${v}</button>`).join("")}</div></div>
    </div>
    <p class="note">Підгрупа лише підказує вибір для нових занять. Вже вибране не змінюється.</p>
    <h2>Вигляд</h2>
    <div class="group swatches">${PALETTES.map((p) => `<button class="swatch" data-action="palette" data-v="${p.id}" aria-pressed="${getPalette() === p.id}">
        <i style="background:linear-gradient(150deg, ${p.a}, ${p.b});--dot:${p.dot}"></i>${p.name}</button>`).join("")}</div>
    <div class="group set" style="margin-top:10px">
      <div class="row"><span>Тема</span>
        <div class="seg wide" style="--n:3;--k:${["auto", "light", "dark"].indexOf(getTheme())}">${[["auto", "Авто"], ["light", "Світла"], ["dark", "Темна"]].map(([v, t]) => `<button data-action="theme" data-v="${v}" aria-pressed="${getTheme() === v}">${t}</button>`).join("")}</div></div>
    </div>
    <h2>Обліковий запис</h2>
    <div class="group set">
      <div class="row"><span>Пошта</span><span class="muted">${esc(S.session?.user?.email)}</span></div>
      <div class="row"><button class="link" data-action="logout" style="color:var(--warn)">Вийти</button><span></span></div>
    </div>
    <h2>Джерела даних</h2>
    <p class="note">Розклад: <a href="https://dekanat.lnu.edu.ua/" target="_blank" rel="noopener">dekanat.lnu.edu.ua</a>, ЛНУ ім. Франка.<br>
    Транспорт: відкриті дані Львівської міської ради (GTFS), ліцензія CC BY 4.0.</p>`;
}

// ---------- Шторка ----------
function openSheet(l, attend) {
  const a = attendance(l);
  $("#sheet-root").innerHTML = `<div class="backdrop" data-action="sheet-close"></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="grab"></div>
      <div class="sbadge">${subjectIcon(l.subject)}</div>
      <h3>${attend ? "Ходжу" : "Не ходжу"} на «${esc(l.subject)}»</h3>
      <p>${esc(l.type)} · ${hm(l.start_time)} · ${esc(subgroupLabel(l.subgroup))}</p>
      <button class="btn" data-action="sheet-pick" data-scope="rule">Щотижня</button>
      <button class="btn ghost" data-action="sheet-pick" data-scope="week">Тільки ${esc(F.full.format(isoToDate(l.date)))}</button>
      ${a.source === "week" ? `<button class="btn ghost" data-action="sheet-pick" data-scope="reset">Повернути щотижневе</button>` : ""}
    </div>`;
  openSheet.ctx = { l, attend };
}
function closeSheet() {
  const root = $("#sheet-root");
  if (!root.firstChild) return;
  if (reduceMotion.matches) { root.innerHTML = ""; return; }
  root.querySelectorAll(".sheet, .backdrop").forEach((e) => e.classList.add("out"));
  setTimeout(() => (root.innerHTML = ""), 170);
}

// ---------- Події ----------
const byId = (id) => S.lessons.find((l) => l.id === id);

document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-action]");
  if (!t) return;
  const act = t.dataset.action;
  if (act === "toggle") {
    const l = byId(t.dataset.id);
    const a = attendance(l);
    openSheet(l, a.attend === null ? (a.suggest ?? true) : !a.attend);
  } else if (act === "ask") openSheet(byId(t.dataset.id), t.dataset.v === "1");
  else if (act === "sheet-pick") {
    const { l, attend } = openSheet.ctx;
    closeSheet();
    await setAttendance(l, attend, t.dataset.scope);
  } else if (act === "sheet-close") closeSheet();
  else if (act === "week") { S.weekOffset = Number(t.dataset.v); render({ animate: true }); }
  else if (act === "jump") {
    e.preventDefault();
    document.getElementById(`d-${t.dataset.d}`)?.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth" });
  } else if (act === "sync") syncTimetable();
  else if (act === "subgroup") {
    S.settings = { ...S.settings, subgroup: Number(t.dataset.v) };
    saveCache();
    render({ keepScroll: true });
    const { error } = await sb.from("user_settings").upsert({ subgroup: S.settings.subgroup, updated_at: new Date().toISOString() });
    if (error) toast("Не вдалося зберегти");
  } else if (act === "theme") {
    setLook("theme", t.dataset.v, e.clientX || innerWidth / 2, e.clientY || innerHeight / 2);
  } else if (act === "palette") {
    setLook("palette", t.dataset.v, e.clientX || innerWidth / 2, e.clientY || innerHeight / 2);
  } else if (act === "logout") {
    await sb.auth.signOut();
    localStorage.removeItem(CACHE_KEY);
    location.reload();
  }
});

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const L = S.login;
  L.email = f.email.value.trim();
  L.busy = true; L.error = ""; render();
  const creds = { email: L.email, password: f.password.value };
  const { error } = f.dataset.form === "signup" ? await sb.auth.signUp(creds) : await sb.auth.signInWithPassword(creds);
  L.busy = false;
  if (error) {
    if (f.dataset.form === "signup") { L.mode = "signin"; L.error = "Обліковий запис уже є. Увійди своїм паролем."; }
    else L.error = "Неправильна пошта або пароль.";
  }
  render();
});

addEventListener("hashchange", () => {
  const tab = location.hash.slice(1);
  if (["today", "week", "map", "settings"].includes(tab)) switchTab(tab);
});
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.session) loadData(); });

// ---------- Старт ----------
async function start() {
  applyTheme(getTheme());
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(getTheme()));
  const h = location.hash.slice(1);
  S.tab = ["today", "week", "map", "settings"].includes(h) ? h : "today";
  loadCache();
  const { data: { session } } = await sb.auth.getSession();
  S.session = session;
  if (!session) {
    const { data } = await sb.rpc("account_exists");
    S.login.mode = data === false ? "signup" : "signin";
  }
  render({ animate: true });
  const splash = $("#splash");
  setTimeout(() => { splash.classList.add("gone"); setTimeout(() => splash.remove(), 300); }, reduceMotion.matches ? 0 : 350);
  if (session) loadData();
  sb.auth.onAuthStateChange((_ev, s) => {
    const was = !!S.session;
    S.session = s;
    if (!was && s) { S.tab = "today"; render({ animate: true }); loadData(); }
    if (was && !s) render();
  });
}
start();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
