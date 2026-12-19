-- Watcher alerts held for the next digest (mimir plan muninn-alert-cadence, PR 2).
-- One row per alert. `placement` says how the digest that sent it showed it: a
-- line of its own, a part of "+N more", or a link already listed that day.
-- `message_id` is null when no digest row was stored, also on a sent row.
CREATE TABLE IF NOT EXISTS held_alerts (
  id              BIGSERIAL PRIMARY KEY,
  bot_name        TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  watcher_id      UUID REFERENCES watchers(id) ON DELETE SET NULL,
  watcher_type    TEXT NOT NULL,
  watcher_name    TEXT NOT NULL,
  alert_id        TEXT NOT NULL,
  sender          TEXT,
  subject         TEXT,
  headline        TEXT,
  url             TEXT,
  score           DOUBLE PRECISION,
  -- No CHECK: a mail alert's urgency is written by a model, and one odd value must not lose the batch.
  urgency         TEXT NOT NULL,
  body            TEXT NOT NULL,
  queued_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at      TIMESTAMPTZ,
  sent_at         TIMESTAMPTZ,
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  retry_at        TIMESTAMPTZ,
  failed_at       TIMESTAMPTZ,
  notice_attempts INTEGER NOT NULL DEFAULT 0,
  notice_done_at  TIMESTAMPTZ,
  placement       TEXT CHECK (placement IN ('line', 'more', 'repeat')),
  message_id      UUID REFERENCES messages(id) ON DELETE SET NULL,
  CONSTRAINT held_alerts_watcher_alert_key UNIQUE (watcher_id, alert_id),
  CONSTRAINT held_alerts_placement_sent_check CHECK ((placement IS NULL) = (sent_at IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_held_alerts_open ON held_alerts (bot_name, user_id, queued_at) WHERE sent_at IS NULL AND failed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_held_alerts_listed ON held_alerts (bot_name, user_id, sent_at) WHERE placement = 'line' AND url IS NOT NULL;
