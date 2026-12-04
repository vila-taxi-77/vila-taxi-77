import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createOwnerAuthorizer } from "../src/features/auth/owner-auth";
import { createAdminBookingHandlers } from "../src/features/booking/services/admin-booking-handler";
import { encodeBookingCursor, parseAdminBookingQuery } from "../src/features/booking/services/admin-booking-query";
import type { AdminBookingStore } from "../src/features/booking/services/admin-booking-repository";

const owner = "test-owner-uid";
const authorize = createOwnerAuthorizer(async token => {
  if (token === "expired") throw { code: "auth/id-token-expired" };
  if (token === "revoked") throw { code: "auth/id-token-revoked" };
  if (token === "disabled") throw { code: "auth/user-disabled" };
  if (token === "bad") throw { code: "auth/argument-error" };
  if (token === "unavailable") throw new Error("private credential details");
  return { uid: token === "owner-token" ? owner : "someone-else" };
}, () => owner);
const request = (token: string | null = "owner-token", path = "/api/admin/bookings") => new Request(`https://taxivila.com${path}`, {
  headers: token ? { Authorization: `Bearer ${token}` } : {},
});
const context = (id: string = randomUUID()) => ({ params: Promise.resolve({ id }) });

test("auth diagnostics contain known codes only, never tokens or SDK error messages", async () => {
  for (const [sourceCode, expected] of [["app/invalid-credential", "app/invalid-credential"],
    ["auth/insufficient-permission", "auth/insufficient-permission"],
    ["private-token-content", "UNKNOWN_AUTH_ERROR"]]) {
    const logs: string[] = [];
    const auth = createOwnerAuthorizer(async () => {
      throw Object.assign(new Error("private-key-and-token-must-not-be-logged"), { code: sourceCode });
    }, () => owner, code => { logs.push(code); });
    const response = await auth(request());
    assert.ok(response instanceof Response);
    assert.equal(response.status, 503);
    assert.deepEqual(logs, [expected]);
    const body = await response.text();
    assert.equal(body.includes(sourceCode), false);
    assert.equal(body.includes("private-key-and-token"), false);
  }
});
const store = (overrides: Partial<AdminBookingStore> = {}): AdminBookingStore => ({
  list: async () => ({ items: [], nextCursor: null, counts: { total: 0, new: 0, viewed: 0 }, tripCounts: { total: 0, new: 0, accepted: 0, in_progress: 0, completed: 0, cancelled: 0 } }), detail: async () => null, markViewed: async () => null, ...overrides,
});

test("all owner endpoints reject unauthenticated, expired, revoked, disabled and non-owner accounts before touching data", async () => {
  let calls = 0;
  const blocked = async () => { calls++; throw new Error("Should not reach storage"); };
  const api = createAdminBookingHandlers(authorize, store({ list: blocked, detail: blocked, markViewed: blocked }));
  for (const [token, status] of [[null, 401], ["expired", 401], ["revoked", 401], ["disabled", 401], ["bad", 401], ["other-user", 403]] as const) {
    for (const response of [await api.me(request(token)), await api.list(request(token)), await api.detail(request(token), context()), await api.markViewed(request(token), context())]) {
      assert.equal(response.status, status);
      assert.equal((await response.json()).success, false);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
    }
  }
  assert.equal(calls, 0);
});

test("missing owner config, auth outages and malformed authorization fail closed", async () => {
  let verified = false;
  const missing = createOwnerAuthorizer(async () => { verified = true; return { uid: owner }; }, () => undefined);
  const response = await missing(request());
  assert.ok(response instanceof Response);
  assert.equal(response.status, 503);
  assert.equal(verified, false);
  const unavailable = await authorize(request("unavailable"));
  assert.ok(unavailable instanceof Response);
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.text()).includes("private credential"), false);
  for (const header of ["Basic token", "Bearer x y", `Bearer ${"x".repeat(8193)}`]) {
    const denied = await authorize(new Request("https://taxivila.com", { headers: { Authorization: header } }));
    assert.ok(denied instanceof Response);
    assert.equal(denied.status, 401);
  }
});

test("list validates filters and cursor, enforces page size and rejects repeated/unknown parameters", async () => {
  let calls = 0;
  const api = createAdminBookingHandlers(authorize, store({ list: async query => { calls++; assert.equal(query.limit, 20); return { items: [], nextCursor: null, counts: { total: 0, new: 0, viewed: 0 }, tripCounts: { total: 0, new: 0, accepted: 0, in_progress: 0, completed: 0, cancelled: 0 } }; } }));
  for (const query of ["limit=0", "limit=51", "limit=1e1", "limit=1&limit=2", "status=done", "requestType=invalid", "cursor=bad", "unknown=1"]) {
    assert.equal((await api.list(request("owner-token", `/api/admin/bookings?${query}`))).status, 400);
  }
  assert.equal(calls, 0);
  assert.equal((await api.list(request())).status, 200);
  assert.equal(calls, 1);
  const id = randomUUID();
  const cursor = encodeBookingCursor({ id, createdAt: "2026-12-01T03:00:00.123456Z" });
  const parsed = parseAdminBookingQuery(new URL(`https://taxivila.com?limit=5&status=new&requestType=quote&cursor=${cursor}`));
  assert.deepEqual(parsed, { limit: 5, status: "new", requestType: "quote", cursor: { id, createdAt: "2026-12-01T03:00:00.123456Z" } });
  const invalidDate = encodeBookingCursor({ id, createdAt: "2026-02-30T03:00:00.123456Z" });
  assert.equal(parseAdminBookingQuery(new URL(`https://taxivila.com?cursor=${invalidDate}`)), null);
});

test("owner identity, ID validation, not-found and storage errors have consistent private responses", async () => {
  const api = createAdminBookingHandlers(authorize, store());
  const me = await api.me(request());
  assert.deepEqual(await me.json(), { success: true, data: { role: "owner" } });
  assert.equal(me.headers.get("vary"), "Authorization");
  assert.equal((await api.detail(request(), context("invalid"))).status, 400);
  assert.equal((await api.markViewed(request(), context("invalid"))).status, 400);
  assert.equal((await api.detail(request(), context())).status, 404);
  assert.equal((await api.markViewed(request(), context())).status, 404);
  const failed = createAdminBookingHandlers(authorize, store({ list: async () => { throw new Error("private SQL/credentials"); } }));
  const response = await failed.list(request());
  assert.equal(response.status, 503);
  assert.equal((await response.text()).includes("private SQL"), false);
});
