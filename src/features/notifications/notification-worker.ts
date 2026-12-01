import type { NotificationJob, NotificationMessage, NotificationSender, NotificationStore } from "./types";

export function bookingNotification(job: NotificationJob): NotificationMessage {
  return {
    title: job.requestType === "quote" ? "Có yêu cầu báo giá mới" : "Có yêu cầu đặt xe mới",
    body: `Taxi VILA · ${job.reference}. Mở ứng dụng để xem chi tiết.`,
    data: { type: "booking_request", bookingId: job.bookingId, reference: job.reference, requestType: job.requestType },
    tag: `booking-${job.bookingId}`,
  };
}

export function createNotificationWorker(store: NotificationStore, sender: NotificationSender, getOwnerUid: () => string | undefined) {
  return async (reference?: string) => {
    const uid = getOwnerUid()?.trim();
    if (!uid || !sender.configured()) return { processed: 0, sent: 0, failed: 0, deferred: "not_configured" };
    const device = await store.activeDevice(uid);
    if (!device) return { processed: 0, sent: 0, failed: 0, deferred: "no_device" };
    const jobs = await store.claim(reference);
    const results = await Promise.allSettled(jobs.map(async (job) => {
      try {
        const messageId = await sender.send(device.token, bookingNotification(job));
        await store.sent(job, messageId);
        return "sent";
      } catch (error) {
        const rawCode = error && typeof error === "object" && "code" in error ? String(error.code) : "";
        let code = "FCM_ERROR";
        if (["messaging/registration-token-not-registered", "messaging/invalid-registration-token"].includes(rawCode)) {
          code = "INVALID_DEVICE";
          await store.deactivate(device);
        } else if (rawCode === "messaging/quota-exceeded") code = "FCM_QUOTA_EXCEEDED";
        else if (["messaging/authentication-error", "messaging/mismatched-credential", "messaging/third-party-auth-error"].includes(rawCode)) code = "FCM_AUTH_ERROR";
        else if (rawCode === "messaging/invalid-argument") code = "FCM_PAYLOAD_ERROR";
        await store.failed(job, code, Math.min(3600, 60 * 2 ** (job.attempts - 1)));
        return "failed";
      }
    }));
    // Wait for every send even if one DB update fails; its lease will expire.
    return {
      processed: jobs.length,
      sent: results.filter(result => result.status === "fulfilled" && result.value === "sent").length,
      failed: results.filter(result => result.status === "rejected" || result.value === "failed").length,
      deferred: null,
    };
  };
}
