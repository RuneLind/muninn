-- The fag quiz's verdicts (mimir plan muninn-fag-quiz, P2, D6): one row per
-- author, question and question hash. A re-save replaces the row in place
-- (same id, `revision` + 1, `exported_at` cleared), so the export confirm marks
-- only the revision it exported. `picked_option` is set only on a «fag must
-- decide» question, whose verdict is then `usikker` (D7, D8). Rows leave
-- through the answer retention sweep's two windows.
CREATE TABLE IF NOT EXISTS wiki_quiz_verdicts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wiki             TEXT NOT NULL,
  bank_file        TEXT NOT NULL,
  question_id      TEXT NOT NULL,
  question_hash    TEXT NOT NULL,
  verdict          TEXT NOT NULL CHECK (verdict IN ('stemmer', 'feil', 'bred', 'usikker')),
  picked_option    INTEGER CHECK (picked_option IS NULL OR picked_option >= 0),
  comment          TEXT NOT NULL DEFAULT '' CHECK (char_length(comment) <= 8000),
  author_key       TEXT NOT NULL,
  author_user_id   TEXT,
  author_oid       TEXT,
  author_nav_ident TEXT,
  author_name      TEXT NOT NULL,
  revision         INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  exported_at      TIMESTAMPTZ,
  CONSTRAINT wiki_quiz_verdicts_pick_check CHECK (picked_option IS NULL OR verdict = 'usikker'),
  CONSTRAINT wiki_quiz_verdicts_author_question_key UNIQUE (wiki, bank_file, question_id, question_hash, author_key)
);

CREATE INDEX IF NOT EXISTS idx_wiki_quiz_verdicts_wiki ON wiki_quiz_verdicts (wiki, exported_at);
