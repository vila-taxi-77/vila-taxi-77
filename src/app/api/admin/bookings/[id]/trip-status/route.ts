import { getDatabasePool } from '@/lib/database';
import { authorizeOwner } from '@/lib/firebase-admin';
import { TripRepository } from '@/features/booking/services/trip-repository';
import { createTripHandler } from '@/features/booking/services/trip-handler';

export const runtime = 'nodejs';
export const PATCH = createTripHandler(authorizeOwner, {
  change: (id, input, actor) => new TripRepository(getDatabasePool()).change(id, input, actor),
});
