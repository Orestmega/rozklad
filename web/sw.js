// Оболонка застосунку: відкривається миттєво й без звʼязку. Кожна збірка — окремий комплект у кеші: він або цілий,
// або його немає, тож файли різних збірок на екрані не змішуються. Перехід на нову збірку — в update.js.
const CACHE = "rozklad-dev";
const FILES = [["./"]];   // [адреса, відбиток], сторінка остання — справжній перелік пише scripts/build-web.mjs
const LIBS = [];          // бібліотеки: версія в адресі, тож зі старого комплекту беремо готові
const ROOT = new URL("./", location.href).pathname;
const sets = async () => (await caches.keys()).filter((k) => k.startsWith("rozklad-"));   // у порядку появи; решта — чужі сайти

/** Файл саме цієї збірки. Щойно завантажений беремо з памʼяті браузера, а якщо там не той — ще раз із мережі. */
async function load(u, integrity) {
  for (const cache of [u === "./" ? "no-cache" : "default", "reload"]) {
    const r = await fetch(u, { integrity, cache }).catch(() => null);
    if (r?.ok) return r;
  }
  throw new Error(`не завантажилось: ${u}`);
}

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil((async () => {
    // Що не змінилося (бібліотеки, іконки), беремо зі старого комплекту. Кладемо, лише коли є все; сторінка — остання.
    const all = await Promise.all([...LIBS.map((u) => [u]), ...FILES].map(async ([u, integrity]) => [u, (u !== "./" && (await caches.match(u))) || (await load(u, integrity))]));
    await caches.delete(CACHE);                      // повернулися до колишньої збірки: хай знову стане найновішою
    const c = await caches.open(CACHE);
    for (const [u, r] of all) await c.put(u, r);
  })());
});
// Новіші комплекти не чіпаємо: їх уже міг скласти наступник. Попередній лишаємо: на ньому ще може працювати відкрита сторінка.
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const all = await sets();
    await Promise.all(all.slice(0, Math.max(0, all.indexOf(CACHE) - 1)).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

/** Сторінка найновішого цілого комплекту. */
async function shell() {
  for (const cacheName of (await sets()).reverse()) {
    const hit = await caches.match("./", { cacheName });
    if (hit) return hit;
  }
}

self.addEventListener("fetch", (e) => {
  const { request } = e, url = new URL(request.url), own = url.origin === location.origin;
  if (request.method !== "GET" || request.cache === "no-store") return;   // no-store: застосунок питає, чи є нова збірка
  if (request.mode === "navigate") {
    if (own && (url.pathname === ROOT || url.pathname === `${ROOT}index.html`)) e.respondWith(shell().then((hit) => hit ?? fetch(request)));
  } else if (own || LIBS.includes(url.href)) {                             // база й плитки карти — завжди мережа
    e.respondWith(caches.match(request).then((hit) => hit ?? fetch(request)));
  }
});

// ---------- Push-сповіщення ----------
// Вміст у форматі Declarative Web Push: { web_push: 8030, notification: { title, body, navigate, tag } }.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { notification: { title: "Розклад", body: e.data?.text() ?? "" } }; }
  const n = d.notification ?? d;
  e.waitUntil(self.registration.showNotification(n.title ?? "Розклад", {
    body: n.body ?? "",
    tag: n.tag,
    icon: "icons/icon-192.png",
    badge: "icons/icon-192.png",
    data: { url: n.navigate ?? "./#today" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url ?? "./#today", self.location.href).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) { if ("focus" in w) { await w.focus(); if ("navigate" in w) await w.navigate(url).catch(() => {}); return; } }
    await self.clients.openWindow(url);
  })());
});
