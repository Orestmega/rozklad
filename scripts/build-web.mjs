// Збирає сайт для GitHub Pages: web/ + спільні з сервером модулі в lib/. Мітка в адресах не дає телефону взяти застарілий файл,
// а service worker отримує перелік файлів із відбитками: комплект у нього в кеші або точно такий, як тут, або його немає.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";

const dist = new URL("../dist/", import.meta.url);
rmSync(dist, { recursive: true, force: true });
cpSync(new URL("../web/", import.meta.url), dist, { recursive: true });
mkdirSync(new URL("lib/", dist), { recursive: true });
for (const f of ["timetable.js", "runs.js"]) cpSync(new URL(`../supabase/functions/_shared/${f}`, import.meta.url), new URL(`lib/${f}`, dist));

let v = process.env.GITHUB_SHA?.slice(0, 8);
try { v ??= execSync("git rev-parse --short=8 HEAD").toString().trim(); } catch { v = String(Date.now()); }

const list = (dir) => readdirSync(new URL(dir, dist));
const read = (f) => readFileSync(new URL(f, dist));
const edit = (f, fn) => writeFileSync(new URL(f, dist), fn(read(f).toString()));
const hash = (f, as) => createHash("sha256").update(read(f)).digest(as);
/** Картинки: мітка за вмістом, щоб телефон не качав і не міняв іконку без потреби. */
const tag = (f) => `${f}?v=${hash(f, "hex").slice(0, 8)}`;

// Усі модулі сторінки: у корені й у lib/. Віджет і service worker живуть окремо.
const scripts = [...list("./"), ...list("lib/").map((f) => "lib/" + f)].filter((f) => f.endsWith(".js") && f !== "sw.js");
const code = scripts.map((f) => read(f).toString()).join("\n");
const libs = [...new Set(code.match(/https:\/\/(?:esm\.sh|unpkg\.com)\/[^"'`\s]+/g))];
const base = code.match(/https:\/\/[\w-]+\.supabase\.co/)[0];

for (const f of scripts) edit(f, (s) => s.replace(/from "(\.{1,2}\/[^"]+\.js)"/g, `from "$1?v=${v}"`));
edit("manifest.webmanifest", (s) => s.replace(/icons\/[\w-]+\.png/g, tag));

// Модулі качаються разом, а не ланцюжком один за одним; зʼєднання з базою відкривається, поки вони їдуть.
const early = [`<link rel="preconnect" href="${base}" crossorigin>`,
  ...[...libs.filter((u) => code.includes(`from "${u}"`)), ...scripts.map((f) => `${f}?v=${v}`)].map((u) => `<link rel="modulepreload" href="${u}">`)];
// Стартова картинка iPhone: 430x932.png і 430x932-dark.png — той самий знак, що й на заставці.
const startup = list("startup/").map((f) => {
  const [, w, h, dark] = f.match(/^(\d+)x(\d+)(-dark)?\.png$/);
  return `<link rel="apple-touch-startup-image" href="${tag("startup/" + f)}" media="(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait) and (prefers-color-scheme: ${dark ? "dark" : "light"})">`;
});
edit("index.html", (s) => s
  .replace(/(href|src)="(styles\.css|app\.js)"/g, `$1="$2?v=${v}"`)
  .replace(/href="(manifest\.webmanifest|icons\/[\w-]+\.png)"/g, (_, f) => `href="${tag(f)}"`)
  .replace(/( *)<link rel="stylesheet"/, (m, pad) => [...early, ...startup].map((x) => `${pad}${x}\n`).join("") + m));

const page = read("index.html").toString();
const files = [`styles.css?v=${v}`, ...scripts.map((f) => `${f}?v=${v}`), ...page.match(/(?<=href=")(?:manifest|icons\/)[^"]+/g)].map((u) => [u, `sha256-${hash(u.split("?")[0], "base64")}`]);
edit("sw.js", (s) => s.replace(/const CACHE = "[^"]+"/, `const CACHE = "rozklad-${v}"`)
  .replace(/const LIBS = \[\]/, `const LIBS = ${JSON.stringify(libs)}`)
  .replace(/const FILES = \[.*?\]\];/, `const FILES = ${JSON.stringify([...files, ["./", `sha256-${hash("index.html", "base64")}`]])};`));
console.log("dist ok, version", v, "·", scripts.length, "модулів,", libs.length, "бібліотеки,", startup.length, "стартових картинок");
