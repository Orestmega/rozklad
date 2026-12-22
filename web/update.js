// Оновлення застосунку. Відкрита сторінка живе днями: на iPhone застосунок не закривається, а «засинає».
// Тому щоразу, як його відкрили, питаємо, чи є нова збірка, і тихо перезавантажуємо. Якщо користувач
// уже щось натиснув або відкрита шторка (там буває токен, який показуємо один раз), чекаємо наступного разу.
import { $ } from "./core.js";
import { buildOf, canReload } from "./lib/build.js";

const BUILD = new URL(import.meta.url).searchParams.get("v");
const KEY = "rozklad-build";
let touched = 0;
for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => { touched = Date.now(); }, { capture: true, passive: true });

export async function checkUpdate() {
  if (!BUILD || !navigator.onLine) return;
  const opened = Date.now();
  const html = await fetch(location.pathname, { cache: "no-store" }).then((r) => (r.ok ? r.text() : ""), () => "");
  const next = buildOf(html), now = Date.now();
  if (!next || next === BUILD || document.hidden || $(".sheet, .pickbar")) return;
  if (!canReload({ next, now, opened, touched, tried: JSON.parse(sessionStorage.getItem(KEY)) })) return;
  sessionStorage.setItem(KEY, JSON.stringify([next, now]));
  location.reload();
}
