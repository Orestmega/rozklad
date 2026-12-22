// Оновлення застосунку. Питаємо щоразу, як його відкрили (на iPhone він днями не закривається, а «засинає»), і відкриття
// ніколи не затримуємо: спершу видно збережену збірку, а нову service worker складає у кеш цілою у фоні. Щойно вона готова,
// сторінка тихо переходить на неї. Якщо користувач уже щось натиснув або відкрита шторка (там буває токен, який показуємо
// один раз), чекаємо наступного разу.
import { $ } from "./core.js";
import { buildOf, canReload } from "./lib/build.js";

const BUILD = new URL(import.meta.url).searchParams.get("v");
const KEY = "rozklad-build";
let touched = 0;
for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => { touched = Date.now(); }, { capture: true, passive: true });

/** Мітка збірки на сервері, якщо вона інша, ніж ця. */
async function newer() {
  if (!BUILD || !navigator.onLine) return null;
  const next = buildOf(await fetch(location.pathname, { cache: "no-store" }).then((r) => (r.ok ? r.text() : ""), () => ""));
  return next !== BUILD ? next : null;
}

/** Чекає, поки service worker складе нову збірку в кеш цілою; не склалося — одразу каже, що ні. */
async function packed(next) {
  const sw = navigator.serviceWorker, end = Date.now() + 8000;
  const cacheName = `rozklad-${next}`;
  const whole = async () => (await caches.keys()).filter((k) => k.startsWith("rozklad-")).at(-1) === cacheName && !!(await caches.match("./", { cacheName }));
  if (!sw?.controller || await whole()) return true;     // без service worker усе прийде просто з мережі
  let failed = false;
  const reg = await sw.getRegistration();
  reg.update().then(() => reg.installing?.addEventListener("statechange", (e) => { failed ||= e.target.state === "redundant"; }), () => { failed = true; });
  while (!failed && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 80));
    if (await whole()) return true;
  }
  return false;
}

function jump(next, opened, touched) {
  const now = Date.now();
  if (!canReload({ next, now, opened, touched, tried: JSON.parse(sessionStorage.getItem(KEY)) })) return false;
  sessionStorage.setItem(KEY, JSON.stringify([next, now]));
  location.reload();
  return true;
}

export async function checkUpdate() {
  const opened = Date.now(), next = await newer();
  if (next && await packed(next).catch(() => false) && !document.hidden && !$(".sheet, .pickbar")) jump(next, opened, touched);
}
