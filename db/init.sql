-- Muninn database schema
-- Consolidated from supabase/migrations/00001-00005

-- Enable pgvector extension
CREATE EXTENSION IF NOT EXISTS vector;

-- ============================================================================
-- Users: canonical source of user identity
-- ============================================================================
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  display_name TEXT,
  platform TEXT NOT NULL DEFAULT 'web',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ
);

CREATE INDEX idx_users_platform ON users(platform);
CREATE INDEX idx_users_last_seen ON users(last_seen_at DESC);

CREATE OR REPLACE FUNCTION update_users_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW
  EXECUTE FUNCTION update_users_updated_at();

-- ============================================================================
-- Connectors: named AI connector configurations
-- ============================================================================
CREATE TABLE connectors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  description TEXT,
  connector_type TEXT NOT NULL,
  model TEXT,
  base_url TEXT,
  thinking_max_tokens INTEGER,
  timeout_ms INTEGER,
  effort TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE OR REPLACE FUNCTION update_connectors_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER connectors_updated_at
  BEFORE UPDATE ON connectors
  FOR EACH ROW
  EXECUTE FUNCTION update_connectors_updated_at();

CREATE UNIQUE INDEX idx_connectors_unique_config
  ON connectors (connector_type, COALESCE(model, ''), COALESCE(base_url, ''), COALESCE(effort, ''));

-- ============================================================================
-- Threads: isolated conversation contexts per topic
-- (must be created before messages, which has a FK reference)
-- ============================================================================
CREATE TABLE threads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  bot_name TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  connector_id UUID REFERENCES connectors(id),
  is_active BOOLEAN NOT NULL DEFAULT false,
  auto_respond_paused BOOLEAN NOT NULL DEFAULT false,
  pause_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A wiki page's Discuss thread (migration 094, Discuss v2): `kind = 'wiki'`
  -- with its wiki and a page (`rel_path`) or a trace (`trace_key`); «Start
  -- over» sets `closed_at`.
  kind TEXT NOT NULL DEFAULT 'chat',
  wiki TEXT,
  rel_path TEXT,
  trace_key TEXT,
  closed_at TIMESTAMPTZ,
  CONSTRAINT threads_kind_check CHECK (kind IN ('chat', 'wiki')),
  CONSTRAINT threads_wiki_key_check CHECK (
    kind <> 'wiki' OR (wiki IS NOT NULL AND ((rel_path IS NULL) <> (trace_key IS NULL)))
  ),
  -- A wiki thread is never the active thread (the chat pipeline refuses one).
  CONSTRAINT threads_wiki_not_active_check CHECK (NOT (kind = 'wiki' AND is_active))
);

-- Only one active thread per user+bot
CREATE UNIQUE INDEX idx_threads_active ON threads(user_id, bot_name)
  WHERE is_active = true;

-- Unique thread names per user+bot
CREATE UNIQUE INDEX idx_threads_name ON threads(user_id, bot_name, name);

CREATE INDEX idx_threads_user_bot ON threads(user_id, bot_name, updated_at DESC);

-- One live wiki thread per user, bot and page (or trace).
CREATE UNIQUE INDEX idx_threads_wiki_page ON threads (user_id, bot_name, wiki, rel_path)
  WHERE kind = 'wiki' AND closed_at IS NULL;
CREATE UNIQUE INDEX idx_threads_wiki_trace ON threads (user_id, bot_name, wiki, trace_key)
  WHERE kind = 'wiki' AND closed_at IS NULL;

CREATE OR REPLACE FUNCTION update_threads_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER threads_updated_at
  BEFORE UPDATE ON threads
  FOR EACH ROW
  EXECUTE FUNCTION update_threads_updated_at();

-- ============================================================================
-- Messages: full conversation history
-- ============================================================================
CREATE TABLE messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  bot_name TEXT NOT NULL DEFAULT 'jarvis',
  username TEXT,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'peer')),
  content TEXT NOT NULL,
  cost_usd DOUBLE PRECISION,
  duration_ms INTEGER,
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  context_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_creation_tokens INTEGER,
  source TEXT DEFAULT NULL,
  platform TEXT DEFAULT 'telegram',
  thread_id UUID REFERENCES threads(id) ON DELETE SET NULL,
  trace_id UUID,
  from_peer_id TEXT,
  -- Telegram (chat_id, message_id) of the sent assistant reply — the reaction
  -- lookup path (from migration 054-message-feedback.sql). message_id is only
  -- unique within a chat, so chat_id is stored alongside.
  telegram_chat_id BIGINT,
  telegram_message_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_messages_user_created ON messages(user_id, created_at DESC);
CREATE INDEX idx_messages_bot_user_created ON messages(bot_name, user_id, created_at DESC);
CREATE INDEX idx_messages_thread ON messages(thread_id, created_at DESC);
CREATE INDEX idx_messages_trace_id ON messages (trace_id) WHERE trace_id IS NOT NULL;
-- Platform analytics indexes (from migration 009-platform-index.sql)
CREATE INDEX idx_messages_platform ON messages (platform);
CREATE INDEX idx_messages_platform_created ON messages (platform, created_at);
-- Reaction lookup (from migration 054-message-feedback.sql): resolve a Telegram
-- (chat_id, message_id) back to the assistant messages row it belongs to.
CREATE INDEX idx_messages_telegram_msg ON messages (telegram_chat_id, telegram_message_id)
  WHERE telegram_message_id IS NOT NULL;

-- ============================================================================
-- Activity log: persisted version of the in-memory ring buffer
-- ============================================================================
CREATE TABLE activity_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type TEXT NOT NULL CHECK (type IN ('message_in', 'message_out', 'error', 'system', 'slack_channel_post')),
  user_id TEXT,
  bot_name TEXT,
  username TEXT,
  text TEXT NOT NULL,
  duration_ms INTEGER,
  cost_usd DOUBLE PRECISION,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_activity_log_created ON activity_log(created_at DESC);
CREATE INDEX idx_activity_log_user ON activity_log(user_id, bot_name, created_at DESC);

-- ============================================================================
-- Memories: searchable via full-text search + vector embeddings
-- ============================================================================
CREATE TABLE memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  bot_name TEXT NOT NULL DEFAULT 'jarvis',
  content TEXT NOT NULL,
  summary TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT '{}',
  search_vector TSVECTOR,
  embedding vector(384),
  source_message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  scope TEXT NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal', 'shared')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_memories_search ON memories USING GIN(search_vector);
CREATE INDEX idx_memories_user ON memories(user_id, created_at DESC);
CREATE INDEX idx_memories_bot_user ON memories(bot_name, user_id, created_at DESC);
CREATE INDEX idx_memories_embedding ON memories USING hnsw (embedding vector_cosine_ops);
CREATE INDEX idx_memories_bot_shared ON memories(bot_name, created_at DESC)
  WHERE scope = 'shared';
-- Serves the FK to messages: a deleted message looks up the memories naming it (migration 098).
CREATE INDEX idx_memories_source_message ON memories (source_message_id) WHERE source_message_id IS NOT NULL;

-- Trigger to auto-update search_vector on insert/update
CREATE OR REPLACE FUNCTION memories_search_vector_update() RETURNS trigger AS $$
BEGIN
  NEW.search_vector :=
    to_tsvector('english', NEW.summary || ' ' || NEW.content || ' ' || array_to_string(NEW.tags, ' '));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER memories_search_vector_trigger
  BEFORE INSERT OR UPDATE ON memories
  FOR EACH ROW
  EXECUTE FUNCTION memories_search_vector_update();

-- ============================================================================
-- Goals: tracking user goals, commitments, and deadlines
-- ============================================================================
CREATE TABLE goals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  bot_name TEXT NOT NULL DEFAULT 'jarvis',
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  deadline TIMESTAMPTZ,
  tags TEXT[] DEFAULT '{}',
  source_message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  platform TEXT DEFAULT 'telegram',
  last_checked_at TIMESTAMPTZ,
  reminder_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION update_goals_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER goals_updated_at
  BEFORE UPDATE ON goals
  FOR EACH ROW
  EXECUTE FUNCTION update_goals_updated_at();

CREATE INDEX idx_goals_user_status ON goals (user_id, status);
CREATE INDEX idx_goals_bot_user_status ON goals (bot_name, user_id, status);
CREATE INDEX idx_goals_active_deadline ON goals (deadline)
  WHERE status = 'active' AND deadline IS NOT NULL;
CREATE INDEX idx_goals_active_last_checked ON goals (last_checked_at)
  WHERE status = 'active';

-- ============================================================================
-- Scheduled tasks: cron-style or interval-based recurring tasks
-- ============================================================================
CREATE TABLE scheduled_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  bot_name TEXT NOT NULL DEFAULT 'jarvis',
  title TEXT NOT NULL,
  task_type TEXT NOT NULL CHECK (task_type IN ('reminder', 'briefing', 'custom')),
  prompt TEXT,
  schedule_hour INT NOT NULL CHECK (schedule_hour >= 0 AND schedule_hour <= 23),
  schedule_minute INT NOT NULL DEFAULT 0 CHECK (schedule_minute >= 0 AND schedule_minute <= 59),
  schedule_days INT[] DEFAULT NULL,
  schedule_interval_ms BIGINT DEFAULT NULL,
  timezone TEXT NOT NULL DEFAULT 'Europe/Oslo',
  platform TEXT DEFAULT 'telegram',
  enabled BOOLEAN NOT NULL DEFAULT true,
  last_run_at TIMESTAMPTZ,
  next_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION update_scheduled_tasks_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER scheduled_tasks_updated_at
  BEFORE UPDATE ON scheduled_tasks
  FOR EACH ROW
  EXECUTE FUNCTION update_scheduled_tasks_updated_at();

CREATE INDEX idx_scheduled_tasks_due ON scheduled_tasks (enabled, next_run_at)
  WHERE enabled = true;
CREATE INDEX idx_scheduled_tasks_bot_due ON scheduled_tasks (bot_name, enabled, next_run_at)
  WHERE enabled = true;
CREATE INDEX idx_scheduled_tasks_user ON scheduled_tasks (user_id, enabled);

-- ============================================================================
-- Haiku usage: token tracking for async background calls
-- ============================================================================
CREATE TABLE haiku_usage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL, -- 'memory', 'goals', 'schedule', 'task', 'briefing', 'reminder', 'checkin'
  bot_name TEXT,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  trace_id UUID -- request trace that produced this call (NULL when no telemetry threaded); migration 060
);

CREATE INDEX idx_haiku_usage_created ON haiku_usage(created_at DESC);

-- ============================================================================
-- Watchers: registered background monitors (email, calendar, etc.)
-- ============================================================================
CREATE TABLE watchers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  bot_name TEXT NOT NULL DEFAULT 'jarvis',
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('email', 'calendar', 'github', 'news', 'goal', 'x', 'anthropic', 'wiki-gardener', 'wiki-linter', 'wiki-committer', 'consolidation-gardener', 'youtube-discovery')),
  config JSONB NOT NULL DEFAULT '{}',
  interval_ms INTEGER NOT NULL DEFAULT 300000,  -- 5 min default
  enabled BOOLEAN NOT NULL DEFAULT true,
  last_run_at TIMESTAMPTZ,
  -- Advances ONLY when a checker completed a trustworthy run. Unlike last_run_at
  -- it is not moved by quiet-hours skips or failures, so a checker can bound its
  -- query window on it without a skipped tick dropping that window's work.
  -- NULL = never succeeded; readers fall back to their unbounded behaviour.
  last_success_at TIMESTAMPTZ,
  last_notified_ids JSONB DEFAULT '[]',
  force_next_run BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION update_watchers_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER watchers_updated_at
  BEFORE UPDATE ON watchers
  FOR EACH ROW
  EXECUTE FUNCTION update_watchers_updated_at();

CREATE INDEX idx_watchers_due ON watchers (enabled, last_run_at)
  WHERE enabled = true;
CREATE INDEX idx_watchers_bot_due ON watchers (bot_name, enabled, last_run_at)
  WHERE enabled = true;
CREATE INDEX idx_watchers_user ON watchers (user_id, enabled);

-- ============================================================================
-- Watcher snapshots: large per-watcher baseline SETs (anthropic Tier-2 diff).
-- Stores the ~1753-URL llms.txt doc set + blog slug sets the Tier-2 diff
-- compares against each run — NOT in last_notified_ids (400-cap, shared with
-- Tier-1 dedup) and NOT in config (updateWatcher overwrites the whole blob).
-- ⚠️ Mirror of db/migrations/046-watcher-snapshots.sql: identical column order +
-- PK + FK or schema-drift.test.ts reds.
-- ============================================================================
CREATE TABLE watcher_snapshots (
  watcher_id UUID NOT NULL REFERENCES watchers(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  value      JSONB NOT NULL DEFAULT '[]',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (watcher_id, key)
);

-- ============================================================================
-- Summary candidates: the Candidates → Summaries inbox (Claude Learning Center).
-- The anthropic watcher (config.captureCandidates) persists each gated candidate
-- here — a ranked, pre-annotated reading queue surfaced on /summaries. status walks
-- new → summarizing → summarized | dismissed | error; doc_id links the resulting
-- anthropic-summaries doc once summarized. watcher_id is ON DELETE SET NULL
-- (provenance, not ownership). ⚠️ Mirror of db/migrations/047-summary-candidates.sql:
-- identical column order + constraints + index or schema-drift.test.ts reds.
-- ============================================================================
CREATE TABLE summary_candidates (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source        TEXT NOT NULL,
  url           TEXT NOT NULL,
  title         TEXT NOT NULL,
  candidate_src TEXT,
  score         REAL NOT NULL,
  why           TEXT,
  status        TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'summarizing', 'summarized', 'dismissed', 'error')),
  doc_id        TEXT,
  source_doc_id TEXT,
  -- Capture-time classification (mirror of migrations 049 + 063). Keep the CHECK
  -- value-set order identical to the migrations so schema-drift.test.ts's
  -- constraintdef diff matches ('x-link' appended last by migration 063).
  kind          TEXT CHECK (kind IN ('commit', 'release', 'doc', 'blog', 'x-post', 'x-link')),
  -- X author transparency (mirror of migration 050). `author` = normalized (lowercased,
  -- bare) handle = huginn author-scores key; `author_score` = capture-time ranking
  -- snapshot (0–1). Both nullable (anthropic rows, unknown handles, unavailable file).
  author        TEXT,
  author_score  REAL,
  -- Why a dismissed row was dismissed (mirror of migration 051): 'manual' (human
  -- clicked Dismiss), 'expired' (auto-dismissed stale by expireStaleCandidates),
  -- NULL (pre-051 dismissals = unknown). Plain nullable TEXT (no CHECK); the
  -- calibration aggregation excludes 'expired'/NULL from the acceptance denominator.
  dismissed_reason TEXT,
  watcher_id    UUID REFERENCES watchers(id) ON DELETE SET NULL,
  bot_name      TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source, url)
);

CREATE INDEX idx_summary_candidates_status ON summary_candidates (status, score DESC);

-- ============================================================================
-- X link amplifiers: cross-run pointer votes per destination (hype-dedup step 2b).
-- Each pointer tweet at an external destination records one vote; a destination
-- earns a candidate row only once `captureAmplifyMin` DISTINCT POINTER authors have
-- voted, admitted FROM the best recorded pointer member. `pointer = FALSE` rows are
-- long-form posts carrying the same URL — observability only, never counted toward
-- the threshold and never the representative. The score/title/why/doc columns exist
-- because earlier wave members are consumed in earlier runs, so the top-scoring
-- member is unrecoverable without them. ⚠️ Mirror of
-- db/migrations/067-x-link-amplifiers.sql: identical columns + constraints + index
-- or schema-drift.test.ts reds.
-- ============================================================================
CREATE TABLE x_link_amplifiers (
  url_key         TEXT NOT NULL,
  author          TEXT NOT NULL,
  pointer         BOOLEAN NOT NULL DEFAULT TRUE,
  tweet_permalink TEXT,
  source_doc_id   TEXT,
  score           REAL,
  title           TEXT,
  why             TEXT,
  first_seen      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (url_key, author)
);

CREATE INDEX idx_x_link_amplifiers_first_seen ON x_link_amplifiers (first_seen);

-- ============================================================================
-- User settings: quiet hours, timezone preferences
-- ============================================================================
CREATE TABLE user_settings (
  user_id TEXT PRIMARY KEY,
  quiet_start INTEGER CHECK (quiet_start >= 0 AND quiet_start <= 23),
  quiet_end INTEGER CHECK (quiet_end >= 0 AND quiet_end <= 23),
  timezone TEXT NOT NULL DEFAULT 'Europe/Oslo',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION update_user_settings_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER user_settings_updated_at
  BEFORE UPDATE ON user_settings
  FOR EACH ROW
  EXECUTE FUNCTION update_user_settings_updated_at();

-- ============================================================================
-- Chat preferences: per-user, per-bot preferences (connector selection)
-- ============================================================================
CREATE TABLE chat_preferences (
  user_id TEXT NOT NULL,
  bot_name TEXT NOT NULL,
  preferred_connector_id UUID REFERENCES connectors(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, bot_name)
);

CREATE OR REPLACE FUNCTION update_chat_preferences_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER chat_preferences_updated_at
  BEFORE UPDATE ON chat_preferences
  FOR EACH ROW
  EXECUTE FUNCTION update_chat_preferences_updated_at();

-- ============================================================================
-- Bot default user: single source of truth for plugin + chat page
-- ============================================================================
CREATE TABLE bot_default_user (
  bot_name TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- Role overrides: DB-backed overrides for the process-wide role assignments
-- that are otherwise env-only (SUMMARIZER_BOT, RESEARCH_BOT, HAIKU_BACKEND).
-- Edited from the /models dashboard page; beat the matching env var at
-- resolution time. HOT — the resolvers read an in-memory snapshot
-- (src/db/role-overrides.ts) refreshed on every write, so changes take effect
-- without a restart. One row per role. Mirror of
-- db/migrations/059-role-overrides.sql.
-- ============================================================================
CREATE TABLE role_overrides (
  role       TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- Interest profiles: a persistent, periodically-refreshed distillation of what
-- a user cares about following/reading, derived from their active goals +
-- recent memories by a cheap Haiku call (src/profile/generator.ts). Templated
-- into the watcher gate/capture prompts so proactive alerts rank against the
-- user's OWN interests, augmenting (never replacing) the hardcoded baseline.
-- One row per (user, bot). Mirror of db/migrations/055-interest-profiles.sql.
-- ============================================================================
CREATE TABLE interest_profiles (
  user_id      TEXT NOT NULL,
  bot_name     TEXT NOT NULL,
  profile      TEXT NOT NULL,
  derived_from JSONB NOT NULL DEFAULT '{}',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, bot_name)
);

-- ============================================================================
-- Peer-reply correlation: maps an outbound (bot, peer) to the originating
-- thread so an inbound reply routes back there instead of the default
-- peer:<ns>/<name> bucket. Durable so it survives muninn restarts + long peer
-- delays. No FK on thread_id — the router validates + lazily clears stale rows.
-- ============================================================================
CREATE TABLE peer_thread_correlation (
  bot_name   TEXT        NOT NULL,
  peer_id    TEXT        NOT NULL,
  thread_id  UUID        NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_name, peer_id)
);

CREATE INDEX idx_peer_thread_correlation_expires
  ON peer_thread_correlation (expires_at);

-- ============================================================================
-- Precise peer-reply correlation via opaque minted tokens. An initiating
-- outbound mints a fresh correlation_id, sends it on the wire, and stores
-- token → originating thread here; the peer's reply echoes the token and the
-- router resolves it to the exact thread (no last-write-wins collision).
-- Primary path; peer_thread_correlation above stays as the (bot, peer) un-echoed
-- fallback. Grows one row per outbound, so it has its own expires_at sweep
-- (cleanup runs opportunistically on insert). No FK on thread_id — the router
-- validates + lazily clears stale rows.
-- ============================================================================
CREATE TABLE peer_correlation_tokens (
  bot_name       TEXT        NOT NULL,
  correlation_id TEXT        NOT NULL,
  thread_id      UUID        NOT NULL,
  expires_at     TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_name, correlation_id)
);

CREATE INDEX idx_peer_correlation_tokens_expires
  ON peer_correlation_tokens (expires_at);

-- ============================================================================
-- Traces: observability spans for request tracing
-- ============================================================================
CREATE TABLE traces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trace_id UUID NOT NULL,
  parent_id UUID,  -- no FK: spans are inserted fire-and-forget, child may arrive before parent
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'span',  -- 'root' | 'span' | 'event'
  status TEXT NOT NULL DEFAULT 'ok',   -- 'ok' | 'error'
  bot_name TEXT,
  user_id TEXT,
  username TEXT,
  platform TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  duration_ms INTEGER,
  attributes JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_traces_trace_id ON traces (trace_id, started_at);
CREATE INDEX idx_traces_root ON traces (started_at DESC) WHERE parent_id IS NULL;
CREATE INDEX idx_traces_bot ON traces (bot_name, started_at DESC) WHERE parent_id IS NULL;
-- The retention cleanup's batched delete walks this, oldest first (migration 083).
CREATE INDEX idx_traces_created ON traces (created_at);
-- `/agents` Recently finished reads the stamped spans (migration 087).
CREATE INDEX idx_traces_agent_run ON traces (started_at DESC) WHERE attributes ? 'agentKind';

-- ============================================================================
-- Prompt snapshots: full system + user prompts per trace PASS, for inspection.
-- No FK on trace_id — a chat snapshot is swept sooner than its trace (3d vs 7d)
-- and a CAPTURE snapshot outlives it (90d), so either side may be gone first.
--
-- One row per (trace_id, pass): a YouTube dense-scan capture runs the capture
-- seam twice under one root — `claude:select` then `claude` — and a key on
-- trace_id alone let the first pass win the trace. `kind` is what splits the two
-- retentions ('chat' | 'capture'); `source_url` is the capture's own address,
-- which is how GET /api/summaries/prompt finds a prompt whose trace is long gone.
-- ============================================================================
CREATE TABLE prompt_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trace_id UUID NOT NULL,
  system_prompt TEXT NOT NULL,
  user_prompt TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  pass TEXT NOT NULL DEFAULT '',
  -- CHECKed because both readers split on the VALUE, not on a type: the sweeper's
  -- second branch is `kind <> 'capture'` and the by-url lookup's predicate is
  -- `kind = 'capture'`, so a row spelled 'Capture' is swept on the 3-day chat
  -- window AND unreachable by url, silently. Added by migration 076.
  kind TEXT NOT NULL DEFAULT 'chat' CONSTRAINT prompt_snapshots_kind_check CHECK (kind IN ('chat', 'capture')),
  source_url TEXT
);

CREATE UNIQUE INDEX idx_prompt_snapshots_trace_pass ON prompt_snapshots (trace_id, pass);
CREATE INDEX idx_prompt_snapshots_created ON prompt_snapshots (created_at DESC);
-- PARTIAL, on the kind it serves: chat rows carry no source_url.
CREATE INDEX idx_prompt_snapshots_capture_url
  ON prompt_snapshots (source_url, created_at DESC)
  WHERE kind = 'capture';

-- ============================================================================
-- Spec-driven dev loop: control/state plane for the closed ATDD loop.
-- dev_runs is the run aggregate (born at research-thread creation, spans the
-- whole arc); dev_run_handoffs is one row per outbound build|test|orchestrate
-- handoff. dev_runs.status is a DERIVED rollup (computeRunStatus) of the
-- handoff rows. See db/migrations/041-dev-runs.sql for the full rationale.
-- ============================================================================
CREATE TABLE dev_runs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_name          TEXT NOT NULL,
  user_id           TEXT NOT NULL,
  thread_id         UUID,
  issue_key         TEXT NOT NULL,
  analysis_trace_id TEXT,
  spec_path         TEXT,
  e2e_spec_path     TEXT,
  workplan_path     TEXT,
  status            TEXT NOT NULL DEFAULT 'analyzing',
  research_stage    TEXT,
  -- Phase 6b: count of autonomous re-engage-on-red attempts; capped by
  -- claimForReengage so a red → re-engage → red cycle terminates (see
  -- db/migrations/042-dev-run-reengage-count.sql).
  reengage_count    INTEGER NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX dev_runs_identity_idx ON dev_runs (bot_name, user_id, issue_key);
CREATE INDEX dev_runs_thread_idx ON dev_runs (thread_id);

CREATE TABLE dev_run_handoffs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id            UUID NOT NULL REFERENCES dev_runs(id) ON DELETE CASCADE,
  peer_name         TEXT NOT NULL,
  peer_id           TEXT,
  role              TEXT NOT NULL,
  correlation_token TEXT,
  status            TEXT NOT NULL DEFAULT 'sent',
  last_message      TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX dev_run_handoffs_lookup_idx ON dev_run_handoffs (run_id, peer_name);

-- Phase A (progress tracking): append-only timeline of NON-TERMINAL progress
-- notes a peer emits while it works (discovery|decision|blocker|milestone). A
-- note never recomputes status / touches the green gate / reopens a terminal run
-- — its only handoff side-effect is a guarded sent → working bump. See
-- db/migrations/043-dev-run-events.sql for the full rationale.
CREATE TABLE dev_run_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id      UUID NOT NULL REFERENCES dev_runs(id) ON DELETE CASCADE,
  peer_name   TEXT NOT NULL,
  role        TEXT,
  kind        TEXT NOT NULL,
  text        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_dev_run_events_run ON dev_run_events (run_id, created_at);

-- ============================================================================
-- Retrieval signals (PR2): durable ledgers for signals that were previously
-- generated-then-discarded. See db/migrations/052-retrieval-signals.sql for the
-- full rationale. ⚠️ Mirror: both tables must match that migration byte-for-byte
-- or src/db/schema-drift.test.ts reds.
-- ============================================================================

-- Presented Research sources, one row per (answer × source). `cited` = the answer
-- referenced this source via an inline [n] marker.
CREATE TABLE research_citations (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_name    TEXT,
  user_id     TEXT,
  trace_id    UUID,
  question    TEXT,
  doc_id      TEXT NOT NULL,
  collection  TEXT NOT NULL,
  url         TEXT,
  title       TEXT,
  relevance   REAL,
  cited       BOOLEAN NOT NULL,
  -- The chat thread whose `research_knowledge` tool call retrieved this source.
  -- NULL on every /research-ask row (that flow has no thread) — see migration 071.
  thread_id   UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_research_citations_created ON research_citations (created_at DESC);
CREATE INDEX idx_research_citations_cited ON research_citations (cited, created_at DESC);
CREATE INDEX idx_research_citations_thread ON research_citations (thread_id, created_at DESC);

-- Harvested per-sub-question search quality. `span_id` is the source `traces.id`
-- and the idempotency key for the hourly harvest.
CREATE TABLE search_signals (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  span_id         UUID NOT NULL UNIQUE,
  trace_id        UUID,
  bot_name        TEXT,
  query           TEXT,
  collections     JSONB,
  result_count    INTEGER NOT NULL DEFAULT 0,
  best_score      REAL,
  low_confidence  BOOLEAN NOT NULL DEFAULT false,
  no_hits         BOOLEAN NOT NULL DEFAULT false,
  rescue_fired    BOOLEAN NOT NULL DEFAULT false,
  rescue_verdict  TEXT,
  rescue_retries  INTEGER,
  span_started_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_search_signals_lowconf ON search_signals (low_confidence, created_at DESC);

-- ============================================================================
-- Message feedback: per-assistant-message response-quality signal
-- (from migration 054-message-feedback.sql). Telegram reactions + web 👍/👎.
-- ============================================================================
CREATE TABLE message_feedback (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id  UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL,
  bot_name    TEXT,
  platform    TEXT,
  source      TEXT NOT NULL CHECK (source IN ('telegram_reaction', 'web')),
  value       SMALLINT NOT NULL CHECK (value IN (-1, 1)),
  raw         TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id, user_id, source)
);

CREATE INDEX idx_message_feedback_message ON message_feedback (message_id);

CREATE OR REPLACE FUNCTION update_message_feedback_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER message_feedback_updated_at
  BEFORE UPDATE ON message_feedback
  FOR EACH ROW
  EXECUTE FUNCTION update_message_feedback_updated_at();

-- ============================================================================
-- Wiki-gardener proposals: drafted knowledge-wiki pages awaiting review
-- (from migration 057-wiki-proposals.sql).
-- ============================================================================
CREATE TABLE wiki_proposals (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_name      TEXT NOT NULL,
  topic_key     TEXT NOT NULL,           -- stable slug for dedup across runs
  kind          TEXT NOT NULL,           -- concept | entity | source | synthesis | lint | stale-check
  mode          TEXT NOT NULL,           -- create | update
  target_path   TEXT NOT NULL,           -- wiki-relative, e.g. concepts/Context Compaction.md
  base_hash     TEXT,                    -- sha256 of target file at draft time (update mode)
  draft         TEXT NOT NULL,           -- full file body incl. frontmatter
  source_docs   JSONB NOT NULL,          -- [{collection, docId, title, url}]
  rationale     TEXT,
  contained_links JSONB,                 -- {delinked: [..]} — body wikilinks de-linked at persist time (migration 061)
  related_pages JSONB,                   -- [{title, relPath?}] — related existing pages for apply-time See-also wiring (migration 062)
  wiki_name     TEXT,                    -- consolidation gardener: keys a row to a standalone wiki (NULL = legacy bot-keyed) (migration 065)
  group_key     TEXT,                    -- lint fixes: the id the rows of ONE finding share (NULL = single-row proposal) (migration 077)
  lint_meta     JSONB,                   -- lint fixes: {seededBy, findingRelPath} — the seeder and the page the finding was filed against (migration 078)
  stale_meta    JSONB,                   -- Stale check fixes: {changed, edits, supersedes} (migration 086)
  auto_meta     JSONB,                   -- added with no click: {addedAt, hashes, undo}; a draft that could not be: {held} (migration 101)
  status        TEXT NOT NULL DEFAULT 'draft',  -- draft|approved|applied|rejected|stale|error
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at   TIMESTAMPTZ
);

CREATE INDEX ON wiki_proposals (bot_name, status);
CREATE UNIQUE INDEX wiki_proposals_wiki_topic_live_idx
  ON wiki_proposals (COALESCE(wiki_name, bot_name), topic_key) WHERE status IN ('draft', 'approved');
CREATE INDEX wiki_proposals_group_key_idx
  ON wiki_proposals (group_key) WHERE group_key IS NOT NULL;

-- Which Accept or Dismiss of a gardener group holds it, across processes
-- (migration 093): claimed by insert or by taking an expired lease, renewed
-- while the verb runs, deleted by token when it ends.
CREATE TABLE wiki_proposal_group_leases (
  scope       TEXT NOT NULL,           -- COALESCE(wiki_name, bot_name) of the group's rows
  group_key   TEXT NOT NULL,
  token       UUID NOT NULL,
  verb        TEXT NOT NULL,           -- accept | dismiss | self-heal
  expires_at  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (scope, group_key)
);

-- ============================================================================
-- Source-drafter attempt ledger: why a captured doc has no wiki page.
-- One row per (bot, collection, doc), latest attempt wins. Mirrors
-- db/migrations/068-source-draft-attempts.sql: identical columns + constraints
-- + index, or schema-drift.test.ts reds.
-- ============================================================================
CREATE TABLE source_draft_attempts (
  bot_name       TEXT NOT NULL,
  collection     TEXT NOT NULL,
  doc_id         TEXT NOT NULL,
  outcome        TEXT NOT NULL,           -- drafted | covered | skipped | error
  degraded       BOOLEAN NOT NULL DEFAULT FALSE,
  reason         TEXT,
  title          TEXT,
  colliding_path TEXT,                    -- existing page that blocked the draft
  proposal_id    UUID,                    -- set on `drafted` (deliberately no FK)
  trigger_source TEXT NOT NULL DEFAULT 'capture',  -- capture | run-now | backlog | doc | redraft
  attempted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_name, collection, doc_id)
);

CREATE INDEX idx_source_draft_attempts_attempted_at
  ON source_draft_attempts (attempted_at DESC);

-- ============================================================================
-- Jira composer drafts: raw material, the retrieved hit set, and the task.
-- The hit set is stored so a regenerate (`excludeDocIds`) reuses it instead of
-- re-retrieving nondeterministically; the markdown is stored because after the
-- Jira paste it exists nowhere else. Mirrors
-- db/migrations/070-jira-drafts.sql: identical columns + constraints + index,
-- or schema-drift.test.ts reds.
-- ============================================================================
CREATE TABLE jira_drafts (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_name           TEXT NOT NULL,
  template           TEXT NOT NULL,          -- bug | story | task | spike | per-bot id
  depth              TEXT NOT NULL,          -- ingen | skisse | full
  notes              TEXT NOT NULL,
  extra              TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL DEFAULT 'generating',  -- generating | ready | failed
  markdown           TEXT,
  citations          JSONB NOT NULL DEFAULT '[]'::jsonb,  -- JiraCitation[] @ maxSources 24
  exclude_doc_ids    JSONB NOT NULL DEFAULT '[]'::jsonb,  -- doc ids toggled OFF
  key_verdicts       JSONB NOT NULL DEFAULT '[]'::jsonb,  -- JiraKeyVerdict[]
  markdown_flags     JSONB NOT NULL DEFAULT '[]'::jsonb,  -- JiraMarkdownFlag[]
  retrieval_coverage TEXT,                   -- answer | no_hits | low_confidence | unreachable, as RETRIEVAL found it (written once)
  retrieval_question TEXT NOT NULL DEFAULT '',
  error              TEXT,
  -- Where the draft came from: 'notes' (pasted raw material) | 'thread' (a turn
  -- in a chat thread). See migration 071.
  source             TEXT NOT NULL DEFAULT 'notes',
  thread_id          UUID,        -- the chat thread, on source = 'thread'
  message_id         UUID,        -- the assistant message that IS the draft
  -- When the reader pressed «Lagre» on the chat card. Null ⇒ never saved. Not
  -- `updated_at` (the runner moves that on every write) and not `status` (that
  -- is about the generation). See migration 072.
  saved_at           TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_jira_drafts_created_at
  ON jira_drafts (created_at DESC);

-- The chat card's listing: every draft on one thread, served OLDEST first —
-- `listJiraDraftsForThread` is `ORDER BY created_at ASC`, which this index serves
-- by a backward scan (`GET /api/jira/drafts?thread=<id>`, hit on every thread
-- load + response_meta).
CREATE INDEX idx_jira_drafts_thread
  ON jira_drafts (thread_id, created_at DESC);

-- ============================================================================
-- User identities: the Entra → users.id link (MUNINN_AUTH=entra)
-- ============================================================================
-- Keyed on (provider, tenant, oid) because `oid` is the only claim immutable for
-- a person within a tenant — a NAVident is RE-ISSUED, so keying on it would
-- eventually resolve two humans to one account. `tenant` is provenance from
-- MUNINN_TENANT, never compared against the token's `tid`. `nav_ident` and
-- `display_name` are mutable and refreshed on every login.
-- Rationale: src/db/user-identities.ts. Mirror of migration 073.
CREATE TABLE user_identities (
  provider      TEXT NOT NULL,
  tenant        TEXT NOT NULL,
  oid           TEXT NOT NULL,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nav_ident     TEXT,
  display_name  TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, tenant, oid)
);

CREATE INDEX idx_user_identities_user_id
  ON user_identities (user_id);

-- ============================================================================
-- Summary fact-checks: the saved result of a /summaries doc-panel fact check
-- ============================================================================
-- One row per document, keyed by huginn's doc id (stable across a re-run).
-- `body_sha256` hashes the checked summary text, for the "stale" pill.
-- Rationale: src/db/summary-factchecks.ts. Mirror of migration 079.
CREATE TABLE summary_factchecks (
  collection   TEXT NOT NULL,
  doc_id       TEXT NOT NULL,
  url          TEXT,
  body_sha256  TEXT NOT NULL,
  answer       TEXT NOT NULL,
  claims       JSONB NOT NULL DEFAULT '[]'::jsonb,
  bot_name     TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Migration 081: the transcript check over this row's claims; NULLed by a web re-check.
  transcript_claims JSONB,
  transcript_sha256 TEXT,
  -- Set by the doc panel's Integrate apply, cleared by a re-check (migration 080).
  applied_at   TIMESTAMPTZ,
  PRIMARY KEY (collection, doc_id)
);

-- ============================================================================
-- Answer cards: one row per version of an answer to a wiki <Question> (migration 082)
-- ============================================================================
CREATE TABLE wiki_answers (
  answer_id        UUID NOT NULL,
  version          INTEGER NOT NULL CHECK (version >= 1),
  wiki             TEXT NOT NULL,
  rel_path         TEXT NOT NULL,
  question_id      TEXT NOT NULL,
  author_user_id   TEXT,
  author_oid       TEXT,
  author_nav_ident TEXT,
  author_name      TEXT NOT NULL,
  choice           TEXT,
  body             TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 8000),
  question_hash    TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Set by the copy-out (PR 4) and an admin redact (PR 5); nothing else updates a row.
  exported_at      TIMESTAMPTZ,
  redacted_at      TIMESTAMPTZ,
  PRIMARY KEY (answer_id, version)
);

CREATE INDEX idx_wiki_answers_page ON wiki_answers (wiki, rel_path, question_id);

-- ============================================================================
-- Fag quiz verdicts: one row per author, question and question hash (migration 096).
-- A re-save replaces the row (revision + 1, exported_at cleared).
-- ============================================================================
CREATE TABLE wiki_quiz_verdicts (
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

CREATE INDEX idx_wiki_quiz_verdicts_wiki ON wiki_quiz_verdicts (wiki, exported_at);

-- ============================================================================
-- Stale check verdicts: one row per verdict on a status line or passage (migration 085)
-- ============================================================================
CREATE TABLE wiki_stale_verdicts (
  id          BIGSERIAL PRIMARY KEY,
  wiki        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('status-line', 'passage', 'fixed')),
  page        TEXT NOT NULL,
  key_hash    TEXT NOT NULL,
  verdict     TEXT NOT NULL CHECK (verdict IN ('stale', 'unsure', 'true', 'not-status', 'fixed')),
  reason      TEXT NOT NULL DEFAULT '',
  edit        JSONB,
  checked_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  checked_by  TEXT NOT NULL,
  UNIQUE (wiki, kind, key_hash)
);

CREATE INDEX idx_wiki_stale_verdicts_checked ON wiki_stale_verdicts (checked_at);

-- ============================================================================
-- YouTube discovery: the Discover page's stored runs and hits (migration 088).
-- A video's state and details are per video: written to every hit row of that id.
-- ============================================================================
CREATE TABLE youtube_discover_runs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seed_source   TEXT NOT NULL DEFAULT 'youtube',
  seed_doc_id   TEXT NOT NULL,
  seed_title    TEXT NOT NULL,
  seed_video_id TEXT,
  seed_category TEXT,
  seed_date     TEXT,
  queries       JSONB NOT NULL DEFAULT '[]'::jsonb,
  searched      INTEGER NOT NULL DEFAULT 0,
  known         INTEGER NOT NULL DEFAULT 0,
  origin        TEXT NOT NULL CHECK (origin IN ('reader', 'page', 'watcher')),
  bot_name      TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Migration 092: how many of this shelf's yt-dlp searches failed; 0 = none. A search that found nothing is a success.
  failed        INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_youtube_discover_runs_seed ON youtube_discover_runs (seed_source, seed_doc_id, created_at DESC);

CREATE TABLE youtube_discover_hits (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id        UUID NOT NULL REFERENCES youtube_discover_runs(id) ON DELETE CASCADE,
  video_id      TEXT NOT NULL,
  title         TEXT NOT NULL,
  channel       TEXT,
  duration_sec  INTEGER,
  view_count    BIGINT,
  score         REAL NOT NULL,
  why           TEXT,
  query         TEXT,
  rank          INTEGER NOT NULL,
  state         TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'later', 'dismissed', 'queued')),
  details       JSONB,
  details_at    TIMESTAMPTZ,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, video_id)
);

CREATE INDEX idx_youtube_discover_hits_video ON youtube_discover_hits (video_id);
CREATE INDEX idx_youtube_discover_hits_known ON youtube_discover_hits (video_id) WHERE state IN ('dismissed', 'queued');

-- ============================================================================
-- Discuss's wiki agent: one row per turn of a discussion about a wiki page
-- (migration 090, plan muninn-wiki-discuss D7). `id` is the turn id P4 names.
-- ============================================================================
CREATE TABLE wiki_discuss_turns (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  discussion_id  UUID NOT NULL,
  seq            INTEGER NOT NULL,
  wiki           TEXT NOT NULL,
  rel_path       TEXT,
  page_hash      TEXT,
  selection      TEXT,
  question       TEXT NOT NULL,
  location       JSONB,
  answer         TEXT NOT NULL DEFAULT '',
  end_state      TEXT NOT NULL DEFAULT 'running' CHECK (end_state IN ('running', 'done', 'error', 'timeout', 'abandoned')),
  error          TEXT,
  reader_left    BOOLEAN NOT NULL DEFAULT false,
  bot_name       TEXT NOT NULL,
  connector      TEXT NOT NULL,
  model          TEXT,
  surface        JSONB NOT NULL DEFAULT '{}'::jsonb,
  card           TEXT,
  tool_calls     JSONB NOT NULL DEFAULT '[]'::jsonb,
  proposed_edit  JSONB,
  cost_usd       DOUBLE PRECISION,
  duration_ms    INTEGER,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  heartbeat_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at    TIMESTAMPTZ,
  -- When the reader took the turn on to Claude Code (P3, migration 091).
  handed_over_at TIMESTAMPTZ,
  -- Discuss v2 (migration 094): the wiki thread the turn ran on (deleting the
  -- thread deletes its turns), the two messages it stored, and a trace turn's key.
  thread_id      UUID REFERENCES threads(id) ON DELETE CASCADE,
  user_message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  assistant_message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  trace_key      TEXT,
  -- Discuss v3 P2 (migration 095): a reader card's follow-up names its card's
  -- first turn (null on that turn); a turn with a selection and no origin (a
  -- card's first turn, a tab «Ask here» turn) stores where its passage stands;
  -- and where the reader typed the turn.
  origin_turn_id UUID REFERENCES wiki_discuss_turns(id) ON DELETE SET NULL,
  passage        JSONB,
  sent_from      TEXT,
  UNIQUE (discussion_id, seq),
  CONSTRAINT wiki_discuss_turns_key_check CHECK (rel_path IS NOT NULL OR trace_key IS NOT NULL),
  CONSTRAINT wiki_discuss_turns_sent_from_check CHECK (sent_from IS NULL OR sent_from IN ('card', 'chat', 'tab', 'trace'))
);

CREATE INDEX idx_wiki_discuss_turns_page ON wiki_discuss_turns (wiki, rel_path, created_at DESC);
CREATE INDEX idx_wiki_discuss_turns_running ON wiki_discuss_turns (heartbeat_at) WHERE end_state = 'running';
CREATE INDEX idx_wiki_discuss_turns_thread ON wiki_discuss_turns (thread_id) WHERE thread_id IS NOT NULL;
-- Migration 095: the self-referencing FK's index (a deleted turn looks up the rows naming it).
CREATE INDEX idx_wiki_discuss_turns_origin ON wiki_discuss_turns (origin_turn_id) WHERE origin_turn_id IS NOT NULL;

-- ============================================================================
-- Watcher alerts held for the next digest, one row per alert (migration 099).
-- ============================================================================
CREATE TABLE held_alerts (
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
  -- 'line': the message told it. 'more': only counted in '+N more'. 'repeat': the same link, or story, is another row or an earlier line.
  placement       TEXT CHECK (placement IN ('line', 'more', 'repeat')),
  message_id      UUID REFERENCES messages(id) ON DELETE SET NULL,
  CONSTRAINT held_alerts_watcher_alert_key UNIQUE (watcher_id, alert_id),
  CONSTRAINT held_alerts_placement_sent_check CHECK ((placement IS NULL) = (sent_at IS NULL))
);

CREATE INDEX idx_held_alerts_open ON held_alerts (bot_name, user_id, queued_at) WHERE sent_at IS NULL AND failed_at IS NULL;
CREATE INDEX idx_held_alerts_listed ON held_alerts (bot_name, user_id, sent_at) WHERE placement = 'line' AND url IS NOT NULL;
-- Deleting a message looks up the rows that name it: without this, 5,000 deletes took 1.7 s instead of 67 ms.
CREATE INDEX idx_held_alerts_message ON held_alerts (message_id) WHERE message_id IS NOT NULL;

-- ============================================================================
-- The check of a chat answer against the wiki, one row per answer (migration 102).
-- ============================================================================
CREATE TABLE answer_source_checks (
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

CREATE INDEX idx_answer_source_checks_created ON answer_source_checks (created_at DESC);
-- Deleting a message looks up the rows that name it.
CREATE INDEX idx_answer_source_checks_question ON answer_source_checks (question_id) WHERE question_id IS NOT NULL;
CREATE INDEX idx_answer_source_checks_earlier ON answer_source_checks (earlier_id) WHERE earlier_id IS NOT NULL;

-- ============================================================================
-- The alerts their owner has marked as done, held or sent at once (migration 103).
-- ============================================================================
CREATE TABLE done_alerts (
  held_id    BIGINT UNIQUE REFERENCES held_alerts(id) ON DELETE CASCADE,
  message_id UUID REFERENCES messages(id) ON DELETE CASCADE,
  place      INTEGER,
  done_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT done_alerts_message_place_key UNIQUE (message_id, place),
  CONSTRAINT done_alerts_one_kind_check CHECK ((held_id IS NULL) = (message_id IS NOT NULL) AND (message_id IS NULL) = (place IS NULL))
);

-- ============================================================================
-- The points of every saved summary, their vectors, and when it was saved (migration 104).
-- ============================================================================
CREATE TABLE summary_compares (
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
  -- The comparison with what was saved before (migration 105). `failed` with no next
  -- try is given up.
  compare_state    TEXT NOT NULL DEFAULT 'waiting' CHECK (compare_state IN ('waiting', 'done', 'failed')),
  compare_attempts INTEGER NOT NULL DEFAULT 0,
  compare_next_at  TIMESTAMPTZ,
  compare_error    TEXT,
  compare_error_text TEXT,
  compared_at      TIMESTAMPTZ,
  compare_models   TEXT[],
  points_counted   INTEGER,
  points_had       INTEGER,
  points_part      INTEGER,
  -- Where in the video its points are said (migration 106). `none`: no transcript with
  -- times. `failed` with no next try is given up.
  place_state      TEXT NOT NULL DEFAULT 'waiting' CHECK (place_state IN ('waiting', 'done', 'none', 'failed')),
  place_attempts   INTEGER NOT NULL DEFAULT 0,
  place_next_at    TIMESTAMPTZ,
  place_error      TEXT,
  place_error_text TEXT,
  placed_at        TIMESTAMPTZ,
  PRIMARY KEY (collection, doc_id)
);

CREATE TABLE summary_points (
  collection TEXT NOT NULL,
  doc_id     TEXT NOT NULL,
  n          INTEGER NOT NULL,
  heading    TEXT NOT NULL,
  text       TEXT NOT NULL,
  embedding  halfvec(768) NOT NULL,
  -- What the reader had of it before, its new words, and a copy of the older point it
  -- rests on. NULL: not compared, or the older summary was deleted in muninn since (migration 105).
  verdict        TEXT CHECK (verdict IN ('had', 'part', 'new', 'opens')),
  news           TEXT[],
  older_collection TEXT,
  older_doc_id   TEXT,
  older_url      TEXT,
  older_heading  TEXT,
  older_text     TEXT,
  older_author   TEXT,
  older_day      DATE,
  -- Where in the video it is said, in seconds (migration 106). NULL: nowhere that was found.
  said_from      INTEGER,
  said_to        INTEGER,
  PRIMARY KEY (collection, doc_id, n),
  FOREIGN KEY (collection, doc_id) REFERENCES summary_compares (collection, doc_id) ON DELETE CASCADE
);

-- When each saved page was saved: written at its first read and never changed. No
-- foreign key: it outlives the rows above, and only a delete in muninn removes it.
CREATE TABLE summary_saved_times (
  collection TEXT NOT NULL,
  url        TEXT NOT NULL,
  -- The document's own day, yyyy-mm-dd.
  day        TEXT NOT NULL,
  saved_at   TIMESTAMPTZ NOT NULL
);
-- Hashed: a url can be longer than an index row may be (2,704 bytes).
CREATE UNIQUE INDEX summary_saved_times_page ON summary_saved_times (collection, md5(url), day);

-- The last day's comparisons, for the daily limit (migration 105). On its own: a
-- summary's row goes and comes back.
CREATE TABLE summary_compare_tries (at TIMESTAMPTZ NOT NULL);

-- ============================================================================
-- Schema migrations: tracks which migrations have been applied
-- ============================================================================
CREATE TABLE schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
