// Збирає сайт для GitHub Pages: web/ + спільний парсер у lib/.
import { cpSync, rmSync, mkdirSync } from "node:fs";
const dist = new URL("../dist/", import.meta.url);
rmSync(dist, { recursive: true, force: true });
cpSync(new URL("../web/", import.meta.url), dist, { recursive: true });
mkdirSync(new URL("lib/", dist), { recursive: true });
cpSync(new URL("../supabase/functions/_shared/timetable.js", import.meta.url), new URL("lib/timetable.js", dist));
console.log("dist ok");
