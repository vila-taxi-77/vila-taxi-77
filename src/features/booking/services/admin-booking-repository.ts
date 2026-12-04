import type { Pool } from "pg";
import { encodeBookingCursor, type AdminBookingQuery } from "./admin-booking-query";

type BookingRow = {
  id: string; reference: string; request_type: "booking" | "quote"; status: "new" | "viewed";
  full_name: string; pickup: string; destination: string; pickup_at: Date;
  service_type: string; trip_type: string; passengers: number; created_at: Date; viewed_at: Date | null;
  phone?: string; note?: string; cursor_created_at?: string;
};

function summary(row: BookingRow) {
  return {
    id: row.id, reference: row.reference, requestType: row.request_type, status: row.status,
    fullName: row.full_name, pickup: row.pickup, destination: row.destination,
    pickupAt: row.pickup_at.toISOString(), serviceType: row.service_type,
    tripType: row.trip_type, passengers: row.passengers,
    createdAt: row.created_at.toISOString(), viewedAt: row.viewed_at?.toISOString() ?? null,
  };
}

const columns = "id, reference, request_type, status, full_name, pickup, destination, pickup_at, service_type, trip_type, passengers, created_at, viewed_at";

export class AdminBookingRepository {
  constructor(private readonly pool: Pool) {}

  async list(query: AdminBookingQuery) {
    const { rows } = await this.pool.query<BookingRow & { total: number; new_count: number; viewed_count: number }>(`
      WITH totals AS (
        SELECT count(*)::float8 AS total,
          count(*) FILTER (WHERE status = 'new')::float8 AS new_count,
          count(*) FILTER (WHERE status = 'viewed')::float8 AS viewed_count
        FROM booking_requests WHERE ($1::text IS NULL OR request_type = $1)
      ), page AS (
      SELECT ${columns},
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at
      FROM booking_requests
      WHERE ($1::text IS NULL OR request_type = $1)
        AND ($2::text IS NULL OR status = $2)
        AND ($3::timestamptz IS NULL OR (created_at, id) < ($3::timestamptz, $4::uuid))
      ORDER BY created_at DESC, id DESC LIMIT $5
      )
      SELECT page.*, totals.total, totals.new_count, totals.viewed_count
      FROM totals LEFT JOIN page ON true
      ORDER BY page.created_at DESC, page.id DESC
    `, [query.requestType ?? null, query.status ?? null, query.cursor?.createdAt ?? null, query.cursor?.id ?? null, query.limit + 1]);
    // The aggregate still returns counts when the selected page/filter is empty.
    const matchingRows = rows.filter(row => row.id !== null);
    const page = matchingRows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map(summary),
      counts: { total: rows[0].total, new: rows[0].new_count, viewed: rows[0].viewed_count },
      nextCursor: matchingRows.length > query.limit && last
        ? encodeBookingCursor({ createdAt: last.cursor_created_at!, id: last.id }) : null,
    };
  }

  async detail(id: string) {
    const { rows } = await this.pool.query<BookingRow>(`SELECT ${columns}, phone, note FROM booking_requests WHERE id = $1`, [id]);
    return rows[0] ? { ...summary(rows[0]), phone: rows[0].phone!, note: rows[0].note! } : null;
  }

  async markViewed(id: string) {
    const { rows } = await this.pool.query<{ id: string; reference: string; status: "viewed"; viewed_at: Date }>(`
      UPDATE booking_requests SET status = 'viewed', viewed_at = coalesce(viewed_at, now())
      WHERE id = $1 RETURNING id, reference, status, viewed_at
    `, [id]);
    const row = rows[0];
    return row ? { id: row.id, reference: row.reference, status: row.status, viewedAt: row.viewed_at.toISOString() } : null;
  }
}

export type AdminBookingStore = Pick<AdminBookingRepository, "list" | "detail" | "markViewed">;
