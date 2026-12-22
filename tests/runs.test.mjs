import { test } from "node:test";
import assert from "node:assert/strict";
import { runOf, carFinder, chainTrips, matchBuses } from "../supabase/functions/_shared/runs.js";

const M = 60, T0 = 1_781_500_000;
const trip = (tripId, ...min) => ({ tripId, stops: min.map((m, i) => ({ stopId: `s${i}`, time: m == null ? null : T0 + m * M })) });
const mins = (t) => t.stops.map((s) => (s.time == null ? null : (s.time - T0) / M));
const chain = (trips, vehicles) => Object.fromEntries(chainTrips(trips, vehicles).map((t) => [t.tripId, mins(t)]));

test("номер рейсу: машина й порядок (коло, потім напрямок)", () => {
  assert.deepEqual(runOf("501_3_1"), { run: "501", order: 7 });
  assert.ok(runOf("501_3_0").order < runOf("501_3_1").order && runOf("501_3_1").order < runOf("501_4_0").order);
  assert.equal(runOf("щось інше"), null);
  assert.equal(runOf(null), null);
});

test("наступний рейс не починається, поки машина не довезла попередній", () => {
  const out = chain([trip("501_4_0", 0, 12, 44), trip("501_3_1", 1, 17)], [{ id: "v1", tripId: "501_3_1" }]);
  assert.deepEqual(out["501_4_0"], [14, 26, 58], "місто обіцяло 12 хв, а машина звільниться десь за 17 (запас — 3)");
  assert.deepEqual(out["501_3_1"], [1, 17], "рейс, що вже йде, не чіпаємо");
});

test("запізнення передається далі ланцюжком, а рейс за графіком лишається за графіком", () => {
  assert.deepEqual(chain([trip("501_3_0", 2, 20), trip("501_3_1", 5, 35), trip("501_4_0", 30, 44)]), { "501_3_0": [2, 20], "501_3_1": [17, 47], "501_4_0": [44, 58] });
  assert.deepEqual(chain([trip("501_3_1", 1, 10), trip("501_4_0", 16, 40)])["501_4_0"], [16, 40]);
  assert.deepEqual(chain([trip("501_3_1", 1, 3), trip("501_4_0", 0.5, 13)])["501_4_0"], [0.5, 13], "майже доїхав — рушить одразу");
});

test("розпочатий рейс не відсувається, навіть якщо у фіді ще висить попередній", () => {
  assert.deepEqual(chain([trip("501_3_1", 9), trip("501_4_0", 0, 30)], [{ id: "v1", tripId: "501_4_0" }])["501_4_0"], [0, 30]);
});

test("чужі машини, порожні рейси й невідомі номери не заважають", () => {
  const out = chain([trip("501_3_1", 1, 30), trip("502_4_0", 0, 40), trip("дивний", 3), trip("503_1_0", null), trip("503_1_1", 4, null)], [{ id: "v1", tripId: null }]);
  assert.deepEqual(out, { "501_3_1": [1, 30], "502_4_0": [0, 40], дивний: [3], "503_1_0": [null], "503_1_1": [4, null] });
});

test("машина рейсу: та, що везе його зараз або повезе, щойно розвернеться", () => {
  const car = carFinder([{ id: "bus7", tripId: "501_3_1" }, { id: "bus8", tripId: "дивний" }, { id: "bus9", tripId: null }]);
  assert.deepEqual(car("501_4_0"), { id: "bus7", turn: true });
  assert.deepEqual(car("501_3_1"), { id: "bus7", turn: false });
  assert.deepEqual(car("дивний"), { id: "bus8", turn: false });
  assert.equal(car("777_1_0"), null);
});

// ---------- Відправлення й живі автобуси ----------
const NOW = 1_781_500_000_000, at = (m) => NOW + m * 60000;
// Моя зупинка за 3000 м від кінцевої; автобус «стоїть» на лінії там, де каже його lat.
const road = () => ({ board: 3000, line: { project: (lat, lon) => ({ s: lat, d: lon }) } });
const dep = (tripId, m, source = "gps") => ({ tripId, routeId: "r1", dep: at(m), arr: at(m + 20), source });
const car = (id, tripId, s = 0, off = 5) => ({ id, tripId, lat: s, lon: off, age: 0 });
const match = (deps, cars) => matchBuses(deps, cars, road, NOW).map((d) => [d.tripId, Math.round((d.dep - NOW) / 6000) / 10, d.vehicleId ?? null, !!d.turn]);

test("автобус, що їде до мене, лишається зі своїм прогнозом і отримує машину", () => {
  assert.deepEqual(match([dep("501_4_0", 7)], [car("bus7", "501_4_0", 1500)]), [["501_4_0", 7, "bus7", false]]);
});

test("поки не розвернувся, раніше за дорогу до кінцевої й назад не приїде", () => {
  // 4200 м до кінцевої + 3000 м до мене на 5 м/с = 24 хв, а місто обіцяє 13
  assert.deepEqual(match([dep("501_4_0", 13)], [car("bus7", "501_3_1", 4200)]), [["501_4_0", 24, "bus7", true]]);
  assert.deepEqual(match([dep("501_4_0", 25)], [car("bus7", "501_3_1", 4200)]), [["501_4_0", 25, "bus7", true]], "за планом і так пізніше");
  assert.deepEqual(match([dep("501_4_0", 13)], [car("bus7", "501_3_1", 4200, 900)]), [["501_4_0", 13, "bus7", true]], "їде іншою дорогою — не вигадуємо");
  const [d] = matchBuses([dep("501_4_0", 13)], [car("bus7", "501_3_1", 4200)], road, NOW);
  assert.equal(d.arr - d.dep, 20 * 60000, "висадка зсувається разом із посадкою");
});

test("порядок — за справжнім часом, а не за обіцяним", () => {
  assert.deepEqual(match([dep("501_4_0", 13), dep("502_4_0", 14)], [car("bus7", "501_3_1", 9000), car("bus8", "502_4_0", 100)]).map((x) => x[0]), ["502_4_0", "501_4_0"]);
});

test("автобус, що вже проїхав мою зупинку раніше за графік, зникає; решта за розкладом лишається", () => {
  const cars = [car("bus7", "501_4_0", 3600), car("bus8", "502_3_1", 500)];
  assert.deepEqual(match([dep("501_4_0", 2, "schedule"), dep("502_4_0", 9, "schedule"), dep("777_1_0", 12, "schedule")], cars), [["502_4_0", 9, null, false], ["777_1_0", 12, null, false]]);
  assert.deepEqual(match([dep("501_4_0", 50, "schedule")], cars).length, 1, "за межами прогнозу ще не знаємо");
});
