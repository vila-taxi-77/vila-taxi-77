import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareBookingSubmission, rememberBookingSubmission, serializeBookingPayload, submissionStorageKey } from "../src/features/booking/services/booking-submission";
import type { BookingFormValues } from "../src/features/booking/types/booking";

const values: BookingFormValues = {
  requestType: "booking", fullName: "Khách kiểm thử", phone: "0900000000",
  pickup: "Điểm đón", destination: "Điểm đến", departureDate: "2099-12-05",
  pickupTime: "14:30", serviceType: "airport", tripType: "one-way", passengers: "2", note: "TEST ONLY",
};

test("reload recovers the exact key without storing customer form data", async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) || null, setItem: (key: string, value: string) => { data.set(key, value); } };
  const payload = serializeBookingPayload(values);
  const first = await prepareBookingSubmission(payload, null, storage);
  assert.equal(first.reused, false);
  rememberBookingSubmission(first.submission, storage);
  const saved = data.get(submissionStorageKey)!;
  assert.deepEqual(Object.keys(JSON.parse(saved)).sort(), ["fingerprint", "key"]);
  for (const field of [values.phone, values.fullName, values.pickup, values.destination]) assert.equal(saved.includes(field), false);
  const reloaded = await prepareBookingSubmission(payload, null, storage);
  assert.equal(reloaded.reused, true);
  assert.equal(reloaded.submission.key, first.submission.key);
  const formatted = serializeBookingPayload({ ...values, fullName: ` ${values.fullName} `, phone: "+84 900 000 000" });
  assert.equal((await prepareBookingSubmission(formatted, null, storage)).submission.key, first.submission.key);
  const edited = await prepareBookingSubmission(serializeBookingPayload({ ...values, note: "Đổi lịch trình" }), null, storage);
  assert.equal(edited.reused, false);
  assert.notEqual(edited.submission.key, first.submission.key);
});

test("blocked or corrupt sessionStorage does not crash submission", async () => {
  const blocked = { getItem: () => { throw new Error("Blocked"); }, setItem: () => { throw new Error("Blocked"); } };
  const payload = serializeBookingPayload(values);
  const first = await prepareBookingSubmission(payload, null, blocked);
  assert.doesNotThrow(() => rememberBookingSubmission(first.submission, blocked));
  assert.equal((await prepareBookingSubmission(payload, first.submission, blocked)).submission.key, first.submission.key);
  const corrupt = { getItem: () => "not json", setItem: () => {} };
  assert.equal((await prepareBookingSubmission(payload, null, corrupt)).reused, false);
  const invalid = { getItem: () => JSON.stringify({ fingerprint: first.submission.fingerprint, key: "invalid" }), setItem: () => {} };
  assert.equal((await prepareBookingSubmission(payload, null, invalid)).reused, false);
});
