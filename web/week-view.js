// Екран «Тиждень»: кожен день — лінія із зупинками-парами. Вибір діє щотижня.
import { S, $, icon, plural, groupBy, stamp, shortDate, kyivToday, mondayOf, cap, DOW, DOW2, dowOf, reduceMotion } from "./core.js";
import { template, attends, stateOf, lessonItem, hop, freshLessons } from "./lessons.js";

let active = 0;     // день, що зараз під смужкою днів
let stuck = false;  // смужка прилипла вгорі: ховаємо те, що проїжджає над нею

function dayList(list) {
  let html = "", prev = null;
  for (const [, slot] of [...groupBy(list, "pair")].sort((a, b) => a[0] - b[0])) {
    const mine = slot.find(attends);
    if (mine && prev) html += hop(prev, mine);
    html += slot.map((l) => lessonItem(l)).join("");
    if (mine) prev = mine;
  }
  return html;
}

function renderDay(dow, list, today) {
  const n = new Set(list.filter(attends).map((l) => l.pair)).size;
  // Деканат ще не виклав цей день: чесно кажемо, з якої дати розклад.
  const last = list.length && list.every((l) => l.date < mondayOf(kyivToday())) ? list.map((l) => l.date).sort().at(-1) : null;
  return `<section class="day" id="d-${dow}" data-key="d-${dow}" data-dow="${dow}">
    <h2>${cap(DOW[dow])}${dow === today ? "<em>сьогодні</em>" : ""}<span>${n ? `${n} ${plural(n, "пара", "пари", "пар")}` : "вільно"}</span></h2>
    ${last ? `<p class="old">Останній відомий розклад, ${shortDate(last)}</p>` : ""}
    ${list.length ? `<ol class="line">${dayList(list)}</ol>` : `<p class="old">Занять немає</p>`}
  </section>`;
}

export function status() {
  const ok = S.fetches.find((f) => f.status === "ok" || f.status === "empty");
  if (S.offline) return `Без звʼязку, збережено ${S.loadedAt ? stamp(S.loadedAt) : "—"}`;
  return ok ? `Оновлено ${stamp(ok.fetched_at)}` : "Ще не оновлювалось";
}

/** Повідомлення про нові заняття: скільки їх і куди натиснути. */
export function freshBar(fresh) {
  if (!fresh.length) return "";
  return `<div class="fresh" data-key="fresh"><i></i><p><b>${fresh.length} ${plural(fresh.length, "нове заняття", "нові заняття", "нових занять")}</b></p>
    ${fresh.length > 3 ? `<button class="link" data-action="fill">Розставити за підгрупою</button>` : `<button class="link" data-action="jump-new">Показати</button>`}</div>`;
}

export function renderWeek() {
  const list = template();
  const byDow = groupBy(list, "dow");
  const today = dowOf(kyivToday());
  const dows = [1, 2, 3, 4, 5].concat(byDow.has(6) ? [6] : []);
  if (!dows.includes(active)) active = dows[0];
  const count = (d) => new Set((byDow.get(d) ?? []).filter(attends).map((l) => l.pair)).size;
  return `<header class="top"><h1>Тиждень</h1><button class="round${S.syncing ? " busy" : ""}" data-action="sync" aria-label="Оновити розклад">${icon("refresh")}</button></header>
    <p class="status"><i${S.offline ? ' class="off"' : ""}></i>${status()}</p>
    ${freshBar(freshLessons())}
    ${list.length ? `<nav class="strip"${stuck ? ' data-stuck=""' : ""} style="--n:${dows.length};--k:${dows.indexOf(active)}">${dows.map((d) => `<button data-action="jump" data-d="${d}" aria-current="${d === active}"${d === today ? ' class="today"' : ""}${(byDow.get(d) ?? []).some((l) => stateOf(l) === "new") ? ' data-new=""' : ""}>${DOW2[d]}<i style="--c:${count(d)}"></i></button>`).join("")}</nav>
    <div class="days">${dows.map((d) => renderDay(d, byDow.get(d) ?? [], today)).join("")}</div>`
      : `<div class="empty">${icon("calendarOff")}<b>Розклад ще не опубліковано</b><p>Щойно деканат його викладе, він зʼявиться тут.</p></div>`}`;
}

export function jumpTo(el) {
  el?.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: el.classList.contains("day") ? "start" : "center" });
}

export function jumpNew() {
  const el = $('.les[data-state="new"]');
  jumpTo(el);
  if (!el) return;
  el.classList.remove("look"); void el.offsetWidth; el.classList.add("look");
}

/** Смужка днів їде за прокруткою. */
export function trackScroll() {
  const strip = $(".strip");
  if (S.tab !== "week" || !strip) return;
  const box = strip.getBoundingClientRect(), line = box.bottom + 60;
  stuck = box.top <= parseFloat(getComputedStyle(strip).top) + 1;
  strip.toggleAttribute("data-stuck", stuck);
  const days = [...document.querySelectorAll(".day")];
  const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
  const cur = atEnd && scrollY > 0 ? days.at(-1) : days.filter((d) => d.getBoundingClientRect().top <= line).at(-1) ?? days[0];
  const d = Number(cur?.dataset.dow);
  if (!d || d === active) return;
  active = d;
  const buttons = [...strip.children];
  buttons.forEach((b) => b.setAttribute("aria-current", Number(b.dataset.d) === d));
  strip.style.setProperty("--k", buttons.findIndex((b) => Number(b.dataset.d) === d));
}
