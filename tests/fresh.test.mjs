import { test } from "node:test";
import assert from "node:assert/strict";
import { freshNote } from "../supabase/functions/_shared/fresh.js";

const L = (subject, extra = {}) => ({ rule_key: `1|4|${subject}|Л|`, dow: 1, start_time: "13:30:00", subject, type: "Л", room: "15/З", ...extra });

test("одне нове заняття: що, коли, де", () => {
  const n = freshNote([L("Вступ до веброзробки")]);
  assert.equal(n.title, "Нове заняття: Вступ до веброзробки");
  assert.equal(n.body, "пн, 13:30, 15/З. Ходиш? Воно чекає на твоє рішення.");
  assert.match(n.url, /#week$/);
});

test("кілька нових — одне повідомлення; те саме заняття з двох тижнів не рахуємо двічі", () => {
  const n = freshNote([L("А"), L("А"), L("Б"), L("В")]);
  assert.equal(n.title, "Нових занять у розкладі: 3");
  assert.equal(n.body, "А, Б та інші. Познач, на які ходиш.");
  assert.equal(n.ref, freshNote([L("В"), L("Б"), L("А")]).ref, "порядок не важливий: другого повідомлення не буде");
});

test("ПрС і порожньо — мовчимо", () => {
  assert.equal(freshNote([]), null);
  assert.equal(freshNote([L("А", { type: "ПрС" })]), null);
});
