import { test } from "node:test";
import assert from "node:assert/strict";
import { kyivEpoch, kyivOffsetMin, kyivSeconds } from "../supabase/functions/_shared/kyivtime.js";

test("зсув Києва: зима +2, літо +3", () => {
  assert.equal(kyivOffsetMin(new Date("2026-12-14T08:00:00Z")), 120);
  assert.equal(kyivOffsetMin(new Date("2027-07-01T08:00:00Z")), 180);
});
test("місцевий час → епоха", () => {
  assert.equal(new Date(kyivEpoch("2026-12-14", 10 * 3600)).toISOString(), "2026-12-14T08:00:00.000Z");
  assert.equal(new Date(kyivEpoch("2027-07-01", 10 * 3600)).toISOString(), "2027-07-01T07:00:00.000Z");
});
test("дні переведення годинника (28.03.2027 і 31.10.2027)", () => {
  // Навесні о 03:00 стрілки на 04:00: 08:30 вже за літнім часом.
  assert.equal(new Date(kyivEpoch("2027-03-28", 8.5 * 3600)).toISOString(), "2027-03-28T05:30:00.000Z");
  // Восени о 04:00 стрілки на 03:00: 08:30 уже за зимовим часом.
  assert.equal(new Date(kyivEpoch("2027-10-31", 8.5 * 3600)).toISOString(), "2027-10-31T06:30:00.000Z");
});
test("секунди від півночі", () => {
  assert.equal(kyivSeconds(new Date("2026-12-14T06:30:15Z")), 8 * 3600 + 30 * 60 + 15);
});
