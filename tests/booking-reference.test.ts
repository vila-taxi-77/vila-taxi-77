import { test } from "node:test";
import assert from "node:assert/strict";
import { createBookingReference } from "../src/features/booking/services/booking-reference";

test("reference is exactly four decimal characters and preserves leading zeros", () => {
  assert.equal(createBookingReference([], () => 0), "0000");
  assert.equal(createBookingReference([], max => max - 1), "9999");
  for (let index = 0; index < 20; index++) assert.match(createBookingReference([])!, /^\d{4}$/);
});

test("occupied numbers are excluded, including almost exhausted pools", () => {
  assert.equal(createBookingReference(["0000", "0001", "VILA-LEGACY"], () => 0), "0002");
  const used = Array.from({ length: 10000 }, (_, index) => String(index).padStart(4, "0"));
  assert.equal(createBookingReference(used.filter(reference => reference !== "0042")), "0042");
  let randomCalled = false;
  assert.equal(createBookingReference(used, () => { randomCalled = true; return 0; }), null);
  assert.equal(randomCalled, false);
});
