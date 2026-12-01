import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createOwnerAuthorizer } from "../src/features/auth/owner-auth";
import { createDeviceHandlers } from "../src/features/notifications/device-handler";
import { createNotificationWorker } from "../src/features/notifications/notification-worker";
import { createRetryHandler } from "../src/features/notifications/retry-handler";
import type { NotificationJob, NotificationStore } from "../src/features/notifications/types";

const owner = "test-owner";
const token = "fake-fcm-token-for-tests-only";
const installationId = randomUUID();
const authorize = createOwnerAuthorizer(async value => ({ uid: value === "owner" ? owner : "other" }), () => owner);
const request = (body: unknown, bearer: string | null = "owner") => new Request("https://taxivila.com/api/admin/devices", {
  method: "PUT", headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body),
});

test("device registration is owner-only, validates payload, hides token and schedules dispatch", async () => {
  let registrations = 0;
  let scheduled = 0;
  let removed = 0;
  const api = createDeviceHandlers(authorize, {
    register: async (uid, id, actualToken) => { registrations++; assert.equal(uid, owner); assert.equal(id, installationId); assert.equal(actualToken, token); return true; },
    unregister: async (uid, id) => { removed++; assert.equal(uid, owner); assert.equal(id, installationId); },
  }, () => { scheduled++; });
  const valid = { installationId, token, platform: "android" };
  assert.equal((await api.put(request(valid, null))).status, 401);
  assert.equal((await api.put(request(valid, "other"))).status, 403);
  for (const bad of [null, [], {}, { ...valid, platform: "ios" }, { ...valid, token: "bad" }, { ...valid, token: `${token}\n` }, { ...valid, installationId: "bad" }]) {
    assert.equal((await api.put(request(bad))).status, 400);
  }
  assert.equal((await api.put(request({ ...valid, token: "x".repeat(9000) }))).status, 413);
  assert.equal(registrations, 0);
  const result = await api.put(request(valid));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { success: true, data: { installationId, active: true } });
  assert.equal(registrations, 1); assert.equal(scheduled, 1);
  assert.equal((await api.remove(request(valid, null), { params: Promise.resolve({ id: installationId }) })).status, 401);
  assert.equal((await api.remove(request(valid), { params: Promise.resolve({ id: installationId }) })).status, 200);
  assert.equal(removed, 1);
});

test("device conflicts/errors never schedule or expose the FCM token", async () => {
  let scheduled = 0;
  for (const [register, expected] of [
    [async () => false, 409],
    [async () => { throw new Error(token); }, 503],
  ] as const) {
    const api = createDeviceHandlers(authorize, { register, unregister: async () => {} }, () => { scheduled++; });
    const response = await api.put(request({ installationId, token, platform: "android" }));
    assert.equal(response.status, expected);
    assert.equal((await response.text()).includes(token), false);
  }
  assert.equal(scheduled, 0);
});

const job = (requestType: "booking" | "quote" = "booking", attempts = 1): NotificationJob => ({ bookingId: randomUUID(), reference: `VILA-${requestType}`, requestType, attempts, leaseId: randomUUID() });
function fakeStore(jobs: NotificationJob[]): NotificationStore {
  return { activeDevice: async () => ({ ownerUid: owner, installationId, token }), claim: async () => jobs, sent: async () => {}, failed: async () => {}, deactivate: async () => {} };
}

test("worker defers without configuration/device, preserving attempt budgets", async () => {
  let claimed = 0;
  const store = { ...fakeStore([]), claim: async () => { claimed++; return []; } };
  const sender = { configured: () => false, send: async () => "unused" };
  assert.equal((await createNotificationWorker(store, sender, () => owner)()).deferred, "not_configured");
  assert.equal((await createNotificationWorker({ ...store, activeDevice: async () => null }, { ...sender, configured: () => true }, () => owner)()).deferred, "no_device");
  assert.equal(claimed, 0);
});

test("worker sends distinct booking/quote alerts with deep-link IDs but no customer data", async () => {
  const jobs = [job(), job("quote")];
  const saved: string[] = [];
  const worker = createNotificationWorker({ ...fakeStore(jobs), sent: async value => { saved.push(value.bookingId); } }, {
    configured: () => true,
    send: async (actualToken, message) => {
      assert.equal(actualToken, token);
      assert.equal(message.title, message.data.requestType === "booking" ? "Có yêu cầu đặt xe mới" : "Có yêu cầu báo giá mới");
      assert.equal(message.tag, `booking-${message.data.bookingId}`);
      assert.deepEqual(Object.keys(message.data).sort(), ["bookingId", "reference", "requestType", "type"]);
      return "test-message-id";
    },
  }, () => owner);
  assert.deepEqual(await worker(), { processed: 2, sent: 2, failed: 0, deferred: null });
  assert.equal(saved.length, 2);
});

test("invalid tokens deactivate the matching device, payload errors do not; backoff increases", async () => {
  for (const [rawCode, expectedCode, shouldDeactivate] of [
    ["messaging/registration-token-not-registered", "INVALID_DEVICE", true],
    ["messaging/invalid-argument", "FCM_PAYLOAD_ERROR", false],
    ["messaging/quota-exceeded", "FCM_QUOTA_EXCEEDED", false],
  ] as const) {
    let disabled = false;
    let delay = 0;
    const worker = createNotificationWorker({
      ...fakeStore([job("booking", 3)]), deactivate: async () => { disabled = true; },
      failed: async (_job, code, seconds) => { assert.equal(code, expectedCode); delay = seconds; },
    }, { configured: () => true, send: async () => { throw { code: rawCode, message: token }; } }, () => owner);
    assert.equal((await worker()).failed, 1);
    assert.equal(disabled, shouldDeactivate);
    assert.equal(delay, 240);
  }
});

test("worker waits for other sends when one database update fails", async () => {
  const jobs = [job(), job("quote")];
  let secondCompleted = false;
  const worker = createNotificationWorker({ ...fakeStore(jobs),
    sent: async value => { if (value === jobs[0]) throw new Error("DB unavailable"); secondCompleted = true; },
    failed: async value => { if (value === jobs[0]) throw new Error("DB unavailable"); },
  }, { configured: () => true, send: async () => "test-id" }, () => owner);
  const result = await worker();
  assert.equal(secondCompleted, true);
  assert.equal(result.sent, 1); assert.equal(result.failed, 1);
});

test("retry endpoint requires a configured secret before touching the queue", async () => {
  let calls = 0;
  const run = async () => { calls++; return { processed: 0 }; };
  const secret = "test-secret-".repeat(4);
  const req = (value?: string) => new Request("https://taxivila.com/api/internal/notifications/retry", { headers: value ? { Authorization: value } : {} });
  assert.equal((await createRetryHandler(() => undefined, run)(req())).status, 503);
  const handler = createRetryHandler(() => secret, run);
  assert.equal((await handler(req())).status, 401);
  assert.equal((await handler(req("Bearer wrong"))).status, 401);
  assert.equal(calls, 0);
  assert.equal((await handler(req(`Bearer ${secret}`))).status, 200);
  assert.equal(calls, 1);
});
