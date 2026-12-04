import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { canChangeTrip, type TripChange, type TripStatus } from './trip-workflow';

export class TripRepository {
  constructor(private readonly pool: Pool) {}
  async change(id: string, input: TripChange, actor: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ trip_status: TripStatus; cancellation_reason: string | null; trip_status_updated_at: Date }>(
        'SELECT trip_status, cancellation_reason, trip_status_updated_at FROM booking_requests WHERE id=$1 FOR UPDATE', [id]);
      const row = rows[0];
      if (!row) { await client.query('ROLLBACK'); return { kind: 'missing' as const }; }
      if (row.trip_status === input.status) {
        await client.query('ROLLBACK');
        return row.cancellation_reason === input.reason
          ? { kind: 'ok' as const, data: { id, tripStatus: row.trip_status, tripStatusUpdatedAt: row.trip_status_updated_at.toISOString(), cancellationReason: row.cancellation_reason } }
          : { kind: 'conflict' as const };
      }
      if (row.trip_status !== input.expectedStatus || !canChangeTrip(row.trip_status, input.status)) {
        await client.query('ROLLBACK'); return { kind: 'conflict' as const };
      }
      const changed = await client.query<{ trip_status_updated_at: Date }>(`UPDATE booking_requests SET
        trip_status=$2, trip_status_updated_at=clock_timestamp(), cancellation_reason=$3,
        accepted_at=CASE WHEN $2='accepted' THEN clock_timestamp() ELSE accepted_at END,
        started_at=CASE WHEN $2='in_progress' THEN clock_timestamp() ELSE started_at END,
        completed_at=CASE WHEN $2='completed' THEN clock_timestamp() ELSE completed_at END,
        cancelled_at=CASE WHEN $2='cancelled' THEN clock_timestamp() ELSE cancelled_at END,
        status='viewed', viewed_at=coalesce(viewed_at,clock_timestamp())
        WHERE id=$1 RETURNING trip_status_updated_at`, [id, input.status, input.reason]);
      const at = changed.rows[0].trip_status_updated_at;
      await client.query(`INSERT INTO booking_trip_events (id,booking_id,from_status,to_status,reason,actor_uid,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,(SELECT trip_status_updated_at FROM booking_requests WHERE id=$2))`,
        [randomUUID(), id, row.trip_status, input.status, input.reason, actor]);
      await client.query('COMMIT');
      return { kind: 'ok' as const, data: { id, tripStatus: input.status, tripStatusUpdatedAt: at.toISOString(), cancellationReason: input.reason } };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {}); throw error;
    } finally { client.release(); }
  }
}
