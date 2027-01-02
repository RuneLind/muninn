-- The points of every saved summary (`src/summaries/compare/`): one row per huginn
-- document, one per bullet or short paragraph in it, and one
-- per page for when it was saved. Mirrored in db/init.sql.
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

-- When each saved page was saved: written at its first read and never changed. No
-- foreign key: it outlives the rows above, and only a delete in muninn removes it.
CREATE TABLE IF NOT EXISTS summary_saved_times (
  collection TEXT NOT NULL,
  url        TEXT NOT NULL,
  -- The document's own day, yyyy-mm-dd.
  day        TEXT NOT NULL,
  saved_at   TIMESTAMPTZ NOT NULL
);
-- Hashed: a url can be longer than an index row may be (2,704 bytes).
CREATE UNIQUE INDEX IF NOT EXISTS summary_saved_times_page ON summary_saved_times (collection, md5(url), day);
