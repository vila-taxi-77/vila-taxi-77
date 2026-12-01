import { ownerError, privateJson, type OwnerAuthorizer } from "@/features/auth/owner-auth";
import { parseAdminBookingQuery, validBookingId } from "./admin-booking-query";
import type { AdminBookingStore } from "./admin-booking-repository";

type Context = { params: Promise<{ id: string }> };

export function createAdminBookingHandlers(authorize: OwnerAuthorizer, store: AdminBookingStore) {
  async function withOwner(request: Request, action: () => Promise<Response>) {
    try {
      const result = await authorize(request);
      if (result instanceof Response) return result;
      return await action();
    } catch {
      console.error("[admin-bookings] Unable to complete request");
      return ownerError(503, "SERVICE_UNAVAILABLE", "Tạm thời chưa thể xử lý. Vui lòng thử lại sau.");
    }
  }

  async function byId(request: Request, context: Context, operation: "detail" | "markViewed") {
    return withOwner(request, async () => {
      const { id } = await context.params;
      if (!validBookingId(id)) return ownerError(400, "VALIDATION_ERROR", "Mã yêu cầu không hợp lệ.");
      const data = await store[operation](id);
      return data ? privateJson({ success: true, data }) : ownerError(404, "NOT_FOUND", "Không tìm thấy yêu cầu.");
    });
  }

  return {
    me: (request: Request) => withOwner(request, async () => privateJson({ success: true, data: { role: "owner" } })),
    list: (request: Request) => withOwner(request, async () => {
      const query = parseAdminBookingQuery(new URL(request.url));
      if (!query) return ownerError(400, "VALIDATION_ERROR", "Bộ lọc hoặc thông tin phân trang không hợp lệ.");
      return privateJson({ success: true, data: await store.list(query) });
    }),
    detail: (request: Request, context: Context) => byId(request, context, "detail"),
    markViewed: (request: Request, context: Context) => byId(request, context, "markViewed"),
  };
}
