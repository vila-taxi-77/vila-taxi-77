export type VerifyOwnerToken = (token: string) => Promise<{ uid: string }>;
export type OwnerAuthorizer = (request: Request) => Promise<{ uid: string } | Response>;

export const privateJson = (body: unknown, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "private, no-store", Vary: "Authorization", "X-Robots-Tag": "noindex" },
});
export const ownerError = (status: number, code: string, message: string) =>
  privateJson({ success: false, error: { code, message } }, status);

const invalidTokenCodes = new Set([
  "auth/argument-error", "auth/invalid-argument", "auth/invalid-id-token",
  "auth/id-token-expired", "auth/id-token-revoked", "auth/user-disabled", "auth/user-not-found",
]);

// Log only known diagnostic codes, never SDK messages, credentials or tokens.
const diagnosticCodes = new Set([
  "app/missing-credentials", "app/auth-emulator-not-allowed", "app/invalid-credential",
  "app/invalid-app-options", "app/invalid-argument", "app/network-error", "app/network-timeout",
  "auth/invalid-credential", "auth/insufficient-permission", "auth/internal-error",
  "auth/project-not-found", "auth/invalid-project-id", "auth/network-request-failed",
  "ENOTFOUND", "ECONNRESET", "ETIMEDOUT", "ERR_OSSL_UNSUPPORTED", "ERR_OSSL_PEM_NO_START_LINE",
]);

export function createOwnerAuthorizer(
  verify: VerifyOwnerToken,
  getOwnerUid: () => string | undefined,
  report: (code: string) => void = code => console.error("[owner-auth] Firebase verification unavailable:", code),
): OwnerAuthorizer {
  return async (request) => {
    const authorization = request.headers.get("authorization") || "";
    const match = /^Bearer ([^\s]+)$/i.exec(authorization);
    if (!match || match[1].length > 8192) return ownerError(401, "UNAUTHENTICATED", "Vui lòng đăng nhập tài khoản Taxi VILA.");
    const ownerUid = getOwnerUid()?.trim();
    if (!ownerUid) return ownerError(503, "AUTH_NOT_CONFIGURED", "Đăng nhập quản trị chưa được cấu hình.");
    try {
      const user = await verify(match[1]);
      if (user.uid !== ownerUid) return ownerError(403, "FORBIDDEN", "Tài khoản không có quyền truy cập.");
      return { uid: user.uid };
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (invalidTokenCodes.has(code)) return ownerError(401, "UNAUTHENTICATED", "Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.");
      report(diagnosticCodes.has(code) ? code : "UNKNOWN_AUTH_ERROR");
      return ownerError(503, "AUTH_UNAVAILABLE", "Tạm thời chưa thể xác thực. Vui lòng thử lại sau.");
    }
  };
}
