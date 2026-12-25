# The assistant: how a message is handled

Every platform (Telegram, Slack, web chat) hands a message to the same core processor in `src/core/`. This page describes that pipeline and the assistant features around it: memory, goals, scheduled tasks, watchers, voice and tracing.

Back to the [main README](../../README.md). Configuring bots and connectors: [`bots/README.md`](../../bots/README.md). Every environment variable, with its default and its traps: [`.claude/skills/muninn-env/SKILL.md`](../../.claude/skills/muninn-env/SKILL.md).

### Core Message Pipeline

All platforms (Telegram, Slack, Web) converge on the same core message processor:

```mermaid
sequenceDiagram
    participant P as Platform<br/>(Telegram/Slack/Web)
    participant C as Core Processor
    participant AI as AI Connector
    participant DB as PostgreSQL
    participant E as Extractors

    P->>C: processMessage(text, callbacks)
    C->>DB: Load history, memories, goals
    C->>AI: Build prompt → Execute
    AI-->>P: Stream deltas (text, intent, tool status)
    AI->>C: Final response
    C->>DB: Save message + trace
    C->>P: formatAndSend()
    C-->>E: Fire-and-forget: memory, goals, schedules
```

## How It Works

### Memory

After each conversation exchange, the bot asynchronously asks Claude Haiku whether the exchange contains facts worth remembering (preferences, decisions, project details). If so, it stores a summary with tags and a vector embedding for later semantic retrieval. Memories are scoped as `personal` (per-user) or `shared` (visible to all users of a bot) — Haiku auto-classifies during extraction. With `MUNINN_AUTH` set to an authenticating mode the read side narrows to the reader's own rows, so a `shared` memory no longer crosses between identities.

### Goals

Goals, commitments, and deadlines are detected from conversations. Active goals are injected into the prompt context. A unified background scheduler sends:
- **Deadline reminders** — 24 hours before a deadline (max once per 12h)
- **Check-ins** — When a goal hasn't been discussed in 3+ days (max 1 per scheduler tick)

Reminders and check-ins only go out on Telegram. A goal saved from web chat or a Slack direct message gets one line in chat that says so.

### Scheduled Tasks

Recurring task requests are detected from conversation (e.g. "remind me every morning at 8 to review my goals"). It takes the user to start one: a first Haiku call reads their message alone, and only if it asks for a schedule or a change to one, accepts something ("yes please"), or leans on what was said before it ("the second one", "and the cat on Fridays") does a second call read the bot's answer and the schedules the user already has. In the last two cases the answer supplies the details, that call also gets what the bot said right before the message, and nothing is stored while the answer only offers or asks. Before it stores a new schedule then, a third call checks that the two were talking about one before the answer brought it up. The messages of one user to one bot are handled in order. A change names one stored schedule and the complete state it should have afterwards, so moving the time keeps the days and the instruction; a turn on web or Slack can change a Telegram schedule. A schedule can also repeat every so many minutes, hours, days or weeks (a minute to a year); it then has no weekday or time of day to move, and an "every other Tuesday" runs from its first date. Monthly or yearly schedules cannot be stored, and the line says so. A new schedule nobody named a time for runs at 09:00, unless the answer asks when it should come: then nothing is stored until the user has said it. Asking again for a schedule by its stored title changes only what the message names and never its instruction. One line after the answer tells the user what was saved or changed, and what was asked for and not done; where others read the chat it never names a schedule stored earlier. The line is not stored in the history, so a reloaded web chat no longer shows it. Scheduled tasks only run for Telegram, and the line says so when one is saved elsewhere. Three task types:
- **reminder** — Simple recurring messages
- **briefing** — AI-generated summaries with goals and context
- **custom** — Arbitrary prompts run through Claude Haiku

Supports cron-style (hour/minute/days) and interval-style (every N ms) scheduling, timezone-aware.

### Watchers

Background monitors that check external services at intervals:
- **Email** — Spawns Haiku with the bot's Gmail MCP to search and evaluate unread emails
- **X/Twitter** — Fetches home timeline via [huginn](https://github.com/RuneLind/huginn)'s cookie-based GraphQL fetcher, Haiku summarizes into a morning digest. Tweet-level dedup via `trackingIds`.
- Quiet hours support (per-user, timezone-aware, overnight ranges like 22-08)
- Dedup via rolling window of notified IDs + content hashes
- Configurable prompts per watcher (custom or sensible defaults), time-of-day scheduling (hour/minute in config)

### Voice

Send a voice message and the bot will transcribe it (whisper-cli), process it through Claude, and reply with both text and a voice message (mirror mode).

### Tracing & Tool Tracking

Every request creates a trace — a tree of timed spans (prompt build, Claude execution, DB saves, send). MCP tool calls (Gmail, Calendar, etc.) are captured from the stream events. Each tool call becomes a child span with its own timing, visible in the traces dashboard waterfall.

### Prompt Assembly

Each request assembles a prompt from multiple sources:

```mermaid
graph TB
    PERSONA[Persona — CLAUDE.md] --> PROMPT
    MEMORIES[Relevant Memories — hybrid search] --> PROMPT
    GOALS[Active Goals] --> PROMPT
    TASKS[Scheduled Tasks] --> PROMPT
    HISTORY[Thread-scoped Chat History] --> PROMPT
    PROMPT[Assembled Prompt] --> AI[AI Connector]
```

