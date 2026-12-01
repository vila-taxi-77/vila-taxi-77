
import { getDatabasePool } from "@/lib/database";
import { BookingRepository } from "@/features/booking/services/booking-repository";
import { createBookingHandler } from "@/features/booking/services/booking-handler";
import { after } from "next/server";
import { safelyRunNotifications } from "@/features/notifications/notification-service";

export const runtime = "nodejs";
export const maxDuration = 60;

export const POST = createBookingHandler({
  save: async (input, key, ip) => {
    const result = await new BookingRepository(getDatabasePool()).save(input, key, ip);
    if (result.kind === "created" || result.kind === "replayed") {
      try { after(() => safelyRunNotifications(result.receipt.reference)); }
      catch { console.error("[notifications] Dispatch scheduling unavailable; request retained"); }
    }
    return result;
  },
});
