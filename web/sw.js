// Оболонка застосунку офлайн. Спершу мережа (щоб оновлення приходили одразу), без мережі — кеш.
const CACHE = "rozklad-shell-v4";
const SHELL = ["./", "index.html", "styles.css", "app.js", "config.js", "lib/timetable.js", "lib/icons.js", "lib/dotmatrix.js", "map.js",
  "manifest.webmanifest", "icons/icon-192.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  const sameOrigin = url.origin === location.origin;
  const isLib = url.hostname === "esm.sh" || (url.hostname === "unpkg.com" && url.pathname.startsWith("/leaflet@"));
  if (!sameOrigin && !isLib) return; // Supabase API і тайли карти — завжди мережа
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (isLib) { // бібліотеки з фіксованою версією: спершу кеш
      const hit = await cache.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    }
    try {
      const res = await fetch(e.request, { cache: "no-cache" }); // оминаємо 10-хвилинний HTTP-кеш Pages
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) ?? (await cache.match("index.html"));
    }
  })());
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
