import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeFeed } from "../supabase/functions/_shared/gtfsrt.js";

const fx = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url));
const exp = JSON.parse(fx("rt_expected.json"));

test("vehicle_position збігається з офіційною бібліотекою", () => {
  const f = decodeFeed(fx("vehicle_position.pb"));
  const e = exp.vehicle_position;
  assert.equal(f.timestamp, e.ts);
  assert.equal(f.entities.length, e.n);
  const v = f.entities[0].vehicle;
  assert.equal(v.trip.tripId, e.first.tripId);
  assert.equal(v.trip.routeId, e.first.routeId);
  assert.equal(+v.position.lat.toFixed(5), e.first.lat);
  assert.equal(+v.position.lon.toFixed(5), e.first.lon);
  assert.equal(v.timestamp, e.first.timestamp);
  assert.equal(v.stopId, e.first.stopId);
  assert.equal(v.vehicle.plate, e.first.label);
});

test("trip_updates збігається з офіційною бібліотекою", () => {
  const f = decodeFeed(fx("trip_updates.pb"));
  const e = exp.trip_updates;
  assert.equal(f.timestamp, e.ts);
  assert.equal(f.entities.length, e.n);
  assert.equal(f.entities.reduce((s, x) => s + x.tripUpdate.stops.length, 0), e.stops);
  const t = f.entities[0].tripUpdate;
  assert.equal(t.trip.tripId, e.first.tripId);
  assert.deepEqual([t.stops[0].stopId, t.stops[0].arrival.time, t.stops[0].arrival.delay], e.first.s0);
});
