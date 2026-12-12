import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseTimetable, buildRequestBody, ruleKey, mondayOf, kyivToday } from "../supabase/functions/_shared/timetable.js";

const decode = (f) => new TextDecoder("windows-1251").decode(readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));

test("тіло запиту кодує групу у windows-1251", () => {
  assert.equal(buildRequestBody("ФЕС-31с", "14.12.2026", "20.12.2026"),
    "group=%D4%C5%D1-31%F1&sdate=14.12.2026&edate=20.12.2026&n=700");
});

test("розбирає тиждень 14–18.12.2026", () => {
  const { days } = parseTimetable(decode("fes31_2026-12-14.html"));
  assert.deepEqual(days.map((d) => d.date), ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]);
  assert.deepEqual(days.map((d) => d.dow), [1, 2, 3, 4, 5]);
  const mon = days[0].lessons;
  assert.equal(mon.length, 8, "понеділок: 4 комірки по 2 заняття");
  assert.deepEqual(mon[0], { pair: 3, start: "11:50", end: "13:10", subject: "Інноваційний менеджмент", type: "ПрС",
    teacher: "доцент Бігдай Володимир Гаррійович", subgroup: "збірна", subgroupRaw: "Збірна група", room: "3/Б", building: "Б" });
  assert.equal(mon[4].subgroup, "1");
  assert.equal(mon[5].room, "№5/Б");
  const tue = days[1].lessons;
  assert.equal(tue[0].subgroup, "спец");
  assert.equal(tue[2].subgroup, "", "без span.gr2_name — уся група");
  assert.equal(tue[2].room, "2/Б", "нерозривний пробіл прибрано");
  assert.equal(days[4].lessons[0].building, "Т");
  assert.equal(days[2].lessons.length, 2);
});

test("порожня відповідь дає порожній список днів", () => {
  assert.deepEqual(parseTimetable(decode("empty.html")).days, []);
  assert.deepEqual(parseTimetable("<html><h4>Розклад</h4></html>").days, []);
});

test("ключ правила стабільний", () => {
  const l = { pair: 5, subject: "Веб-технології", type: "Лаб", subgroup: "1" };
  assert.equal(ruleKey(1, l), "1|5|Веб-технології|Лаб|1");
});

test("дати за Києвом", () => {
  assert.equal(mondayOf("2026-12-17"), "2026-12-14");
  assert.equal(mondayOf("2026-12-14"), "2026-12-14");
  assert.equal(mondayOf("2026-12-20"), "2026-12-14");
  assert.equal(kyivToday(new Date("2026-12-13T22:30:00Z")), "2026-12-14", "00:30 за Києвом — вже понеділок");
  assert.equal(kyivToday(new Date("2027-07-01T21:30:00Z")), "2027-07-02", "літній час UTC+3");
});
