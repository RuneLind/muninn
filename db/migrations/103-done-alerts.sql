-- The alerts their owner has marked as done on the page for a day (`src/db/done-alerts.ts`).
-- One row names either a held alert, or one alert of a message that was sent at once, by its
-- place in it. It goes with what it names. Mirrored in db/init.sql.
CREATE TABLE IF NOT EXISTS done_alerts (
  held_id    BIGINT UNIQUE REFERENCES held_alerts(id) ON DELETE CASCADE,
  message_id UUID REFERENCES messages(id) ON DELETE CASCADE,
  place      INTEGER,
  done_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT done_alerts_message_place_key UNIQUE (message_id, place),
  CONSTRAINT done_alerts_one_kind_check CHECK ((held_id IS NULL) = (message_id IS NOT NULL) AND (message_id IS NULL) = (place IS NULL))
);
