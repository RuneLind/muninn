-- The points of every saved summary (`src/summaries/compare/`): one row per huginn
-- document, one per bullet or short paragraph in it. Mirrored in db/init.sql.
CREATE TABLE IF NOT EXISTS summary_compares (
  collection    TEXT NOT NULL,
  doc_id        TEXT NOT NULL,
  url           TEXT,
  -- Equal for two copies of the same video; NULL when the document has no url.
  copy_key      TEXT,
  author        TEXT,
  saved_at      TIMESTAMPTZ NOT NULL,
  -- huginn's own text for it, compared for equality only.
  modified_time TEXT NOT NULL,
  points_hash   TEXT NOT NULL,
  point_count   INTEGER NOT NULL,
  -- The embedding model the points' vectors came from.
  model         TEXT NOT NULL,
  read_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (collection, doc_id)
);

CREATE TABLE IF NOT EXISTS summary_points (
  collection TEXT NOT NULL,
  doc_id     TEXT NOT NULL,
  n          INTEGER NOT NULL,
  heading    TEXT NOT NULL,
  text       TEXT NOT NULL,
  embedding  halfvec(768) NOT NULL,
  PRIMARY KEY (collection, doc_id, n),
  FOREIGN KEY (collection, doc_id) REFERENCES summary_compares (collection, doc_id) ON DELETE CASCADE
);
