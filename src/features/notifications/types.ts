export type OwnerDevice = { installationId: string; ownerUid: string; token: string };
export type NotificationJob = {
  bookingId: string; reference: string; requestType: "booking" | "quote";
  attempts: number; leaseId: string;
};
export type NotificationMessage = {
  title: string; body: string;
  data: { type: "booking_request"; bookingId: string; reference: string; requestType: "booking" | "quote" };
  tag: string;
};
export type NotificationSender = {
  configured(): boolean;
  send(token: string, message: NotificationMessage): Promise<string>;
};
export type NotificationStore = {
  activeDevice(uid: string): Promise<OwnerDevice | null>;
  claim(reference?: string): Promise<NotificationJob[]>;
  sent(job: NotificationJob, messageId: string): Promise<void>;
  failed(job: NotificationJob, code: string, delaySeconds: number): Promise<void>;
  deactivate(device: OwnerDevice): Promise<void>;
};
export type DeviceStore = {
  register(uid: string, installationId: string, token: string): Promise<boolean>;
  unregister(uid: string, installationId: string): Promise<void>;
};
export const validInstallationId = (value: string) => /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
