// Екран «Сьогодні»: наступна пара, коли виходити (жива лінія), решта дня.
import { S, sb, ui, $, esc, icon, hm, minutes, nowMinutes, clock, fullDate, dayWord, bigTime, seg, fold, foldButton, kyivToday } from "./core.js";
import { subjectIcon } from "./lib/icons.js";
import { typeName, stopShort } from "./lib/week.js";
import { routeNo } from "./lib/vehicles.js";
import { currentTrip, phase, inTime } from "./lib/trip.js";
import { meetSvg, meetKey, updateMeet, idleSvg, ghostSvg } from "./meet.js";
import { template, attends, freshLessons, lessonItem, hop, onDecide } from "./lessons.js";
import { T, colorOf } from "./transit.js";

// ---------- Коли виходити ----------
const TRIP_KEY = "rozklad-trip", PLAN_KEY = "rozklad-plan";
const stored = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const PL = { data: null, busy: false, failed: false, saved: stored(TRIP_KEY), poll: null, tick: null };
// Щойно бачений план лишається на місці й після F5: час у ньому точний, а свіжий прийде за мить.
{ const p = stored(PLAN_KEY); if (p && Math.abs(Date.now() - p.at) < 10 * 60000) PL.data = p.data; }

const optionOf = (d) => T.options.find((o) => o.id === d?.plan?.rec?.optionId);
const trip = () => currentTrip(PL.saved, PL.data, optionOf(PL.data), Date.now());

/** Автобус, на який зараз розраховуємо: його виділяє карта. */
export const plannedBus = () => { const t = trip(); return t && !t.late ? { routeId: t.routeId, dep: t.dep } : null; };

function keep(t) {
  PL.saved = t;
  if (t) localStorage.setItem(TRIP_KEY, JSON.stringify(t)); else localStorage.removeItem(TRIP_KEY);
}

export async function loadPlan() {
  if (PL.busy || !S.session) return;
  PL.busy = true;
  const { data, error } = await sb.functions.invoke("plan", { method: "GET" });
  PL.busy = false;
  PL.failed = !!error || !data || !!data.error;
  if (!PL.failed) {
    PL.data = data;
    try { localStorage.setItem(PLAN_KEY, JSON.stringify({ at: Date.now(), data })); } catch { /* памʼять повна — не біда */ }
    const t = trip();
    if (t) keep(t); else if (PL.saved && Date.now() >= PL.saved.arrive) keep(null);
  }
  if (S.tab === "today") ui.render();
}
function forget() { PL.data = null; localStorage.removeItem(PLAN_KEY); keep(null); }
export function resetPlan() { forget(); if (S.tab === "today") loadPlan(); }
onDecide.add(resetPlan);

/** Поки відкрито «Сьогодні»: план щопівхвилини, рух на лінії — щосекунди. */
export function watchToday(on) {
  clearInterval(PL.poll); clearInterval(PL.tick);
  if (!on) return;
  loadPlan();
  PL.poll = setInterval(() => !document.hidden && loadPlan(), 30000);
  let minute = nowMinutes(), step = "";
  PL.tick = setInterval(() => {
    if (document.hidden) return;
    move();
    const t = trip(), m = nowMinutes(), ph = t ? phase(t, Date.now()) : "";
    if (m !== minute || ph !== step) { minute = m; step = ph; ui.render(); }   // хвилини й підписи
  }, 1000);
}

export function move() {
  const svg = $(".leave:not(.ghost) .meet"), t = trip();
  if (svg && t) updateMeet(svg, t, Date.now(), colorOf(t.routeId));
}

export function missed() { forget(); ui.render(); loadPlan(); }

const SOURCE = {
  gps: ["GPS", "live"],
  turn: ["орієнтовно", ""],          // автобус видно, але він спершу розвернеться на кінцевій
  planned: ["за розкладом", ""],
  schedule: ["без GPS, за розкладом", "warn"],
  interval: ["орієнтовно", "warn"],
};

const HEAD = {
  wait: (t, now) => ["Вийти о", t.leave, inTime(t.leave - now)],
  prepare: (t, now) => ["Збирайся, вийти о", t.leave, inTime(t.leave - now)],
  walk: (t, now) => ["Виходь, автобус о", t.dep, inTime(t.dep - now)],
  ride: (t, now) => [`${stopShort(t.alightAt) || "Висадка"} о`, t.alight, inTime(t.alight - now)],
  walk2: (t, now) => ["На місці о", t.arrive, inTime(t.arrive - now)],
};

function busRow(b, need) {
  const ok = b.arrive <= need;
  return `<div class="bus-row"><span class="no" style="--c:${colorOf(b.routeId)}">${esc(routeNo(b.route))}</span>
    <p><b>${clock(b.dep)}</b> вийти о ${clock(b.leave)}</p><em class="${ok ? "" : "warn"}">${ok ? `запас ${b.marginMin} хв` : `пізно на ${-b.marginMin} хв`}</em></div>`;
}

const ghostLeave = () => `<section class="leave ghost" data-key="leave-sk" aria-hidden="true"><p class="sk sk-text"></p><p class="sk sk-time"></p><div class="scene">${ghostSvg()}</div></section>`;

/** Перший запуск, розкладу на пристрої ще немає. */
export const ghostToday = () => `<div class="duo"><section class="hero ghost" aria-hidden="true"><p class="sk sk-text"></p><p class="sk sk-time"></p><p class="sk sk-text"></p>
  <ol class="dayline" style="--n:3;--i:0">${[0, 1, 2].map((k) => `<li style="--k:${k}"><i></i></li>`).join("")}</ol></section>${ghostLeave()}</div>`;

const fix = (title, sub) => `<a class="hint" href="#map" data-key="leave">${icon("alert")}<span><b>${title}</b>${sub}</span>${icon("chevron")}</a>`;

function leaveCard() {
  const d = PL.data, t = trip(), now = Date.now();
  if (!d && !t) return PL.failed || !navigator.onLine ? `<div class="hint" data-key="leave">${icon("alert")}<span><b>Немає звʼязку</b>Порахую, коли виходити, щойно зʼявиться мережа</span></div>` : ghostLeave();
  const target = d?.target, p = d?.plan;
  if (!t) {
    if (!target) return "";
    const b = esc(target.building);
    if (!p || p.status === "nobuilding") return fix("Корпус невідомий", "В аудиторії не вказано корпус");
    if (p.status === "noplace") return fix(`Корпус ${b} не на карті`, "Познач його, і порахую дорогу");
    if (p.status === "noroute") return fix(`До корпусу ${b} немає маршруту`, "Додай, як ти туди їздиш");
    return fix("Немає даних про автобуси", "Прибуття не вигадую. Можна задати свій інтервал");
  }
  const ph = phase(t, now);
  const [label, at, left] = (HEAD[ph] ?? HEAD.walk2)(t, now);
  const [src, cls] = SOURCE[t.source === "gps" ? (t.turn ? "turn" : "gps") : t.mode] ?? SOURCE.schedule;
  const others = [p?.thisBus, p?.nextBus, p?.lastOk].filter((b, i, a) => b && Math.abs(b.dep - t.dep) > 60000 && a.findIndex((x) => x?.dep === b.dep) === i);
  const moving = ph !== "wait" && ph !== "prepare", early = moving && now < t.dep + 4 * 60000;
  return `<section class="leave" data-key="leave" data-phase="${ph}">
    <p class="leave-top"><span>${dayWord(t.date)}, на ${t.startTime}</span><em class="${cls}">${src}</em></p>
    <div class="leave-main"><p><span>${label}</span>${bigTime(clock(at))}</p><em>${left}</em></div>
    ${t.late ? `<p class="late">Вчасно вже не встигнути: запізнення близько ${t.late} хв</p>` : ""}
    <div class="scene" data-key="${esc(meetKey(t))}" data-keep>${meetSvg(t, colorOf(t.routeId))}</div>
    ${moving ? `<button class="more" data-action="missed"${early ? "" : " hidden"}>Не встиг на цей</button>` : others.length && p ? `${foldButton("alts", t.late ? "Інші автобуси" : `Запас ${t.margin} хв. Інші автобуси`)}${fold("alts", others.map((b) => busRow(b, p.needArrive)).join(""))}` : ""}
  </section>`;
}

// ---------- Наступна пара ----------
function nextLesson() {
  const today = kyivToday(), now = nowMinutes();
  const mine = S.lessons.filter(attends).sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time));
  const next = mine.find((l) => l.date > today || (l.date === today && minutes(l.end_time) > now));
  if (!next) return null;
  const seen = new Set();
  const day = mine.filter((l) => l.date === next.date && !seen.has(l.pair) && seen.add(l.pair));
  return { l: next, day, i: day.findIndex((x) => x.pair === next.pair), live: next.date === today && minutes(next.start_time) <= now };
}

function hero({ l, day, i, live }) {
  const now = nowMinutes(), today = l.date === kyivToday();
  const right = live ? `ще ${minutes(l.end_time) - now} хв` : today ? inTime((minutes(l.start_time) - now) * 60000) : dayWord(l.date);
  return `<section class="hero" data-key="hero">
    <p class="hero-top"><span>${live ? '<i class="pulse"></i>Іде зараз' : "Наступна пара"}</span><span>${right}</span></p>
    <p class="hero-time">${bigTime(hm(l.start_time))}<small>до ${hm(l.end_time)}</small></p>
    <div class="hero-what"><span class="badge">${subjectIcon(l.subject)}</span><div><h2>${esc(l.subject)}</h2><p class="info"><b>${esc(l.room || "аудиторія невідома")}</b> <span>${esc(typeName(l.type))}</span></p></div></div>
    ${day.length > 1 ? `<ol class="dayline" style="--n:${day.length};--i:${i}">${day.map((x, k) => `<li class="${k < i ? "done" : k === i ? "now" : ""}"><i></i>${hm(x.start_time)}</li>`).join("")}</ol>` : ""}
  </section>`;
}

function rest({ day, i }) {
  const later = day.slice(i + 1);
  if (!later.length) return "";
  let html = "", prev = day[i];
  for (const l of later) { html += hop(prev, l) + lessonItem(l, { plain: true }); prev = l; }
  return `<section class="rest" data-key="rest"><h2>Далі</h2><ol class="line">${html}</ol></section>`;
}

function fresh() {
  const list = freshLessons();
  if (!list.length) return "";
  const more = list.length - 2;
  return `<section class="news" data-key="news"><h2>${list.length === 1 ? "Нове заняття" : "Нові заняття"}</h2>
    <ol class="line solo">${list.slice(0, 2).map((l) => lessonItem(l, { day: true })).join("")}</ol>
    ${more > 0 ? `<a class="more" href="#week">Ще ${more} у «Тижні»${icon("chevron")}</a>` : ""}</section>`;
}

function calm() {
  const all = template();
  const none = !all.some(attends);
  const [title, sub] = !all.length ? ["Розклад ще не опубліковано", "Щойно деканат його викладе, він зʼявиться тут."]
    : none ? ["Усі пари вимкнені", "Увімкни ті, на які ходиш, і тут буде час виходу."]
    : ["Найближчих пар немає", "На найближчі тижні деканат більше нічого не виклав. Відпочивай."];
  return `<section class="calm" data-key="calm"><div class="scene" data-key="idle" data-keep>${idleSvg()}</div><h2>${title}</h2><p>${sub}</p>${all.length && none ? '<a class="btn" href="#week">Вибрати пари</a>' : ""}</section>`;
}

/** Новий вхід, ще жодного рішення: починаємо з підгрупи, а про дорогу застосунок підкаже далі сам. */
const begin = () => `<section class="calm" data-key="calm"><div class="scene" data-key="idle" data-keep>${idleSvg()}</div>
  <h2>Яка в тебе підгрупа?</h2><p>Увімкну її пари та спільні. Змінити можна будь-коли в «Тижні».</p>
  ${seg("subgroup", [[1, "Перша"], [2, "Друга"]], S.settings.subgroup)}
  <button class="btn" data-action="fill">Розставити пари</button></section>`;

export function renderToday() {
  const n = nextLesson(), top = `<header class="top"><div><p class="over">${fullDate(kyivToday())}</p><h1>Сьогодні</h1></div></header>`;
  if (!S.rules.size && template().length) return top + begin();
  return `${top}
    ${fresh()}
    ${n ? `<div class="duo" data-key="duo">${hero(n)}${leaveCard()}</div>${rest(n)}` : calm()}`;
}
