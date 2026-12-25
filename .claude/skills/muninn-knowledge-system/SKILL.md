---
name: muninn-knowledge-system
description: >
  Deep knowledge of the Muninn AI assistant's knowledge pipeline — async Haiku calls,
  memory extraction, goal detection, schedule detection, prompt assembly, embeddings,
  token tracking, and the unified scheduler. Use when: (1) Understanding how the knowledge
  system works end-to-end, (2) Improving or debugging any Haiku pipeline (memory, goals, schedules),
  (3) Modifying prompt-builder context assembly, (4) Working with embeddings or hybrid memory search,
  (5) Adding new async extraction pipelines, (6) Debugging token tracking or dashboard stats,
  (7) Understanding the scheduler runner and task execution.
  Triggers: "knowledge system", "haiku pipeline", "memory extraction", "goal detection",
  "schedule detection", "prompt builder", "embeddings", "token tracking", "scheduler",
  "how does memory work", "how does Jarvis learn", "add a new extractor".
---

# Muninn Knowledge System

## Architecture Overview

Every user message triggers a main Claude response plus three **fire-and-forget** async Haiku pipelines that extract knowledge in the background. A unified scheduler runs independently on a 60s tick.

```
User message → core/message-processor.ts
  ├── buildPrompt() → main Claude call (Sonnet) → response to Telegram
  └── core/metadata-extractor.ts [fire-and-forget, parallel]
      ├── extractMemoryAsync()   → memories table
      ├── extractGoalAsync()     → goals table
      └── extractScheduleAsync() → scheduled_tasks table

Scheduler (60s tick, independent)
  ├── Run due scheduled tasks
  ├── Goal deadline reminders (within 24h)
  └── Goal check-ins (no checkin in 3+ days)
```

## Shared Haiku Executor

**File:** `src/scheduler/executor.ts`

`spawnHaiku(prompt, opts)` is the Claude CLI leg — the watchers call it directly, and the Haiku router falls back to it:

- Spawns `claude -p <prompt> --output-format stream-json --verbose --model claude-haiku-5-5` via `Bun.spawn`, tool-less (`--tools "" --strict-mcp-config`) unless the caller opts into the email watcher's `gmail-read` surface
- Sets `CLAUDE_CODE_ENTRYPOINT` env var per caller
- Parses the NDJSON stream (`StreamParser`, falling back to a single-JSON parse when the `result` event is missing), extracts token usage (input includes cache tokens)
- Fires `trackUsage()` → INSERT into `haiku_usage` table (fire-and-forget)
- Returns `{ result, inputTokens, outputTokens, model }`

**`callHaikuMessageWithFallback(prompt, fallback, opts)`** (`src/ai/haiku-direct.ts`) — the high-level wrapper the scheduler uses. Routes through the Haiku router (`cli` / `anthropic` / `copilot` / `vertex`, picked per bot) and returns `{ text, usage }` with `text` = the `fallback` string on error. The scheduler reaches `spawnHaiku` only as the router's fallback.

`spawnHaiku` times out after `HAIKU_TIMEOUT_MS` (60 s) unless the caller passes `timeoutMs`.

### Source Labels

| Source | Caller | Entrypoint | Purpose |
|---|---|---|---|
| `"memory"` | `memory/extractor.ts` | `jarvis-memory` | Evaluate if conversation worth remembering |
| `"goals"` | `goals/detector.ts` | `jarvis-goals` | Detect new goals or completions |
| `"schedule"` | `scheduler/detector.ts` | `jarvis-schedule-detector` | Detect recurring schedule requests |
| `"reminder"` | `scheduler/runner.ts` | `jarvis-scheduler` | Generate reminder messages |
| `"briefing"` | `scheduler/runner.ts` | `jarvis-scheduler` | Generate daily/weekly briefings |
| `"task"` | `scheduler/runner.ts` | `jarvis-scheduler` | Execute custom task prompts |
| `"checkin"` | `scheduler/runner.ts` | `jarvis-scheduler` | Goal deadline reminders and check-ins |

## Three Extraction Pipelines

None of the three runs on a turn another agent sent or on a `/chat` button's instruction (`skipExtractions`, and the marker check in `src/core/message-processor.ts`).

### 1. Memory Extraction (`src/memory/extractor.ts`)

**Trigger:** Every user+assistant exchange, fire-and-forget.

**Flow:**
1. Build prompt with user message + assistant response
2. `runHaikuExtraction({ source: "memory", entrypoint: "jarvis-memory", prompt, haikuBackend, onResult })` (`src/ai/haiku-extraction.ts`, routed through the Haiku router)
3. Haiku returns `{worth_remembering: bool, summary?, tags?}`
4. If worth remembering: `generateEmbedding(summary)` → `saveMemory()` with embedding vector

**What qualifies:** User facts, preferences, decisions, project details, recurring topics.
**Not extracted:** Greetings, thanks, simple lookups, small talk.

### 2. Goal Detection (`src/goals/detector.ts`)

**Trigger:** Every user+assistant exchange, fire-and-forget.

**Flow:**
1. Fetch active goals for context (`getActiveGoals()`)
2. Build prompt including active goals list
3. `runHaikuExtraction({ source: "goals", entrypoint: "jarvis-goals", … })`
4. Haiku returns `{action: "none"|"new"|"completed", title?, description?, deadline?, tags?, completedGoalTitle?}`
5. New: `saveGoal()` | Completed: fuzzy title match → `updateGoalStatus(id, "completed")`
6. A new goal saved outside Telegram, in a chat only the user reads, gets one line in chat: it is saved, and no reminder will be sent. The scheduler reads only goals with platform `telegram` or NULL.

**Completion matching:** Case-insensitive substring match in both directions.

### 3. Schedule Detection (`src/scheduler/detector.ts`)

**Trigger:** Every user+assistant exchange, fire-and-forget.

**Flow:**
1. **Gate** (span `schedule_gate`): one Haiku call that reads the user's message alone and returns `{asks, request: "new"|"change"|"accept"|"refers"|"none"}`. "refers" is a fragment or a pick that means nothing without the turn before it. `none` stops here. `readReply`, which reads both calls, takes one JSON object, also with text around it, only with one of these words; anything else (cut off, a list, two objects) is `parse_failed` on the span and in the log, both with the reply's length and never its text, and stores nothing
2. **Details** (span `schedule_detection`): a second call, only after the gate, that reads the message, the answer and the user's enabled schedules for this bot, numbered (`listSchedules`). The answer may spell out a time the user left open, and after "accept" or "refers" it is what supplies the schedule. A turn on Telegram is offered only rows whose reminders go out (`remindersReach`), so it never lands in a row saved from web; a turn elsewhere is offered every row, those first
3. It returns `{action: "none"}`, `{action: "new", title, task_type, hour, minute, days, interval_ms, timezone, prompt}`, or `{action: "change", number, …}` with the complete schedule the row should have afterwards and `prompt_action` (`keep`, `add`, `replace`, `clear`) for its instruction. `hour` is null when neither the user nor the answer names a time: 09:00 for a new schedule, the stored time for a stored one. What no field can hold (an end date, the hours between which it runs) goes into `prompt`, also for a reminder. A number outside the list changes nothing, and the line says so. `sets` quotes the words of the answer that say a schedule is made or changed, null when it only offers or asks: after "accept" or "refers" code stores nothing without a quote that is in the answer (`isQuoted`), while a direct request is stored anyway. `more` is true when the message asked for a second schedule, which is not stored and is told of
4. Both calls run through `runHaikuExtraction({ source: "schedule", entrypoint: "jarvis-schedule-detector", … })`; the second is started before the first ends, so `waitForPendingExtractions` covers both
5. `src/scheduler/schedule-target.ts` checks every field in one place (`readWish`: what the turn wants to change against the row the model saw) and works out what to write (`planChange`, `planNew`). Hour and minute are one value. A field with a value that cannot be used keeps the stored value on a change and stops a new schedule; it never means "none", and an interval that cannot be used takes the time and days of its answer with it. A schedule that repeats at an interval keeps no weekday or time of day: its `schedule_days` are null, and the line says so. A zone is an IANA name in its canonical spelling (`readZone`, also for `PUT /api/tasks/:id`). `changeEnabledTask` reads the row again under a lock and applies the wish to it as it is then, and `updateScheduledTask` writes under the same lock. `findSimilarTask` still catches a "new" answer with an exact stored title, whatever its type: the prompt's defaults then count as no opinion, a named time makes an interval daily, and a stored instruction stays
6. **Notice** (`src/scheduler/schedule-notice.ts`): one line in chat says what was saved or changed, the first run of a schedule that is new as an interval or becomes one, and each thing that was asked for and not done, with its reason. It comes after the answer, is not stored in the history, and shows the title and instruction as written (`formatNotice`, `src/core/response-handler.ts`). Where others read the chat (`isSharedChat`: a Slack channel, a Telegram group) the instruction's text is left out, and a schedule stored before the turn is never named. Sending holds no extraction slot (`trackSend`), and a shutdown waits for it. A row whose platform is not `telegram` or NULL is never run (`getTasksDueNow`), and the line says so. On web it is a `notice` event that names the message it stands below, not a bot message (`src/chat/views/components/chat-notice-ui.ts`)

**Task types:** `"reminder"` | `"briefing"` | `"custom"`

## Prompt Builder (`src/ai/prompt-builder.ts`)

Assembles full context for the main Claude call.

**Parallel data loading (5 concurrent queries):**
1. `getRecentMessages(userId, 20, botName, threadId, { excludeProactive: true })` — thread-scoped conversation history
2. `generateEmbedding(currentMessage)` — vector for memory search
3. `getActiveGoals(userId, botName)`
4. `getScheduledTasksForUser(userId, botName)`
5. `getRecentAlerts(userId, botName, 24, 5)` — recent proactive messages

**Then:** `searchMemoriesHybrid(userId, currentMessage, queryEmbedding, 5, botName)` — see Hybrid Memory Search below.

**System prompt** (stable across turns, so it caches; joined with `\n\n`): the bot's persona (CLAUDE.md), user identity, tool restrictions, then standing rules (research nudge, component rules, turn instruction).

**User prompt:** `<conversation_history>`, then a `<context>` block with this turn's memories (`"- {summary} [{tags}]"`, personal and shared), active goals, scheduled tasks, recent alerts and Slack channel messages, then the message.

**Returns:** `PromptBuildResult` with prompts + timing metadata (dbHistoryMs, embeddingMs, memorySearchMs, counts).

## Embeddings (`src/ai/embeddings.ts`)

**Model:** `Xenova/all-MiniLM-L6-v2` (local, `@huggingface/transformers`, q8 quantized)
**Output:** 384-dimensional vectors

- Lazy singleton via `getExtractor()` — initialized once, cached
- `warmupEmbeddings()` called at startup to avoid cold-start on first message
- Used at **query time** (prompt builder) and **storage time** (memory extractor)

## Hybrid Memory Search (`src/db/memories.ts`)

**Function:** `searchMemoriesHybrid(userId, query, embedding, limit, botName?, tags?)`

Combines two ranking signals via Reciprocal Rank Fusion (RRF):
- **FTS:** `plainto_tsquery('english', query)` against `search_vector` (GIN index) — top 20
- **Vector:** `embedding <=> query_embedding::vector` cosine distance (HNSW index) — top 20
- **RRF score:** `1/(60+fts_rank) + 1/(60+vec_rank)` via FULL OUTER JOIN
- Returns top `limit` memories by combined score
- Falls back to FTS-only if embedding is null

## Token Tracking

**Two separate systems unified on dashboard:**

| System | Table | What's tracked |
|---|---|---|
| Main Claude | `messages` | `input_tokens`, `output_tokens` per message |
| Async Haiku | `haiku_usage` | `source`, `model`, `input_tokens`, `output_tokens` per call |

**Dashboard stats** (`src/db/stats.ts`): `getDashboardStats()` uses CTEs to query BOTH tables, combining `totalTokens`, `tokensToday`, and `tokensByDay` chart data.

**Input tokens** = `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`.

## Unified Scheduler (`src/scheduler/runner.ts`)

Runs on configurable interval (default 60s). Guard `tickRunning` prevents overlap.

**Three sequential jobs per tick:**

1. **Scheduled tasks** (`task-executor.ts`): `getTasksDueNow()` → update `next_run_at` FIRST (prevent re-fire) → `callHaikuMessageWithFallback()` → Telegram
2. **Goal deadline reminders** (`goal-runner.ts`): Deadline within 24h, not reminded in 12h → `callHaikuMessageWithFallback()` → Telegram
3. **Goal check-ins** (`goal-runner.ts`): Not checked in 3+ days → `callHaikuMessageWithFallback()` → Telegram (max 1 per tick). A failed one waits 5, 15, 45, then 60 minutes, and the next stale goal goes on the next tick

## Key Files

| File | Purpose |
|---|---|
| `src/scheduler/executor.ts` | Shared Haiku executor + token tracking |
| `src/memory/extractor.ts` | Memory extraction pipeline |
| `src/goals/detector.ts` | Goal detection pipeline |
| `src/scheduler/detector.ts` | Schedule detection pipeline |
| `src/scheduler/runner.ts` | Unified scheduler (tasks + reminders + check-ins) |
| `src/ai/prompt-builder.ts` | Context assembly for main Claude call |
| `src/ai/executor.ts` | Main Claude CLI executor with timeout |
| `src/ai/result-parser.ts` | Parse Claude CLI JSON output |
| `src/ai/embeddings.ts` | Local MiniLM embedding model |
| `src/db/memories.ts` | Memory CRUD + hybrid search |
| `src/db/goals.ts` | Goal CRUD |
| `src/db/scheduled-tasks.ts` | Scheduled task CRUD + next_run_at computation |
| `src/db/stats.ts` | Dashboard stats (combines both token sources) |
| `src/core/message-processor.ts` | Orchestrates message flow (Telegram, Slack, web) |
| `src/core/metadata-extractor.ts` | Fires the three extraction pipelines |
| `src/ai/haiku-extraction.ts` | `runHaikuExtraction()` — shared extractor wrapper (router, tracing, JSON parse) |

## Adding a New Extraction Pipeline

Follow the existing pattern:

1. Create `src/<domain>/detector.ts` with `extract<Domain>Async(input, config)` function
2. Build a prompt instructing Haiku what to detect, with clear JSON output schema
3. Call `runHaikuExtraction({ source: "<source-label>", entrypoint: "jarvis-<domain>", prompt, haikuBackend, onResult })`
4. Parse response and save to DB via `src/db/<domain>.ts`
5. Wire into `src/core/metadata-extractor.ts` as fire-and-forget alongside existing extractors
6. Add source label to dashboard stats if token visibility needed
7. If context needed in main prompt: add to `buildPrompt()` parallel queries and the user turn's `<context>` block

For detailed implementation patterns, read the existing extractors — they all follow the same structure: prompt construction, one `runHaikuExtraction()` call, conditional DB save in `onResult`.
