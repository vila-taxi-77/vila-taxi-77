ALTER TABLE booking_requests
  ADD COLUMN trip_status text NOT NULL DEFAULT 'new'
    CHECK (trip_status IN ('new', 'accepted', 'in_progress', 'completed', 'cancelled')),
  ADD COLUMN trip_status_updated_at timestamptz,
  ADD COLUMN accepted_at timestamptz,
  ADD COLUMN started_at timestamptz,
  ADD COLUMN completed_at timestamptz,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancellation_reason text;

-- Reading an existing request never implies accepting its trip.
UPDATE booking_requests SET trip_status_updated_at = created_at;
ALTER TABLE booking_requests
  ALTER COLUMN trip_status_updated_at SET NOT NULL,
  ALTER COLUMN trip_status_updated_at SET DEFAULT now(),
  ADD CONSTRAINT booking_cancellation_reason CHECK (
    (trip_status = 'cancelled' AND char_length(btrim(cancellation_reason)) BETWEEN 2 AND 300 AND cancellation_reason IS NOT NULL)
    OR (trip_status <> 'cancelled' AND cancellation_reason IS NULL)
  );
CREATE INDEX booking_requests_trip_status_idx ON booking_requests (trip_status, created_at DESC, id DESC);

CREATE TABLE booking_trip_events (
  id uuid PRIMARY KEY,
  booking_id uuid NOT NULL REFERENCES booking_requests(id) ON DELETE CASCADE,
  from_status text NOT NULL CHECK (from_status IN ('new', 'accepted', 'in_progress')),
  to_status text NOT NULL CHECK (to_status IN ('accepted', 'in_progress', 'completed', 'cancelled')),
  reason text CHECK (reason IS NULL OR char_length(btrim(reason)) BETWEEN 2 AND 300),
  actor_uid text NOT NULL,
  created_at timestamptz NOT NULL,
  CHECK ((to_status = 'cancelled' AND reason IS NOT NULL) OR (to_status <> 'cancelled' AND reason IS NULL))
);
CREATE INDEX booking_trip_events_booking_idx ON booking_trip_events (booking_id, created_at);
