CREATE TABLE booking_requests (
  id uuid PRIMARY KEY,
  reference text NOT NULL UNIQUE,
  idempotency_key uuid NOT NULL UNIQUE,
  payload_hash text NOT NULL,
  request_type text NOT NULL CHECK (request_type IN ('booking', 'quote')),
  full_name text NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 300),
  phone text NOT NULL CHECK (phone ~ '^0[0-9]{9}$'),
  pickup text NOT NULL CHECK (char_length(pickup) BETWEEN 1 AND 300),
  destination text NOT NULL CHECK (char_length(destination) BETWEEN 1 AND 300),
  pickup_at timestamptz NOT NULL,
  service_type text NOT NULL CHECK (service_type IN ('airport', 'local', 'province', 'other')),
  trip_type text NOT NULL CHECK (trip_type IN ('one-way', 'round-trip')),
  passengers smallint NOT NULL CHECK (passengers BETWEEN 1 AND 7),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'viewed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  viewed_at timestamptz
);
CREATE INDEX booking_requests_created_at_idx ON booking_requests (created_at DESC, id);

-- Durable intent only; the FCM sender is implemented in a later phase.
CREATE TABLE booking_notification_outbox (
  booking_id uuid PRIMARY KEY REFERENCES booking_requests(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE booking_rate_limits (
  bucket_key text PRIMARY KEY,
  window_start timestamptz NOT NULL DEFAULT now(),
  request_count integer NOT NULL DEFAULT 1 CHECK (request_count > 0)
);
