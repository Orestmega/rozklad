import { test } from "node:test";
import assert from "node:assert/strict";
import { planTrip, lessonsToPlan, activeSettings } from "../supabase/functions/_shared/leave.js";
import { kyivEpoch } from "../supabase/functions/_shared/kyivtime.js";

const DAY = "2026-12-14";
const at = (hm, day = DAY) => { const [h, m] = hm.split(":").map(Number); return kyivEpoch(day, h * 3600 + m * 60); };
const hm = (ms) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
const settings = { prepMin: 20, bufferMin: 5, busWarnMin: 3, walkExtraMin: 0 };
const opt = (departures, extra = {}) => ({ id: 1, routes: [{ id: "117", short: "А52" }], walkToMin: 3, walkFromMin: 20, boardName: "Вівсяна", departures, ...extra });
const dep = (d, a, source = "schedule", day = DAY) => ({ routeId: "117", route: "А52", dep: at(d, day), arr: a ? at(a, day) : null, source });

test("приклад з ТЗ: пара о 10:00, зараз 8:30, цей автобус через 10 хв (GPS), наступного ще немає (≈ +30 хв)", () => {
  const p = planTrip({ now: at("08:30"), lessonStart: at("10:00"), settings, gpsFresh: true,
    options: [opt([dep("08:40", "09:00", "gps"), dep("09:10", "09:30")])] });
  assert.equal(p.status, "ok");
  assert.equal(hm(p.thisBus.dep), "08:40");
  assert.equal(hm(p.nextBus.dep), "09:10");
  assert.equal(hm(p.lastOk.dep), "09:10", "наступним за розкладом встигаєш (приїзд 9:50, треба до 9:55)");
  assert.equal(p.lastOk.marginMin, 5);
  assert.equal(hm(p.rec.dep), "08:40", "але він ще не на маршруті — радимо цей");
  assert.equal(hm(p.unconfirmedLater.dep), "09:10");
  assert.equal(hm(p.leaveAt), "08:37", "з урахуванням 3 хв до зупинки");
  assert.equal(hm(p.prepareAt), "08:17");
  assert.equal(hm(p.busWarnAt), "08:34");
  assert.equal(p.mode, "gps");
});

test("наступним не встигаєш — радимо цей", () => {
  const p = planTrip({ now: at("08:30"), lessonStart: at("10:00"), settings, gpsFresh: true,
    options: [opt([dep("08:40", "09:00", "gps"), dep("09:20", "09:40")])] });
  assert.equal(hm(p.lastOk.dep), "08:40");
  assert.equal(hm(p.rec.dep), "08:40");
  assert.equal(p.unconfirmedLater, null);
});

test("обидва автобуси на GPS — радимо останній, яким встигаєш", () => {
  const p = planTrip({ now: at("08:30"), lessonStart: at("10:00"), settings, gpsFresh: true,
    options: [opt([dep("08:40", "09:00", "gps"), dep("09:10", "09:30", "gps")])] });
  assert.equal(hm(p.rec.dep), "09:10");
  assert.equal(p.mode, "gps");
});

test("без GPS: рахуємо за розкладом і чесно кажемо «без GPS»", () => {
  const p = planTrip({ now: at("08:00"), lessonStart: at("10:00"), settings, gpsFresh: false,
    options: [opt([dep("08:40", "09:00"), dep("09:05", "09:25"), dep("09:20", "09:40")])] });
  assert.equal(p.mode, "schedule");
  assert.equal(hm(p.rec.dep), "09:05");
  assert.equal(hm(p.leaveAt), "09:02");
});

test("пара далеко (поза зоною прогнозів) — план за розкладом, уточнимо ближче", () => {
  const p = planTrip({ now: at("07:00"), lessonStart: at("15:05"), settings, gpsFresh: true,
    options: [opt([dep("14:10", "14:30"), dep("14:20", "14:40")])] });
  assert.equal(p.mode, "planned");
  assert.equal(hm(p.rec.dep), "14:20", "приїзд рівно о 15:00, а треба до 15:00 — встигає, це останній");
  assert.equal(p.rec.marginMin, 0);
});

test("не встигаєш жодним — кажемо, на скільки запізнишся", () => {
  const p = planTrip({ now: at("09:30"), lessonStart: at("10:00"), settings, gpsFresh: true,
    options: [opt([dep("09:40", "10:00", "gps")])] });
  assert.equal(p.status, "late");
  assert.equal(p.lateMin, 25);
});

test("немає ні GPS, ні розкладу, але є ручний інтервал", () => {
  const p = planTrip({ now: at("08:00"), lessonStart: at("10:00"), settings, gpsFresh: false,
    options: [opt([], { intervalMin: 15, rideMin: 20 })] });
  assert.equal(p.status, "ok");
  assert.equal(p.mode, "interval");
});

test("немає даних взагалі — не вигадуємо прибуття", () => {
  const p = planTrip({ now: at("08:00"), lessonStart: at("10:00"), settings, gpsFresh: false, options: [opt([])] });
  assert.equal(p.status, "nodata");
  assert.equal(p.rec, null);
});

test("переведення годинника навесні (28.03.2027): 8:30 за літнім часом", () => {
  const D = "2027-03-28";
  const p = planTrip({ now: at("06:00", D), lessonStart: at("08:30", D), settings, gpsFresh: false,
    options: [opt([dep("07:20", "07:40", "schedule", D), dep("07:30", "07:50", "schedule", D)])] });
  assert.equal(hm(p.rec.dep), "07:30", "7:30 → приїзд 8:10, треба до 8:25");
  assert.equal(hm(p.leaveAt), "07:27");
  assert.equal(new Date(p.leaveAt).toISOString(), "2027-03-28T04:27:00.000Z", "UTC+3 після переведення");
});

test("переведення годинника восени (31.10.2027)", () => {
  const D = "2027-10-31";
  const p = planTrip({ now: at("06:00", D), lessonStart: at("08:30", D), settings, gpsFresh: false,
    options: [opt([dep("07:45", "08:05", "schedule", D)])] });
  assert.equal(hm(p.leaveAt), "07:42");
  assert.equal(hm(p.prepareAt), "07:22");
});

test("план лише для першої пари дня; після великої перерви — якщо ввімкнено", () => {
  const L = (s, e) => ({ start: at(s), end: at(e) });
  const day = [L("08:30", "09:50"), L("10:10", "11:30"), L("15:05", "16:25")];
  assert.equal(lessonsToPlan(day).length, 1);
  assert.equal(lessonsToPlan(day, { afterBreak: true }).length, 2);
});

test("профілі зима/літо", () => {
  const s = activeSettings({ profile: "summer", profiles: { winter: { prep_min: 25 }, summer: { prep_min: 15, walk_extra_min: 0 } } });
  assert.equal(s.prepMin, 15);
  assert.equal(activeSettings({}).prepMin, 20);
});
