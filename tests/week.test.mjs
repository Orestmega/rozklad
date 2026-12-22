import { test } from "node:test";
import assert from "node:assert/strict";
import { weekTemplate, keepRecent, lessonState, suggest, teacherShort, stopShort } from "../web/lib/week.js";

const L = (date, dow, pair, subject, subgroup = "", extra = {}) => ({ id: `${date}|${pair}|${subject}`, date, dow, pair, subject, subgroup, type: "Л", rule_key: `${dow}|${pair}|${subject}|${subgroup}`, ...extra });
const names = (t) => t.map((l) => l.subject);

test("чергування тижнів: видно заняття обох", () => {
  const t = weekTemplate([L("2026-12-14", 1, 3, "Космос"), L("2026-12-21", 1, 3, "Менеджмент")], "2026-12-14");
  assert.deepEqual(names(t).sort(), ["Космос", "Менеджмент"]);
});

test("деканат опублікував лише понеділок: інші дні лишаються з останнього відомого розкладу", () => {
  const t = weekTemplate([
    L("2026-12-08", 2, 1, "Java"), L("2026-12-15", 2, 1, "Java"), L("2026-12-15", 2, 3, "Обчислення"),
    L("2026-12-21", 1, 5, "Веб"),
  ], "2026-12-22");
  assert.deepEqual(names(t), ["Веб", "Java", "Обчислення"]);
  assert.equal(t[1].date, "2026-12-15", "показуємо останню відому дату");
});

test("новий семестр не змішується зі старим", () => {
  const t = weekTemplate([L("2026-12-15", 2, 1, "Старе"), L("2027-02-09", 2, 1, "Нове")], "2027-02-08");
  assert.deepEqual(names(t), ["Нове"]);
});

test("заняття представляє найближча дата попереду (аудиторія могла змінитися)", () => {
  const t = weekTemplate([L("2026-12-14", 1, 3, "Космос", "", { room: "1" }), L("2026-12-21", 1, 3, "Космос", "", { room: "2" })], "2026-12-16");
  assert.equal(t.length, 1);
  assert.equal(t[0].room, "2");
  const u = weekTemplate([L("2026-12-21", 1, 3, "Космос", "", { room: "2" }), L("2026-12-28", 1, 3, "Космос", "", { room: "3" })], "2026-12-21");
  assert.equal(u[0].room, "2", "сьогоднішнє важливіше за наступне");
});

test("зі старого лишаємо дві останні дати кожного дня", () => {
  const k = keepRecent([L("2026-12-01", 2, 1, "A"), L("2026-12-08", 2, 1, "B"), L("2026-12-15", 2, 1, "C"), L("2026-12-02", 3, 1, "D")]);
  assert.deepEqual(names(k), ["B", "C", "D"]);
});

test("нове заняття нейтральне: ні ввімкнене, ні вимкнене", () => {
  const l = L("2026-12-28", 1, 4, "Вступ до веброзробки", "збірна");
  assert.equal(lessonState(new Map(), l), "new");
  assert.equal(lessonState(new Map([[l.rule_key, true]]), l), "on");
  assert.equal(lessonState(new Map([[l.rule_key, false]]), l), "off");
});

test("підказка за підгрупою", () => {
  assert.equal(suggest({ subgroup: "" }, 1), true);
  assert.equal(suggest({ subgroup: "1" }, 1), true);
  assert.equal(suggest({ subgroup: "2" }, 1), false);
  assert.equal(suggest({ subgroup: "збірна" }, 1), null);
});

test("короткі імена викладачів і зупинок", () => {
  assert.equal(teacherShort("зав. кафедрою Бабський Андрій Мирославович"), "Бабський\u00a0А.\u00a0М.");
  assert.equal(teacherShort("доцент Білик Роман Миколайович"), "Білик\u00a0Р.\u00a0М.");
  assert.equal(teacherShort(""), "");
  assert.equal(stopShort("Паркова (10)"), "Паркова");
  assert.equal(stopShort("Університет (78-01)"), "Університет");
  assert.equal(stopShort('Центр "Озерна" (20)'), 'Центр "Озерна"');
});
