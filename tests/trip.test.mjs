import { test } from "node:test";
import assert from "node:assert/strict";
import { tripFrom, currentTrip, phase, positions, inTime, nextByRoute } from "../web/lib/trip.js";

const M = 60000;
const T0 = Date.UTC(2026, 11, 15, 8, 0);
const at = (m) => T0 + m * M;
const bus = (dep, extra = {}) => ({ routeId: "r1", route: "А99", boardName: "Паркова (10)", source: "gps", dep: at(dep), arrive: at(dep + 42), leave: at(dep - 5), marginMin: 6, ...extra });
const data = (rec, extra = {}) => ({
  target: { id: "L1", date: "2026-12-15", startTime: "11:50", building: "Б" }, settings: { walkExtraMin: 2 }, route: { alightName: "Озерна (20)" },
  plan: { status: "ok", mode: "gps", rec, thisBus: rec, nextBus: null, lastOk: rec, prepareAt: rec.leave - 25 * M, leaveAt: rec.leave, ...extra },
});
const opt = { walk_from_min: 20 };

test("поїздка: висадка = прихід мінус дорога пішки", () => {
  const t = tripFrom(data(bus(60)), opt);
  assert.equal(t.alight, at(60 + 42 - 22));
  assert.equal(t.leave, at(55));
  assert.equal(tripFrom({ target: null }, opt), null);
  assert.equal(tripFrom(data(bus(60), { status: "nodata" }), opt), null);
});

test("автобус, що ще має розвернутися, позначено і в поїздці, і в найближчих відправленнях", () => {
  assert.equal(tripFrom(data(bus(60, { turn: true })), opt).turn, true);
  assert.equal(tripFrom(data(bus(60)), opt).turn, false);
  const [{ list }] = nextByRoute([{ routeId: "r1", dep: at(5), source: "gps", turn: false }, { routeId: "r1", dep: at(20), source: "gps", turn: true }], ["r1"], at(0));
  assert.deepEqual(list.map((x) => [x.live, x.turn]), [[true, false], [true, true]]);
});

test("етапи й місця на лінії", () => {
  const t = tripFrom(data(bus(60)), opt);
  assert.equal(phase(t, at(0)), "wait");
  assert.equal(phase(t, at(40)), "prepare");
  assert.equal(phase(t, at(57)), "walk");
  assert.equal(phase(t, at(70)), "ride");
  assert.equal(phase(t, at(90)), "walk2");
  assert.equal(phase(t, at(103)), "done");
  assert.deepEqual(positions(t, at(0)), { bus: ["bus", 0], me: ["me", 0] }, "далеко: автобус ще не на гілці, ти вдома");
  assert.deepEqual(positions(t, at(60)), { bus: ["ride", 0], me: ["ride", 0] }, "зустрілися на зупинці");
  const w = positions(t, at(57.5));
  assert.equal(w.me[1], 0.5);
  assert.ok(Math.abs(w.bus[1] - 12.5 / 15) < 1e-9);
  assert.deepEqual(positions(t, at(85)).bus, ["gone", 1]);
  assert.equal(positions(t, at(91)).me[0], "walk");
});

test("після виходу тримаємо свій автобус, хоч сервер уже радить наступний", () => {
  const saved = tripFrom(data(bus(60)), opt);
  const next = data(bus(72), { thisBus: bus(61) }); // GPS уточнив мій: +1 хв
  const t = currentTrip(saved, next, opt, at(57));
  assert.equal(t.dep, at(61));
  assert.equal(t.arrive, saved.arrive + M);
  assert.equal(currentTrip(saved, next, opt, at(50)).dep, at(72), "ще не вийшов — слухаємо сервер");
  assert.equal(currentTrip(saved, data(bus(120)), opt, at(110)).dep, at(120), "поїздка скінчилась");
  assert.equal(currentTrip(saved, null, opt, at(70)).dep, at(60), "немає звʼязку — поїздка лишається");
});

test("час до події", () => {
  assert.equal(inTime(0), "зараз");
  assert.equal(inTime(4.2 * M), "через 5 хв");
  assert.equal(inTime(120 * M), "через 2 год");
  assert.equal(inTime(130 * M), "через 2 год 10 хв");
});

test("відправлення без повторів: GPS витісняє той самий рейс із розкладу", () => {
  const d = [
    { routeId: "r2", dep: at(13), arr: at(46), planned: at(12), source: "gps", tripId: "a" },
    { routeId: "r2", dep: at(13), arr: null, planned: null, source: "gps", tripId: "b" },
    { routeId: "r2", dep: at(14), arr: at(47), planned: at(14), source: "schedule", tripId: "c" },
    { routeId: "r2", dep: at(26), arr: at(59), planned: at(26), source: "schedule", tripId: "d" },
    { routeId: "r2", dep: at(-3), arr: at(30), planned: at(-3), source: "schedule", tripId: "e" },
  ];
  const [r] = nextByRoute(d, ["r2"], at(0));
  assert.deepEqual(r.list.map((x) => [x.tripId, x.live]), [["a", true], ["d", false]]);
  assert.deepEqual(nextByRoute([], ["r1"], at(0)), [{ routeId: "r1", list: [] }]);
});
