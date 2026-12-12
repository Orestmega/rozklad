import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.0";
import { CONFIG } from "./config.js";
import { kyivToday, mondayOf, addDays } from "./lib/timetable.js";
import { subjectIcon, subjectGradient } from "./lib/subjects.js";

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
  offline: false,
  syncing: false,
  login: { step: "signup", email: "", busy: false, error: "" },
};

// ---------- Утиліти ----------
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const hm = (t) => (t ?? "").slice(0, 5);
const minutes = (t) => { const [h, m] = hm(t).split(":").map(Number); return h * 60 + m; };

function kyivNowMinutes() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}
const dateFmt = new Intl.DateTimeFormat("uk-UA", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const shortFmt = new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "short", timeZone: "UTC" });
const weekdayFmt = new Intl.DateTimeFormat("uk-UA", { weekday: "long", timeZone: "UTC" });
const isoToDate = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const stampFmt = (ts) => new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(ts));

function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 2600);
}

const SUBGROUP_LABEL = { "": "уся група", "спец": "спец. підгр.", "збірна": "збірна група" };
const subgroupLabel = (g) => SUBGROUP_LABEL[g] ?? `підгр. ${g}`;

// ---------- Відвідування ----------
function attendance(l) {
  if (S.overrides.has(l.id)) return { attend: S.overrides.get(l.id), source: "week" };
  if (S.rules.has(l.rule_key)) return { attend: S.rules.get(l.rule_key), source: "rule" };
  return { attend: null, source: "new", suggest: suggestFor(l) };
}
function suggestFor(l) {
  if (l.subgroup === "") return true;
  if (/^\d+$/.test(l.subgroup)) return Number(l.subgroup) === Number(S.settings.subgroup);
  return null; // спец. підгрупа, збірна група: вирішуєш сама
}
const attends = (l) => attendance(l).attend === true;

async function setAttendance(l, attend, scope) {
  const prevRule = S.rules.get(l.rule_key);
  const prevOverride = S.overrides.get(l.id);
  let ops;
  if (scope === "rule") {
    S.rules.set(l.rule_key, attend);
    S.overrides.delete(l.id);
    ops = [
      sb.from("attendance_rules").upsert({ rule_key: l.rule_key, attend, updated_at: new Date().toISOString() }),
      sb.from("attendance_overrides").delete().eq("lesson_id", l.id),
    ];
  } else if (scope === "week") {
    S.overrides.set(l.id, attend);
    ops = [sb.from("attendance_overrides").upsert({ lesson_id: l.id, attend, updated_at: new Date().toISOString() })];
  } else { // reset: прибрати разовий вибір
    S.overrides.delete(l.id);
    ops = [sb.from("attendance_overrides").delete().eq("lesson_id", l.id)];
  }
  saveCache();
  render({ keepScroll: true });
  const results = await Promise.all(ops);
  const err = results.find((r) => r.error)?.error;
  if (err) {
    prevRule === undefined ? S.rules.delete(l.rule_key) : S.rules.set(l.rule_key, prevRule);
    prevOverride === undefined ? S.overrides.delete(l.id) : S.overrides.set(l.id, prevOverride);
    saveCache();
    render({ keepScroll: true });
    toast("Не вдалося зберегти: " + err.message);
  }
}

// ---------- Дані ----------
function range() {
  const mon = mondayOf(kyivToday());
  return { from: mon, to: addDays(mon, 13) };
}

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
    Object.assign(S, { lessons: c.lessons, rules: new Map(c.rules), overrides: new Map(c.overrides), settings: c.settings, fetches: c.fetches, loadedAt: c.loadedAt });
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
  render({ keepScroll: true });
}

async function syncTimetable() {
  if (S.syncing) return;
  S.syncing = true;
  render({ keepScroll: true });
  const { data, error } = await sb.functions.invoke("timetable-sync", { body: {} });
  S.syncing = false;
  if (error) toast("Сайт деканату не відповів, показую збережене");
  else {
    const bad = data.results.filter((x) => x.status === "error");
    if (bad.length) toast("Частину розкладу не оновлено: " + bad[0].error);
  }
  await loadData();
}

function weekStatus(weekStart) {
  const forWeek = S.fetches.filter((f) => f.week_start === weekStart);
  return { last: forWeek[0], lastOk: forWeek.find((f) => f.status === "ok") };
}

// ---------- Рендер ----------
function render({ keepScroll = false } = {}) {
  const view = $("#view");
  const y = scrollY;
  const tabbar = $("#tabbar");
  if (!S.session) {
    tabbar.hidden = true;
    view.innerHTML = renderLogin();
  } else {
    tabbar.hidden = false;
    tabbar.querySelectorAll("a").forEach((a) => (a.dataset.tab === S.tab ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
    view.innerHTML = { today: renderToday, week: renderWeek, map: renderMap, settings: renderSettings }[S.tab]();
  }
  if (keepScroll) scrollTo(0, y);
}

function switchTab(tab) {
  if (tab === S.tab) return;
  S.tab = tab;
  render();
  scrollTo(0, 0);
  const v = $("#view");
  v.classList.remove("enter");
  void v.offsetWidth;
  v.classList.add("enter");
}

function renderLogin() {
  const L = S.login;
  return `<section class="login">
    <img class="logo" src="icons/icon-192.png" alt="">
    <h1>Розклад</h1>
    <p class="sub">${L.step === "signup" ? "Перший вхід: придумай пароль (від 8 символів). Обліковий запис може бути лише один — твій." : "Увійди, щоб бачити свій розклад."}</p>
    <form data-form="${L.step === "signup" ? "signup" : "signin"}">
      <input class="field" type="email" name="email" autocomplete="username" inputmode="email" placeholder="пошта" value="${esc(L.email)}" required>
      <input class="field" type="password" name="password" autocomplete="${L.step === "signup" ? "new-password" : "current-password"}" minlength="8" placeholder="пароль" required>
      <button class="btn" ${L.busy ? "disabled" : ""}>${L.busy ? '<span class="spin"></span>' : L.step === "signup" ? "Створити й увійти" : "Увійти"}</button>
    </form>
    <p class="small-print"><button class="link" data-action="login-mode">${L.step === "signup" ? "У мене вже є пароль" : "Перший вхід"}</button></p>
    ${L.error ? `<p class="small-print" style="color:var(--warn)">${esc(L.error)}</p>` : ""}
  </section>`;
}

function statusLine(weekStart) {
  const { last, lastOk } = weekStatus(weekStart);
  let text = "";
  if (S.offline) text = `Офлайн · дані від ${S.loadedAt ? stampFmt(S.loadedAt) : "—"}`;
  else if (lastOk) text = `Оновлено ${stampFmt(lastOk.fetched_at)}`;
  else if (last) text = `Перевірено ${stampFmt(last.fetched_at)}`;
  else text = "Ще не оновлювалось";
  return `<div class="statusbar"><span>${text}</span>
    <button class="link" data-action="sync" ${S.syncing ? "disabled" : ""}>${S.syncing ? '<span class="spin"></span>' : "Оновити"}</button></div>`;
}

function groupByDate(lessons) {
  const m = new Map();
  for (const l of lessons) (m.get(l.date) ?? m.set(l.date, []).get(l.date)).push(l);
  return m;
}

function transferNote(prev, next) {
  if (!prev.building || !next.building || prev.building === next.building) return "";
  const gap = minutes(next.start_time) - minutes(prev.end_time);
  const pair = [prev.building, next.building].sort().join("");
  const hint = pair === "БТ" ? " · пішки ~15–20 хв" : "";
  return `<div class="transfer">⚠︎ Перехід ${esc(prev.building)} → ${esc(next.building)}: ${gap} хв на дорогу${hint}</div>`;
}

function renderLesson(l, i) {
  const a = attendance(l);
  const on = a.attend === true;
  const meta = [
    l.type && `<span class="chip">${esc(l.type)}</span>`,
    l.room && `<span class="chip room">${esc(l.room)}</span>`,
    `<span>${esc(subgroupLabel(l.subgroup))}</span>`,
    a.source === "new" && `<span class="chip new">нове</span>`,
    a.source === "week" && `<span class="chip week">лише цього тижня</span>`,
  ].filter(Boolean).join("");
  const ask = a.source === "new" ? `<div class="ask">
      <span class="hint">${a.suggest === true ? "Схоже, це твоє заняття." : a.suggest === false ? "Схоже, це інша підгрупа." : "Ходиш на це заняття?"}</span>
      <button class="btn small" data-action="ask" data-id="${esc(l.id)}" data-v="1">Ходжу</button>
      <button class="btn small ghost" data-action="ask" data-id="${esc(l.id)}" data-v="0">Не ходжу</button>
    </div>` : "";
  return `<article class="card lesson appear ${a.attend === false ? "off" : ""}" style="--i:${i}">
    <div class="title">${subjectIcon(l.subject)} ${esc(l.subject)}</div>
    <button class="switch" role="switch" aria-checked="${a.attend === null ? "mixed" : on}" aria-label="Ходжу" data-action="toggle" data-id="${esc(l.id)}"></button>
    <div class="meta">${meta}</div>
    ${l.teacher ? `<div class="teacher">${esc(l.teacher)}</div>` : ""}
    ${ask}
  </article>`;
}

function renderWeek() {
  const today = kyivToday();
  const weekStart = addDays(mondayOf(today), 7 * S.weekOffset);
  const weekEnd = addDays(weekStart, 6);
  const lessons = S.lessons.filter((l) => l.date >= weekStart && l.date <= weekEnd);
  const byDate = groupByDate(lessons);
  const newCount = lessons.filter((l) => attendance(l).source === "new").length;

  let i = 0;
  const days = [...byDate].map(([date, ls]) => {
    const slots = new Map();
    for (const l of ls) (slots.get(l.pair) ?? slots.set(l.pair, []).get(l.pair)).push(l);
    const attended = ls.filter(attends).sort((a, b) => a.pair - b.pair);
    let html = "";
    let prevAttended = null;
    for (const [, group] of [...slots].sort((a, b) => a[0] - b[0])) {
      const mine = group.find(attends);
      if (mine && prevAttended) html += transferNote(prevAttended, mine);
      html += `<div class="slot"><div class="slot-time">${hm(group[0].start_time)}<small>${hm(group[0].end_time)}</small></div>
        <div class="slot-lessons">${group.map((l) => renderLesson(l, i++)).join("")}</div></div>`;
      if (mine) prevAttended = mine;
    }
    return `<section class="day ${date === today ? "today" : ""}">
      <div class="day-head"><b>${dateFmt.format(isoToDate(date))}</b><span class="muted">${attended.length ? `${attended.length} ${plural(attended.length, "пара", "пари", "пар")}` : "вихідний"}</span></div>
      ${html}</section>`;
  }).join("");

  const { lastOk } = weekStatus(weekStart);
  const empty = `<div class="empty card"><div class="big">🗓️</div>
    <b>Розклад ще не опубліковано</b>
    <p class="muted">${lastOk ? `Останнє успішне оновлення: ${stampFmt(lastOk.fetched_at)}` : "Сайт деканату поки нічого не віддає на цей тиждень."}</p></div>`;

  return `<h1>Тиждень</h1>
    <p class="sub">${shortFmt.format(isoToDate(weekStart))} – ${shortFmt.format(isoToDate(addDays(weekStart, 4)))}${newCount ? ` · <b style="color:var(--new)">${newCount} нових</b>` : ""}</p>
    <div class="seg" role="group">
      <button data-action="week" data-v="0" aria-pressed="${S.weekOffset === 0}">Цей тиждень</button>
      <button data-action="week" data-v="1" aria-pressed="${S.weekOffset === 1}">Наступний</button>
    </div>
    ${statusLine(weekStart)}
    ${lessons.length ? days : empty}`;
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function nextLesson() {
  const today = kyivToday();
  const now = kyivNowMinutes();
  const mine = S.lessons.filter(attends).sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time));
  const upcoming = mine.find((l) => l.date > today || (l.date === today && minutes(l.end_time) > now));
  if (!upcoming) return null;
  const sameDay = mine.filter((l) => l.date === upcoming.date);
  return { lesson: upcoming, sameDay, index: sameDay.indexOf(upcoming) };
}

function whenLabel(date) {
  const today = kyivToday();
  if (date === today) return "Сьогодні";
  if (date === addDays(today, 1)) return "Завтра";
  const w = weekdayFmt.format(isoToDate(date));
  return w[0].toUpperCase() + w.slice(1);
}

function renderToday() {
  const n = nextLesson();
  const newCount = S.lessons.filter((l) => attendance(l).source === "new").length;
  const nudge = newCount ? `<div class="card appear" style="margin-top:16px">
      <b>${newCount} ${plural(newCount, "нове заняття", "нові заняття", "нових занять")}</b>
      <p class="muted" style="margin:4px 0 12px">Познач, на які ходиш, щоб рахувати дорогу й нагадування.</p>
      <a class="btn small" href="#week">Вибрати</a></div>` : "";
  if (!n) {
    return `<h1>Сьогодні</h1>${statusLine(mondayOf(kyivToday()))}
      <div class="empty card appear"><div class="big">☕️</div><b>Найближчих пар немає</b>
      <p class="muted">${S.lessons.length ? "Або ти ще не вибрала, на які ходиш." : "Розклад ще не опубліковано."}</p></div>${nudge}`;
  }
  const { lesson: l, sameDay, index } = n;
  const [c1, c2] = subjectGradient(l.subject);
  const rest = sameDay.slice(index + 1);
  return `<h1>Сьогодні</h1>${statusLine(mondayOf(kyivToday()))}
    <section class="hero appear" style="background:linear-gradient(135deg, ${c1}, ${c2}); margin-top:14px">
      <div class="label">Наступна пара</div>
      <div class="row"><div class="icon">${subjectIcon(l.subject)}</div>
        <div><div class="name">${esc(l.subject)}</div><span class="pill">${esc(l.room || "аудиторія невідома")}</span></div></div>
      <div class="time">${hm(l.start_time)} – ${hm(l.end_time)}</div>
      <div class="when">${whenLabel(l.date)}</div>
      <div class="dots">${sameDay.map((_, k) => `<i class="${k === index ? "on" : ""}"></i>`).join("")}</div>
    </section>
    <h2>Коли виходити</h2>
    <div class="placeholder appear">Тут буде «вийти о …, маршрут …» з живими автобусами (етапи 4–5).</div>
    ${rest.length ? `<h2>Далі</h2><div class="card next-list appear">${rest.map((x) => `<div class="item">
        <span class="ico">${subjectIcon(x.subject)}</span>
        <div><div><b>${esc(x.subject)}</b></div><div class="t">${hm(x.start_time)} · ${esc(x.room)}</div></div></div>`).join("")}</div>` : ""}
    ${nudge}`;
}

function renderMap() {
  return `<h1>Карта</h1><p class="sub">Дім, зупинки й живі автобуси.</p>
    <div class="placeholder">З'явиться на етапі 4.</div>`;
}

function renderSettings() {
  const g = Number(S.settings.subgroup);
  return `<h1>Налаштування</h1>
    <h2>Навчання</h2>
    <div class="list">
      <div class="row"><span>Група</span><span class="muted">ФЕС-31с</span></div>
      <div class="row"><span>Моя підгрупа</span>
        <div class="seg">${[1, 2].map((v) => `<button data-action="subgroup" data-v="${v}" aria-pressed="${g === v}">${v}</button>`).join("")}</div></div>
    </div>
    <p class="small-print">Підгрупа лише підказує вибір для нових занять. Що ти вже вибрала, не змінюється.</p>
    <h2>Обліковий запис</h2>
    <div class="list">
      <div class="row"><span>Пошта</span><span class="muted">${esc(S.session?.user?.email)}</span></div>
      <div class="row"><button class="link" data-action="logout">Вийти</button></div>
    </div>
    <h2>Джерела даних</h2>
    <p class="small-print">Розклад: <a href="https://dekanat.lnu.edu.ua/" target="_blank" rel="noopener">dekanat.lnu.edu.ua</a>, ЛНУ ім. Франка.<br>
    Транспорт: відкриті дані Львівської міської ради (GTFS, track.ua-gis.com), ліцензія CC BY 4.0.<br>
    Версія ${esc(CONFIG.version)}</p>`;
}

// ---------- Шторка вибору ----------
function openSheet(l, attend) {
  const root = $("#sheet-root");
  const a = attendance(l);
  const dayName = dateFmt.format(isoToDate(l.date));
  const verb = attend ? "Ходжу" : "Не ходжу";
  root.innerHTML = `<div class="sheet-backdrop" data-action="sheet-close"></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="grab"></div>
      <h3>${verb}: ${esc(l.subject)}</h3>
      <p>${esc(l.type)} · ${hm(l.start_time)} · ${esc(subgroupLabel(l.subgroup))}</p>
      <button class="btn" data-action="sheet-pick" data-scope="rule">Щотижня</button>
      <button class="btn ghost" data-action="sheet-pick" data-scope="week">Тільки ${esc(dayName)}</button>
      ${a.source === "week" ? `<button class="btn ghost" data-action="sheet-pick" data-scope="reset">Повернути щотижневе</button>` : ""}
    </div>`;
  openSheet.ctx = { l, attend };
}
function closeSheet() {
  const root = $("#sheet-root");
  if (!root.firstChild) return;
  if (reduceMotion.matches) { root.innerHTML = ""; return; }
  root.querySelectorAll(".sheet, .sheet-backdrop").forEach((e) => e.classList.add("out"));
  setTimeout(() => (root.innerHTML = ""), 170);
}

// ---------- Події ----------
const byId = (id) => S.lessons.find((l) => l.id === id);

document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-action], a[data-tab]");
  if (!t) return;
  const act = t.dataset.action;
  if (t.dataset.tab) return; // хеш обробляє hashchange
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
  else if (act === "week") { S.weekOffset = Number(t.dataset.v); render(); }
  else if (act === "sync") syncTimetable();
  else if (act === "subgroup") {
    S.settings = { ...S.settings, subgroup: Number(t.dataset.v) };
    saveCache();
    render({ keepScroll: true });
    const { error } = await sb.from("user_settings").upsert({ subgroup: S.settings.subgroup, updated_at: new Date().toISOString() });
    if (error) toast("Не вдалося зберегти");
  } else if (act === "logout") {
    await sb.auth.signOut();
    localStorage.removeItem(CACHE_KEY);
    location.reload();
  } else if (act === "login-mode") {
    S.login = { ...S.login, step: S.login.step === "signup" ? "signin" : "signup", error: "" };
    render();
  }
});

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const L = S.login;
  L.busy = true; L.error = ""; render();
  L.email = f.email.value.trim();
  const creds = { email: L.email, password: f.password.value };
  const { error } = f.dataset.form === "signup" ? await sb.auth.signUp(creds) : await sb.auth.signInWithPassword(creds);
  L.busy = false;
  if (error) {
    L.error = f.dataset.form === "signup"
      ? (/database error|закрито/i.test(error.message) ? "Обліковий запис уже створено. Натисни «У мене вже є пароль»." : "Не вдалося: " + error.message)
      : "Неправильна пошта або пароль.";
  }
  render();
});

addEventListener("hashchange", () => switchTab(location.hash.slice(1) || "today"));
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.session) loadData(); });

// ---------- Старт ----------
S.tab = ["today", "week", "map", "settings"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "today";
loadCache();
const { data: { session } } = await sb.auth.getSession();
S.session = session;
render();
if (session) loadData();
sb.auth.onAuthStateChange((_ev, s) => {
  const was = !!S.session;
  S.session = s;
  if (!was && s) { render(); loadData(); }
  if (was && !s) render();
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
