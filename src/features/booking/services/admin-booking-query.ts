import { validTripStatus, type TripStatus } from './trip-workflow';
export type BookingCursor = { createdAt: string; id: string };
export type AdminBookingQuery = {
  limit: number;
  requestType?: "booking" | "quote";
  status?: "new" | "viewed";
  tripStatus?: TripStatus;
  cursor?: BookingCursor;
};

export const validBookingId = (value: string) => /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);

export function encodeBookingCursor(cursor: BookingCursor) {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

export function parseAdminBookingQuery(url: URL): AdminBookingQuery | null {
  const params = url.searchParams;
  const allowed = new Set(["limit", "requestType", "status", "tripStatus", "cursor"]);
  for (const key of params.keys()) if (!allowed.has(key) || params.getAll(key).length !== 1) return null;
  const limit = params.get("limit") ?? "20";
  if (!/^[1-9]\d?$/.test(limit) || Number(limit) > 50) return null;
  const requestType = params.get("requestType");
  const status = params.get("status");
  const tripStatus = params.get('tripStatus');
  if (tripStatus !== null && !validTripStatus(tripStatus)) return null;
  if (requestType !== null && requestType !== "booking" && requestType !== "quote") return null;
  if (status !== null && status !== "new" && status !== "viewed") return null;
  let cursor: BookingCursor | undefined;
  const rawCursor = params.get("cursor");
  if (rawCursor !== null) {
    if (rawCursor.length > 512 || !/^[a-zA-Z0-9_-]+$/.test(rawCursor)) return null;
    try {
      const value = JSON.parse(Buffer.from(rawCursor, "base64url").toString("utf8"));
      if (!value || typeof value !== "object" || typeof value.createdAt !== "string" || typeof value.id !== "string") return null;
      if (!validBookingId(value.id) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.createdAt)) return null;
      const date = new Date(value.createdAt);
      if (Number.isNaN(date.getTime()) || date.toISOString() !== `${value.createdAt.slice(0, 23)}Z`) return null;
      cursor = { createdAt: value.createdAt, id: value.id };
    } catch { return null; }
  }
  return { limit: Number(limit), ...(requestType ? { requestType } : {}), ...(status ? { status } : {}), ...(tripStatus ? { tripStatus: tripStatus as TripStatus } : {}), ...(cursor ? { cursor } : {}) };
}
