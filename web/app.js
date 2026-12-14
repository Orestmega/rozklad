import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.0";
import { CONFIG } from "./config.js";
import { kyivToday, mondayOf, addDays } from "./lib/timetable.js";
import { icon, subjectIcon } from "./lib/icons.js";
import { MapView, ROUTE_COLORS } from "./map.js";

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
  days: new Map(),
  autoRules: new Set(),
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
function syncThemeColor() {
  const bg = getComputedStyle(document.body).backgroundColor;
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) { m.content = bg; m.removeAttribute("media"); }
}
function applyTheme(t) {
  const root = document.documentElement;
  if (t === "auto") delete root.dataset.theme; else root.dataset.theme = t;
  syncThemeColor();
}
function setLook(kind, value, x, y) {
  localStorage.setItem(THEME_KEY, value);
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
    S.autoRules.delete(l.rule_key);
    S.overrides.delete(l.id);
    ops = [
      sb.from("attendance_rules").upsert({ rule_key: l.rule_key, attend, auto: false, updated_at: now }),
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
    lessons: S.lessons, rules: [...S.rules], autoRules: [...S.autoRules], overrides: [...S.overrides],
    settings: S.settings, fetches: S.fetches, loadedAt: S.loadedAt,
  }));
}
function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (!c) return;
    Object.assign(S, { lessons: c.lessons.filter((x) => x.type !== "ПрС"), rules: new Map(c.rules), autoRules: new Set(c.autoRules ?? []), overrides: new Map(c.overrides), settings: c.settings, fetches: c.fetches, loadedAt: c.loadedAt, loaded: true });
  } catch { /* битий кеш ігноруємо */ }
}

async function loadData() {
  const { from, to } = range();
  try {
    const [l, r, o, s, f, dsr] = await Promise.all([
      sb.from("lessons").select("*").gte("date", from).lte("date", to).is("removed_at", null).order("date").order("pair"),
      sb.from("attendance_rules").select("rule_key,attend,auto"),
      sb.from("attendance_overrides").select("lesson_id,attend").gte("lesson_id", from).lte("lesson_id", to + "~"),
      sb.from("user_settings").select("*").maybeSingle(),
      sb.from("timetable_fetches").select("*").gte("week_start", from).order("fetched_at", { ascending: false }).limit(40),
      sb.from("day_settings").select("*"),
    ]);
    S.days = new Map((dsr.data ?? []).map((x) => [x.dow, x]));
    const err = [l, r, o, s, f].find((x) => x.error)?.error;
    if (err) throw err;
    S.lessons = l.data.filter((x) => x.type !== "ПрС");
    S.rules = new Map(r.data.map((x) => [x.rule_key, x.attend]));
    S.autoRules = new Set(r.data.filter((x) => x.auto).map((x) => x.rule_key));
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
  if (!S.offline) await autoFillRules();
  const first = !S.loaded;
  S.loaded = true;
  if (!T.cfgLoaded && !S.offline) loadTransitConfig().then(() => S.tab === "today" && render({ keepScroll: true })).catch(() => {});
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
function render({ keepScroll = false, animate = false, force = false } = {}) {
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
    placeIndicator();
    if (S.tab !== "map" && T.view) unmountMap();
    if (S.tab === "map" && T.view && !force) { updateMapPanel(); return; }
    const page = S.loaded ? { today: renderToday, week: renderWeek, map: renderMap, settings: renderSettings }[S.tab] : renderSkeleton;
    view.innerHTML = page();
    view.classList.toggle("week-view", S.tab === "week");
    if (S.tab === "map" && S.loaded) mountMap();
  }
  if (animate) { view.classList.remove("enter"); void view.offsetWidth; view.classList.add("enter"); }
  else if (keepScroll) view.classList.remove("enter");
  if (keepScroll) scrollTo(0, y);
}

// Підсвітка активної вкладки: міряємо саму кнопку, тож вона завжди точно під нею.
function placeIndicator() {
  const bar = $("#tabbar");
  const ind = bar.querySelector(".ind");
  const a = bar.querySelector(`a[data-tab="${S.tab}"]`);
  if (!a || bar.hidden) return;
  ind.style.width = a.offsetWidth + "px";
  ind.style.height = a.offsetHeight + "px";
  ind.style.transform = `translate(${a.offsetLeft}px, ${a.offsetTop}px)`;
  if (!ind.classList.contains("ready")) requestAnimationFrame(() => ind.classList.add("ready"));
}
addEventListener("resize", () => { $("#tabbar .ind").classList.remove("ready"); placeIndicator(); });

function switchTab(tab) {
  if (tab === S.tab) return;
  planTimer(tab === "today");
  if (tab === "settings") loadTokens();
  if (tab === "settings") refreshPush();
  S.tab = tab;
  render({ animate: true, force: true });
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

// ---------- Тиждень: постійний розклад ----------
// Заняття поточного й наступного тижня, зведені за ключем (день, пара, предмет, тип, підгрупа).
// Вибір «ходжу» — одне правило назавжди; змінити можна будь-коли тим самим перемикачем.
const DOW = ["", "понеділок", "вівторок", "середа", "четвер", "пʼятниця", "субота", "неділя"];
const DOW_SHORT = ["", "пн", "вт", "ср", "чт", "пт", "сб", "нд"];
const todayDow = () => ((isoToDate(kyivToday()).getUTCDay() + 6) % 7) + 1;

function ruleState(l) {
  if (S.rules.has(l.rule_key)) return { attend: S.rules.get(l.rule_key), isNew: S.autoRules.has(l.rule_key), shown: S.rules.get(l.rule_key) };
  const suggest = suggestFor(l);
  return { attend: null, isNew: true, suggest, shown: suggest === true };
}
const ruleAttends = (l) => ruleState(l).attend === true;

function weekTemplate() {
  const today = kyivToday();
  const byKey = new Map();
  for (const l of [...S.lessons].sort((x, y) => x.date.localeCompare(y.date))) {
    const prev = byKey.get(l.rule_key);
    if (!prev || (prev.date < today && l.date >= today)) byKey.set(l.rule_key, l);
  }
  return [...byKey.values()];
}

function renderLessonRow(l, showTime) {
  const a = ruleState(l);
  const meta = [l.type, l.room, subgroupLabel(l.subgroup)].filter(Boolean).map(esc).join(" · ");
  return `<div class="row ${a.shown ? "" : "off"} ${a.isNew ? "is-new" : ""}">
    <div class="t">${showTime ? `${hm(l.start_time)}<small>${hm(l.end_time)}</small>` : ""}</div>
    <div>
      <div class="s">${a.isNew ? '<span class="newdot" title="ще не підтверджено"></span>' : subjectIcon(l.subject)}<span>${esc(l.subject)}</span></div>
      <div class="m">${meta}</div>
      ${l.teacher ? `<div class="teacher">${esc(l.teacher)}</div>` : ""}
    </div>
    <button class="switch" role="switch" aria-checked="${a.shown}" aria-label="Ходжу" data-action="toggle" data-id="${esc(l.id)}"></button>
  </div>`;
}

// Нові заняття одразу зберігаємо в показаному положенні (за підгрупою): підтверджувати нічого не треба.
async function autoFillRules() {
  const fresh = weekTemplate().filter((l) => !S.rules.has(l.rule_key));
  if (!fresh.length) return;
  const rows = [...new Map(fresh.map((l) => [l.rule_key, { rule_key: l.rule_key, attend: suggestFor(l) === true, auto: true, updated_at: new Date().toISOString() }])).values()];
  for (const r of rows) { S.rules.set(r.rule_key, r.attend); S.autoRules.add(r.rule_key); }
  saveCache();
  const { error } = await sb.from("attendance_rules").upsert(rows, { onConflict: "user_id,rule_key", ignoreDuplicates: true });
  if (error) console.warn("autoFillRules", error);
}
async function clearAutoMarks() {
  S.autoRules.clear();
  saveCache();
  render({ keepScroll: true });
  await sb.from("attendance_rules").update({ auto: false }).eq("auto", true);
}

function renderDay(dow, ls) {
  const attended = ls.filter(ruleAttends);
  const slots = [...groupBy(ls, "pair")].sort((x, y) => x[0] - y[0]);
  let html = "", group = "", prev = null;
  for (const [, items] of slots) {
    const mine = items.find(ruleAttends);
    const note = mine && prev ? transferNote(prev, mine) : "";
    if (note) { html += `<div class="group">${group}</div>${note}`; group = ""; }
    group += items.map((l, k) => renderLessonRow(l, k === 0)).join("");
    if (mine) prev = mine;
  }
  html += group ? `<div class="group">${group}</div>` : "";
  const n = new Set(attended.map((l) => l.pair)).size;
  return `<section class="day" id="d-${dow}">
    <h2><div>${cap(DOW[dow])}${dow === todayDow() ? "<em>сьогодні</em>" : ""}</div><span>${n ? `${n} ${plural(n, "пара", "пари", "пар")}` : "вільно"}</span></h2>
    ${html}</section>`;
}

function renderWeek() {
  const lessons = weekTemplate();
  const byDow = groupBy(lessons, "dow");
  const newCount = lessons.filter((l) => ruleState(l).isNew).length;
  const dows = [1, 2, 3, 4, 5, 6].filter((d) => d <= 5 || byDow.has(d));
  const strip = dows.map((d) => {
    const c = new Set((byDow.get(d) ?? []).filter(ruleAttends).map((l) => l.pair)).size;
    return `<a href="#d-${d}" data-action="jump" data-d="${d}" class="${d === todayDow() ? "today" : ""}" style="--c:${c}"><b>${DOW_SHORT[d]}</b><i></i></a>`;
  }).join("");
  const empty = `<div class="empty">${icon("calendarOff")}<b>Розклад ще не опубліковано</b>
    <p>Сайт деканату поки нічого не віддає.</p></div>`;
  return `<p class="eyebrow">Постійний розклад · ФЕС-31с</p>
    <h1>Тиждень</h1>
    <div class="toolbar">
      <p class="note" style="margin:0;flex:1">${newCount ? `Нові заняття (з крапкою) виставлено за твоєю підгрупою — виправ, якщо треба. <button class="link" data-action="clear-auto">Усе вірно</button>` : "Вибір діє щотижня. Змінити можна будь-коли."}</p>
      ${refreshBtn()}
    </div>
    ${statusLine(mondayOf(kyivToday()))}
    ${lessons.length ? `<nav class="days">${strip}</nav><div class="week-days">${[...byDow].sort((x, y) => x[0] - y[0]).map(([d, ls]) => renderDay(d, ls)).join("")}</div>` : empty}`;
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

// Великий час: звичайні цифри, кожна плавно виїжджає знизу.
const bigTime = (s, cls = "") => `<span class="bt ${cls}" aria-label="${s}">${[...s].map((c, i) => `<i style="--i:${i}">${c}</i>`).join("")}</span>`;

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
  const newCount = weekTemplate().filter((l) => ruleState(l).isNew).length;
  const head = `<p class="eyebrow">${F.full.format(isoToDate(today))}</p><h1>Сьогодні</h1>`;
  const nudge = newCount ? `<a class="tile solid" href="#week" style="margin-top:12px">
      <div class="badge">${icon("info")}</div>
      <div><b>${newCount} ${plural(newCount, "нове заняття", "нові заняття", "нових занять")}</b><span>Виставлено за підгрупою — глянь, чи все вірно</span></div>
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
      <div class="time">${bigTime(hm(l.start_time))}<small>${hm(l.end_time)}</small></div>
      ${cd ? `<div class="count">${cd}</div>` : ""}
      <div class="subj"><div class="badge">${subjectIcon(l.subject)}</div>
        <div><div class="name">${esc(l.subject)}</div><div class="meta">${meta}</div></div></div>
      <div class="track">${sameDay.map((_, k) => `<i class="${k === index ? "on" : k < index ? "done" : ""}"></i>`).join("")}</div>
    </section>
    ${nudge}
    <h2>Коли виходити</h2>
    ${planCard()}
    ${rest.length ? `<h2>Далі ${dayWord(l.date) === "Сьогодні" ? "сьогодні" : ""}</h2><div class="group simple">${rest.map((x) => `<div class="row">${subjectIcon(x.subject)}
        <div><div class="s">${esc(x.subject)}</div><div class="m">${[x.type, x.room].filter(Boolean).map(esc).join(" · ")}</div></div><div class="t">${hm(x.start_time)}</div></div>`).join("")}</div>` : ""}`;
}

// ---------- Коли виходити ----------
const PL = { data: null, timer: null, loading: false };
const clk = (ms) => new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
const routeNo = (r) => String(r ?? "").replace(/^[А-ЯA-Z]+/, "");

async function loadPlan() {
  if (PL.loading) return;
  PL.loading = true;
  const { data, error } = await sb.functions.invoke("plan", { method: "GET" });
  PL.loading = false;
  if (!error && data && !data.error) PL.data = data;
  if (S.tab === "today") render({ keepScroll: true });
}
function planTimer(on) {
  clearInterval(PL.timer);
  if (on) { loadPlan(); PL.timer = setInterval(() => !document.hidden && loadPlan(), 30000); }
}

const MODE = { gps: ["GPS", "gps"], planned: ["за розкладом · уточню ближче", ""], schedule: ["без GPS · за розкладом", "warn"], interval: ["орієнтовно · ручний інтервал", "warn"] };

function busRow(label, b, needArrive) {
  if (!b) return "";
  const ok = b.arrive <= needArrive;
  return `<div class="dep">
    <span class="rchip" style="--c:${routeColor(b.routeId)}">${esc(routeNo(b.route))}</span>
    <div><b>${label} · ${clk(b.dep)}</b><span>вийти о ${clk(b.leave)} · на місці ${clk(b.arrive)}</span></div>
    <em class="${ok ? "gps" : "late"}">${ok ? `запас ${b.marginMin} хв` : `запізн. ${-b.marginMin} хв`}</em>
  </div>`;
}

function planCard() {
  const d = PL.data;
  if (!d) return `<div class="sk" style="height:180px;border-radius:22px"></div>`;
  const t = d.target, p = d.plan;
  if (!t) return `<div class="tile"><div class="badge">${icon("bus")}</div><div><b>Сьогодні дорогу не рахую</b><span>Найближча пара — не перша за день. Увімкни «після перерви» в налаштуваннях, якщо треба.</span></div></div>`;
  const forWhat = `${dayWord(t.date)}, до пари о ${t.startTime}${t.building ? " · корпус " + esc(t.building) : ""}`;
  const fix = (title, sub) => `<a class="tile" href="#map"><div class="badge">${icon("alert")}</div><div><b>${title}</b><span>${sub}</span></div><span class="go">${icon("chevron")}</span></a>`;
  if (!p || p.status === "nobuilding") return fix("Корпус невідомий", "В аудиторії не вказано корпус");
  if (p.status === "noplace") return fix(`Корпус ${esc(t.building)}: адресу не задано`, "Познач його на карті, щоб рахувати дорогу");
  if (p.status === "noroute") return fix(`До корпусу ${esc(t.building)} маршруту немає`, "Додай варіант дороги на карті");
  if (p.status === "nodata") return fix("Немає даних про автобуси", "Не вигадую прибуття. Задай ручний інтервал у маршруті на карті");
  const now = Date.now();
  if (p.status === "late") {
    const r = p.rec;
    return `<section class="leave late"><div class="leave-top"><span>${forWhat}</span></div>
      <b class="leave-title">Вчасно вже не встигаєш</b>
      ${r ? `<p class="leave-sub">Найшвидше: ${esc(routeNo(r.route))} з «${esc(r.boardName)}» о ${clk(r.dep)}, на місці о ${clk(r.arrive)} — запізнення ~${p.lateMin} хв.</p>` : ""}</section>`;
  }
  const r = p.rec;
  const [modeText, modeCls] = MODE[p.mode] ?? ["", ""];
  const prepNow = now >= p.prepareAt && now < p.leaveAt;
  const goNow = now >= p.leaveAt;
  return `<section class="leave ${prepNow || goNow ? "urgent" : ""}">
    <div class="leave-top"><span>${forWhat}</span><em class="${modeCls}">${p.mode === "gps" ? '<i class="pulse"></i>' : ""}${modeText}</em></div>
    <div class="leave-main">
      <div><small>${goNow ? "Виходь зараз" : prepNow ? "Збирайся · вийти о" : "Вийти о"}</small>${bigTime(clk(p.leaveAt), "leave-t")}</div>
      <div class="leave-bus"><span class="rchip big" style="--c:${routeColor(r.routeId)}">${esc(routeNo(r.route))}</span><span>о ${clk(r.dep)}</span></div>
    </div>
    <p class="leave-sub">${icon("walk")} до «${esc(r.boardName)}» → ${esc(d.route?.alightName ?? "")} · на місці о ${clk(r.arrive)}, запас ${r.marginMin} хв · збиратися о ${clk(p.prepareAt)}</p>
    ${p.unconfirmedLater ? `<p class="leave-note">Наступним (${esc(routeNo(p.unconfirmedLater.route))} о ${clk(p.unconfirmedLater.dep)}) теж встигаєш за розкладом, але його ще немає на маршруті — надійніше цей.</p>` : ""}
    <div class="deps">
      ${busRow("Цей", p.thisBus, p.needArrive)}
      ${p.nextBus && p.nextBus !== p.thisBus ? busRow("Наступний", p.nextBus, p.needArrive) : ""}
      ${p.lastOk && ![p.thisBus?.dep, p.nextBus?.dep].includes(p.lastOk.dep) ? busRow("Останній, яким встигаєш", p.lastOk, p.needArrive) : ""}
    </div>
  </section>`;
}

// ---------- Карта й дорога ----------
const T = { places: [], options: [], routes: [], shapes: [], stops: new Map(), transit: null, allStops: null, view: null, timer: null, pick: null, edit: null, cfgLoaded: false };

const routeShort = (id) => T.routes.find((r) => r.route_id === id)?.short_name?.replace(/^[А-ЯA-Z]+/, "") ?? id;
function routeColor(id) {
  const ids = [...new Set(T.options.flatMap((o) => o.route_ids))].sort();
  const i = ids.indexOf(id);
  return i < 0 ? "#8a99ad" : ROUTE_COLORS[i % ROUTE_COLORS.length];
}
const myRouteNames = () => [...new Set(T.options.flatMap((o) => o.route_ids))].map(routeShort).join(", ");
const placeOf = (code) => T.places.find((p) => p.code === code);
const stopName = (id) => T.stops.get(id)?.name ?? id;

async function loadTransitConfig() {
  const [p, o, r] = await Promise.all([
    sb.from("places").select("*").order("code"),
    sb.from("commute_options").select("*").order("building").order("priority"),
    T.routes.length ? { data: T.routes } : sb.from("gtfs_routes").select("route_id,short_name,long_name"),
  ]);
  T.places = p.data ?? [];
  T.options = o.data ?? [];
  T.routes = (r.data ?? []).sort((x, y) => x.short_name.localeCompare(y.short_name, "uk", { numeric: true }));
  const routeIds = [...new Set(T.options.flatMap((x) => x.route_ids))];
  const stopIds = [...new Set(T.options.flatMap((x) => [x.board_stop_id, x.alight_stop_id]))];
  const [s, st] = await Promise.all([
    sb.from("gtfs_shapes").select("shape_id,route_id,coords").in("route_id", routeIds.length ? routeIds : ["-"]),
    sb.from("gtfs_stops").select("stop_id,name,lat,lon").in("stop_id", stopIds.length ? stopIds : ["-"]),
  ]);
  T.shapes = s.data ?? [];
  for (const x of st.data ?? []) T.stops.set(x.stop_id, x);
  T.cfgLoaded = true;
}

async function loadAllStops() {
  if (T.allStops) return T.allStops;
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await sb.from("gtfs_stops").select("stop_id,name,lat,lon").order("stop_id").range(from, from + 999);
    all.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return (T.allStops = all);
}

async function loadTransit() {
  const { data, error } = await sb.functions.invoke(T.showAll ? "transit?all=1" : "transit", { method: "GET" });
  if (!error && data && !data.error) T.transit = data;
}

function drawMapLayers() {
  const v = T.view;
  if (!v?.map) return;
  v.setPlaces(T.places);
  const stops = T.options.flatMap((o) => [{ ...T.stops.get(o.board_stop_id), role: "board" }, { ...T.stops.get(o.alight_stop_id), role: "alight" }]).filter((s) => s.lat);
  v.setStops(stops);
  v.setShapes(T.shapes, routeColor);
  if (T.transit) v.setBuses(T.transit.vehicles, routeColor);
}

async function mountMap() {
  const el = $("#mapbox");
  if (!el || T.view) return;
  const view = new MapView(el, { onPick: onMapPick });
  T.view = view;
  try {
    await view.mount();
  } catch (e) {
    T.view = null;
    el.innerHTML = `<div class="empty">${icon("alert")}<b>Карта не завантажилась</b><p>Перевір інтернет.</p></div>`;
    return;
  }
  if (T.view !== view) { view.destroy(); return; }
  if (!T.cfgLoaded) await loadTransitConfig();
  if (T.view !== view) return;
  drawMapLayers();
  view.fit([...T.places, ...T.stops.values()]);
  view.locate();
  updateMapPanel();
  const tick = async () => {
    if (document.hidden || T.view !== view) return;
    await loadTransit();
    if (T.view !== view) return;
    if (T.transit) view.setBuses(T.transit.vehicles, routeColor);
    updateMapPanel();
  };
  tick();
  T.timer = setInterval(tick, 15000);
}

function unmountMap() {
  clearInterval(T.timer);
  T.view?.destroy();
  T.view = null;
  T.pick = null;
}

function updateMapPanel() {
  const p = $("#map-panel");
  if (p) p.innerHTML = renderMapPanel();
  const bar = $("#pickbar");
  if (bar) {
    bar.hidden = !T.pick;
    if (T.pick) bar.querySelector("span").textContent = T.pick.label;
  }
}

function minsUntil(ms) { return Math.round((ms - Date.now()) / 60000); }
const clock = (ms) => new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));

function renderDepartures(o) {
  const t = T.transit?.options.find((x) => x.id === o.id);
  if (!T.transit) return `<div class="deps">${'<div class="sk" style="height:46px;margin:6px 0"></div>'.repeat(2)}</div>`;
  const deps = (t?.departures ?? []).filter((d) => d.dep >= Date.now() - 30000).slice(0, 4);
  if (!deps.length) return `<p class="note" style="margin:10px 2px 2px">Найближчим часом рейсів немає.</p>`;
  return `<div class="deps">${deps.map((d) => {
    const m = minsUntil(d.dep);
    return `<div class="dep">
      <span class="rchip" style="--c:${routeColor(d.routeId)}">${esc(routeShort(d.routeId))}</span>
      <div><b>${m <= 0 ? "зараз" : `через ${m} хв`}</b><span>${clock(d.dep)}${d.arr ? ` → ${clock(d.arr)}` : ""}</span></div>
      <em class="${d.source === "gps" ? "gps" : ""}">${d.source === "gps" ? "GPS" : "розклад"}</em>
    </div>`;
  }).join("")}</div>`;
}

function renderMapPanel() {
  const g = T.transit?.gps;
  const mineNow = (T.transit?.vehicles ?? []).filter((v) => v.mine !== false).length;
  const allNow = (T.transit?.vehicles ?? []).length;
  const gpsLine = !T.transit ? "Завантажую автобуси…"
    : !g?.ok ? "Без GPS — час за розкладом"
    : mineNow ? `Наживо: ${mineNow} ${plural(mineNow, "автобус", "автобуси", "автобусів")} на твоїх маршрутах · ${g.age} с тому`
    : `GPS працює, але зараз на маршрутах ${myRouteNames()} автобусів немає${T.showAll ? ` · у місті ${allNow}` : ""}`;
  const byBld = groupBy(T.options, "building");
  const buildings = T.places.filter((p) => p.code !== "home");
  const home = placeOf("home");
  return `<p class="status"><i class="${g?.ok ? "" : "off"}"></i>${gpsLine}</p>
    <h2>Найближчі автобуси</h2>
    ${T.options.length ? [...byBld].map(([b, opts]) => opts.map((o) => `<section class="route-card">
      <header>
        <span class="bld">${esc(b)}</span>
        <div><b>${esc(stopName(o.board_stop_id))}</b><span>${o.alight_stop_id ? icon("arrow") + esc(stopName(o.alight_stop_id)) : "лише підʼїзд до зупинки"}</span></div>
        <button class="iconbtn" data-action="opt-edit" data-id="${o.id}" aria-label="Змінити">${icon("edit")}</button>
      </header>
      <p class="route-meta">${o.route_ids.map((r) => `<span class="rchip" style="--c:${routeColor(r)}">${esc(routeShort(r))}</span>`).join("")}<span>${o.alight_stop_id ? `пішки ${o.walk_to_min} + ${o.walk_from_min} хв` : `пішки ${o.walk_to_min} хв · далі сам`}</span></p>
      ${renderDepartures(o)}
    </section>`).join("")).join("") : `<div class="empty">${icon("bus")}<b>Ще немає маршрутів</b><p>Додай, як ти їздиш до корпусу.</p></div>`}
    <button class="btn ghost" data-action="opt-new" style="margin-top:12px">${icon("plus")}Додати варіант дороги</button>
    <h2>Місця</h2>
    <div class="group set">
      <div class="row"><span>${icon("home")} Дім<small>${esc(home?.address ?? (home?.lat ? "позначено на карті" : "не задано"))}</small></span><button class="link" data-action="pick-place" data-code="home">Перемістити</button></div>
      ${buildings.map((p) => `<div class="row"><span><b class="bld sm">${esc(p.code)}</b> ${esc(p.name)}<small class="${p.lat == null ? "warn" : ""}">${p.lat == null ? "адресу не задано — дорогу не порахую" : esc(p.address ?? "позначено на карті")}</small></span><button class="link" data-action="pick-place" data-code="${esc(p.code)}">${p.lat == null ? "Задати" : "Змінити"}</button></div>`).join("")}
    </div>
    <p class="note">Транспорт: ${esc(T.transit?.attribution ?? "відкриті дані Львівської міської ради, CC BY 4.0")}. Карта © OpenStreetMap. Твоя позиція використовується лише поки карта відкрита.</p>`;
}

function commuteTile(l) {
  const opts = T.options.filter((o) => o.building === l.building && o.alight_stop_id);
  const place = placeOf(l.building);
  let title, sub;
  if (!T.cfgLoaded) { title = "Маршрут"; sub = "Завантажую…"; }
  else if (!l.building) { title = "Корпус невідомий"; sub = "В аудиторії не вказано корпус"; }
  else if (place && place.lat == null) { title = `Корпус ${l.building}: адресу не задано`; sub = "Познач його на карті, щоб рахувати дорогу"; }
  else if (!opts.length) { title = `До корпусу ${l.building} маршруту немає`; sub = "Додай варіант дороги на карті"; }
  else {
    const o = opts[0];
    title = `${stopName(o.board_stop_id)} → ${stopName(o.alight_stop_id)}`;
    sub = `${o.route_ids.map(routeShort).join(", ")} · пішки ${o.walk_to_min} + ${o.walk_from_min} хв · час виходу порахую на наступному етапі`;
  }
  return `<a class="tile" href="#map"><div class="badge">${icon("bus")}</div><div><b>${esc(title)}</b><span>${esc(sub)}</span></div><span class="go">${icon("chevron")}</span></a>`;
}

function renderMap() {
  return `<p class="eyebrow">Дім, зупинки, автобуси</p><h1>Карта</h1>
    <div class="mapwrap">
      <div id="mapbox" class="map"></div>
      <button class="iconbtn map-me" data-action="map-me" aria-label="Де я">${icon("target")}</button>
      <button class="pill map-all" data-action="map-all" aria-pressed="${!!T.showAll}">${icon("bus")}Усі автобуси</button>
      <div id="pickbar" class="pickbar" hidden><span></span><button class="pill" data-action="pick-cancel">Скасувати</button></div>
    </div>
    <div id="map-panel">${renderMapPanel()}</div>`;
}

// --- редагування варіанта дороги
function openOptionSheet() {
  const e = T.edit;
  const letters = T.places.filter((p) => p.code !== "home").map((p) => p.code);
  $("#sheet-root").innerHTML = `<div class="backdrop" data-action="opt-close"></div>
    <div class="sheet tall" role="dialog" aria-modal="true">
      <div class="grab"></div>
      <h3>${e.id ? "Дорога до корпусу " + esc(e.building) : "Новий варіант дороги"}</h3>
      <p>Зупинки вибираєш прямо на карті.</p>
      <div class="group set">
        <div class="row"><span>Корпус</span><div class="seg" style="--n:${letters.length};--k:${Math.max(0, letters.indexOf(e.building))};width:${letters.length * 44}px">${letters.map((c) => `<button data-action="opt-bld" data-v="${esc(c)}" aria-pressed="${e.building === c}">${esc(c)}</button>`).join("")}</div></div>
        <div class="row"><span>Сідаю<small>${esc(e.board_stop_id ? stopName(e.board_stop_id) : "не вибрано")}</small></span><button class="link" data-action="opt-pick" data-v="board">Вибрати</button></div>
        <div class="row"><span>Виходжу<small>${esc(e.alight_stop_id ? stopName(e.alight_stop_id) : "необовʼязково: без неї покажу лише підʼїзд")}</small></span>${e.alight_stop_id ? '<button class="link" data-action="opt-alight-clear">Прибрати</button>' : ""}<button class="link" data-action="opt-pick" data-v="alight">Вибрати</button></div>
        <div class="row"><span>Пішки до зупинки</span>${stepper("walk_to_min", e.walk_to_min)}</div>
        <div class="row"><span>Від зупинки до аудиторії</span>${stepper("walk_from_min", e.walk_from_min)}</div>
      </div>
      <div class="chips">${e.route_ids.map((r) => `<button class="rchip big" style="--c:${routeColor(r)}" data-action="opt-route-del" data-v="${esc(r)}">${esc(routeShort(r))} ${icon("minus")}</button>`).join("")}
        <select class="pill" id="route-add" data-action="opt-route-add"><option value="">+ маршрут</option>${T.routes.filter((r) => !e.route_ids.includes(r.route_id)).map((r) => `<option value="${esc(r.route_id)}">${esc(r.short_name)} · ${esc(r.long_name ?? "")}</option>`).join("")}</select>
      </div>
      <p class="note" style="margin:0 2px 16px">Розклад для щойно доданого маршруту підтягнеться під час нічного оновлення; живі автобуси видно одразу.</p>
      <button class="btn" data-action="opt-save" ${e.board_stop_id && e.route_ids.length && e.building ? "" : "disabled"}>Зберегти</button>
      ${e.id ? '<button class="btn ghost" data-action="opt-delete">Видалити варіант</button>' : ""}
    </div>`;
}
const stepper = (field, v) => `<div class="stepper"><button data-action="step" data-f="${field}" data-d="-1" aria-label="менше">${icon("minus")}</button><b>${v}</b><button data-action="step" data-f="${field}" data-d="1" aria-label="більше">${icon("plus")}</button></div>`;

function startPick(kind, extra = {}) {
  const labels = { board: "Торкнись зупинки, де сідаєш (наблизь карту)", alight: "Торкнись зупинки, де виходиш (наблизь карту)", place: "Торкнись місця на карті" };
  T.pick = { kind, label: labels[kind], ...extra };
  closeSheet();
  document.querySelector(".mapwrap")?.scrollIntoView({ behavior: "smooth", block: "start" });
  if (kind === "place") T.view?.startPick("point");
  else loadAllStops().then((all) => T.view?.startPick("stop", all));
  updateMapPanel();
}

async function onMapPick(x) {
  const p = T.pick;
  if (!p) return;
  T.view.stopPick();
  T.pick = null;
  if (p.kind === "place") {
    const prev = placeOf(p.code);
    const row = { code: p.code, name: prev?.name ?? (p.code === "home" ? "Дім" : "Корпус " + p.code), address: null, lat: x.lat, lon: x.lon };
    const { error } = await sb.from("places").upsert(row);
    if (error) toast("Не вдалося зберегти");
    else { toast(p.code === "home" ? "Дім перенесено" : `Корпус ${p.code} позначено`, true); await loadTransitConfig(); drawMapLayers(); }
    updateMapPanel();
    return;
  }
  T.stops.set(x.stop_id, x);
  T.edit[p.kind === "board" ? "board_stop_id" : "alight_stop_id"] = x.stop_id;
  updateMapPanel();
  openOptionSheet();
}

async function saveOption() {
  const e = T.edit;
  const row = { building: e.building, board_stop_id: e.board_stop_id, alight_stop_id: e.alight_stop_id, route_ids: e.route_ids, walk_to_min: e.walk_to_min, walk_from_min: e.walk_from_min };
  const { error } = e.id ? await sb.from("commute_options").update(row).eq("id", e.id) : await sb.from("commute_options").insert(row);
  if (error) return toast("Не вдалося зберегти");
  closeSheet();
  toast("Збережено", true);
  T.edit = null;
  await loadTransitConfig();
  drawMapLayers();
  loadTransit().then(updateMapPanel);
  updateMapPanel();
}

// ---------- Сповіщення ----------
const P = { supported: "PushManager" in window && "serviceWorker" in navigator && "Notification" in window, subscribed: null, busy: false };
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const b64uToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

async function refreshPush() {
  if (!P.supported) return;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  const was = P.subscribed;
  P.subscribed = !!sub && Notification.permission === "granted";
  if (was !== P.subscribed && S.tab === "settings") render({ keepScroll: true });
}

async function enablePush() {
  // Запит дозволу — першим кроком, прямо в обробнику натискання (вимога iOS).
  const perm = await Notification.requestPermission();
  if (perm !== "granted") { toast(isIOS ? "Дозволь сповіщення: Параметри → Сповіщення → Розклад" : "Сповіщення заборонено в браузері"); return; }
  P.busy = true; render({ keepScroll: true });
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(CONFIG.vapidPublicKey) });
    const { data, error } = await sb.functions.invoke("push", { body: { action: "subscribe", subscription: sub.toJSON() } });
    if (error || !data?.ok) throw new Error("subscribe");
    P.subscribed = true;
    toast("Сповіщення увімкнено", true);
  } catch {
    toast("Не вдалося увімкнути сповіщення");
  }
  P.busy = false; render({ keepScroll: true });
}

async function disablePush() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) { await sb.functions.invoke("push", { body: { action: "unsubscribe", endpoint: sub.endpoint } }); await sub.unsubscribe(); }
  P.subscribed = false; toast("Сповіщення вимкнено", true); render({ keepScroll: true });
}

async function testPush() {
  P.busy = true; render({ keepScroll: true });
  const { data, error } = await sb.functions.invoke("push", { body: { action: "test" } });
  P.busy = false; render({ keepScroll: true });
  toast(!error && data?.ok ? "Надіслано — сповіщення має зʼявитися за кілька секунд" : "Не вдалося надіслати", !error && data?.ok);
}

function renderPushSection() {
  let status, action = "";
  if (!P.supported) status = isIOS && !standalone ? "Відкрий «Розклад» з іконки на головному екрані — у Safari сповіщення не працюють" : "Цей браузер не підтримує сповіщення";
  else if (isIOS && !standalone) status = "Відкрий «Розклад» з іконки на головному екрані — у Safari сповіщення не працюють";
  else if (Notification.permission === "denied") status = "Заборонено. Дозволь у Параметрах iPhone → Сповіщення → Розклад";
  else if (P.subscribed) { status = "Увімкнено на цьому пристрої"; action = `<button class="link" data-action="push-off" style="color:var(--signal)">Вимкнути</button>`; }
  else { status = "Вимкнено"; action = `<button class="link" data-action="push-on">Увімкнути</button>`; }
  return `<h2>Сповіщення</h2>
    <div class="group set">
      <div class="row"><span>${icon("info")} Push-сповіщення<small class="${P.subscribed ? "" : "warn"}">${status}</small></span>${P.busy ? `<span class="spinning">${icon("refresh")}</span>` : action}</div>
      ${P.subscribed ? `<div class="row"><span>Перевірка<small>Прийде тестове сповіщення</small></span><button class="link" data-action="push-test">Надіслати</button></div>` : ""}
    </div>
    <p class="note">Нагадування приходять для першої вибраної пари дня (і після великої перерви, якщо ввімкнено). Які саме — налаштовуй вище, «Нагадування по днях». За вимкнені пари нагадувань немає.</p>`;
}

const DAY_DEFAULTS = { remind_prepare: true, remind_bus: true, remind_leave: false, evening_summary: false, route_after_break: false };
const DAY_FLAGS = [["remind_prepare", "Збори"], ["remind_bus", "Автобус"], ["remind_leave", "Виходь"], ["evening_summary", "Підсумок увечері"], ["route_after_break", "Після перерви"]];
const PROFILE_FIELDS = [["prep_min", "Час на збори"], ["buffer_min", "Запас до пари"], ["bus_warn_min", "Попереджати про автобус за"], ["walk_extra_min", "Додатково пішки"]];
const PROFILE_DEFAULTS = { winter: { prep_min: 25, buffer_min: 5, bus_warn_min: 3, walk_extra_min: 2 }, summer: { prep_min: 20, buffer_min: 5, bus_warn_min: 3, walk_extra_min: 0 } };
const daySet = (dow) => ({ ...DAY_DEFAULTS, ...(S.days?.get(dow) ?? {}) });
const profileName = () => S.settings.profile ?? "winter";
const profileVals = () => ({ ...PROFILE_DEFAULTS[profileName()], ...(S.settings.profiles?.[profileName()] ?? {}) });

let saveSettingsT = null;
function saveSettingsSoon() {
  saveCache();
  clearTimeout(saveSettingsT);
  saveSettingsT = setTimeout(async () => {
    const { error } = await sb.from("user_settings").upsert({ subgroup: S.settings.subgroup, profile: profileName(), profiles: S.settings.profiles ?? PROFILE_DEFAULTS, updated_at: new Date().toISOString() });
    if (error) toast("Не вдалося зберегти"); else PL.data = null;
  }, 600);
}

function renderRouteSettings() {
  const v = profileVals();
  const dows = [1, 2, 3, 4, 5].concat(S.lessons.some((l) => l.dow === 6) ? [6] : []);
  const DN = ["", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
  return `<h2>Дорога</h2>
    <div class="group set">
      <div class="row"><span>Профіль</span><div class="seg" style="--n:2;--k:${profileName() === "summer" ? 1 : 0}">
        <button data-action="profile" data-v="winter" aria-pressed="${profileName() === "winter"}">Зима</button>
        <button data-action="profile" data-v="summer" aria-pressed="${profileName() === "summer"}">Літо</button></div></div>
      ${PROFILE_FIELDS.map(([f, t]) => `<div class="row"><span>${t}<small>хвилин</small></span><div class="stepper"><button data-action="pstep" data-f="${f}" data-d="-1" aria-label="менше">${icon("minus")}</button><b>${v[f]}</b><button data-action="pstep" data-f="${f}" data-d="1" aria-label="більше">${icon("plus")}</button></div></div>`).join("")}
    </div>
    <p class="note">Хвилини пішки до зупинки й від зупинки задаються в кожному маршруті на карті; «додатково пішки» додається до обох (взимку повільніше).</p>
    <h2>Нагадування по днях</h2>
    <div class="group set days-set">${dows.map((d) => `<div class="row"><span>${DN[d]}</span><div class="flags">${DAY_FLAGS.map(([f, t]) => `<button class="flag" data-action="dayflag" data-dow="${d}" data-f="${f}" aria-pressed="${daySet(d)[f]}">${t}</button>`).join("")}</div></div>`).join("")}</div>
    <p class="note">«Збори» — коли час збиратися; «Автобус» — коли твій автобус (за GPS) наближається; «Після перерви» — рахувати дорогу з дому й для пари після великої перерви.</p>`;
}

// ---------- Віджет: токени ----------
const W = { tokens: null, fresh: null };
async function loadTokens() {
  const { data } = await sb.from("widget_tokens").select("id,label,created_at,last_used_at").is("revoked_at", null).order("created_at");
  W.tokens = data ?? [];
  if (S.tab === "settings") render({ keepScroll: true });
}
async function createToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = "rzk_" + btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const { error } = await sb.from("widget_tokens").insert({ token_hash: hash, label: "Scriptable" });
  if (error) return toast("Не вдалося створити токен");
  W.fresh = token;
  await loadTokens();
  openTokenSheet();
}
function openTokenSheet() {
  $("#sheet-root").innerHTML = `<div class="backdrop" data-action="token-close"></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="grab"></div>
      <div class="sbadge">${icon("phone")}</div>
      <h3>Токен для віджета</h3>
      <p>Показую один раз. Скопіюй і встав у Scriptable, коли скрипт попросить. Відкликати можна тут у будь-який момент.</p>
      <div class="token">${esc(W.fresh)}</div>
      <button class="btn" data-action="token-copy">${icon("check")}Скопіювати</button>
      <button class="btn ghost" data-action="token-close">Готово</button>
    </div>`;
}
function renderWidgetSection() {
  const list = W.tokens;
  return `<h2>Віджет</h2>
    <div class="group set">
      ${list === null ? '<div class="row"><span class="muted">Завантажую…</span></div>' : list.map((t) => `<div class="row"><span>${icon("phone")} ${esc(t.label)}<small>${t.last_used_at ? "востаннє " + stamp(t.last_used_at) : "ще не використовувався"}</small></span><button class="link" data-action="token-revoke" data-id="${t.id}" style="color:var(--signal)">Відкликати</button></div>`).join("")}
      <div class="row"><span>Новий токен<small>для Scriptable на iPhone</small></span><button class="link" data-action="token-new">Створити</button></div>
    </div>
    <button class="btn ghost" data-action="widget-copy" style="margin-top:10px">${icon("code")}Скопіювати код віджета</button>
    <p class="note">У Scriptable: «+» → встав код → назви «Розклад» → запусти й встав токен. Потім додай віджет Scriptable на головний екран і вибери скрипт «Розклад».</p>`;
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
    <div class="group set">
      <div class="row"><span>Тема</span>
        <div class="seg wide" style="--n:3;--k:${["auto", "light", "dark"].indexOf(getTheme())}">${[["auto", "Авто"], ["light", "Світла"], ["dark", "Темна"]].map(([v, t]) => `<button data-action="theme" data-v="${v}" aria-pressed="${getTheme() === v}">${t}</button>`).join("")}</div></div>
    </div>
    ${renderRouteSettings()}
    ${renderPushSection()}
    ${renderWidgetSection()}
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
    await setAttendance(l, !ruleState(l).shown, "rule");
  } else if (act === "clear-auto") clearAutoMarks();
  else if (act === "sheet-pick") {
    const { l, attend } = openSheet.ctx;
    closeSheet();
    await setAttendance(l, attend, t.dataset.scope);
  } else if (act === "sheet-close") closeSheet();
  else if (act === "map-me") T.view?.centerOnMe();
  else if (act === "map-all") { T.showAll = !T.showAll; t.setAttribute("aria-pressed", T.showAll); await loadTransit(); if (T.view && T.transit) T.view.setBuses(T.transit.vehicles, routeColor); updateMapPanel(); }
  else if (act === "opt-alight-clear") { T.edit.alight_stop_id = null; openOptionSheet(); }
  else if (act === "push-on") enablePush();
  else if (act === "push-off") disablePush();
  else if (act === "push-test") testPush();
  else if (act === "profile") { S.settings = { ...S.settings, profile: t.dataset.v }; saveSettingsSoon(); render({ keepScroll: true }); }
  else if (act === "pstep") {
    const name = profileName(), v = profileVals(), f = t.dataset.f;
    v[f] = Math.max(0, Math.min(f === "prep_min" ? 120 : 30, v[f] + Number(t.dataset.d)));
    S.settings = { ...S.settings, profiles: { ...PROFILE_DEFAULTS, ...(S.settings.profiles ?? {}), [name]: v } };
    saveSettingsSoon(); render({ keepScroll: true });
  } else if (act === "dayflag") {
    const dow = Number(t.dataset.dow), f = t.dataset.f, cur = daySet(dow);
    const row = { ...cur, dow, [f]: !cur[f] };
    delete row.user_id;
    S.days.set(dow, row); render({ keepScroll: true });
    const { error } = await sb.from("day_settings").upsert(row);
    if (error) toast("Не вдалося зберегти"); else PL.data = null;
  } else if (act === "token-new") createToken();
  else if (act === "widget-copy") {
    const code = await fetch("widget/rozklad-widget.js", { cache: "no-cache" }).then((r) => r.text()).catch(() => null);
    if (!code) toast("Не вдалося завантажити код");
    else await navigator.clipboard.writeText(code).then(() => toast("Код віджета скопійовано", true), () => toast("Не вдалося скопіювати"));
  }
  else if (act === "token-copy") { await navigator.clipboard.writeText(W.fresh).then(() => toast("Скопійовано", true), () => toast("Виділи й скопіюй вручну")); }
  else if (act === "token-close") { W.fresh = null; closeSheet(); }
  else if (act === "token-revoke") {
    const { error } = await sb.from("widget_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", Number(t.dataset.id));
    toast(error ? "Не вдалося відкликати" : "Токен відкликано", !error); loadTokens();
  }
  else if (act === "opt-edit") { T.edit = structuredClone(T.options.find((o) => o.id === Number(t.dataset.id))); openOptionSheet(); }
  else if (act === "opt-new") { T.edit = { building: T.places.find((p) => p.code !== "home")?.code ?? "Б", board_stop_id: null, alight_stop_id: null, route_ids: [], walk_to_min: 5, walk_from_min: 5 }; openOptionSheet(); }
  else if (act === "opt-close") { T.edit = null; closeSheet(); }
  else if (act === "opt-bld") { T.edit.building = t.dataset.v; openOptionSheet(); }
  else if (act === "opt-pick") startPick(t.dataset.v);
  else if (act === "opt-route-del") { T.edit.route_ids = T.edit.route_ids.filter((r) => r !== t.dataset.v); openOptionSheet(); }
  else if (act === "step") { const f = t.dataset.f; T.edit[f] = Math.max(0, Math.min(60, T.edit[f] + Number(t.dataset.d))); openOptionSheet(); }
  else if (act === "opt-save") saveOption();
  else if (act === "opt-delete") {
    await sb.from("commute_options").delete().eq("id", T.edit.id);
    T.edit = null; closeSheet(); toast("Варіант видалено", true);
    await loadTransitConfig(); drawMapLayers(); updateMapPanel();
  } else if (act === "pick-place") startPick("place", { code: t.dataset.code, label: t.dataset.code === "home" ? "Торкнись місця, де твій дім" : `Торкнись місця корпусу ${t.dataset.code}` });
  else if (act === "pick-cancel") {
    T.pick = null; T.view?.stopPick(); updateMapPanel();
    if (T.edit) openOptionSheet();
  }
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

document.addEventListener("change", (e) => {
  if (e.target.id === "route-add" && e.target.value && T.edit) {
    T.edit.route_ids = [...T.edit.route_ids, e.target.value];
    openOptionSheet();
  }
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
  if (S.tab === "settings") { refreshPush(); loadTokens(); }
  if (S.tab === "today" && session) planTimer(true);
  const splash = $("#splash");
  setTimeout(() => { splash.classList.add("gone"); setTimeout(() => splash.remove(), 300); }, reduceMotion.matches ? 0 : 350);
  if (session) loadData();
  sb.auth.onAuthStateChange((_ev, s) => {
    const was = !!S.session;
    S.session = s;
    if (!was && s) { S.tab = "today"; render({ animate: true }); loadData(); planTimer(true); }
    if (was && !s) render();
  });
}
start();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
