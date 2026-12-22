// Екран «Налаштування»: три групи замість восьми розділів, рідкісне — у шторках.
import { S, sb, ui, CONFIG, $, esc, icon, seg, toggle, stepper, fold, foldButton, toast, stamp, getTheme, DOW2 } from "./core.js";
import { openSheet, updateSheet, closeSheet } from "./sheet.js";
import { resetPlan } from "./today.js";

// ---------- Нагадування ----------
const DAY_DEFAULTS = { remind_prepare: true, remind_bus: true, remind_leave: false, evening_summary: false, route_after_break: false };
const KINDS = [["remind_prepare", "Час збиратися", "Збори"], ["remind_bus", "Автобус наближається", "Автобус"], ["remind_leave", "Виходь", "Виходь"], ["evening_summary", "Підсумок увечері", "Увечері"]];
const AFTER = ["route_after_break", "Дорога після великої перерви", "Після перерви"];
const WEEK = [1, 2, 3, 4, 5, 6];
const dayOf = (d) => ({ ...DAY_DEFAULTS, ...(S.days.get(d) ?? {}) });
const countOf = (f) => WEEK.filter((d) => dayOf(d)[f]).length;

async function saveDays(rows) {
  const clean = rows.map(({ dow, ...r }) => ({ dow, ...Object.fromEntries(Object.keys(DAY_DEFAULTS).map((k) => [k, r[k]])) }));
  const before = clean.map((r) => [r.dow, S.days.get(r.dow)]);
  for (const r of clean) S.days.set(r.dow, r);
  ui.render(); updateSheet(); ui.saveCache?.();
  const { error } = await sb.from("day_settings").upsert(clean);
  if (error) {
    for (const [d, v] of before) v ? S.days.set(d, v) : S.days.delete(d);
    ui.render(); updateSheet();
    toast("Не вдалося зберегти");
  } else resetPlan();
}

function daysSheet() {
  return `<h2>Нагадування по днях</h2>
    <div class="matrix" style="--n:${WEEK.length}"><span></span>${WEEK.map((d) => `<b>${DOW2[d]}</b>`).join("")}
      ${[...KINDS, AFTER].map(([f, t, short]) => `<span>${short}</span>${WEEK.map((d) => `<button data-action="day-flag" data-f="${f}" data-d="${d}" aria-pressed="${dayOf(d)[f]}" aria-label="${t}, ${DOW2[d]}">${icon("check")}</button>`).join("")}`).join("")}
    </div>
    <button class="btn" data-action="sheet-close">Готово</button>`;
}

// ---------- Сповіщення на цьому пристрої ----------
const P = { supported: "PushManager" in window && "serviceWorker" in navigator && "Notification" in window, on: null, busy: false };
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

export async function refreshPush() {
  if (!P.supported) return;
  const reg = await navigator.serviceWorker.ready;
  const was = P.on;
  P.on = !!(await reg.pushManager.getSubscription()) && Notification.permission === "granted";
  if (was !== P.on && S.tab === "settings") ui.render();
}

async function pushOn() {
  // Дозвіл питаємо першим кроком, прямо в обробнику натискання: цього вимагає iOS.
  if ((await Notification.requestPermission()) !== "granted") {
    ui.render();
    return toast(isIOS ? "Дозволь у Параметрах → Сповіщення → Розклад" : "Сповіщення заборонено в браузері");
  }
  P.busy = true; P.on = true; ui.render();
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(CONFIG.vapidPublicKey) });
    const { data, error } = await sb.functions.invoke("push", { body: { action: "subscribe", subscription: sub.toJSON() } });
    if (error || !data?.ok) throw new Error("subscribe");
    toast("Сповіщення увімкнено", true);
  } catch { P.on = false; toast("Не вдалося увімкнути сповіщення"); }
  P.busy = false; ui.render();
}

async function pushOff() {
  P.on = false; ui.render();
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) { await sb.functions.invoke("push", { body: { action: "unsubscribe", endpoint: sub.endpoint } }); await sub.unsubscribe(); }
  toast("Сповіщення вимкнено", true);
}

/** Вихід: сповіщення цього входу сюди більше не потрібні. Без мережі довго не чекаємо. */
export const dropPush = () => (P.on ? Promise.race([pushOff().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]) : null);

async function pushTest() {
  P.busy = true; ui.render();
  const { data, error } = await sb.functions.invoke("push", { body: { action: "test" } });
  P.busy = false; ui.render();
  const ok = !error && data?.ok;
  toast(ok ? "Надіслано, зʼявиться за кілька секунд" : "Не вдалося надіслати", ok);
}

function pushRow() {
  const outside = isIOS && !standalone;
  const denied = P.supported && Notification.permission === "denied";
  const can = P.supported && !outside && !denied;
  const note = outside ? "Відкрий «Розклад» з іконки на головному екрані" : !P.supported ? "Цей браузер їх не вміє" : denied ? (isIOS ? "Заборонено: Параметри → Сповіщення → Розклад" : "Заборонено в налаштуваннях браузера") : "На цьому пристрої";
  return `<div class="row"><p><b>Сповіщення</b><small${can ? "" : ' class="warn"'}>${note}</small></p>
    ${P.on && can ? `<button class="link" data-action="push-test"${P.busy ? " disabled" : ""}>Перевірити</button>` : ""}
    ${can ? toggle("push", P.on, "", "Сповіщення на цьому пристрої") : ""}</div>`;
}

// ---------- Дорога ----------
const PROFILE_DEFAULTS = { winter: { prep_min: 25, buffer_min: 5, bus_warn_min: 3, walk_extra_min: 2 }, summer: { prep_min: 20, buffer_min: 5, bus_warn_min: 3, walk_extra_min: 0 } };
const profile = () => S.settings.profile ?? "winter";
const values = () => ({ ...PROFILE_DEFAULTS[profile()], ...(S.settings.profiles?.[profile()] ?? {}) });

let timer = null;
function saveSoon() {
  ui.saveCache?.();
  ui.render();
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const { error } = await sb.from("user_settings").upsert({ subgroup: S.settings.subgroup, profile: profile(), profiles: S.settings.profiles ?? PROFILE_DEFAULTS, updated_at: new Date().toISOString() });
    if (error) toast("Не вдалося зберегти"); else resetPlan();
  }, 600);
}
const minutesRow = (f, title, sub = "хвилин") => `<div class="row"><p><b>${title}</b><small>${sub}</small></p>${stepper("minutes", f, values()[f])}</div>`;

// ---------- Віджет ----------
const W = { tokens: null, fresh: null, code: null };
/** Код беремо наперед: iPhone дозволяє копіювати лише одразу після дотику, поки ще нічого не завантажується. */
const loadCode = () => fetch("widget/rozklad-widget.js", { cache: "no-cache" }).then((r) => (r.ok ? r.text() : null)).then((x) => { W.code = x ?? W.code; }, () => {});
export async function loadTokens() {
  const { data } = await sb.from("widget_tokens").select("id,label,created_at,last_used_at").is("revoked_at", null).order("created_at");
  W.tokens = data ?? [];
  if (S.tab === "settings") ui.render();
  updateSheet();
}

async function newToken() {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const token = "rzk_" + btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const { error } = await sb.from("widget_tokens").insert({ token_hash: hash, label: "Scriptable" });
  if (error) return toast("Не вдалося створити токен");
  W.fresh = token;
  await loadTokens();
}

function widgetSheet() {
  const list = W.tokens ?? [];
  return `<h2>Віджет на iPhone</h2>
    <ol class="steps">
      <li><p>Встанови <b>Scriptable</b> з App Store</p></li>
      <li><p>Скопіюй код тут, на телефоні, і встав у порожній скрипт. Останній рядок має бути «// Кінець»</p><button class="btn soft" data-action="widget-copy">${icon("code")}Скопіювати код</button></li>
      <li><p>${W.fresh ? "Встав цей токен, коли скрипт попросить. Показую один раз" : "Створи токен: скрипт попросить його під час першого запуску"}</p>
        ${W.fresh ? `<div class="token" data-key="token">${esc(W.fresh)}</div><button class="btn soft" data-key="copy" data-action="token-copy">${icon("check")}Скопіювати токен</button>` : `<button class="btn soft" data-key="new" data-action="token-new">${icon("plus")}Створити токен</button>`}</li>
      <li><p>Додай віджет Scriptable на головний екран і вибери цей скрипт</p></li>
    </ol>
    ${list.length ? `<div class="group">${list.map((t) => `<div class="row" data-key="t${t.id}"><p><b>${esc(t.label)}</b><small>${t.last_used_at ? `працював ${stamp(t.last_used_at)}` : `створено ${stamp(t.created_at)}, ще не використано`}</small></p><button class="link danger" data-action="token-revoke" data-id="${t.id}">Відкликати</button></div>`).join("")}</div>` : ""}`;
}

const copy = (text, ok) => navigator.clipboard.writeText(text).then(() => toast(ok, true), () => toast("Не вдалося скопіювати"));

// ---------- Сторінка ----------
export function renderSettings() {
  const same = KINDS.every(([f]) => [0, WEEK.length].includes(countOf(f)));
  const link = (action, title, sub) => `<button class="row go" data-action="${action}"><p><b>${title}</b><small>${sub}</small></p>${icon("chevron")}</button>`;
  return `<header class="top"><h1>Налаштування</h1></header>
    <div class="sets">
    <section data-key="remind"><h2>Нагадування</h2><div class="group">
      ${pushRow()}
      ${KINDS.map(([f, t]) => { const n = countOf(f), part = n > 0 && n < WEEK.length; return `<div class="row"><p><b>${t}</b>${part ? `<small>${n} з ${WEEK.length} днів</small>` : ""}</p>${toggle("kind", n > 0, `data-f="${f}"`, t)}</div>`; }).join("")}
      ${link("days-open", "По днях", same ? "усі дні однаково" : "налаштовано окремо")}
    </div></section>
    <section data-key="road"><h2>Дорога</h2><div class="group">
      <div class="row"><p><b>Профіль</b></p>${seg("profile", [["winter", "Зима"], ["summer", "Літо"]], profile())}</div>
      ${minutesRow("prep_min", "Час на збори")}
      ${minutesRow("buffer_min", "Запас до пари")}
      ${foldButton("road", "Точніше")}
      ${fold("road", `${minutesRow("walk_extra_min", "Додатково пішки", "хвилин, до кожного відрізка")}${minutesRow("bus_warn_min", "Попередити про автобус", "хвилин до виходу")}
        <div class="row"><p><b>${AFTER[1]}</b><small>рахувати з дому і для пари після неї</small></p>${toggle("kind", countOf(AFTER[0]) > 0, `data-f="${AFTER[0]}"`, AFTER[1])}</div>`)}
    </div></section>
    <section data-key="app"><h2>Застосунок</h2><div class="group">
      <div class="row"><p><b>Тема</b></p>${seg("theme", [["auto", "Авто"], ["light", "Світла"], ["dark", "Темна"]], getTheme())}</div>
      <div class="row"><p><b>Моя підгрупа</b><small>підказка для нових занять</small></p>${seg("subgroup", [[1, "1"], [2, "2"]], S.settings.subgroup)}</div>
      ${link("widget-open", "Віджет на iPhone", W.tokens?.length ? (W.tokens.some((t) => t.last_used_at) ? "працює" : "токен створено") : "ще не налаштовано")}
      <div class="row"><p><b>Обліковий запис</b><small>${esc(S.session?.user?.email)}</small></p><button class="link danger" data-action="logout">Вийти</button></div>
      ${link("pass-open", "Змінити пароль", "щоб увійти на іншому пристрої")}
    </div></section>
    </div>
    <p class="foot">Розклад: <a href="https://dekanat.lnu.edu.ua/" target="_blank" rel="noopener">деканат ЛНУ</a>, ФЕС-31с. Транспорт: відкриті дані Львова, CC BY 4.0. Версія ${esc(CONFIG.version)}</p>`;
}

export const settingsActions = {
  push: () => { if (!P.busy) P.on ? pushOff() : pushOn(); },
  "push-test": pushTest,
  kind: (t) => { const f = t.dataset.f, on = countOf(f) === 0; saveDays(WEEK.map((d) => ({ ...dayOf(d), dow: d, [f]: on }))); },
  "days-open": () => openSheet(daysSheet),
  "day-flag": (t) => { const d = Number(t.dataset.d), f = t.dataset.f; saveDays([{ ...dayOf(d), dow: d, [f]: !dayOf(d)[f] }]); },
  profile: (t) => { S.settings = { ...S.settings, profile: t.dataset.v }; saveSoon(); },
  minutes: (t) => {
    const f = t.dataset.f, v = values();
    v[f] = Math.max(0, Math.min(f === "prep_min" ? 120 : 30, v[f] + Number(t.dataset.d)));
    S.settings = { ...S.settings, profiles: { ...PROFILE_DEFAULTS, ...(S.settings.profiles ?? {}), [profile()]: v } };
    saveSoon();
  },
  subgroup: (t) => { S.settings = { ...S.settings, subgroup: Number(t.dataset.v) }; saveSoon(); },
  "widget-open": () => { openSheet(widgetSheet, () => { W.fresh = null; }); loadTokens(); loadCode(); },
  "widget-copy": () => {
    if (W.code) return copy(W.code, "Код скопійовано повністю");
    toast("Код ще завантажується, натисни ще раз");
    loadCode();
  },
  "token-new": newToken,
  "token-copy": () => copy(W.fresh, "Токен скопійовано"),
  "token-revoke": async (t) => {
    const { error } = await sb.from("widget_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", Number(t.dataset.id));
    toast(error ? "Не вдалося відкликати" : "Токен відкликано", !error);
    loadTokens();
  },
};
