-- A deleted message must not be held by the memory that came from it. The FK
-- had no ON DELETE action, so the chat-text retention delete (and any other
-- delete of a message a memory names) failed; now the memory stays and loses
-- the link, as `goals.source_message_id` does.
--
-- NOT VALID: the swap takes exclusive locks on `memories` and `messages`, so it
-- scans nothing. 098 validates in its own transaction. A lock not granted in 5 s
-- fails the migration instead of queueing the running app's queries behind it;
-- the next start tries again.
SET LOCAL lock_timeout = '5s';
ALTER TABLE memories
  DROP CONSTRAINT IF EXISTS memories_source_message_id_fkey,
  ADD CONSTRAINT memories_source_message_id_fkey
    FOREIGN KEY (source_message_id) REFERENCES messages(id) ON DELETE SET NULL NOT VALID;
