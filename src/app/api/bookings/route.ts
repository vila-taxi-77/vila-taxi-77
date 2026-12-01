
import { getDatabasePool } from "@/lib/database";
import { BookingRepository } from "@/features/booking/services/booking-repository";
import { createBookingHandler } from "@/features/booking/services/booking-handler";

export const runtime = "nodejs";

export const POST = createBookingHandler({
  save: (input, key, ip) => new BookingRepository(getDatabasePool()).save(input, key, ip),
});
