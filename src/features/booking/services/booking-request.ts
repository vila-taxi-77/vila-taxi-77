import { validateBooking } from "@/features/booking/schemas/booking-schema";
import type { BookingFieldErrors, BookingFormValues } from "@/features/booking/types/booking";

export type BookingInput = Omit<BookingFormValues, "passengers"> & { passengers: number };
export type BookingReceipt = { reference: string; requestType: BookingInput["requestType"]; status: "new" | "viewed" };
export type SaveBookingResult =
  | { kind: "created" | "replayed"; receipt: BookingReceipt }
  | { kind: "conflict" }
  | { kind: "reference-exhausted" }
  | { kind: "invalid"; errors: BookingFieldErrors }
  | { kind: "limited"; retryAfter: number };
export type BookingStore = {
  save(input: BookingInput, key: string, ip: string | null): Promise<SaveBookingResult>;
};

export function parseBookingInput(body: unknown): { input?: BookingInput; errors: BookingFieldErrors } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { errors: { requestType: "Thông tin gửi lên không hợp lệ." } };
  const data = body as Record<string, unknown>;
  const errors: BookingFieldErrors = {};
  const values = {} as BookingFormValues;
  const names = ["requestType", "fullName", "phone", "pickup", "destination", "departureDate", "pickupTime", "serviceType", "tripType", "note"] as const;
  for (const name of names) {
    const value = name === "note" && data[name] === undefined ? "" : data[name];
    if (typeof value !== "string") errors[name] = "Vui lòng nhập thông tin đúng định dạng.";
    else Object.assign(values, { [name]: value.trim() });
  }
  if (typeof data.passengers !== "number" || !Number.isInteger(data.passengers) || data.passengers < 1 || data.passengers > 7) errors.passengers = "Vui lòng chọn từ 1 đến 7 hành khách.";
  if (Object.keys(errors).length) return { errors };
  values.passengers = String(data.passengers);
  // A retry of an already saved request is valid even after its pickup time.
  // The repository checks time only after ruling out an idempotent replay.
  const validationErrors = validateBooking(values, { allowPast: true });
  if (Object.keys(validationErrors).length) return { errors: validationErrors };
  const phone = values.phone.replace(/[\s.-]/g, "").replace(/^\+84/, "0");
  return { input: { ...values, phone, passengers: Number(values.passengers) }, errors: {} };
}
