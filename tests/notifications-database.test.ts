import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { loadEnvConfig } from "@next/env";
import { BookingRepository } from "../src/features/booking/services/booking-repository";
import { NotificationRepository } from "../src/features/notifications/notification-repository";
import { createNotificationWorker } from "../src/features/notifications/notification-worker";

test("notification DB: one active phone, token rotation, concurrent leases, retry and invalid-token recovery", {
  skip: process.env.RUN_DATABASE_TESTS !== "1", timeout: 120000,
}, async () => {
  loadEnvConfig(process.cwd());
  assert.ok(process.env.DATABASE_URL);
  const url = new URL(process.env.DATABASE_URL);
  url.hostname = url.hostname.replace("-pooler.", ".");
  const schema = `notification_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new Pool({ connectionString: url.toString(), max: 1, connectionTimeoutMillis: 10000 });
  const pool = new Pool({ connectionString: url.toString(), max: 4, options: `-c search_path=${schema}`, connectionTimeoutMillis: 10000, statement_timeout: 20000 });
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    for (const migration of ["001_booking_requests.sql", "002_owner_notifications.sql"]) {
      await pool.query(await readFile(new URL(`../migrations/${migration}`, import.meta.url), "utf8"));
    }
    const repo = new NotificationRepository(pool);
    const bookings = new BookingRepository(pool);
    const uid = "owner-notification-test";
    const firstId = randomUUID(), secondId = randomUUID();
    await repo.register(uid, firstId, "first-fake-token");
    assert.equal(await repo.register("different-user", firstId, "must-not-replace"), false);
    assert.equal((await repo.activeDevice(uid))?.token, "first-fake-token");
    await repo.register(uid, secondId, "second-fake-token");
    const snapshot = (await repo.activeDevice(uid))!;
    assert.equal(snapshot.installationId, secondId);
    assert.equal((await pool.query("SELECT fcm_token FROM owner_notification_devices WHERE installation_id=$1", [firstId])).rows[0].fcm_token, null);
    await repo.register(uid, secondId, "rotated-fake-token");
    await repo.deactivate(snapshot);
    await repo.unregister("different-user", secondId);
    assert.equal((await repo.activeDevice(uid))?.token, "rotated-fake-token");

    const create = async () => {
      const result = await bookings.save({
        requestType: "booking", fullName: "NOTIFICATION TEST", phone: "0900000000",
        pickup: "TEST ONLY", destination: "TEST ONLY", departureDate: "2099-12-05",
        pickupTime: "14:30", serviceType: "airport", tripType: "one-way", passengers: 2, note: "TEST ONLY",
      }, randomUUID(), null);
      assert.equal(result.kind, "created");
      if (result.kind !== "created") throw new Error("Unexpected test result");
      return result.receipt.reference;
    };
    for (let i = 0; i < 3; i++) await create();
    const claimed = (await Promise.all([repo.claim(), repo.claim()])).flat();
    assert.equal(claimed.length, 3);
    assert.equal(new Set(claimed.map(job => job.bookingId)).size, 3);
    assert.equal((await repo.claim()).length, 0);
    await repo.sent(claimed[0], "fake-message-1");
    await repo.failed(claimed[1], "FCM_ERROR", 60);
    assert.equal((await repo.claim()).length, 0);

    await pool.query("UPDATE booking_notification_outbox SET lease_until = now()-interval '1 minute' WHERE booking_id=$1", [claimed[2].bookingId]);
    const renewed = (await repo.claim())[0];
    assert.equal(renewed.bookingId, claimed[2].bookingId);
    assert.notEqual(renewed.leaseId, claimed[2].leaseId);
    await repo.sent(claimed[2], "stale-message-must-not-win");
    assert.notEqual((await pool.query("SELECT status FROM booking_notification_outbox WHERE booking_id=$1", [renewed.bookingId])).rows[0].status, "sent");
    await repo.sent(renewed, "fake-message-2");
    await pool.query("UPDATE booking_notification_outbox SET next_attempt_at=now()-interval '1 minute' WHERE booking_id=$1", [claimed[1].bookingId]);
    let sends = 0;
    const successWorker = createNotificationWorker(repo, { configured: () => true, send: async () => { sends++; return "fake-success"; } }, () => uid);
    assert.equal((await successWorker()).sent, 1);
    assert.equal((await successWorker()).processed, 0);
    assert.equal(sends, 1);

    const exhaustedRef = await create();
    await pool.query(`UPDATE booking_notification_outbox SET attempts=8, status='failed', next_attempt_at=now()
      WHERE booking_id=(SELECT id FROM booking_requests WHERE reference=$1)`, [exhaustedRef]);
    assert.equal((await repo.claim()).length, 0);
    const waitingRef = await create();
    await repo.unregister(uid, secondId);
    assert.equal((await successWorker()).deferred, "no_device");
    assert.equal((await pool.query(`SELECT attempts FROM booking_notification_outbox o JOIN booking_requests b ON b.id=o.booking_id WHERE b.reference=$1`, [waitingRef])).rows[0].attempts, 0);
    await repo.register(uid, secondId, "invalid-fake-token");
    const invalidWorker = createNotificationWorker(repo, { configured: () => true, send: async () => { throw { code: "messaging/registration-token-not-registered" }; } }, () => uid);
    assert.equal((await invalidWorker()).failed, 1);
    assert.equal(await repo.activeDevice(uid), null);
    await repo.register(uid, secondId, "replacement-fake-token");
    assert.equal((await successWorker()).sent, 1);
    assert.equal((await pool.query(`SELECT count(*)::int AS count FROM booking_notification_outbox WHERE status='sent'`)).rows[0].count, 4);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});
