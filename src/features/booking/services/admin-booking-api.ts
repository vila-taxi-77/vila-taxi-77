import "server-only";
import { getDatabasePool } from "@/lib/database";
import { authorizeOwner } from "@/lib/firebase-admin";
import { AdminBookingRepository } from "./admin-booking-repository";
import { createAdminBookingHandlers } from "./admin-booking-handler";

// Database connections are acquired only after authorization and validation.
export const adminBookingApi = createAdminBookingHandlers(authorizeOwner, {
  list: (query) => new AdminBookingRepository(getDatabasePool()).list(query),
  detail: (id) => new AdminBookingRepository(getDatabasePool()).detail(id),
  markViewed: (id) => new AdminBookingRepository(getDatabasePool()).markViewed(id),
});
