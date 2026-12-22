import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildOf, canReload } from "../web/lib/build.js";

test("мітка збірки читається зі справжньої сторінки", () => {
  const src = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.equal(buildOf(src), null);                                              // незібраний код
  assert.equal(buildOf(src.replace('src="app.js"', 'src="app.js?v=7445ec2e"')), "7445ec2e");
  assert.equal(buildOf(""), null);                                               // немає мережі
  assert.equal(buildOf("<h1>404</h1>"), null);
});

test("перезавантажуємо, лише поки сторінки не торкнулися", () => {
  const base = { next: "b", opened: 100_000, now: 100_300, touched: 0, tried: null };
  assert.equal(canReload(base), true);
  assert.equal(canReload({ ...base, touched: 60_000 }), true);                   // торкався ще до того, як згорнув
  assert.equal(canReload({ ...base, touched: 100_200 }), false);                 // уже щось натиснув
  assert.equal(canReload({ ...base, touched: 99_500 }), false);                  // змінив і одразу згорнув-розгорнув: дати зберегтися
  assert.equal(canReload({ ...base, now: 108_000, touched: 101_000 }), false);   // повільна мережа, а він уже читає
});

test("не крутимося по колу, якщо сервер віддає різне", () => {
  const base = { next: "b", opened: 1_000_000, now: 1_000_300, touched: 0 };
  assert.equal(canReload({ ...base, tried: ["b", 999_000] }), false);
  assert.equal(canReload({ ...base, tried: ["a", 999_000] }), true);             // це вже інша збірка
  assert.equal(canReload({ ...base, tried: ["b", 300_000] }), true);             // минуло понад 10 хвилин
});
