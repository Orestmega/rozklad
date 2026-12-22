// «Розклад»: запуск, дані, перемикання екранів і всі натискання. Самі екрани — у сусідніх файлах.
import { S, sb, ui, $, esc, icon, toast, kyivToday, mondayOf, addDays, applyTheme, setTheme, reduceMotion } from "./core.js";
import { patch } from "./lib/patch.js";
import { keepRecent } from "./lib/week.js";
import { closeSheet } from "./sheet.js";
import { freshLessons, decide, decideFrom, fillBySubgroup, byRule, attends } from "./lessons.js";
import { renderToday, watchToday, missed, move } from "./today.js";
import { renderWeek, jumpTo, jumpNew, trackScroll } from "./week-view.js";
import { renderMap, mountMap, unmountMap, mapActions, addRoute } from "./map-view.js";
import { renderSettings, settingsActions, refreshPush, loadTokens } from "./settings.js";
import { T, loadConfig } from "./transit.js";
import { checkUpdate } from "./update.js";

const TABS = ["today", "week", "map", "settings"];
const CACHE_KEY = "rozklad-cache-v2";

// ---------- Дані ----------
function saveCache() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ lessons: S.lessons, past: S.past, rules: [...S.rules], days: [...S.days], settings: S.settings, fetches: S.fetches, loadedAt: S.loadedAt }));
  } catch { /* памʼять повна — житимемо без кешу */ }
}
ui.saveCache = saveCache;

function loadCache() {
  localStorage.removeItem("rozklad-cache-v1");
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (!c) return;
    Object.assign(S, { lessons: c.lessons, past: c.past, rules: new Map(c.rules), days: new Map(c.days), settings: c.settings, fetches: c.fetches, loadedAt: c.loadedAt, loaded: true });
  } catch { /* битий кеш ігноруємо */ }
}

const COLUMNS = "id,date,dow,pair,start_time,end_time,subject,type,teacher,subgroup,room,building,rule_key";
let loading = null;

/** Розклад, вибір і налаштування. Старіші пари беремо теж: з них складається постійний розклад. */
function loadData() {
  return (loading ??= (async () => {
    const from = mondayOf(kyivToday());
    try {
      const [l, r, s, f, d] = await Promise.all([
        sb.from("lessons").select(COLUMNS).gte("date", addDays(from, -120)).lte("date", addDays(from, 13)).is("removed_at", null).neq("type", "ПрС").order("date", { ascending: false }).order("pair").limit(1000),
        sb.from("attendance_rules").select("rule_key,attend,auto"),
        sb.from("user_settings").select("*").maybeSingle(),
        sb.from("timetable_fetches").select("fetched_at,week_start,status").order("fetched_at", { ascending: false }).limit(8),
        sb.from("day_settings").select("*"),
      ]);
      const err = [l, r, s, f, d].find((x) => x.error)?.error;
      if (err) throw err;
      S.lessons = l.data.filter((x) => x.date >= from);
      S.past = keepRecent(l.data.filter((x) => x.date < from));
      // Раніше застосунок сам вирішував за нові заняття (auto). Більше ні: такі записи прибираємо, рішення за тобою.
      S.rules = new Map(r.data.filter((x) => !x.auto).map((x) => [x.rule_key, x.attend]));
      if (r.data.some((x) => x.auto)) sb.from("attendance_rules").delete().eq("auto", true).then(() => {});
      if (s.data) S.settings = s.data; else await sb.from("user_settings").upsert({ subgroup: 1 });
      S.fetches = f.data;
      S.days = new Map(d.data.map((x) => [x.dow, x]));
      S.loadedAt = new Date().toISOString();
      S.offline = false;
      saveCache();
    } catch (e) {
      console.warn("loadData", e);
      S.offline = true;
    }
    loading = null;
    const first = !S.loaded;
    S.loaded = true;
    ui.render(first ? { enter: 0 } : {});
    announce();
    if (!T.ready && !S.offline) loadConfig().then(() => { if (S.tab === "today") ui.render(); }).catch(() => {});
  })());
}

async function sync() {
  if (S.syncing) return;
  S.syncing = true;
  ui.render();
  const { data, error } = await sb.functions.invoke("timetable-sync", { body: {} });
  S.syncing = false;
  await loadData();
  if (error) toast("Деканат не відповів, показую збережене");
  else if (data?.results?.some((x) => x.status === "error")) toast("Частину розкладу не оновлено");
  else if (!freshLessons().length) toast("Розклад оновлено", true);
}

/** Про кожне нове заняття кажемо один раз, а картка й цифра на вкладці чекають, доки вирішиш. */
const SEEN_KEY = "rozklad-seen-new";
function announce() {
  const keys = freshLessons().map((l) => l.rule_key);
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(SEEN_KEY)) ?? []; } catch { /* спершу */ }
  const unseen = keys.filter((k) => !seen.includes(k));
  localStorage.setItem(SEEN_KEY, JSON.stringify(keys));
  if (!unseen.length) return;
  toast(unseen.length === 1 ? `Нове заняття: ${byRule(unseen[0])?.subject ?? ""}` : `Нових занять: ${unseen.length}`, true);
}

// ---------- Екрани ----------
const PAGES = { today: renderToday, week: renderWeek, map: renderMap, settings: renderSettings };
const TITLES = { today: "Сьогодні", week: "Тиждень", map: "Карта", settings: "Налаштування" };

const LOGO = `<div class="logo"><svg viewBox="0 0 24 24"><circle class="ring" cx="12" cy="12" r="9"/><path class="hand2" d="M12 12V7"/><path class="hand" d="M12 12l3.5 2"/><circle class="pip" cx="12" cy="12" r="1.4"/></svg></div>`;

function renderLogin() {
  const L = S.login, signup = L.mode === "signup";
  return `<section class="login">${LOGO}
    <h1>${signup ? "Створи вхід" : "З поверненням"}</h1>
    <p>${signup ? "Придумай пароль від 8 символів. Обліковий запис буде один, твій." : "Увійди, щоб бачити свої пари."}</p>
    <form data-form="${signup ? "signup" : "signin"}">
      <input class="field" id="email" type="email" name="email" autocomplete="username" inputmode="email" placeholder="Пошта" value="${esc(L.email)}" required>
      <input class="field" id="password" type="password" name="password" autocomplete="${signup ? "new-password" : "current-password"}" minlength="8" placeholder="Пароль" required>
      <button class="btn${L.busy ? " busy" : ""}"${L.busy ? " disabled" : ""}>${L.busy ? icon("refresh") : signup ? "Створити й увійти" : "Увійти"}</button>
    </form>
    ${L.error ? `<p class="err" role="alert">${icon("alert")}${esc(L.error)}</p>` : ""}</section>`;
}

const skeleton = () => `<header class="top"><h1>${TITLES[S.tab]}</h1></header><div class="sk sk-hero"></div><div class="sk sk-line"></div><div class="sk sk-line"></div><div class="sk sk-line"></div>`;

let entering = 0;
/** enter: немає — оновити на місці; 0 — зʼява; −1 / 1 — вʼїзд зліва чи справа. */
ui.render = ({ enter = null } = {}) => {
  const view = $("#view");
  const html = !S.session ? renderLogin() : S.loaded ? PAGES[S.tab]() : skeleton();
  if (enter !== null) {
    view.replaceChildren();
    if (!reduceMotion.matches) {
      view.style.setProperty("--dx", `${enter * 28}px`);
      clearTimeout(entering);
      entering = setTimeout(() => { entering = 0; view.classList.remove("enter"); }, 900);
    }
  }
  patch(view, html);
  view.className = `view v-${S.session ? S.tab : "login"}${entering ? " enter" : ""}`;
  renderBar();
  if (S.tab === "map" && S.session && S.loaded) mountMap();
  if (S.tab === "today") move();
};

function renderBar() {
  const bar = $("#tabbar");
  bar.hidden = !S.session;
  if (!S.session) return;
  const n = freshLessons().length;
  for (const a of bar.querySelectorAll("a")) {
    a.dataset.tab === S.tab ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
    if (a.dataset.tab === "week") { const b = $("b", a); b.textContent = n || ""; b.hidden = !n; }
  }
  // Підсвітка тягнеться до нової вкладки: передній край біжить швидше за задній.
  const on = $("[aria-current]", bar), ind = $(".ind", bar);
  if (!on) return;
  const l = on.offsetLeft, t = on.offsetTop;
  const was = [ind.style.getPropertyValue("--l"), ind.style.getPropertyValue("--t")].map((x) => parseFloat(x) || 0);
  ind.dataset.dir = l > was[0] || t > was[1] ? "fwd" : "back";
  ind.style.setProperty("--l", `${l}px`);
  ind.style.setProperty("--r", `${bar.clientWidth - l - on.offsetWidth}px`);
  ind.style.setProperty("--t", `${t}px`);
  ind.style.setProperty("--b", `${bar.clientHeight - t - on.offsetHeight}px`);
  if (!ind.classList.contains("ready")) requestAnimationFrame(() => ind.classList.add("ready"));
}
addEventListener("resize", () => { $("#tabbar .ind").classList.remove("ready"); renderBar(); });

ui.nextBuilding = () => S.lessons.filter((l) => attends(l) && l.date >= kyivToday()).sort((a, b) => a.date.localeCompare(b.date) || a.pair - b.pair)[0]?.building ?? null;

function go(tab) {
  if (tab === S.tab || !TABS.includes(tab)) return;
  const dir = Math.sign(TABS.indexOf(tab) - TABS.indexOf(S.tab));
  if (S.tab === "map") unmountMap();
  S.tab = tab;
  watchToday(tab === "today");
  if (tab === "settings") { refreshPush(); loadTokens(); }
  scrollTo(0, 0);
  ui.render({ enter: dir });
}

// ---------- Натискання ----------
const actions = {
  ...mapActions,
  ...settingsActions,
  attend: (t) => { const l = byRule(t.dataset.k); if (l) decide(l, !attends(l)); },
  decide: (t) => decideFrom(t),
  fill: () => fillBySubgroup(),
  jump: (t) => jumpTo(document.getElementById(`d-${t.dataset.d}`)),
  "jump-new": () => jumpNew(),
  missed: () => missed(),
  sync: () => sync(),
  fold: (t) => { const k = t.dataset.k; S.open.has(k) ? S.open.delete(k) : S.open.add(k); ui.render(); },
  theme: (t, e) => setTheme(t.dataset.v, e.clientX || innerWidth / 2, e.clientY || innerHeight / 2),
  "sheet-close": () => closeSheet(),
  logout: async () => {
    await sb.auth.signOut();
    for (const k of [CACHE_KEY, SEEN_KEY, "rozklad-trip", "rozklad-lines-v1"]) localStorage.removeItem(k);
    location.reload();
  },
};

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-action]");
  if (t && !t.disabled) actions[t.dataset.action]?.(t, e);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });
document.addEventListener("change", (e) => { if (e.target.id === "route-add") addRoute(e.target.value); });

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, L = S.login, signup = f.dataset.form === "signup";
  const creds = { email: f.email.value.trim(), password: f.password.value };
  Object.assign(L, { email: creds.email, busy: true, error: "" });
  ui.render();
  const { error } = signup ? await sb.auth.signUp(creds) : await sb.auth.signInWithPassword(creds);
  L.busy = false;
  if (error && signup) Object.assign(L, { mode: "signin", error: "Обліковий запис уже є. Увійди своїм паролем." });
  else if (error) L.error = /fetch|network/i.test(error.message) ? "Немає звʼязку. Спробуй ще раз." : "Неправильна пошта або пароль.";
  ui.render();
});

addEventListener("hashchange", () => go(location.hash.slice(1)));
let ticking = false;
addEventListener("scroll", () => {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => { ticking = false; trackScroll(); });
}, { passive: true });
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !S.session) return;
  checkUpdate();
  loadData();
  if (S.tab === "today") watchToday(true);
});

// ---------- Старт ----------
async function start() {
  applyTheme();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme());
  const h = location.hash.slice(1);
  S.tab = TABS.includes(h) ? h : "today";
  loadCache();
  const { data: { session } } = await sb.auth.getSession();
  S.session = session;
  if (!session) {
    const { data } = await sb.rpc("account_exists");
    S.login.mode = data === false ? "signup" : "signin";
  }
  ui.render({ enter: 0 });
  const splash = $("#splash");
  setTimeout(() => { splash.classList.add("gone"); setTimeout(() => splash.remove(), 400); }, reduceMotion.matches ? 0 : 350);
  if (session) {
    loadData();
    if (S.tab === "today") watchToday(true);
    if (S.tab === "settings") { refreshPush(); loadTokens(); }
  }
  sb.auth.onAuthStateChange((_event, s) => {
    const was = !!S.session;
    S.session = s;
    if (!was && s) { S.tab = "today"; ui.render({ enter: 0 }); loadData(); watchToday(true); }
    if (was && !s) { unmountMap(); watchToday(false); ui.render({ enter: 0 }); }
  });
}
start();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
