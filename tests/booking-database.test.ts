import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { loadEnvConfig } from "@next/env";
import { createBookingHandler } from "../src/features/booking/services/booking-handler";
import { BookingRepository } from "../src/features/booking/services/booking-repository";

test("Neon integration: concurrent idempotency, quotes, SQL safety, limits and transaction rollback", {
  skip: process.env.RUN_DATABASE_TESTS !== "1", timeout: 120000,
}, async () => {
  loadEnvConfig(process.cwd());
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL required");
  const url = new URL(process.env.DATABASE_URL);
  // Use direct connections for an isolated test search_path (no production tables).
  url.hostname = url.hostname.replace("-pooler.", ".");
  const schema = `booking_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new Pool({ connectionString: url.toString(), max: 1, connectionTimeoutMillis: 10000 });
  const pool = new Pool({ connectionString: url.toString(), max: 6, connectionTimeoutMillis: 10000, options: `-c search_path=${schema}`, statement_timeout: 20000 });
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await pool.query(await readFile(new URL("../migrations/001_booking_requests.sql", import.meta.url), "utf8"));
    const handler = createBookingHandler(new BookingRepository(pool));
    const payload = {
      requestType: "booking", fullName: "KHÁCH KIỂM THỬ", phone: "0900000000", pickup: "TEST — không điều xe",
      destination: "Sân bay kiểm thử", departureDate: "2099-12-05", pickupTime: "14:30", serviceType: "airport",
      tripType: "one-way", passengers: 2, note: "TEST ONLY",
    };
    const request = (body = payload, key = randomUUID()) => new Request("https://taxivila.com/api/bookings", {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body),
    });
    const key = randomUUID();
    const responses = await Promise.all(Array.from({ length: 4 }, () => handler(request(payload, key))));
    assert.equal(responses.filter(r => r.status === 201).length, 1);
    assert.equal(responses.filter(r => r.status === 200).length, 3);
    const receipts = await Promise.all(responses.map(r => r.json()));
    assert.match(receipts[0].data.reference, /^\d{4}$/);
    assert.equal(new Set(receipts.map(r => r.data.reference)).size, 1);
    assert.deepEqual(Object.keys(receipts[0].data).sort(), ["reference", "requestType", "status"]);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM booking_requests")).rows[0].count, 1);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM booking_notification_outbox")).rows[0].count, 1);
    const stored = (await pool.query("SELECT pickup_at, passengers FROM booking_requests")).rows[0];
    assert.equal(stored.pickup_at.toISOString(), "2099-12-05T07:30:00.000Z");
    assert.equal(stored.passengers, 2);
    // A retry after pickup time must return the saved receipt, not a date error.
    const originalNow = Date.now;
    try {
      Date.now = () => new Date("2100-01-01T00:00:00Z").getTime();
      const lateReplay = await handler(request(payload, key));
      assert.equal(lateReplay.status, 200);
      assert.equal((await lateReplay.json()).data.reference, receipts[0].data.reference);
      assert.equal((await handler(request(payload))).status, 400);
      assert.equal((await handler(request({ ...payload, note: "changed" }, key))).status, 409);
      assert.equal((await pool.query("SELECT count(*)::int AS count FROM booking_requests")).rows[0].count, 1);
      assert.equal((await pool.query("SELECT count(*)::int AS count FROM booking_notification_outbox")).rows[0].count, 1);
    } finally { Date.now = originalNow; }
    assert.equal((await handler(request({ ...payload, departureDate: "2000-01-01" }))).status, 400);
    assert.equal((await handler(request({ ...payload, note: "changed" }, key))).status, 409);
    const quote = await handler(request({ ...payload, requestType: "quote", note: "'; DROP TABLE booking_requests; --" }));
    assert.equal(quote.status, 201);
    assert.equal((await quote.json()).data.requestType, "quote");
    const limited = await Promise.all(Array.from({ length: 6 }, () => handler(request())));
    assert.equal(limited.filter(r => r.status === 201).length, 3);
    assert.equal(limited.filter(r => r.status === 429).length, 3);
    const references = (await pool.query("SELECT reference FROM booking_requests")).rows.map(row => row.reference);
    assert.equal(new Set(references).size, references.length);
    assert.ok(references.every(reference => /^\d{4}$/.test(reference)));
    // A successful retry does not consume quota or create another notification.
    assert.equal((await handler(request(payload, key))).status, 200);
    await pool.query("UPDATE booking_rate_limits SET window_start = now() - interval '16 minutes'");
    assert.equal((await handler(request())).status, 201);

    const ip = "192.0.2.1";
    const ipKey = `ip:${createHash("sha256").update(ip).digest("hex")}`;
    await pool.query("INSERT INTO booking_rate_limits (bucket_key, request_count) VALUES ($1, 20)", [ipKey]);
    const repo = new BookingRepository(pool);
    const input = { ...payload, requestType: "booking" as const, serviceType: "airport" as const, tripType: "one-way" as const, phone: "0900000001" };
    assert.equal((await repo.save(input, randomUUID(), ip)).kind, "limited");

    // Force outbox failure to prove no partially saved booking or quota remains.
    await pool.query("ALTER TABLE booking_notification_outbox ADD CONSTRAINT test_force_failure CHECK (booking_id IS NULL) NOT VALID");
    const failedKey = randomUUID();
    const failed = await handler(request({ ...payload, phone: "0900000002" }, failedKey));
    assert.equal(failed.status, 503);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM booking_requests WHERE idempotency_key = $1", [failedKey])).rows[0].count, 0);
    const phoneKey = `phone:${createHash("sha256").update("0900000002").digest("hex")}`;
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM booking_rate_limits WHERE bucket_key = $1", [phoneKey])).rows[0].count, 0);
    await pool.query("ALTER TABLE booking_notification_outbox DROP CONSTRAINT test_force_failure");

    // Independent requests in different transactions must receive different codes.
    const simultaneous = await Promise.all(Array.from({ length: 6 }, (_, index) => handler(request({ ...payload, phone: `090000001${index}` }))));
    assert.ok(simultaneous.every(response => response.status === 201));
    const codes = await Promise.all(simultaneous.map(async response => (await response.json()).data.reference));
    assert.equal(new Set(codes).size, 6);

    // Fill only this isolated schema, then verify clean exhaustion and replay.
    await pool.query(`INSERT INTO booking_requests
      (id, reference, idempotency_key, payload_hash, request_type, full_name, phone,
       pickup, destination, pickup_at, service_type, trip_type, passengers, note)
      SELECT gen_random_uuid(), lpad(n::text,4,'0'), gen_random_uuid(), 'test', 'booking',
        'POOL TEST', '0900000099', 'TEST', 'TEST', '2099-12-05T07:30:00Z'::timestamptz,
        'airport', 'one-way', 1, 'TEST ONLY'
      FROM generate_series(0,9999) n ON CONFLICT (reference) DO NOTHING`);
    const fullKey = randomUUID();
    const exhausted = await handler(request({ ...payload, phone: "0900000003" }, fullKey));
    assert.equal(exhausted.status, 503);
    assert.equal((await exhausted.json()).error.code, "REFERENCE_POOL_EXHAUSTED");
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM booking_requests WHERE idempotency_key=$1", [fullKey])).rows[0].count, 0);
    assert.equal((await handler(request(payload, key))).status, 200);
  } finally {
    await pool.end();
    // This schema was uniquely generated above; never touch public/customer data.
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});
