-- Where in a YouTube video each point of its summary is said (`src/summaries/compare/places.ts`):
-- the state of that work on the summary, apart from its comparison's, and the seconds on each
-- point. `none`: there is no transcript with times to look in. `failed` with no next try is given up.
-- Mirrored in db/init.sql.
ALTER TABLE summary_compares
  ADD COLUMN IF NOT EXISTS place_state TEXT NOT NULL DEFAULT 'waiting' CHECK (place_state IN ('waiting', 'done', 'none', 'failed')),
  ADD COLUMN IF NOT EXISTS place_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS place_next_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS place_error TEXT,
  ADD COLUMN IF NOT EXISTS place_error_text TEXT,
  ADD COLUMN IF NOT EXISTS placed_at TIMESTAMPTZ;

ALTER TABLE summary_points
  ADD COLUMN IF NOT EXISTS said_from INTEGER,
  ADD COLUMN IF NOT EXISTS said_to INTEGER;
