// Збирає сайт для GitHub Pages: web/ + спільний парсер у lib/ + мітка версії в адресах файлів,
// щоб телефон ніколи не брав застарілі файли з кешу.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

const dist = new URL("../dist/", import.meta.url);
rmSync(dist, { recursive: true, force: true });
cpSync(new URL("../web/", import.meta.url), dist, { recursive: true });
mkdirSync(new URL("lib/", dist), { recursive: true });
cpSync(new URL("../supabase/functions/_shared/timetable.js", import.meta.url), new URL("lib/timetable.js", dist));

let v = process.env.GITHUB_SHA?.slice(0, 8);
try { v ??= execSync("git rev-parse --short=8 HEAD").toString().trim(); } catch { v = String(Date.now()); }

const edit = (file, fn) => { const u = new URL(file, dist); writeFileSync(u, fn(readFileSync(u, "utf8"))); };
const tag = (s) => s.replace(/((?:\.\/)?(?:lib\/)?[\w-]+\.(?:js|css))(["'])/g, `$1?v=${v}$2`);
edit("index.html", (s) => s.replace(/(href|src)="(styles\.css|app\.js)"/g, `$1="$2?v=${v}"`));
for (const f of ["app.js", "map.js", "lib/icons.js"]) edit(f, (s) => s.replace(/from "(\.\/[^"]+\.js)"/g, `from "$1?v=${v}"`));
edit("sw.js", (s) => s.replace(/const CACHE = "[^"]+"/, `const CACHE = "rozklad-${v}"`).replace(/const SHELL = \[[\s\S]*?\];/, (m) => tag(m)));
console.log("dist ok, version", v);
