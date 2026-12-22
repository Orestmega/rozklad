// Усі картинки застосунку з одного малюнка: знак із заставки (web/index.html) → іконки й стартові екрани iPhone.
// Знак малює Chrome, тож він має бути на компʼютері. Запускати після зміни знака, результат зберігаємо в git:
//   node scripts/make-icons.mjs
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const web = new URL("../web/", import.meta.url);
const read = (f) => readFileSync(new URL(f, web), "utf8");
const css = read("styles.css");
const layers = [...read("index.html").match(/<div class="logo">([\s\S]*?)<\/div>/)[1].matchAll(/<svg[^>]*>([\s\S]*?)<\/svg>/g)].map((m) => m[1]);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${layers.join("")}</svg>`;
const themes = css.match(/--bg: light-dark\((#\w+), (#\w+)\)/).slice(1);
const logo = 3 * css.match(/\.logo \{[^}]*?width: (\d+)px/)[1];          // знак на заставці, у пікселях екрана @3x
const PHONES = [[390, 844], [393, 852], [402, 874], [420, 912], [428, 926], [430, 932], [440, 956]];   // iPhone 12–17 у точках, усі @3x

// ---------- Знак у пікселях ----------
/** jobs: [сторона, тло]; з тлом знак має заокруглені кути, без нього — на весь квадрат (кути обріже система). */
function draw(jobs) {
  const CHROME = [process.env.CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
  if (!CHROME) throw new Error("Не знайшла Chrome: вкажи шлях у змінній CHROME");
  const tmp = mkdtempSync(join(tmpdir(), "rozklad-icons-"));
  try {
    writeFileSync(join(tmp, "page.html"), `<!DOCTYPE html><meta charset="utf-8"><img id="mark" src="data:image/svg+xml,${encodeURIComponent(svg)}"><pre id="out"></pre><script>
      onload = () => { out.textContent = ${JSON.stringify(jobs)}.map(([s, bg]) => {
        const c = document.createElement("canvas"), x = c.getContext("2d");
        c.width = c.height = s;
        if (bg) { x.fillStyle = bg; x.fillRect(0, 0, s, s); x.beginPath(); x.roundRect(0, 0, s, s, s * 0.225); x.clip(); }
        x.drawImage(mark, 0, 0, s, s);
        let bin = ""; for (const b of x.getImageData(0, 0, s, s).data) bin += String.fromCharCode(b);
        return btoa(bin);
      }).join(" "); };</script>`);
    const dom = execFileSync(CHROME, ["--headless=new", "--no-first-run", `--user-data-dir=${join(tmp, "profile")}`, "--dump-dom", pathToFileURL(join(tmp, "page.html")).href], { maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] }).toString();
    return dom.match(/<pre id="out">([^<]+)/)[1].split(" ").map((x) => Buffer.from(x, "base64"));
  } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}

// ---------- PNG ----------
/** Знак (s×s, RGBA) посередині полотна w×h кольору bg. Для кожного рядка — фільтр із найменшою сумою різниць. */
function png(w, h, mark, s, bg = "#000000") {
  const n = w * 3, left = (w - s) >> 1, top = (h - s) >> 1, fill = Buffer.from(bg.slice(1), "hex");
  const out = Buffer.alloc((n + 1) * h);
  let prev = Buffer.alloc(n);
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(n, fill);
    if (y >= top && y < top + s) for (let x = 0; x < s; x++) mark.copy(row, (left + x) * 3, ((y - top) * s + x) * 4, ((y - top) * s + x) * 4 + 3);
    let best = null;
    for (let f = 0; f < 5; f++) {
      const line = Buffer.alloc(n + 1); line[0] = f;
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const a = i > 2 ? row[i - 3] : 0, b = prev[i], c = i > 2 ? prev[i - 3] : 0;
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        const d = (row[i] - [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]) & 255;
        line[i + 1] = d; sum += d < 128 ? d : 256 - d;
      }
      if (!best || sum < best.sum) best = { sum, line };
      if (!sum) break;
    }
    best.line.copy(out, y * (n + 1));
    prev = row;
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), b = Buffer.alloc(body.length + 8);
    b.writeUInt32BE(data.length, 0); body.copy(b, 4); b.writeUInt32BE(crc32(body), body.length + 4);
    return b;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(out, { level: 9, memLevel: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const ICONS = [["icon-512", 512], ["icon-192", 192], ["apple-touch-icon", 180]];
const [light, dark, ...icons] = draw([...themes.map((bg) => [logo, bg]), ...ICONS.map(([, s]) => [s, null])]);
const save = (f, data) => { writeFileSync(new URL(f, web), data); console.log(f.padEnd(28), `${(data.length / 1024).toFixed(0)} КБ`); };
ICONS.forEach(([name, s], i) => save(`icons/${name}.png`, png(s, s, icons[i], s)));
rmSync(new URL("startup/", web), { recursive: true, force: true });
mkdirSync(new URL("startup/", web));
for (const [w, h] of PHONES) {
  save(`startup/${w}x${h}.png`, png(w * 3, h * 3, light, logo, themes[0]));
  save(`startup/${w}x${h}-dark.png`, png(w * 3, h * 3, dark, logo, themes[1]));
}
