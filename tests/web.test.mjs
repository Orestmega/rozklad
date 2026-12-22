import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const root = new URL("../", import.meta.url), dist = new URL("dist/", root);
execFileSync(process.execPath, ["scripts/build-web.mjs"], { cwd: root, env: { ...process.env, GITHUB_SHA: "0123abcd4567" } });
const text = (f) => readFileSync(new URL(f, dist), "utf8");
const sw = text("sw.js"), html = text("index.html");
const FILES = JSON.parse(sw.match(/const FILES = (\[.*\]);/)[1]), LIBS = JSON.parse(sw.match(/const LIBS = (\[.*?\]);/)[1]);
const known = new Set([...FILES.map(([u]) => u), ...LIBS]);

test("комплект service worker: відбитки справжні, сторінка остання", () => {
  assert.match(sw, /const CACHE = "rozklad-0123abcd"/);
  assert.equal(FILES.at(-1)[0], "./");                     // за нею застосунок пізнає цілий комплект
  for (const [u, mark] of FILES) {
    const body = readFileSync(new URL(u === "./" ? "index.html" : u.split("?")[0], dist));
    assert.equal(mark, "sha256-" + createHash("sha256").update(body).digest("base64"), u);
  }
});

test("усе, що потрібно сторінці, є в комплекті", () => {
  for (const [, u] of html.matchAll(/(?:href|src)="([^"#]+\?v=\w+)"/g)) if (!u.startsWith("startup/")) assert.ok(known.has(u), u);
  for (const f of [...readdirSync(dist), ...readdirSync(new URL("lib/", dist)).map((x) => "lib/" + x)]) {
    if (!f.endsWith(".js") || f === "sw.js") continue;
    for (const [, from] of text(f).matchAll(/^import .* from "([^"]+)"/gm)) {
      const u = from.startsWith("https:") ? from : new URL(from, new URL(f, "http://x/")).href.replace("http://x/", "");
      assert.ok(known.has(u), `${f} → ${u}`);
    }
  }
});

test("картинки й іконки зі сторінки та маніфесту існують", () => {
  const icons = JSON.parse(text("manifest.webmanifest")).icons.map((i) => i.src);
  const all = [...html.matchAll(/href="((?:icons|startup)\/[^"]+)"/g)].map((m) => m[1]).concat(icons);
  assert.ok(all.length > 10);
  for (const u of all) {
    const f = new URL(u.split("?")[0], dist);
    assert.ok(existsSync(f), u);
    const size = u.match(/startup\/(\d+)x(\d+)/);          // стартова картинка мусить точно збігатися з екраном, інакше iPhone її не покаже
    if (size) { const png = readFileSync(f); assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size[1] * 3, size[2] * 3], u); }
  }
});

test("шари знака складаються в один малюнок", () => {
  const logo = html.match(/<div class="logo">([\s\S]*?)<\/div>/)[1], layers = logo.match(/<svg[^>]*>/g);
  assert.ok(layers.length > 1);
  for (const l of layers) assert.match(l, /viewBox="0 0 1024 1024"/);   // з них же складаються іконки: полотно мусить бути одне
  for (const [, id] of logo.matchAll(/url\(#([\w-]+)\)/g)) assert.ok(logo.includes(`id="${id}"`), id);
});
