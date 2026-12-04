import { isIP } from "node:net";
import { parseBookingInput, type BookingStore } from "./booking-request";

const MAX_BODY_BYTES = 12000;
const json = (body: unknown, status: number, headers?: Record<string, string>) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", ...headers },
});
const failure = (status: number, code: string, message: string, fields?: unknown, headers?: Record<string, string>) =>
  json({ success: false, error: { code, message, ...(fields ? { fields } : {}) } }, status, headers);

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_BODY_BYTES) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createBookingHandler(store: BookingStore) {
  return async function postBooking(request: Request) {
    const origin = request.headers.get("origin");
    const requestUrl = new URL(request.url);
    // Next can reconstruct request.url with its internal hostname. The browser's
    // Host header preserves the actual address (including the local dev port).
    const host = request.headers.get("host");
    const expectedOrigin = host ? `${requestUrl.protocol}//${host}` : requestUrl.origin;
    if ((origin && origin !== expectedOrigin) || request.headers.get("sec-fetch-site") === "cross-site") {
      return failure(403, "FORBIDDEN_ORIGIN", "Nguồn gửi yêu cầu không hợp lệ.");
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return failure(415, "UNSUPPORTED_MEDIA_TYPE", "Vui lòng gửi dữ liệu JSON.");
    const key = request.headers.get("idempotency-key");
    if (!key || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) return failure(400, "INVALID_IDEMPOTENCY_KEY", "Mã gửi yêu cầu không hợp lệ. Vui lòng tải lại trang.");
    let body: unknown;
    try {
      const raw = await readBody(request);
      if (raw === null) return failure(413, "PAYLOAD_TOO_LARGE", "Thông tin quá dài, vui lòng rút gọn.");
      body = JSON.parse(raw);
    } catch { return failure(400, "INVALID_JSON", "Thông tin gửi lên không hợp lệ."); }
    const { input, errors } = parseBookingInput(body);
    if (!input) return failure(400, "VALIDATION_ERROR", "Vui lòng kiểm tra thông tin.", errors);
    // Local caller-supplied IP headers are not trusted.
    const forwardedIp = process.env.VERCEL === "1" ? request.headers.get("x-vercel-forwarded-for")?.trim() : null;
    const ip = forwardedIp && isIP(forwardedIp) ? forwardedIp : null;
    try {
      const result = await store.save(input, key.toLowerCase(), ip);
      if (result.kind === "invalid") return failure(400, "VALIDATION_ERROR", "Vui lòng kiểm tra thông tin.", result.errors);
      if (result.kind === "conflict") return failure(409, "IDEMPOTENCY_CONFLICT", "Mã yêu cầu đã được sử dụng cho nội dung khác. Vui lòng tải lại trang.");
      if (result.kind === "reference-exhausted") return failure(503, "REFERENCE_POOL_EXHAUSTED", "Hệ thống tạm thời chưa thể cấp mã cuốc mới. Vui lòng gọi hotline để đặt xe.");
      if (result.kind === "limited") return failure(429, "RATE_LIMITED", "Bạn đã gửi nhiều yêu cầu. Vui lòng thử lại sau hoặc gọi hotline.", undefined, { "Retry-After": String(result.retryAfter) });
      return json({ success: true, message: "Đã ghi nhận yêu cầu. Taxi VILA sẽ liên hệ xác nhận.", data: result.receipt }, result.kind === "created" ? 201 : 200);
    } catch {
      console.error("[bookings] Unable to persist request");
      return failure(503, "SERVICE_UNAVAILABLE", "Chưa thể xác nhận ghi nhận yêu cầu. Vui lòng thử lại hoặc gọi hotline.");
    }
  };
}
