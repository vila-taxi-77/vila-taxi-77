import { createRetryHandler } from "@/features/notifications/retry-handler";
import { runNotifications } from "@/features/notifications/notification-service";

export const runtime = "nodejs";
export const maxDuration = 60;
export const GET = createRetryHandler(() => process.env.CRON_SECRET, () => runNotifications());
