-- The second half of 097. VALIDATE lets reads and writes through while it scans.
-- The index serves the FK: every deleted message looks up the memories naming
-- it, which scanned the table (10k memories: 5.7 s per 5 000 deleted messages,
-- 0.26 s with it). It is built last, so it blocks memory writes only for the
-- build (7 ms on those 10k rows).
SET LOCAL lock_timeout = '5s';
ALTER TABLE memories VALIDATE CONSTRAINT memories_source_message_id_fkey;
CREATE INDEX IF NOT EXISTS idx_memories_source_message ON memories (source_message_id) WHERE source_message_id IS NOT NULL;
