CREATE TABLE owner_notification_devices (
  installation_id uuid PRIMARY KEY,
  owner_uid text NOT NULL,
  fcm_token text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT active OR fcm_token IS NOT NULL)
);
-- VILA currently has one owner and one receiving phone.
CREATE UNIQUE INDEX owner_notification_devices_active_owner_idx
  ON owner_notification_devices (owner_uid) WHERE active;

ALTER TABLE booking_notification_outbox
  ADD COLUMN lease_id uuid,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN sent_at timestamptz,
  ADD COLUMN last_error_code text,
  ADD COLUMN message_id text;
CREATE INDEX booking_notification_outbox_due_idx
  ON booking_notification_outbox (next_attempt_at)
  WHERE status <> 'sent' AND attempts < 8;
