import "server-only";
import { getDatabasePool } from "@/lib/database";
import { fcmSender } from "@/lib/fcm";
import { createNotificationWorker } from "./notification-worker";
import { NotificationRepository } from "./notification-repository";

const repository = () => new NotificationRepository(getDatabasePool());

export const runNotifications = createNotificationWorker({
  activeDevice: (uid) => repository().activeDevice(uid),
  claim: (reference) => repository().claim(reference),
  sent: (job, messageId) => repository().sent(job, messageId),
  failed: (job, code, delay) => repository().failed(job, code, delay),
  deactivate: (device) => repository().deactivate(device),
}, fcmSender, () => process.env.FIREBASE_OWNER_UID);

export async function safelyRunNotifications(reference?: string) {
  try { await runNotifications(reference); }
  catch { console.error("[notifications] Worker unavailable; queued requests retained"); }
}
