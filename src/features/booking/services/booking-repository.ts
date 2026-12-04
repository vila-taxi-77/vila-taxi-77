import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { validateBooking } from "../schemas/booking-schema";
import type { BookingInput, BookingReceipt, BookingStore, SaveBookingResult } from "./booking-request";
import { createBookingReference } from "./booking-reference";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export class BookingRepository implements BookingStore {
  constructor(private readonly pool: Pool) {}

  async save(input: BookingInput, key: string, ip: string | null): Promise<SaveBookingResult> {
    const fingerprint = hash(JSON.stringify(input));
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // One key is serialized across all serverless instances, not just this process.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
      const existing = await client.query("SELECT reference, request_type, status, payload_hash FROM booking_requests WHERE idempotency_key = $1", [key]);
      if (existing.rowCount) {
        const row = existing.rows[0];
        await client.query("COMMIT");
        return row.payload_hash === fingerprint
          ? { kind: "replayed", receipt: { reference: row.reference, requestType: row.request_type, status: row.status } }
          : { kind: "conflict" };
      }
      const errors = validateBooking({ ...input, passengers: String(input.passengers) });
      if (Object.keys(errors).length) {
        await client.query("ROLLBACK");
        return { kind: "invalid", errors };
      }
      const buckets = [
        { key: `phone:${hash(input.phone)}`, limit: 5 },
        ...(ip ? [{ key: `ip:${hash(ip)}`, limit: 20 }] : []),
      ].sort((a, b) => a.key.localeCompare(b.key));
      for (const bucket of buckets) {
        const rate = await client.query(`
          INSERT INTO booking_rate_limits (bucket_key) VALUES ($1)
          ON CONFLICT (bucket_key) DO UPDATE SET
            request_count = CASE WHEN booking_rate_limits.window_start <= now() - interval '15 minutes'
              THEN 1 ELSE booking_rate_limits.request_count + 1 END,
            window_start = CASE WHEN booking_rate_limits.window_start <= now() - interval '15 minutes'
              THEN now() ELSE booking_rate_limits.window_start END
          RETURNING request_count, greatest(1, ceil(extract(epoch FROM window_start + interval '15 minutes' - now()))) AS retry_after
        `, [bucket.key]);
        if (rate.rows[0].request_count > bucket.limit) {
          await client.query("ROLLBACK");
          return { kind: "limited", retryAfter: Number(rate.rows[0].retry_after) };
        }
      }
      const id = randomUUID();
      // All instances reserve from the same finite pool under a transaction lock.
      // The UNIQUE constraint is an additional database-level guarantee.
      await client.query("SELECT pg_advisory_xact_lock(734798211)");
      const used = await client.query<{ reference: string }>("SELECT reference FROM booking_requests WHERE reference ~ '^[0-9]{4}$'");
      const reference = createBookingReference(used.rows.map(row => row.reference));
      if (reference === null) {
        await client.query("ROLLBACK");
        return { kind: "reference-exhausted" };
      }
      const pickupAt = new Date(`${input.departureDate}T${input.pickupTime}:00+07:00`);
      await client.query(`
        INSERT INTO booking_requests
          (id, reference, idempotency_key, payload_hash, request_type, full_name, phone,
           pickup, destination, pickup_at, service_type, trip_type, passengers, note)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      `, [id, reference, key, fingerprint, input.requestType, input.fullName, input.phone,
        input.pickup, input.destination, pickupAt, input.serviceType, input.tripType, input.passengers, input.note]);
      await client.query("INSERT INTO booking_notification_outbox (booking_id) VALUES ($1)", [id]);
      await client.query("COMMIT");
      const receipt: BookingReceipt = { reference, requestType: input.requestType, status: "new" };
      return { kind: "created", receipt };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}
