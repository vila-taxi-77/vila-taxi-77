export const tripStatuses = ['new', 'accepted', 'in_progress', 'completed', 'cancelled'] as const;
export type TripStatus = typeof tripStatuses[number];
export type TripChange = { status: Exclude<TripStatus, 'new'>; expectedStatus: TripStatus; reason: string | null };
export function validTripStatus(value: unknown): value is TripStatus {
  return typeof value === 'string' && (tripStatuses as readonly string[]).includes(value);
}
export function canChangeTrip(from: TripStatus, to: TripStatus) {
  return (from === 'new' && (to === 'accepted' || to === 'cancelled'))
    || (from === 'accepted' && (to === 'in_progress' || to === 'cancelled'))
    || (from === 'in_progress' && (to === 'completed' || to === 'cancelled'));
}
export function parseTripChange(value: unknown): TripChange | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some(key => !['status', 'expectedStatus', 'reason'].includes(key))) return null;
  if (!validTripStatus(data.status) || data.status === 'new' || !validTripStatus(data.expectedStatus)) return null;
  const reason = typeof data.reason === 'string' ? data.reason.trim() : null;
  if (data.status === 'cancelled') {
    if (!reason || reason.length < 2 || reason.length > 300 || reason.includes('\0')) return null;
  } else if (data.reason !== undefined && data.reason !== null && data.reason !== '') return null;
  return { status: data.status, expectedStatus: data.expectedStatus, reason: data.status === 'cancelled' ? reason : null };
}
