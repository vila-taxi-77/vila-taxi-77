import type { BookingFormValues } from "../types/booking";

export const submissionStorageKey = "taxi-vila.booking-submission.v1";
export type PendingSubmission = { fingerprint: string; key: string };
type SubmissionStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): SubmissionStorage | null {
  try { return typeof window === "undefined" ? null : window.sessionStorage; }
  catch { return null; }
}

export function serializeBookingPayload(values: BookingFormValues) {
  // Match server normalization so autofill/formatting changes do not create a
  // different request after refresh (e.g. 090... versus +84 90...).
  return JSON.stringify({
    requestType: values.requestType,
    fullName: values.fullName.trim(),
    phone: values.phone.trim().replace(/[\s.-]/g, "").replace(/^\+84/, "0"),
    pickup: values.pickup.trim(), destination: values.destination.trim(),
    departureDate: values.departureDate.trim(), pickupTime: values.pickupTime.trim(),
    serviceType: values.serviceType, tripType: values.tripType,
    note: values.note.trim(), passengers: Number(values.passengers),
  });
}

function isSubmission(value: unknown): value is PendingSubmission {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<PendingSubmission>;
  return typeof data.fingerprint === "string" && /^[a-f0-9]{64}$/.test(data.fingerprint)
    && typeof data.key === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(data.key);
}

export async function prepareBookingSubmission(
  payload: string,
  memory: PendingSubmission | null,
  storage: SubmissionStorage | null = browserStorage(),
) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const fingerprint = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
  let stored: unknown = null;
  try { stored = JSON.parse(storage?.getItem(submissionStorageKey) || "null"); } catch { /* unavailable/corrupt browser storage */ }
  for (const candidate of [memory, stored]) {
    if (isSubmission(candidate) && candidate.fingerprint === fingerprint) {
      return { submission: { fingerprint, key: candidate.key }, reused: true };
    }
  }
  return { submission: { fingerprint, key: crypto.randomUUID() }, reused: false };
}

export function rememberBookingSubmission(submission: PendingSubmission, storage: SubmissionStorage | null = browserStorage()) {
  // No names, addresses, phone numbers, or raw form content are persisted.
  try { storage?.setItem(submissionStorageKey, JSON.stringify({ fingerprint: submission.fingerprint, key: submission.key })); }
  catch { /* The caller retains an in-memory fallback when storage is blocked. */ }
}
