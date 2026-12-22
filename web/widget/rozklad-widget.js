// Розклад — віджет для Scriptable (iOS).
// Розміри: середній (основний), малий, великий. Дані — з тієї ж Edge Function, що й застосунок.
// Токен зберігається в Keychain; без інтернету показує останні збережені дані.
// iOS оновлює віджети не щосекунди, тому тут лише абсолютний час і «оновлено о …».

const API = "https://dzhzuvwweuhssohihoxl.supabase.co/functions/v1/plan";
const KEY = "rozklad-widget-token";
const C = {
  bgA: new Color("#0a2540"), bgB: new Color("#17518a"),
  ink: Color.white(), dim: new Color("#ffffff", 0.62), faint: new Color("#ffffff", 0.16),
  sky: new Color("#8fd3ff"), pink: new Color("#ff5c8a"),
};
const ICONS = [
  [/java/i, "cup.and.saucer.fill"], [/веб|web/i, "globe"], [/машинн|навчання/i, "brain"], [/хмарн/i, "cloud.fill"],
  [/лінгвіст/i, "text.bubble.fill"], [/операційн|мобільн/i, "iphone"], [/паралельн|розподілен/i, "point.3.connected.trianglepath.dotted"],
  [/менеджмент|економ/i, "chart.line.uptrend.xyaxis"], [/космос/i, "globe.europe.africa.fill"], [/хімі|гормон/i, "flask.fill"],
];
const iconFor = (s) => (ICONS.find(([re]) => re.test(s)) ?? [0, "book.fill"])[1];

// ---------- Токен ----------
async function askToken(current) {
  const a = new Alert();
  a.title = "Токен віджета";
  a.message = "Створи його в застосунку: Налаштування → Віджет → Створити. Встав сюди.";
  a.addTextField("rzk_…", current ?? "");
  a.addAction("Зберегти");
  a.addCancelAction("Скасувати");
  if ((await a.present()) === -1) return null;
  const t = a.textFieldValue(0).trim();
  if (t) Keychain.set(KEY, t);
  return t || null;
}

// ---------- Дані з кешем ----------
const fm = FileManager.local();
const cachePath = fm.joinPath(fm.cacheDirectory(), "rozklad-widget.json");
async function load(token) {
  try {
    const r = new Request(API);
    r.headers = { "x-widget-token": token };
    r.timeoutInterval = 15;
    const data = await r.loadJSON();
    if (r.response?.statusCode === 401) return { error: "token" };
    if (data?.error) throw new Error(data.error);
    fm.writeString(cachePath, JSON.stringify(data));
    return { data, offline: false };
  } catch (e) {
    if (fm.fileExists(cachePath)) return { data: JSON.parse(fm.readString(cachePath)), offline: true };
    return { error: "net" };
  }
}

// ---------- Формати ----------
const hm = (ms) => { const f = new DateFormatter(); f.dateFormat = "HH:mm"; return f.string(new Date(ms)); };
function dayWord(date) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const [y, m, d] = date.split("-").map(Number);
  const that = new Date(y, m - 1, d);
  const diff = Math.round((that - today) / 86400000);
  if (diff === 0) return "Сьогодні";
  if (diff === 1) return "Завтра";
  const f = new DateFormatter(); f.locale = "uk_UA"; f.dateFormat = "EEEE";
  const s = f.string(that);
  return s[0].toUpperCase() + s.slice(1);
}
const routeNo = (r) => String(r ?? "").replace(/^[А-ЯA-Z]+/, "");

// ---------- Малювання ----------
function text(stack, s, size, color, weight = "regular", lines = 1) {
  const t = stack.addText(s);
  t.font = weight === "bold" ? Font.boldSystemFont(size) : weight === "semibold" ? Font.semiboldSystemFont(size) : weight === "heavy" ? Font.heavyRoundedSystemFont(size) : Font.systemFont(size);
  t.textColor = color;
  t.lineLimit = lines;
  t.minimumScaleFactor = 0.7;
  return t;
}
function pill(stack, s, size = 11) {
  const p = stack.addStack();
  p.backgroundColor = new Color("#000000", 0.22);
  p.cornerRadius = 8;
  p.setPadding(3, 8, 3, 8);
  text(p, s, size, C.ink, "semibold");
  return p;
}
function iconTile(stack, subject, size) {
  const box = stack.addStack();
  box.size = new Size(size, size);
  box.cornerRadius = size * 0.3;
  box.backgroundColor = C.faint;
  box.centerAlignContent();
  const sym = SFSymbol.named(iconFor(subject));
  sym.applyFont(Font.systemFont(size * 0.48));
  const img = box.addImage(sym.image);
  img.tintColor = C.sky;
  img.imageSize = new Size(size * 0.5, size * 0.5);
  return box;
}
function dots(stack, count, index) {
  const row = stack.addStack();
  row.spacing = 5;
  for (let i = 0; i < count; i++) {
    const d = row.addStack();
    d.size = new Size(7, 7);
    d.cornerRadius = 3.5;
    d.backgroundColor = i === index ? C.ink : C.faint;
  }
}
function leaveLine(stack, d, size = 12) {
  const p = d.plan;
  if (!p || !d.target) return;
  const row = stack.addStack();
  row.centerAlignContent();
  row.spacing = 5;
  const sym = SFSymbol.named(p.status === "late" ? "exclamationmark.triangle.fill" : "figure.walk");
  sym.applyFont(Font.semiboldSystemFont(size));
  const img = row.addImage(sym.image);
  img.tintColor = p.status === "late" ? C.pink : C.sky;
  img.imageSize = new Size(size + 2, size + 2);
  if (p.status === "ok" && p.rec) {
    text(row, `Вийти о ${hm(p.leaveAt)} · ${routeNo(p.rec.route)} з ${p.rec.boardName.replace(/\s*\(\d+\)$/, "")} о ${hm(p.rec.dep)}`, size, C.ink, "semibold");
    if (p.mode !== "gps" || p.rec.turn) text(row, p.mode === "gps" ? " · орієнтовно" : " · розклад", size, C.dim);
  } else if (p.status === "late" && p.rec) {
    text(row, `Вчасно не встигаєш · ${routeNo(p.rec.route)} о ${hm(p.rec.dep)}`, size, C.pink, "semibold");
  } else {
    text(row, p.status === "noplace" ? "Корпус без адреси" : p.status === "noroute" ? "Немає маршруту до корпусу" : "Немає даних про автобуси", size, C.dim);
  }
}

function build(res, family) {
  const w = new ListWidget();
  const g = new LinearGradient();
  g.colors = [C.bgA, C.bgB];
  g.locations = [0, 1];
  g.startPoint = new Point(0, 0);
  g.endPoint = new Point(1, 1);
  w.backgroundGradient = g;

  if (res.error) {
    w.setPadding(14, 14, 14, 14);
    text(w, "РОЗКЛАД", 11, C.dim, "bold");
    w.addSpacer(6);
    text(w, res.error === "token" ? "Токен недійсний. Відкрий скрипт у Scriptable і встав новий." : "Немає зʼєднання й збережених даних.", 13, C.ink, "semibold", 4);
    return w;
  }
  const d = res.data;
  const n = d.next;
  const updated = `${res.offline ? "офлайн · " : ""}оновлено о ${hm(res.offline ? d.now : Date.now())}`;
  // Оновлюватися частіше перед виходом.
  const soon = d.plan?.prepareAt && d.plan.prepareAt > Date.now() ? Math.min(d.plan.prepareAt, Date.now() + 15 * 60000) : Date.now() + 15 * 60000;
  w.refreshAfterDate = new Date(Math.max(soon, Date.now() + 5 * 60000));

  if (!n) {
    w.setPadding(14, 16, 14, 16);
    text(w, "НАСТУПНА ПАРА", 11, C.dim, "bold");
    w.addSpacer();
    text(w, "Найближчих пар немає", family === "small" ? 15 : 18, C.ink, "bold", 2);
    w.addSpacer();
    text(w, updated, 9, C.dim);
    return w;
  }
  const index = d.day.findIndex((x) => x.id === n.id);
  const rest = d.day.slice(index + 1);

  if (family === "small") {
    w.setPadding(12, 14, 12, 14);
    const top = w.addStack(); top.centerAlignContent();
    iconTile(top, n.subject, 30); top.addSpacer(8);
    pill(top, n.room || "—", 10);
    w.addSpacer(6);
    text(w, n.subject, 13, C.ink, "bold", 2);
    w.addSpacer(4);
    text(w, n.startTime, 30, C.ink, "heavy");
    text(w, dayWord(n.date), 12, C.sky, "semibold");
    w.addSpacer();
    if (d.plan?.status === "ok") text(w, `Вийти ${hm(d.plan.leaveAt)} · ${routeNo(d.plan.rec.route)}`, 11, C.ink, "semibold");
    else dots(w, d.day.length, index);
    return w;
  }

  w.setPadding(14, 16, 12, 14);
  const main = w.addStack();
  // Ліва колонка
  const left = main.addStack();
  left.layoutVertically();
  text(left, "НАСТУПНА ПАРА", 11, C.dim, "bold");
  left.addSpacer(8);
  const head = left.addStack(); head.centerAlignContent(); head.spacing = 10;
  iconTile(head, n.subject, family === "large" ? 48 : 42);
  const nm = head.addStack(); nm.layoutVertically(); nm.spacing = 4;
  text(nm, n.subject, family === "large" ? 17 : 15, C.ink, "bold", 2);
  pill(nm, n.room || "аудиторія невідома");
  left.addSpacer(6);
  text(left, `${n.startTime} – ${n.endTime}`, family === "large" ? 36 : 30, C.ink, "heavy");
  text(left, dayWord(n.date), 14, C.sky, "semibold");
  left.addSpacer();
  dots(left, d.day.length, index);

  main.addSpacer(10);
  // Права колонка «ДАЛІ»
  const right = main.addStack();
  right.layoutVertically();
  right.backgroundColor = new Color("#ffffff", 0.1);
  right.cornerRadius = 16;
  right.setPadding(10, 12, 10, 12);
  right.size = new Size(family === "large" ? 140 : 128, 0);
  text(right, "ДАЛІ", 11, C.dim, "bold");
  right.addSpacer(6);
  if (!rest.length) text(right, "Більше пар немає", 12, C.dim, "semibold", 2);
  for (const x of rest.slice(0, family === "large" ? 4 : 3)) {
    const r = right.addStack(); r.centerAlignContent(); r.spacing = 5;
    const sym = SFSymbol.named(iconFor(x.subject)); sym.applyFont(Font.systemFont(11));
    const im = r.addImage(sym.image); im.tintColor = C.sky; im.imageSize = new Size(13, 13);
    text(r, x.subject, 12, C.ink, "bold");
    text(right, `${x.startTime} · ${x.room || "—"}`, 11, C.dim);
    right.addSpacer(5);
  }
  right.addSpacer();

  w.addSpacer(8);
  leaveLine(w, d, family === "large" ? 13 : 12);

  if (family === "large" && d.plan?.status === "ok") {
    w.addSpacer(8);
    const p = d.plan;
    for (const [label, b] of [["Цей", p.thisBus], ["Наступний", p.nextBus], ["Останній, яким встигаєш", p.lastOk]]) {
      if (!b) continue;
      const r = w.addStack(); r.spacing = 6;
      text(r, `${label}:`, 12, C.dim);
      text(r, `${routeNo(b.route)} о ${hm(b.dep)} → на місці ${hm(b.arrive)}`, 12, b.ok ? C.ink : C.pink, "semibold");
    }
  }
  w.addSpacer(4);
  const foot = text(w, updated, 9, C.dim);
  foot.rightAlignText();
  return w;
}

// ---------- Запуск ----------
let token = Keychain.contains(KEY) ? Keychain.get(KEY) : null;
if (!config.runsInWidget) {
  if (!token) token = await askToken();
  else {
    const m = new Alert();
    m.title = "Розклад";
    m.addAction("Показати середній");
    m.addAction("Показати малий");
    m.addAction("Показати великий");
    m.addAction("Змінити токен");
    m.addCancelAction("Закрити");
    const i = await m.present();
    if (i === 3) token = await askToken(token);
    else if (i >= 0) {
      const res = await load(token);
      const fam = ["medium", "small", "large"][i];
      const wd = build(res, fam);
      if (fam === "small") await wd.presentSmall(); else if (fam === "large") await wd.presentLarge(); else await wd.presentMedium();
    }
  }
  Script.complete();
} else {
  const res = token ? await load(token) : { error: "token" };
  Script.setWidget(build(res, config.widgetFamily ?? "medium"));
  Script.complete();
}
// Кінець
