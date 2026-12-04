import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { DeviceStore, NotificationJob, NotificationStore, OwnerDevice } from "./types";

export class NotificationRepository implements DeviceStore, NotificationStore {
  constructor(private readonly pool: Pool) {}

  async register(uid: string, installationId: string, token: string) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`owner-device:${uid}`]);
      const existing = await client.query("SELECT owner_uid FROM owner_notification_devices WHERE installation_id = $1 FOR UPDATE", [installationId]);
      if (existing.rowCount && existing.rows[0].owner_uid !== uid) {
        await client.query("ROLLBACK"); return false;
      }
      await client.query("UPDATE owner_notification_devices SET active = false, fcm_token = NULL, updated_at = now() WHERE owner_uid = $1 AND installation_id <> $2", [uid, installationId]);
      const registered = await client.query(`
        INSERT INTO owner_notification_devices (installation_id, owner_uid, fcm_token)
        VALUES ($1, $2, $3)
        ON CONFLICT (installation_id) DO UPDATE
          SET fcm_token = excluded.fcm_token, active = true, updated_at = now()
          WHERE owner_notification_devices.owner_uid = excluded.owner_uid
        RETURNING installation_id
      `, [installationId, uid, token]);
      if (!registered.rowCount) { await client.query("ROLLBACK"); return false; }
      // A replacement token can immediately pick up jobs that failed on an old token.
      await client.query(`UPDATE booking_notification_outbox SET next_attempt_at = now()
        WHERE status <> 'sent' AND last_error_code = 'INVALID_DEVICE' AND attempts < 8`);
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {}); throw error;
    } finally { client.release(); }
  }

  async unregister(uid: string, installationId: string) {
    await this.pool.query("UPDATE owner_notification_devices SET active = false, fcm_token = NULL, updated_at = now() WHERE owner_uid = $1 AND installation_id = $2", [uid, installationId]);
  }

  async activeDevice(uid: string): Promise<OwnerDevice | null> {
    // Several installs can stay active (a reinstall registers a new id without
    // unregistering the old one). Send to the most recently registered device,
    // which is the phone the owner is actually holding; without an explicit
    // order Postgres may return a stale token and the send silently goes nowhere.
    const { rows } = await this.pool.query(`SELECT installation_id, owner_uid, fcm_token FROM owner_notification_devices
      WHERE owner_uid = $1 AND active AND fcm_token IS NOT NULL
      ORDER BY updated_at DESC LIMIT 1`, [uid]);
    return rows[0] ? { installationId: rows[0].installation_id, ownerUid: rows[0].owner_uid, token: rows[0].fcm_token } : null;
  }

  async deactivate(device: OwnerDevice) {
    // Do not disable a replacement token uploaded while an older send was in flight.
    await this.pool.query(`UPDATE owner_notification_devices SET active = false, fcm_token = NULL, updated_at = now()
      WHERE installation_id = $1 AND owner_uid = $2 AND fcm_token = $3`, [device.installationId, device.ownerUid, device.token]);
  }

  async claim(reference?: string): Promise<NotificationJob[]> {
    const leaseId = randomUUID();
    const { rows } = await this.pool.query(`
      WITH due AS (
        SELECT o.booking_id, b.reference, b.request_type
        FROM booking_notification_outbox o JOIN booking_requests b ON b.id = o.booking_id
        WHERE o.status <> 'sent' AND o.attempts < 8 AND o.next_attempt_at <= now()
          AND (o.lease_until IS NULL OR o.lease_until <= now())
          AND ($2::text IS NULL OR b.reference = $2)
        ORDER BY o.created_at, o.booking_id
        FOR UPDATE OF o SKIP LOCKED LIMIT 10
      )
      UPDATE booking_notification_outbox o
      SET lease_id = $1, lease_until = now() + interval '5 minutes', attempts = o.attempts + 1
      FROM due WHERE o.booking_id = due.booking_id
      RETURNING o.booking_id, o.attempts, o.lease_id, due.reference, due.request_type
    `, [leaseId, reference ?? null]);
    return rows.map(row => ({ bookingId: row.booking_id, reference: row.reference, requestType: row.request_type, attempts: row.attempts, leaseId: row.lease_id }));
  }

  async sent(job: NotificationJob, messageId: string) {
    await this.pool.query(`UPDATE booking_notification_outbox
      SET status = 'sent', sent_at = now(), message_id = $3, last_error_code = NULL, lease_id = NULL, lease_until = NULL
      WHERE booking_id = $1 AND lease_id = $2`, [job.bookingId, job.leaseId, messageId]);
  }

  async failed(job: NotificationJob, code: string, delaySeconds: number) {
    await this.pool.query(`UPDATE booking_notification_outbox
      SET status = 'failed', last_error_code = $3, next_attempt_at = now() + ($4 * interval '1 second'), lease_id = NULL, lease_until = NULL
      WHERE booking_id = $1 AND lease_id = $2`, [job.bookingId, job.leaseId, code, delaySeconds]);
  }
}
