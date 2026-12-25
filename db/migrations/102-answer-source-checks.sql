-- One row for each chat answer that was checked against the wiki: its claims with
-- their marks, or why there are none (`src/db/answer-source-checks.ts`). It goes with
-- the answer, so the chat-text window takes it. Mirrored in db/init.sql.
CREATE TABLE IF NOT EXISTS answer_source_checks (
  message_id     UUID PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  question_id    UUID REFERENCES messages(id) ON DELETE SET NULL,
  earlier_id     UUID REFERENCES messages(id) ON DELETE SET NULL,
  -- Tells a deleted earlier question from an answer that had none.
  had_earlier    BOOLEAN NOT NULL DEFAULT false,
  state          TEXT NOT NULL CHECK (state IN ('done', 'failed', 'left_out')),
  reason         TEXT,
  claims         JSONB,
  model          TEXT NOT NULL,
  ms             INTEGER NOT NULL,
  claims_version INTEGER NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT answer_source_checks_claims_check CHECK ((state = 'done') = (claims IS NOT NULL)),
  CONSTRAINT answer_source_checks_reason_check CHECK ((state = 'done') = (reason IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_answer_source_checks_created ON answer_source_checks (created_at DESC);
-- Deleting a message looks up the rows that name it.
CREATE INDEX IF NOT EXISTS idx_answer_source_checks_question ON answer_source_checks (question_id) WHERE question_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_answer_source_checks_earlier ON answer_source_checks (earlier_id) WHERE earlier_id IS NOT NULL;
