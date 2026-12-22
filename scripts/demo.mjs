// Локальне демо без бази: dist/ + підставний клієнт у памʼяті. Маршрути справжні (відкриті дані Львова),
// автобуси їдуть по них «наживо», а дім, зупинки й вибір пар вигадані: жодних особистих даних тут немає.
//   node scripts/build-web.mjs && node scripts/demo.mjs [--serve]
// Сцени: ?scene=day (типова) | soon | walk | ride | late | idle | many | empty | new (щойно створений вхід) | login | load (заставка без кінця); &lag=3000 — повільна мережа
import { cpSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { parseTimetable, ruleKey } from "../supabase/functions/_shared/timetable.js";
import { STATIC_URL, unzip, csv, simplify } from "./gtfs-lib.mjs";

const root = new URL("../", import.meta.url);
const demo = new URL("demo/", root);
const cache = new URL("node_modules/.cache/demo-gtfs.json", root);

// Вигаданий студент живе на Сихові.
const OPTIONS = [
  { id: 1, building: "Т", board_stop_id: "4817", alight_stop_id: "4979", route_ids: ["126", "124"], walk_to_min: 5, walk_from_min: 6, priority: 0, enabled: true },
  { id: 2, building: "Б", board_stop_id: "4607", alight_stop_id: "5000", route_ids: ["2464"], walk_to_min: 9, walk_from_min: 8, priority: 0, enabled: true },
  { id: 3, building: "Т", board_stop_id: "4817", alight_stop_id: null, route_ids: ["977", "1594"], walk_to_min: 5, walk_from_min: 0, priority: 1, enabled: true },
];
const ROUTES = [...new Set(OPTIONS.flatMap((o) => o.route_ids))];

async function gtfs() {
  if (existsSync(cache)) return JSON.parse(readFileSync(cache, "utf8"));
  const f = unzip(Buffer.from(await (await fetch(STATIC_URL)).arrayBuffer()));
  const routes = [...csv(f["routes.txt"])].map((r) => ({ route_id: r.route_id, short_name: r.route_short_name, long_name: r.route_long_name }));
  const stops = [...csv(f["stops.txt"])].map((s) => ({ stop_id: s.stop_id, name: s.stop_name, lat: +s.stop_lat, lon: +s.stop_lon }));
  const all = [...csv(f["trips.txt"])].filter((t) => ROUTES.includes(t.route_id));
  const trips = [...new Map(all.map((t) => [t.shape_id, { trip_id: t.trip_id, route_id: t.route_id, shape_id: t.shape_id, direction_id: +t.direction_id }])).values()];
  const ids = new Set(trips.map((t) => t.trip_id)), pts = new Map();
  const times = [];
  for (const s of csv(f["stop_times.txt"])) if (ids.has(s.trip_id)) times.push({ trip_id: s.trip_id, stop_sequence: +s.stop_sequence, stop_id: s.stop_id });
  for (const s of csv(f["shapes.txt"])) if (trips.some((t) => t.shape_id === s.shape_id)) (pts.get(s.shape_id) ?? pts.set(s.shape_id, []).get(s.shape_id)).push([+s.shape_pt_sequence, +s.shape_pt_lat, +s.shape_pt_lon]);
  const shapes = trips.map((t) => ({ shape_id: t.shape_id, route_id: t.route_id, coords: simplify(pts.get(t.shape_id).sort((a, b) => a[0] - b[0]).map(([, a, b]) => [a, b])) }));
  const out = { routes, stops, trips, times: times.sort((a, b) => a.trip_id.localeCompare(b.trip_id) || a.stop_sequence - b.stop_sequence), shapes };
  mkdirSync(new URL("./", cache), { recursive: true });
  writeFileSync(cache, JSON.stringify(out));
  return out;
}

const g = await gtfs();
const html = new TextDecoder("windows-1251").decode(readFileSync(new URL("tests/fixtures/fes31_2026-12-14.html", root)));
const week = parseTimetable(html).days.flatMap((d) => d.lessons.map((l) => ({ dow: d.dow, pair: l.pair, start_time: l.start + ":00", end_time: l.end + ":00", subject: l.subject, type: l.type, teacher: l.teacher, subgroup: l.subgroup, room: l.room, building: l.building, rule_key: ruleKey(d.dow, l) })));

rmSync(demo, { recursive: true, force: true });
cpSync(new URL("dist/", root), demo, { recursive: true });
cpSync(new URL("supabase/functions/_shared/leave.js", root), new URL("lib/leave.js", demo));
writeFileSync(new URL("fake-data.js", demo), `export const G = ${JSON.stringify(g)};\nexport const WEEK = ${JSON.stringify(week)};\nexport const OPTIONS = ${JSON.stringify(OPTIONS)};\n`);
cpSync(new URL("demo-client.js", import.meta.url), new URL("fake-supabase.js", demo));

const t = Date.now();
const edit = (f, fn) => writeFileSync(new URL(f, demo), fn(readFileSync(new URL(f, demo), "utf8")));
const FAKE = [/https:\/\/esm\.sh\/@supabase\/[^"]+/g, `./fake-supabase.js?v=${t}`];
edit("index.html", (s) => s.replace("</head>", "<style>html{scrollbar-width:none}</style></head>").replace(...FAKE).replace(/ *<link rel="preconnect".*\n/, ""));
edit("core.js", (s) => s.replace(...FAKE));
writeFileSync(new URL("sw.js", demo), "// без кешу в демо\n");
writeFileSync(new URL("phone.html", demo), `<!DOCTYPE html><meta charset="utf-8"><title>Демо</title><style>body{margin:0;background:#8a94a3;display:flex;gap:20px;padding:14px;justify-content:center}iframe{width:var(--w,390px);height:calc(100vh - 28px);border:0;border-radius:26px;background:#fff}</style><script>
const q=new URLSearchParams(location.search);document.documentElement.style.setProperty("--w",(q.get("w")||390)+"px");const list=(q.get("tabs")||"today,week").split(",");
document.write(list.map((x,i)=>{const [tab,scene]=x.split(":");return '<iframe id="f'+i+'" src="index.html?scene='+(scene||q.get("scene")||"day")+(q.get("theme")?"&theme="+q.get("theme"):"")+'#'+tab+'"></iframe>'}).join(""))</script>`);
console.log("demo ok:", week.length, "занять,", g.shapes.length, "ліній");

if (process.argv.includes("--serve")) {
  const types = { html: "text/html", js: "text/javascript", css: "text/css", png: "image/png", webmanifest: "application/manifest+json" };
  createServer((q, r) => {
    const p = decodeURIComponent(new URL(q.url, "http://x").pathname).replace(/\/$/, "/index.html");
    const u = new URL("." + p, demo);
    if (!u.href.startsWith(demo.href) || !existsSync(u)) { r.statusCode = 404; return r.end(); }
    r.setHeader("content-type", `${types[p.split(".").pop()] ?? "application/octet-stream"}; charset=utf-8`);
    r.setHeader("cache-control", "no-store");
    r.end(readFileSync(u));
  }).listen(5173, "127.0.0.1", () => console.log("http://127.0.0.1:5173/phone.html"));
}
