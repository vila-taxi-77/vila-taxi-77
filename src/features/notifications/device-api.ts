import "server-only";
import { after } from "next/server";
import { authorizeOwner } from "@/lib/firebase-admin";
import { getDatabasePool } from "@/lib/database";
import { NotificationRepository } from "./notification-repository";
import { createDeviceHandlers } from "./device-handler";
import { safelyRunNotifications } from "./notification-service";

export const deviceApi = createDeviceHandlers(authorizeOwner, {
  register: (uid, id, token) => new NotificationRepository(getDatabasePool()).register(uid, id, token),
  unregister: (uid, id) => new NotificationRepository(getDatabasePool()).unregister(uid, id),
}, () => after(() => safelyRunNotifications()));
