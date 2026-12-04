import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createBookingHandler } from "../src/features/booking/services/booking-handler";
import type { BookingStore } from "../src/features/booking/services/booking-request";

export const sampleBooking = {
  requestType: "booking", fullName: "Khách kiểm thử", phone: "0900000000",
  pickup: "Điểm đón kiểm thử", destination: "Điểm đến kiểm thử",
  departureDate: "2099-12-05", pickupTime: "14:30", serviceType: "airport",
  tripType: "one-way", passengers: 2, note: "TEST — không điều xe",
};
export function bookingRequest(body: unknown = sampleBooking, key: string = randomUUID(), headers: Record<string, string> = {}) {
  return new Request("https://taxivila.com/api/bookings", {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key, ...headers },
    body: JSON.stringify(body),
  });
}

test("public API validates input before invoking storage", async () => {
  let calls = 0;
  const handler = createBookingHandler({ save: async () => { calls++; throw new Error("Should not be called"); } });
  for (const bad of [null, [], {}, { ...sampleBooking, passengers: "2" }, { ...sampleBooking, phone: "123" },
    { ...sampleBooking, departureDate: "2099-02-30" },
    { ...sampleBooking, pickupTime: "25:00" }, { ...sampleBooking, serviceType: "invalid" }]) {
    const response = await handler(bookingRequest(bad));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "VALIDATION_ERROR");
  }
  assert.equal(calls, 0);
});

test("request boundary rejects cross-origin, wrong media, missing key, oversized body, and invalid JSON", async () => {
  const handler = createBookingHandler({ save: async () => { throw new Error("Unexpected storage call"); } });
  assert.equal((await handler(bookingRequest(sampleBooking, randomUUID(), { Origin: "https://evil.example" }))).status, 403);
  assert.equal((await handler(bookingRequest(sampleBooking, randomUUID(), { "Content-Type": "text/plain" }))).status, 415);
  assert.equal((await handler(bookingRequest(sampleBooking, ""))).status, 400);
  assert.equal((await handler(bookingRequest({ ...sampleBooking, note: "à".repeat(7000) }))).status, 413);
  const malformed = new Request("https://taxivila.com/api/bookings", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() }, body: "{" });
  assert.equal((await handler(malformed)).status, 400);
});

test("success exposes only receipt, normalizes input, and supports replay", async () => {
  let kind: "created" | "replayed" = "created";
  const handler = createBookingHandler({ save: async (input) => {
    assert.equal(input.phone, "0900000000");
    assert.equal(input.fullName, "Khách kiểm thử");
    return { kind, receipt: { reference: "VILA-TEST", requestType: input.requestType, status: "new" } };
  } });
  const response = await handler(bookingRequest({ ...sampleBooking, fullName: "  Khách kiểm thử  ", phone: "+84 900 000 000" }));
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.deepEqual(Object.keys(result.data).sort(), ["reference", "requestType", "status"]);
  assert.equal(JSON.stringify(result).includes(sampleBooking.phone), false);
  kind = "replayed";
  assert.equal((await handler(bookingRequest())).status, 200);
});

test("conflicts, rate limits and storage errors use the agreed error envelope", async () => {
  const cases: Array<[BookingStore, number, string]> = [
    [{ save: async () => ({ kind: "invalid", errors: { pickupTime: "Vui lòng chọn thời gian trong tương lai." } }) }, 400, "VALIDATION_ERROR"],
    [{ save: async () => ({ kind: "conflict" }) }, 409, "IDEMPOTENCY_CONFLICT"],
    [{ save: async () => ({ kind: "reference-exhausted" }) }, 503, "REFERENCE_POOL_EXHAUSTED"],
    [{ save: async () => ({ kind: "limited", retryAfter: 123 }) }, 429, "RATE_LIMITED"],
    [{ save: async () => { throw new Error("postgresql://do-not-leak-this"); } }, 503, "SERVICE_UNAVAILABLE"],
  ];
  for (const [store, status, code] of cases) {
    const response = await createBookingHandler(store)(bookingRequest());
    const result = await response.json();
    assert.equal(response.status, status);
    assert.equal(result.error.code, code);
    assert.equal(JSON.stringify(result).includes("do-not-leak-this"), false);
    if (status === 429) assert.equal(response.headers.get("retry-after"), "123");
  }
});

test("same-origin requests work when Next uses an internal hostname", async () => {
  const handler = createBookingHandler({ save: async (input) => ({
    kind: "created", receipt: { reference: "VILA-TEST", requestType: input.requestType, status: "new" },
  }) });
  const request = new Request("http://localhost:3100/api/bookings", {
    method: "POST", headers: { Host: "127.0.0.1:3100", Origin: "http://127.0.0.1:3100", "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify(sampleBooking),
  });
  assert.equal((await handler(request)).status, 201);
});

test("past pickup times reach storage so an existing request can be replayed", async () => {
  let calls = 0;
  const handler = createBookingHandler({ save: async (input) => {
    calls++;
    return { kind: "replayed", receipt: { reference: "VILA-OLD", requestType: input.requestType, status: "new" } };
  } });
  const response = await handler(bookingRequest({ ...sampleBooking, departureDate: "2000-01-01" }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.reference, "VILA-OLD");
  assert.equal(calls, 1);
});
