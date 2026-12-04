import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { loadEnvConfig } from "@next/env";
import { BookingRepository } from "../src/features/booking/services/booking-repository";
import { AdminBookingRepository } from "../src/features/booking/services/admin-booking-repository";
import { parseAdminBookingQuery } from "../src/features/booking/services/admin-booking-query";

test("owner data: stable microsecond pagination, filters, detail and idempotent concurrent mark-read", {
  skip: process.env.RUN_DATABASE_TESTS !== "1", timeout: 120000,
}, async () => {
  loadEnvConfig(process.cwd());
  assert.ok(process.env.DATABASE_URL);
  const url = new URL(process.env.DATABASE_URL);
  url.hostname = url.hostname.replace("-pooler.", ".");
  const schema = `owner_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new Pool({ connectionString: url.toString(), max: 1, connectionTimeoutMillis: 10000 });
  const pool = new Pool({ connectionString: url.toString(), max: 3, options: `-c search_path=${schema}`, connectionTimeoutMillis: 10000, statement_timeout: 20000 });
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await pool.query(await readFile(new URL("../migrations/001_booking_requests.sql", import.meta.url), "utf8"));
    await pool.query(await readFile(new URL("../migrations/003_trip_workflow.sql", import.meta.url), "utf8"));
    const bookings = new BookingRepository(pool);
    const owner = new AdminBookingRepository(pool);
    assert.deepEqual((await owner.list({ limit: 1 })).counts, { total: 0, new: 0, viewed: 0 });
    const refs: string[] = [];
    for (let i = 0; i < 5; i++) {
      const result = await bookings.save({
        requestType: i % 2 ? "quote" : "booking", fullName: "OWNER API TEST", phone: `090000000${i}`,
        pickup: "Điểm đón kiểm thử", destination: "Sân bay kiểm thử", departureDate: "2099-12-05",
        pickupTime: "14:30", serviceType: "airport", tripType: "one-way", passengers: 2, note: "TEST ONLY",
      }, randomUUID(), null);
      assert.equal(result.kind, "created");
      if (result.kind !== "created") throw new Error("Expected a new request");
      refs.push(result.receipt.reference);
      // Equal and near-equal timestamps expose loss of PostgreSQL microseconds.
      const fraction = i < 2 ? "123456" : i < 4 ? "123455" : "123454";
      await pool.query("UPDATE booking_requests SET created_at = $1 WHERE reference = $2", [`2026-12-01T03:00:00.${fraction}Z`, result.receipt.reference]);
    }
    const expected = (await pool.query("SELECT id FROM booking_requests ORDER BY created_at DESC, id DESC")).rows.map(row => row.id);
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const query = parseAdminBookingQuery(new URL(`https://taxivila.com/api/admin/bookings?limit=1${cursor ? `&cursor=${cursor}` : ""}`));
      assert.ok(query);
      const page = await owner.list(query);
      assert.deepEqual(page.counts, { total: 5, new: 5, viewed: 0 });
      for (const item of page.items) {
        ids.push(item.id);
        assert.equal("phone" in item, false);
        assert.equal("payload_hash" in item, false);
        assert.equal("idempotency_key" in item, false);
      }
      cursor = page.nextCursor;
      assert.ok(ids.length <= 5, "Pagination must terminate without repeating rows");
    } while (cursor);
    assert.deepEqual(ids, expected);
    assert.equal((await owner.list({ limit: 20, requestType: "quote" })).items.length, 2);
    assert.equal((await owner.list({ limit: 20, requestType: "booking" })).items.length, 3);
    const detail = await owner.detail(ids[0]);
    assert.ok(detail);
    assert.match(detail.phone, /^090000000\d$/);
    assert.equal(detail.note, "TEST ONLY");
    assert.equal(detail.pickupAt, "2099-12-05T07:30:00.000Z");
    const marked = await Promise.all([owner.markViewed(ids[0]), owner.markViewed(ids[0])]);
    assert.ok(marked[0] && marked[1]);
    assert.equal(marked[0].status, "viewed");
    assert.equal(marked[0].viewedAt, marked[1].viewedAt);
    assert.equal((await owner.markViewed(ids[0]))?.viewedAt, marked[0].viewedAt);
    assert.equal((await owner.list({ limit: 20, status: "new" })).items.length, 4);
    assert.equal((await owner.list({ limit: 20, status: "viewed" })).items.length, 1);
    assert.equal((await owner.detail(ids[0]))?.viewedAt, marked[0].viewedAt);
    assert.equal(await owner.detail(randomUUID()), null);
    assert.equal(await owner.markViewed(randomUUID()), null);
    const counts = { total: 5, new: 4, viewed: 1 };
    for (const status of [undefined, "new", "viewed"] as const) {
      assert.deepEqual((await owner.list({ limit: 1, status })).counts, counts);
    }
    assert.deepEqual((await owner.list({ limit: 1, requestType: "quote" })).counts.total, 2);
    await Promise.all(ids.map(id => owner.markViewed(id)));
    const emptyNew = await owner.list({ limit: 1, status: "new" });
    assert.equal(emptyNew.items.length, 0);
    assert.equal(emptyNew.nextCursor, null);
    assert.deepEqual(emptyNew.counts, { total: 5, new: 0, viewed: 5 });
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});
