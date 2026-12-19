-- Whether a user row is the person's own text (`/usage` shows no other kind):
-- true as typed, false when the product composed it, NULL when nothing says so.
-- Rows from before this migration stay NULL. Adding it rewrites no row.
SET LOCAL lock_timeout = '5s';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS typed BOOLEAN;
