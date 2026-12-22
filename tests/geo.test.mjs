import { test } from "node:test";
import assert from "node:assert/strict";
import { Line, metres, turn, pickLine } from "../web/lib/geo.js";

// Проста лінія: 1 км на схід, потім 1 км на північ (Львів).
const lat = 49.83, lon = 24.0;
const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
const p = (e, n) => [lat + n / ky, lon + e / kx];
const line = new Line([p(0, 0), p(500, 0), p(1000, 0), p(1000, 1000)]);

test("довжина, точка й курс", () => {
  assert.ok(Math.abs(line.length - 2000) < 0.5);
  const a = line.at(250), b = line.at(1500);
  assert.ok(metres([a.lat, a.lon], p(250, 0)) < 0.5);
  assert.equal(Math.round(a.heading), 90);
  assert.ok(metres([b.lat, b.lon], p(1000, 500)) < 0.5);
  assert.equal(Math.round(b.heading), 0);
  assert.ok(metres([line.at(9999).lat, line.at(9999).lon], p(1000, 1000)) < 0.5, "за кінець не виходимо");
});

test("проєкція на лінію", () => {
  const q = line.project(...p(300, 40));
  assert.ok(Math.abs(q.s - 300) < 0.5 && Math.abs(q.d - 40) < 0.5);
});

test("курс відрізняє свій бік вулиці від зустрічного", () => {
  const there = new Line([p(0, 0), p(1000, 0), p(1000, 10), p(0, 10)]);
  assert.ok(there.project(...p(400, 6), { bearing: 90 }).s < 1000);
  assert.ok(there.project(...p(400, 4), { bearing: 270 }).s > 1000);
  assert.equal(turn(350, 10), 20);
});

test("перший прохід повз зупинку важливіший за ближчий пізніший", () => {
  // Маршрут їде на схід, розвертається через 1 км і вертається сусідньою смугою.
  const loop = new Line([p(0, 0), p(2000, 0), p(2000, 12), p(0, 12)]);
  const at = p(900, 8);
  assert.ok(loop.project(...at).s > 2000, "без first — ближча смуга назад");
  assert.ok(Math.abs(loop.project(...at, { first: true }).s - 900) < 1);
});

test("шматок лінії", () => {
  const c = line.slice(800, 1200);
  assert.equal(c.length, 3);
  assert.ok(metres(c[0], p(800, 0)) < 0.5 && metres(c[2], p(1000, 200)) < 0.5);
});

test("лінія в мій бік: спершу посадка, потім висадка", () => {
  const fwd = { shape_id: "f", coords: [p(0, 0), p(2000, 0)] }, back = { shape_id: "b", coords: [p(2000, 15), p(0, 15)] };
  const A = { lat: p(300, -5)[0], lon: p(300, -5)[1] }, B = { lat: p(1700, -5)[0], lon: p(1700, -5)[1] };
  assert.equal(pickLine([back, fwd], A, B).shape.shape_id, "f");
  assert.equal(pickLine([back, fwd], B, A).shape.shape_id, "b");
  assert.equal(pickLine([fwd], { lat: 50, lon: 24 }, B), null, "зупинка не на маршруті");
});

test("зі списком зупинок напрямок точний навіть без висадки", () => {
  const A = { stop_id: "1", lat: p(300, 0)[0], lon: p(300, 0)[1] };
  const fwd = { shape_id: "f", coords: [p(0, 0), p(2000, 0)], stops: ["9", "8"] }, back = { shape_id: "b", coords: [p(2000, 15), p(0, 15)], stops: ["7", "1", "6"] };
  assert.equal(pickLine([fwd, back], A, null).shape.shape_id, "b");
});
