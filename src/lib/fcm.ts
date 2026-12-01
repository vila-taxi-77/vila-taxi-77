import "server-only";
import { getMessaging } from "firebase-admin/messaging";
import { firebaseAdminConfigured, getFirebaseAdminApp } from "./firebase-admin";
import type { NotificationSender } from "@/features/notifications/types";

export const fcmSender: NotificationSender = {
  configured: firebaseAdminConfigured,
  send: (token, message) => getMessaging(getFirebaseAdminApp()).send({
    token,
    notification: { title: message.title, body: message.body },
    data: message.data,
    android: {
      priority: "high", ttl: 24 * 60 * 60 * 1000,
      notification: { channelId: "booking_requests", tag: message.tag, sound: "default" },
    },
  }),
};
