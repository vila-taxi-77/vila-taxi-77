import { createHash, timingSafeEqual } from "node:crypto";
import { ownerError, privateJson } from "@/features/auth/owner-auth";

export function createRetryHandler(getSecret: () => string | undefined, run: () => Promise<unknown>) {
  return async (request: Request) => {
    const secret = getSecret();
    if (!secret || secret.length < 32) return ownerError(503, "RETRY_NOT_CONFIGURED", "Tác vụ thử lại chưa được cấu hình.");
    const value = request.headers.get("authorization") || "";
    if (value.length > 8192 || !timingSafeEqual(createHash("sha256").update(value).digest(), createHash("sha256").update(`Bearer ${secret}`).digest())) {
      return ownerError(401, "UNAUTHENTICATED", "Không có quyền thực hiện tác vụ.");
    }
    try { return privateJson({ success: true, data: await run() }); }
    catch { return ownerError(503, "SERVICE_UNAVAILABLE", "Tạm thời chưa thể xử lý hàng đợi thông báo."); }
  };
}
