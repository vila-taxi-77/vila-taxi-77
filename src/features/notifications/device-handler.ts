import { ownerError, privateJson, type OwnerAuthorizer } from "@/features/auth/owner-auth";
import { validInstallationId, type DeviceStore } from "./types";

export function createDeviceHandlers(authorize: OwnerAuthorizer, store: DeviceStore, schedule: () => void) {
  return {
    put: async (request: Request) => {
      const owner = await authorize(request);
      if (owner instanceof Response) return owner;
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return ownerError(415, "UNSUPPORTED_MEDIA_TYPE", "Vui lòng gửi dữ liệu JSON.");
      let data: Record<string, unknown>;
      try {
        const reader = request.body?.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        if (!reader) return ownerError(400, "VALIDATION_ERROR", "Thông tin thiết bị không hợp lệ.");
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 8192) { await reader.cancel(); return ownerError(413, "PAYLOAD_TOO_LARGE", "Thông tin thiết bị quá dài."); }
          chunks.push(value);
        }
        data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid input");
      } catch { return ownerError(400, "VALIDATION_ERROR", "Thông tin thiết bị không hợp lệ."); }
      if (typeof data.installationId !== "string" || !validInstallationId(data.installationId)
        || data.platform !== "android" || typeof data.token !== "string" || data.token.length < 20 || data.token.length > 4096
        || /[\s\u0000-\u001f\u007f]/.test(data.token)) return ownerError(400, "VALIDATION_ERROR", "Thông tin thiết bị không hợp lệ.");
      try {
        const id = data.installationId.toLowerCase();
        if (!await store.register(owner.uid, id, data.token)) return ownerError(409, "DEVICE_CONFLICT", "Không thể đăng ký thiết bị này.");
        // Scheduling failure must not undo successful registration.
        try { schedule(); } catch { console.error("[notifications] Dispatch scheduling unavailable"); }
        return privateJson({ success: true, data: { installationId: id, active: true } });
      } catch { return ownerError(503, "SERVICE_UNAVAILABLE", "Tạm thời chưa thể đăng ký thông báo."); }
    },
    remove: async (request: Request, context: { params: Promise<{ id: string }> }) => {
      const owner = await authorize(request);
      if (owner instanceof Response) return owner;
      const { id } = await context.params;
      if (!validInstallationId(id)) return ownerError(400, "VALIDATION_ERROR", "Mã thiết bị không hợp lệ.");
      try {
        await store.unregister(owner.uid, id.toLowerCase());
        return privateJson({ success: true, data: { installationId: id.toLowerCase(), active: false } });
      } catch { return ownerError(503, "SERVICE_UNAVAILABLE", "Tạm thời chưa thể tắt thông báo."); }
    },
  };
}
