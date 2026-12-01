import { adminBookingApi } from "@/features/booking/services/admin-booking-api";

export const runtime = "nodejs";
export const PATCH = adminBookingApi.markViewed;
