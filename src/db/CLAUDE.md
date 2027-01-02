# Database Module — Architecture & Rules

## File Overview

| File | Role |
|---|---|
| `client.ts` | `initDb()` / `getDb()` / `closeDb()` — postgres singleton (max 5 connections). `closeDb({ timeoutSeconds })` terminates connections still busy after that long; shutdown passes 5, and on Postgres 14+ a statement run through `withStatementTimeout` then rolls back within 1 s rather than waiting out its lock (below 14, until its statement timeout). Constructs the client through **`openPostgres`** (`db/postgres-connection.ts`), never `postgres()` directly: on nais the injected URL carries the Cloud SQL TLS material as query parameters, which postgres.js forwards into the startup packet and the server refuses. A unit test walks `src/` and `db/` and fails on any other construction — tests and `db/setup-test-db.ts` are the named exemptions |
| `messages.ts` | Message CRUD, conversation listing, response metadata, alert messages |
| `memories.ts` | Memory CRUD, hybrid search (FTS + pgvector RRF), dashboard search, stats |
| `chat-text-retention.ts` | The three deletes behind `CHAT_TEXT_RETENTION_DAYS` (below) |
| `chat-text-holders.ts` | Registry of the in-memory copies of chat text. `src/chat/state.ts` registers itself, since this layer may not import it; a thread delete and the retention sweep clear what is registered |
| `threads.ts` | Thread CRUD, switch/activate, Slack thread management, cascade delete |
| `users.ts` | User upsert (`ensureUser`), lookup, update |
| `user-identities.ts` | The `entra` → `users.id` link (`resolveNavUser`). Keyed `(provider, tenant, oid)`; provisions `users` + `user_identities` in ONE transaction on first login, refreshes the mutable claims on every later one. ⚠️ The `users` insert is deliberately NOT `ON CONFLICT DO NOTHING` — a re-issued NAVident would otherwise provision a newcomer onto the previous holder's account. `mintNavUserId` throws **`UnmintableClaimsError`**, whose `unmintableClaims === true` property is what `src/auth/introspect.ts` classifies as a `denied` (30 s negative cache) rather than an `unavailable` retry storm — the marker is read STRUCTURALLY, so that module keeps its lazy-`import()`-only edge to `src/db/`; renaming the property is silent |
| `goals.ts` | Goal CRUD with status tracking |
| `scheduled-tasks.ts` | Scheduled task CRUD (cron + interval styles) |
| `watchers.ts` | Watcher CRUD with dedup tracking (`lastNotifiedIds`) |
| `held-alerts.ts` | The digest queue: hold, claim, release, mark sent or failed, link to the stored digest, links already listed, owners with rows due. Hold never fails for what a model wrote in an alert. Every write after a claim matches on `(id, claimed_at)` and an open row, so a late answer changes nothing a later tick closed, and locks its rows in id order first; `claimed_at` is the database clock in whole ms, because it travels through TypeScript as epoch ms |
| `activity.ts` | Activity log persistence. ⚠️ `metadata` goes in via **`sql.json(...)`**, never `JSON.stringify(...)` — the string form is encoded a SECOND time on its way into the jsonb column, so every row held a JSON *string* scalar and every `metadata->>'key'` read matched nothing (`getActivityForJob`'s `watcherId`, and the `metadata->>'audit'` key `src/auth/audit.ts` documents as the way to find an admin-audit row). Migration **074** repairs the historical rows in place — row by row with a per-row exception handler, so one payload whose inner text is not valid JSON cannot abort the migration for every instance carrying it |
| `traces.ts` | Trace span storage, waterfall queries, tool usage stats |
| `connectors.ts` | Named AI connector configurations (DB-persisted) |
| `chat-preferences.ts` | Per-user+bot preferred connector |
| `prompt-snapshots.ts` | Prompt snapshot storage, one row per (trace, **pass**) — a capture writes here too, and a YouTube dense-scan capture makes two model calls under one trace root, so a key on `trace_id` alone threw one prompt away. `kind` (`chat`/`capture`) splits retention (3 days vs 90) and the `getPromptSnapshot` default read prefers the summary pass; a `capture` row's `user_prompt` is capped at 256 KiB with the shared truncation note, since it carries a transcript |
| `user-settings.ts` | Per-user settings (quiet hours, timezone, preferences) |
| `stats.ts` | Aggregate usage statistics |
| `usage-report.ts` | The numbers on `/usage`, and the conversation a thumbs-down links to. Each read returns `from`, the Oslo DAY of the oldest row it rests on, so a swept period reads as unknown and not 0. No user or message id, name or text is in the four reports. A failed turn is its `failure:` row, never the `activity_log` error, which is also written when only the delivery of a stored answer threw; it counts when the turn's trace has a `db_save_user` span, and by the thread's rows once the trace is gone. A tool call failed when its span says `isError`, which every connector sets, with `offered`, on `ToolCall`. huginn's failures come as ordinary text and are in `SAID_FAILED`. A new empty answer of a tool goes into `NOTHING_FOUND` with the tool's name |
| `wiki-answers.ts` | Answers to wiki `<Question>` cards (migration 082), one row per VERSION under a PK on `(answer_id, version)` — the route inserts exactly `baseVersion + 1`, so an edit from a stale base, or the loser of a race from one base, throws `WikiAnswerVersionConflict` (route: 409). Insert, reads, two updates (export, redact) and one delete (retention): `markWikiAnswersExported(wiki, relPath, rows)` sets `exported_at` (SQL `now()`, one statement, so a confirm shares one timestamp; under every listed answer's lock, taken distinct and sorted, so a confirm cannot land between the sweep's re-check and its delete) on the listed `(answer_id, version)` rows of that page and their earlier versions, only where the listed pair exists on that page; `markWikiOrphanAnswersExported(wiki, rows)` is the same statement with each `[answerId, version, relPath]` on its own page, for the orphan copy, whose route verifies the rows first; `listWikiAnswerLocations` returns only answers whose latest version is unexported and not redacted (the orphan rule); `redactWikiAnswer` (PR 5) empties `body`/`choice` and sets `redacted_at` on every version. An insert and a redact both take `pg_advisory_xact_lock(hashtextextended(answer_id::uuid::text, 0))` (the canonical text, so an uppercase and a lowercase spelling share one lock) in a statement of its OWN, and the insert checks `redacted_at` after it (`WikiAnswerRedacted`, route: 409): under READ COMMITTED a lock taken inside the redact's UPDATE leaves it on a snapshot from before the wait, missing an edit committed meanwhile (`wiki-answers-race.test.ts` drives both interleavings on two connections). `sweepWikiAnswerRetention` (D17) deletes whole answers, one transaction per answer under that lock with the rule re-checked (a failing answer is counted in `failed`, with the first failure's error class and code, and the run goes on; each lock wait is bounded by `lock_timeout`, `RETENTION_LOCK_TIMEOUT_MS`, so one held lock fails one answer rather than stalling the sweep and every later tick; a `shouldStop` from shutdown ends the run between answers); an edit that waited on the lock and finds no version throws `WikiAnswerGone` (route: 404 `unknown_answer`), a stale base still `WikiAnswerVersionConflict` (`wiki-answers-retention.test.ts` drives the edit and the confirm against the sweep on two connections). A version-1 insert also takes an author lock (`lockAuthorQuestion`, keyed on wiki + relPath + questionId + author `userId`, else `author_name`) BEFORE the answer lock, re-checks `findLiveWikiAnswerByAuthor`, and throws `WikiAnswerAlreadyAnswered` (route: 409 `already_answered`) when that author already has an unredacted answer, so one author holds at most one live answer per question |
| `wiki-quiz-verdicts.ts` | The fag quiz's verdicts (migration 096, plan muninn-fag-quiz P2): one row per author, question and question hash under `UNIQUE (wiki, bank_file, question_id, question_hash, author_key)`. `upsertWikiQuizVerdict` replaces the author's row on a re-save (same `id`, `revision` + 1, `exported_at` cleared); the route saves through `saveWikiQuizVerdictAt(input, expectedRevision)`, which replaces only a row still at that revision (0 = none), returns that row unwritten when the save equals it (no revision bump, `exported_at` kept), and else returns the stored row as `stale`, so an older tab cannot overwrite a newer verdict; `markWikiQuizVerdictsExported(wiki, [[id, revision]])` marks only a revision still current, so a row re-saved after its export goes into the next one. `picked_option` is checked to go with verdict `usikker` only. `sweepWikiQuizVerdictRetention` is one DELETE per window (a row is one entity: a re-save committed while the DELETE waits is re-checked against its WHERE) |
| `wiki-discuss-turns.ts` | The Discuss wiki agent's turns (migration 090, D7): one row per turn, `discussion_id` + `seq` (UNIQUE, so a racing insert throws `DiscussTurnConflict`), keyed by `wiki` + `rel_path`. A turn is inserted `running`, touches `heartbeat_at` while it runs, and is finished with its `end_state`, answer, tool calls and `proposed_edit` (`finishDiscussTurn`, which updates only a `running` or `abandoned` row); a `running` row whose heartbeat is past the bound is closed `abandoned` by the next start (same transaction) and by the route's minute sweep (`closeAbandonedDiscussTurns`); `card` holds the plan-card text later turns on the same `page_hash` reuse; `handed_over_at` (migration 091) is set once by `markDiscussTurnHandedOver` when the reader takes the turn on to Claude Code; migration 094 (Discuss v2) adds `thread_id` (`ON DELETE CASCADE`: deleting the wiki thread deletes its turns), `user_message_id`/`assistant_message_id` (`ON DELETE SET NULL`) and `trace_key`, with `rel_path`/`page_hash` nullable for a trace turn; migration 095 (Discuss v3 P2) adds `origin_turn_id` (a card follow-up's origin, `ON DELETE SET NULL`, with the partial index `idx_wiki_discuss_turns_origin`), `passage` (JSONB, stored on a turn with a selection and no origin) and `sent_from` (`card`/`chat`/`tab`/`trace`, checked). The user message is inserted in the start's transaction (a refused insert stores none); `storeDiscussAssistantMessage` inserts or rewrites the answer message under the thread's and then the turn row's lock, and the abandoned close writes an «(unfinished)» one for a thread turn, dated at its last heartbeat so it reads before the next question |
| `youtube-discover.ts` | The Discover page's runs and hits (migration 088). A video's `state` and `details` are per VIDEO: every write sets them on each hit row of that id, and a new run's hit copies them from the newest row it has. `listDiscoverShelfPage` (the page's read) is the newest run per seed, at most 40, plus every older seed with a Later video on any run (an older run's Later hits appended to the seed's shelf with `earlierRunAt`), and `hidden`, the seeds left out; `listDiscoverShelves` is its shelves. `failed` (migration 092) is how many of a shelf's searches failed. `setDiscoverVideoState(videoId, state, ifState?)` is a compare-and-set when `ifState` is given |
| `summary-factchecks.ts` | Saved `/summaries` fact-check results (migration 079), one row per `(collection, doc_id)`; a re-check replaces it (and clears `applied_at`, migration 080), and only a run that reached `done` writes. The transcript check's verdicts ride the same row (`transcript_claims`/`transcript_sha256`, migration 081); a web upsert NULLs them, and `summaryFactcheckTranscriptColumnsPresent` lets the web path run on a database without 081. `markSummaryFactcheckApplied` is the Integrate apply's row CAS on the `created_at` TEXT read in that request — bound as `::text::timestamptz`, because a parameter the server types as timestamptz goes through postgres.js's Date serializer and loses its microseconds |

## Connecting

`db/postgres-connection.ts` is the one place a `postgres.Sql` is built. It exists because the URL nais hands
a pod is not a URL postgres.js can consume — see the module comment for the two measured failures and
`scripts/smoke-nais-db-tls.ts` for the end-to-end proof against a real TLS server with a client certificate.
Three rules worth knowing before touching it:

- **`verify-ca` waives the hostname check, and must.** A Cloud SQL certificate names the instance; the URL
  dials a private IP. This is the mode nais actually injects.
- **`verify-full` against a bare IP is refused, not downgraded.** postgres.js sets no `servername` for an IP
  host, and with no servername the runtime performs no identity check *and never calls a
  `checkServerIdentity` callback* — so a first repair that supplied one was inert. Refusing is the only
  answer that cannot lie about what was verified.
- **A plain URL is passed through untouched**, so the compose and laptop paths are byte-identical to what
  they were before the module existed.

## Connection Pattern

```typescript
import { getDb } from "./client.ts";
const sql = getDb(); // throws if initDb() not called yet
const rows = await sql`SELECT * FROM users WHERE id = ${userId}`;
```

Uses the `postgres` npm package (not Bun.sql, not Supabase). Pool: max 5 connections, 20s idle timeout, 30min max lifetime.

## CRUD Pattern

Each file exports functions for one table. Functions accept typed parameters and return typed objects. Row-to-type mapping is done inline or via a `mapRow()` / `rowToThread()` helper.

## Timestamps

- Stored as `TIMESTAMPTZ` in Postgres
- Exposed as **epoch milliseconds** in TypeScript: `new Date(row.created_at).getTime()`
- All interfaces use `number` for timestamp fields (not `Date` or `string`)

## Vector Search (memories.ts)

- pgvector extension with 384-dimensional embeddings (MiniLM-L6-v2)
- Hybrid search: Reciprocal Rank Fusion (RRF) combining FTS (`tsvector`) and vector similarity (`<=>` operator)
- Embeddings stored as `vector` type, inserted via `sql.unsafe()` with `$N::vector` cast
- Memory scope: `personal` (per-user) or `shared` (visible to all users of a bot). ⚠️ The `shared` READ is mode-dependent: `searchMemories` and `searchMemoriesHybrid` both narrow to `user_id = $1` when `sharedMemoryReadsAllowed()` is false (any authenticating `MUNINN_AUTH`). Both, because the hybrid one delegates to the other with no embedding — a fix to one is inert on whichever path is taken

## Thread Management (threads.ts)

- Threads provide per-user+bot conversation isolation
- "main" thread is auto-created and cannot be deleted
- `switchThread()` deactivates current, activates target (transactional)
- Slack threads use name format `slack:{channel}:{threadTs}` (always inactive)
- Cascade delete: memories -> messages -> activity copies -> thread (done manually, not via FK cascade). The `message_in`/`message_out` rows of `activity_log` are found by `metadata.threadId`, never by text; a row written before that key existed has none and stays until the retention window takes it. After the commit, `forgetDeletedThread` drops the in-memory copies: the activity feed and the chat state, which also refuses a message that arrives later for that thread (`ChatState.addMessage`, the one way into it after boot). Compare with the id the row returned, and `lower()` the stored one: the web chat stores the id as the client sent it
- Pre-migration messages (`thread_id IS NULL`) visible only in the `main` thread
- A failed chat turn is a row with `source 'failure:<kind>'` holding the sentence the user was shown (`saveMessage({ failure })`). Lists for people show it; `getRecentMessages` and `countMessagesByRoleInWindow` leave it out unless asked (`includeFailures`). A new reader that feeds a model must leave it out too
- `kind = 'wiki'` (migration 094): a wiki page's Discuss thread, keyed by `wiki` + `rel_path` (or `trace_key`), one live per user+bot+key (partial unique indexes on `closed_at IS NULL`). `getOrCreateWikiThread` never activates it; `switchThread`, `createThread` (on a name clash) and `updateThreadConnector` throw `WikiThreadRefused`; `deleteThread` by name skips it; the schema refuses one active (`threads_wiki_not_active_check`). Its message rows carry `source 'wiki'`, and one that lost its thread never joins `main`'s history. A turn path locks the thread `FOR KEY SHARE` first (`lockThreads` in `wiki-discuss-turns.ts`)

### Lock order

A transaction that locks rows in more than one of these tables, or several rows of one, takes them in this order, or it can deadlock with the thread delete, the chat-text sweep or a Discuss turn write:

1. `threads`. The sweep never locks one: a second update of a turn in one transaction re-checks the turn's `thread_id` and would, so it clears both message links in one update.
2. `wiki_discuss_turns`, by `id`.
3. `messages`, by `created_at, id`.
4. What names a message: `memories`, `goals`, `message_feedback`, `answer_source_checks`, `done_alerts`. Only under its message's lock, so their own order does not matter.
5. `activity_log`, by `created_at, id`.

## Chat-text retention (chat-text-retention.ts)

With `CHAT_TEXT_RETENTION_DAYS` set, the hourly cleanup (`src/scheduler/retention-cleanup.ts`) deletes by `created_at`: every `messages` row, the `message_in`/`message_out` rows of `activity_log`, and `jira_drafts`. Sent and failed `held_alerts` rows go by `queued_at`, after this window or 90 days, whichever is shorter. It also sets `search_signals.query` to NULL, by when the search ran (`span_started_at`, else `created_at`); that row stays for its numbers, and because a deleted one would be harvested again while its trace exists. The chat state in memory drops its old messages too. Unset does none of this, apart from the 90 days of `held_alerts`. A thread keeps its row and opens empty.

`src/scheduler/chat-text-guard.test.ts` plants a marker through the real writers and searches every column of every table after a sweep. Its `KEPT` list names each column that may still hold chat text; a new writer of chat text goes into its `plant()`.

With the window set, what is counted from `messages` covers the window only: message and token totals, and all of `stats-slack.ts` (a user with no message left drops out, and a memory whose message went is not counted). `getUsersSummary` takes `first_seen` from the user row when that is older.

What a deleted message does to the rows that name it. A new reference to `messages` needs an `ON DELETE` action, or it stops the whole batch:

| Reference | Then |
|---|---|
| `memories.source_message_id` | SET NULL; the memory stays, text included. A later delete of its thread no longer finds it, and nothing else in the product deletes it |
| `goals.source_message_id` | SET NULL |
| `wiki_discuss_turns.user_message_id`, `.assistant_message_id` | SET NULL; the turn keeps its own `question` and `answer` text |
| `held_alerts.message_id` | SET NULL; the row keeps its own text |
| `message_feedback.message_id` | CASCADE |
| `answer_source_checks.message_id` | CASCADE; the row holds the claims of that answer word for word |
| `done_alerts.message_id` | CASCADE; the row holds no text |
| `answer_source_checks.question_id`, `.earlier_id` | SET NULL; `had_earlier` still says there was one |
| `jira_drafts.message_id` (no FK) | may name a deleted message until the draft's own delete |

Not deleted by the window, and able to carry chat text. The last column: can an ordinary `entra` user (role `user`, where extraction is forced off) produce it?

| Where | What | `entra` user |
|---|---|---|
| `memories` | `content` is the exchange word for word, `summary` distils it; the extractor writes both unasked | no |
| `goals` | `title`, `description`; a closed goal keeps its row, nothing deletes one | no |
| `scheduled_tasks` | `title`, `prompt`, until the task is removed | no |
| `interest_profiles.profile` | distilled from goals and memories; overwritten, never deleted | no |
| `wiki_discuss_turns` | `question`, `answer`, and `selection` (the page text asked about) | no |
| `held_alerts` | `sender`, `subject`, `headline`, `body`: the watcher alert a digest message is built from. Sent and failed rows go 90 days after they were queued, or after the window when that is shorter; an open row stays until it is sent or fails | no |
| `threads` | `name`, `description`, as long as the thread | yes |
| `dev_run_events.text`, `dev_run_handoffs.last_message` | a peer agent's notes | no |
| `research_citations.question`, no thread | asked on `/research` or a wiki's Ask; never deleted | no |
| `activity_log`, type `error` | a connector error can quote model output | yes |
| `activity_log`, type `system` | goal and task titles, a remembered summary | no |
| `activity_log`, type `slack_channel_post` | the posted message; needs a Slack-type conversation, which the chat API lets any user open | yes |
| the activity feed in memory | its last 500 events, message copies included, until a restart | yes |
| Claude Code's session transcripts, `~/.claude/projects/` on the host | the whole prompt and answer. Written by every turn on `claude-sdk` or `claude-cli`, and by every Haiku call on the `cli` backend, the default for every connector but `copilot-sdk`. Nothing in muninn deletes them; Claude Code's own `cleanupPeriodDays` does | on such an instance |
| `bots/<name>/reports/<userId>/` and `specs/<userId>/` | an analysis or a spec saved from the chat (`POST /chat/reports/…`, `/chat/specs/…`) | yes |
| the log: `LOG_DIR` files (7 days) and stdout | a failed turn's error text; the first 80 to 100 characters of a channel post and of a message (the chat pipeline's own line, `src/core/message-processor.ts`, is off on the `nais` profile); thread, goal and task titles. On `nais` stdout is JSON with every structured field except a person's name or address (`PERSON_FIELD`, `src/logging.ts`) | yes |

`openai-compat` writes no transcript itself. `copilot-sdk` deletes its session after each turn; a failed delete is logged and leaves it on disk.

`traces`, `prompt_snapshots` and a chat's `research_citations` rows go by their own windows (`TRACING_RETENTION_DAYS`, `PROMPT_SNAPSHOTS_RETENTION_DAYS`). One above this window keeps chat text longer, and the boot warns. The windows also add up: a prompt snapshot quotes the thread's history, so one made on day 89 holds a day-0 message until its own window ends. With 90 and 3 days, text can live 93 days in the database. The same goes for a trace that repeats older text, and for a Jira draft written from an old thread, which gets a whole new chat-text window.

## Migrations

- Numbered files in `db/migrations/` (`.sql` and `.ts`)
- Tracked in `schema_migrations` table
- Full consolidated schema: `db/init.sql` (applied by Docker on first start)
- Run: `bun run db:migrate` / Status: `bun run db:migrate:status`

### init.sql drift guard

Two deploy paths must agree: a **fresh** deploy applies `init.sql` then baselines
migrations (marks them applied without running), so `init.sql` is the whole truth;
an **upgraded** deploy runs `db/migrations/` incrementally. They only converge if
**every schema change lands in BOTH `init.sql` and a migration**.

`src/db/schema-drift.test.ts` enforces this: it builds the schema both ways into
throwaway DBs and diffs them structurally (columns + indexes + constraints +
extensions, order-independent). It skips cleanly when Postgres is unreachable.

- Migrations 006+ ALTER pre-existing tables (the supabase 001-005 base was
  consolidated into `init.sql` and deleted), so they can't replay from empty.
  `db/migration-replay-base.sql` is a **frozen** snapshot of `init.sql` just before
  migration 006 — the replay applies on top of it. It is history; never edit it.
- Excluded from the diff: `schema_migrations` (bookkeeping; only rows differ) and
  `benchmark_*` (created by migrations 030-034 but intentionally absent from
  `init.sql` — experimental tooling fresh deploys don't carry).
- `runMigrations` runs any `.sql` migration whose file contains `CONCURRENTLY` outside a
  transaction (migration 016 uses `CREATE INDEX CONCURRENTLY`, which can't run in
  one), so the replay calls it plainly: `runMigrations(url, { quiet: true })`.
- **When the guard fails**, add the missing object to whichever side lacks it (a new
  migration for an upgraded-only column, an `init.sql` line for a fresh-only index).

## Testing

DB integration tests require:
1. Postgres running: `bun run db:up`
2. Test database created: `bun run db:setup:test` (creates `muninn_test`, applies schema)
3. Run: `bun run test:db`

Test files are co-located: `messages.test.ts`, `memories.test.ts`, `threads.test.ts`, `goals.test.ts`, `scheduled-tasks.test.ts`, `watchers.test.ts`, `traces.test.ts`, `activity.test.ts`, `user-settings.test.ts`, `stats.test.ts`, `schema-drift.test.ts` (init.sql ↔ migrations drift guard; creates its own throwaway DBs, no `db:setup:test` needed).

## Key Tables

| Table | Key columns | Notes |
|---|---|---|
| `users` | id, username, platform, is_active | Canonical user identity across platforms |
| `user_identities` | provider, tenant, oid, user_id | The `entra` link. PK on (provider, tenant, oid) — `oid` is the only claim immutable for a person in a tenant; `tenant` is provenance from `MUNINN_TENANT`, never compared against the token's `tid`. FK to `users` ON DELETE CASCADE |
| `messages` | user_id, bot_name, role, content, platform, thread_id, trace_id | Token tracking (input/output/context), cost |
| `memories` | user_id, bot_name, summary, embedding, scope, search_vector | pgvector + FTS for hybrid search |
| `threads` | user_id, bot_name, name, connector_id, is_active | Unique on (user_id, bot_name, name) |
| `goals` | user_id, bot_name, title, status, deadline | Active goal tracking |
| `scheduled_tasks` | user_id, bot_name, schedule_hour/minute/days/interval_ms | Cron or interval scheduling |
| `watchers` | user_id, bot_name, interval_ms, last_notified_ids | Background monitors with dedup |
| `answer_source_checks` | message_id, question_id, earlier_id, state, reason, claims (JSONB), model, ms | The check of a chat answer against the wiki (migration 102), one row per answer, never written again. Written by `src/core/source-check.ts`; a mark names its claim by its place in the answer, so a reader compares the stored claim texts with the answer's of today (`shownCheck`). No code reads `claims_version`; it says which rules cut the claims |
| `summary_compares`, `summary_points` | collection, doc_id; and n | The points of every saved summary with their vectors (migration 104), deleted with their document. Written by `src/summaries/compare/`. Migration 105 adds the comparison: its state and counts on the first, a verdict with a copy of the older point on the second (`summary-verdicts.ts`). Verdicts rest on that copy: a removed row clears none, `forgetSummary` (a delete in muninn) does. Migration 106 adds where in a YouTube video each point is said: a state of its own on the first, seconds on the second (`summary-places.ts`) |
| `summary_saved_times` | collection, md5(url), day | When each saved page was saved (migration 104). Written once at its first read, outlives the rows above, and is removed only by a delete made in muninn. |
| `summary_compare_tries` | at | When each comparison, and each search for the places of a summary's points, of the last 24 hours was started (migration 105), for the daily limit. Not on the summary's row, which goes and comes back with huginn's listing |
| `done_alerts` | held_id, or message_id and place | The alerts their owner marked as done on the page for a day (migration 103): a row of `held_alerts`, or one alert of a message sent at once, by its place in what `readAlerts` returns |
| `held_alerts` | bot_name, user_id, watcher_id, alert_id, claimed_at, sent_at, failed_at, placement | Watcher alerts waiting for a digest (migration 099), unique on (watcher_id, alert_id). Written by `runWatchers`, sent by `src/watchers/digest-sender.ts` |
| `traces` | id, parent_id, name, attributes (JSONB) | Span hierarchy for request tracing. `sleptMs` in `attributes`: the machine slept that long while the span was open, which `duration_ms` leaves out. `sleptBeforeMs`: it slept before the span opened, since the bot's tick before (on a `scheduler_tick`; its first tick counts from its own start) or since its run began (on a step the tracer opened). Rows from before 2026-12-23 have neither |
| `connectors` | id, name, connector_type, model, base_url, effort | Named AI connector configurations, unique on (type, model, base_url, effort) with NULLs as `''`. The boot seed (`ensureCopilotConnector`) and `scripts/seed-connectors.ts` insert only `WHERE NOT EXISTS` a row with the same type, model and base_url at ANY effort, so a user's effort on a seeded row does not grow a NULL-effort twin; a user can still create effort variants. `effort` (migration 084) overrides the bot's on a thread pinned to the connector; `thinking_max_tokens` is ignored on adaptive-thinking models |

More on these and the tables not listed above:

`users` (canonical user identity), `messages`, `activity_log`, `memories` (with vector embeddings + scope), `goals`, `scheduled_tasks`, `watchers` (incl. `last_success_at` — "the checker last covered its window up to here", NOT moved by quiet-hours skips or failures the way `last_run_at` is; the email checker bounds its Gmail query on it, see `src/watchers/reference/notes.md`), `connectors` (named AI connector configurations), `threads` (per-user+bot conversation isolation, optional FK to connectors), `user_settings`, `haiku_usage`, `traces` (spans with parent-child hierarchy + JSONB attributes), `research_citations` + `search_signals` (durable retrieval signals — citations per research answer; hourly harvest of huginn quality attrs before trace cleanup), `message_feedback` (per-assistant-message 👍/👎 from Telegram reactions + web chat), `interest_profiles` (per user+bot Haiku-distilled interests, injected into watcher gate prompts), `user_identities` (the `entra` link: `(provider, tenant, oid) → users.id` + `nav_ident`/`display_name` refreshed on every login — migration 073; the key is `oid` because a NAVident is re-issued, and provisioning is `users` + this row in ONE transaction, never a default thread), `role_overrides` (DB-backed hot overrides for `SUMMARIZER_BOT`/`RESEARCH_BOT`/`HAIKU_BACKEND`, edited from `/models`; beat env at resolution time), `x_link_amplifiers` (cross-run X pointer votes per destination URL; shipped flag-gated OFF — see `captureAmplifyMin` in `src/watchers/reference/notes.md`)

## Common Pitfalls

1. **sql.unsafe() for vectors**: The `postgres` library can't parameterize `vector` type — must use `sql.unsafe()` with `$N::vector` cast.
2. **Thread cascade**: memories -> messages is `ON DELETE SET NULL` (migration 097), so a thread delete removes the memories before the messages; after them, the link is gone and the memory stays.
3. **Pre-migration messages**: Messages with `thread_id IS NULL` are only included when querying the `main` thread — other threads won't see them.
4. **Timestamp conversion**: Always use `new Date(row.field).getTime()` — raw row values are strings, not numbers.
5. **Transaction typing**: `sql.begin()` callback receives `TransactionSql` which loses call signatures — cast to `Sql` type.


<!-- moved out of the root CLAUDE.md by /doctor on 2026-09-08 -->

## Provisioning (`db/provision.ts`) — the full entry from the root `CLAUDE.md`

`db/init.sql` (full consolidated schema, applied by Docker on first start). Anywhere Docker does *not* apply it — a nais pod, whose Cloud SQL instance is private-IP with app credentials only inside the pod — **`bun db/provision.ts --yes`** (`db:provision`) is the runnable form: it applies `init.sql` and baselines in one command, from the image, with no psql and no file transport. **`--yes` is required and the resolved host/database is printed before it is asked for** — Bun auto-loads `.env`, so a bare invocation in a checkout would resolve whatever that file names, and this command writes a schema; an unrecognised flag is refused rather than ignored, so a typo'd `--dryrun` cannot become a real run. **The predicate is the WHOLE table set, parsed out of `init.sql` itself — and it lives in ONE module, `db/schema-state.ts`, shared with `db/require-provisioned.ts`** (which is what the container entrypoint runs and what PRINTS the remedies; it kept its own weaker copy for one round, and that copy was the fatal path) — not `users`, which is init.sql's FIRST table while `schema_migrations` is its LAST: a `psql -f db/init.sql` that died mid-file therefore has `users` and no ledger in almost every case, which a `users`-only predicate reads as "provisioned but never baselined", whose remedy (`--baseline`) SUCCEEDS, satisfies `require-provisioned.ts`, boots the pod on a stump of a schema and records every shipped migration so nothing can repair it. FIVE states, one of which writes: complete (refused; told to baseline only when the ledger is genuinely empty), **incomplete** (classified in `classifyIncomplete`, `db/schema-state.ts`: the boot gate passes only `behind` — ledger rows with no gap, every missing table created by a not-yet-applied migration, none of those creating a present table — and the entrypoint migrates and runs the gate again, which then passes only on a complete schema; `failed-provisioning` (the ledger missing along with other tables) is the one state offered the schema drop; `ledger-missing` (only the ledger missing, or invisible to the role) and `needs-repair` (everything else) list what was found and say to repair by hand, never the migrator, a baseline or a drop; an error Postgres raises on the ledger exits 2 at once with its message), **lone-ledger** (only `schema_migrations`, with or without rows — what `db:migrate` or `db:migrate:baseline` against an empty database leaves; the remedy is `DROP TABLE schema_migrations`, never a schema drop), **foreign** (tables, none of them ours — no mid-file diagnosis and no `DROP SCHEMA`, since nothing there was ever init.sql), and empty. The remedy FORKS with the state; that is the point of the enumeration. A role that may not run what `init.sql` asks for is refused separately (`42501`, answered with the Postgres message verbatim plus both causes — the extension, and `permission denied for schema public` on PG15+). **Two separate all-or-nothing steps, not one:** `sql.unsafe` on a whole file is ONE implicit transaction (postgres.js picks the simple protocol when there are no parameters), and `runMigrations`'s baseline inserts are wrapped in their own — the latter added because a PARTIAL baseline passes `require-provisioned.ts`'s `recorded === 0` predicate and then crash-loops the pod inside migration 006. `CREATE EXTENSION vector` still needs an elevated role first on a managed instance — `init.sql`'s `IF NOT EXISTS` short-circuits before the privilege check once it exists
