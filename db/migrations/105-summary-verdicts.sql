-- What the reader had before of each saved summary (`src/summaries/compare/`): the state of
-- its comparison, and on each point a verdict with a COPY of the older point it rests on, since
-- the older summary can be made again or get another id. A row that is `failed` with no next try is given up.
-- Mirrored in db/init.sql.
ALTER TABLE summary_compares
  ADD COLUMN IF NOT EXISTS compare_state TEXT NOT NULL DEFAULT 'waiting' CHECK (compare_state IN ('waiting', 'done', 'failed')),
  ADD COLUMN IF NOT EXISTS compare_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS compare_next_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS compare_error TEXT,
  ADD COLUMN IF NOT EXISTS compare_error_text TEXT,
  ADD COLUMN IF NOT EXISTS compared_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS compare_models TEXT[],
  ADD COLUMN IF NOT EXISTS points_counted INTEGER,
  ADD COLUMN IF NOT EXISTS points_had INTEGER,
  ADD COLUMN IF NOT EXISTS points_part INTEGER;

-- The last day's comparisons, for the daily limit. On its own: a summary's row goes and comes back.
CREATE TABLE IF NOT EXISTS summary_compare_tries (at TIMESTAMPTZ NOT NULL);

ALTER TABLE summary_points
  ADD COLUMN IF NOT EXISTS verdict TEXT CHECK (verdict IN ('had', 'part', 'new', 'opens')),
  ADD COLUMN IF NOT EXISTS news TEXT[],
  ADD COLUMN IF NOT EXISTS older_collection TEXT,
  ADD COLUMN IF NOT EXISTS older_doc_id TEXT,
  ADD COLUMN IF NOT EXISTS older_url TEXT,
  ADD COLUMN IF NOT EXISTS older_heading TEXT,
  ADD COLUMN IF NOT EXISTS older_text TEXT,
  ADD COLUMN IF NOT EXISTS older_author TEXT,
  ADD COLUMN IF NOT EXISTS older_day DATE;
