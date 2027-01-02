/**
 * OpenAPI 3.1.0 specification for the Muninn Dashboard API.
 *
 * Covers all JSON API endpoints from both dashboard routes (/) and
 * chat routes (/chat). Excludes HTML pages, CORS OPTIONS, WebSocket,
 * and SSE streaming endpoints.
 */

// ---------------------------------------------------------------------------
// Helpers to reduce repetition
// ---------------------------------------------------------------------------

const botQuery = {
  name: "bot",
  in: "query" as const,
  schema: { type: "string" as const },
  description: "Filter by bot name",
  required: false,
};

function limitQuery(defaultVal: number, max: number) {
  return {
    name: "limit",
    in: "query" as const,
    schema: { type: "integer" as const, default: defaultVal, maximum: max, minimum: 1 },
    description: `Max results (default ${defaultVal}, max ${max})`,
    required: false,
  };
}

function pathId(name: string, description: string) {
  return {
    name,
    in: "path" as const,
    schema: { type: "string" as const },
    description,
    required: true,
  };
}

const errorResponse = {
  description: "Error",
  content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
};

/** A typed text the scanner stopped (`src/chat/input-scan.ts`); all only when `WIKI_ANSWER_SCANNER` is set. */
const inputRefusals = {
  "413": {
    description: "The typed fields hold more than 20 000 characters together (`code` is `text_too_long`): nothing was stored or sent",
    content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" }, code: { type: "string" } } } } },
  },
  "422": {
    description: "The text holds a national identity number: nothing was stored or sent. `error` is a Norwegian sentence; `reasons` name the line and kind, the number masked",
    content: {
      "application/json": {
        schema: {
          type: "object",
          properties: { error: { type: "string" }, code: { type: "string", enum: ["scanner_refused"] }, reasons: { type: "array", items: { type: "string" } }, moreReasons: { type: "integer" } },
        },
      },
    },
  },
  "503": {
    description: "The scanner could not run (`code` is `scanner_unavailable`): nothing was stored or sent",
    content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" }, code: { type: "string" } } } } },
  },
};

// ---------------------------------------------------------------------------
// Spec
// ---------------------------------------------------------------------------

export const spec = {
  openapi: "3.1.0",
  info: {
    title: "Muninn API",
    version: "1.0.0",
    description: "Dashboard and Chat API for the Muninn multi-bot AI assistant platform.",
  },
  servers: [{ url: "/", description: "Current host" }],

  tags: [
    { name: "Core", description: "Bots, stats, and activity" },
    { name: "Users", description: "User summaries and settings" },
    { name: "Messages", description: "Conversation messages" },
    { name: "Memory", description: "Memories CRUD and search" },
    { name: "Goals & Tasks", description: "Goals and scheduled tasks" },
    { name: "Threads", description: "Conversation threads (per-user+bot)" },
    { name: "Traces", description: "Request tracing and prompt snapshots" },
    { name: "Watchers", description: "Background watchers" },
    { name: "Slack", description: "Slack analytics" },
    { name: "Usage", description: "Usage of the instance, for its operator" },
    { name: "Logs", description: "JSONL log file access" },
    { name: "Knowledge Search", description: "Knowledge API proxy" },
    { name: "Research", description: "Research workbench" },
    { name: "MCP Debug", description: "MCP server debugging" },
    { name: "YouTube", description: "YouTube summarizer and browse" },
    { name: "Chat", description: "Chat API (mounted at /chat)" },
  ],

  components: {
    schemas: {
      Error: {
        type: "object" as const,
        properties: {
          error: { type: "string" as const },
        },
        required: ["error"],
      },
      Thread: {
        type: "object" as const,
        properties: {
          id: { type: "string" as const, format: "uuid" },
          userId: { type: "string" as const },
          botName: { type: "string" as const },
          name: { type: "string" as const },
          createdAt: { type: "integer" as const, description: "Epoch ms" },
          lastActiveAt: { type: "integer" as const, description: "Epoch ms" },
        },
      },
      Memory: {
        type: "object" as const,
        properties: {
          id: { type: "integer" as const },
          userId: { type: "string" as const },
          botName: { type: "string" as const },
          content: { type: "string" as const },
          scope: { type: "string" as const, enum: ["personal", "shared"] },
          createdAt: { type: "integer" as const },
        },
      },
      Goal: {
        type: "object" as const,
        properties: {
          id: { type: "integer" as const },
          userId: { type: "string" as const },
          title: { type: "string" as const },
          status: { type: "string" as const },
          createdAt: { type: "integer" as const },
        },
      },
      ScheduledTask: {
        type: "object" as const,
        properties: {
          id: { type: "integer" as const },
          userId: { type: "string" as const },
          botName: { type: "string" as const },
          description: { type: "string" as const },
          scheduledAt: { type: "integer" as const },
        },
      },
      Watcher: {
        type: "object" as const,
        properties: {
          id: { type: "integer" as const },
          userId: { type: "string" as const },
          botName: { type: "string" as const },
          type: { type: "string" as const },
          filter: { type: "string" as const },
          intervalMs: { type: "integer" as const },
        },
      },
      Message: {
        type: "object" as const,
        properties: {
          id: { type: "integer" as const },
          role: { type: "string" as const, enum: ["user", "assistant"] },
          content: { type: "string" as const },
          createdAt: { type: "integer" as const },
          threadId: { type: ["string", "null"] as const },
        },
      },
      Conversation: {
        type: "object" as const,
        properties: {
          id: { type: "string" as const },
          type: { type: "string" as const, enum: ["telegram_dm", "slack_dm", "slack_channel", "slack_assistant", "web"] },
          botName: { type: "string" as const },
          userId: { type: "string" as const },
          username: { type: "string" as const },
          channelName: { type: ["string", "null"] as const },
          messageCount: { type: "integer" as const },
          threadStatus: { type: "object" as const, additionalProperties: { type: "object" as const, additionalProperties: { type: "string" as const } }, description: "Statuses of the running turns, by thread id and turn id; an idle thread has no entry" },
        },
      },
    },
  },

  paths: {
    // ===================== Core =====================

    "/api/bots": {
      get: {
        tags: ["Core"],
        summary: "List bot names",
        description: "Returns distinct bot names from the messages table.",
        operationId: "getBots",
        responses: {
          "200": {
            description: "OK",
            content: { "application/json": { schema: { type: "object", properties: { bots: { type: "array", items: { type: "string" } } } } } },
          },
          "500": errorResponse,
        },
      },
    },

    "/api/self-check": {
      get: {
        tags: ["Core"],
        summary: "Check what this instance depends on",
        description:
          "Admin only. Makes one call to each bot's chat model (on openai-compat the first request of a chat turn) and to the helper model, pings each bot's MCP servers, and reads the wiki mirrors' age and the applied migrations. " +
          "Concurrent requests share one run and a finished result is reused for a minute. Always 200: read `ok`. No error text: that is in the log.",
        operationId: "getSelfCheck",
        responses: {
          "200": {
            description: "The result",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ok", "startedAt", "finishedAt", "durationMs", "ref", "items"],
                  properties: {
                    ok: { type: "boolean", description: "No item failed; a skipped item does not count against it" },
                    startedAt: { type: "integer", description: "Epoch ms" },
                    finishedAt: { type: "integer", description: "Epoch ms" },
                    durationMs: { type: "integer" },
                    ref: { type: ["string", "null"], description: "The image tag or commit this process runs" },
                    items: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["kind", "name", "status", "detail", "durationMs"],
                        properties: {
                          kind: { type: "string", enum: ["bots", "chat-model", "helper-model", "mcp-server", "wiki-mirror", "migrations", "ref"] },
                          name: { type: "string" },
                          status: { type: "string", enum: ["ok", "failed", "skipped"] },
                          detail: { type: "string", description: "One short sentence" },
                          durationMs: { type: "integer" },
                          model: { type: "string" },
                          bots: { type: "array", items: { type: "string" }, description: "The bots a helper-model item covers" },
                          lastSuccessAt: { type: ["integer", "null"], description: "A mirror's last complete poll, epoch ms" },
                          ageMs: { type: ["integer", "null"] },
                          applied: { type: ["string", "null"], description: "The newest applied migration" },
                          shipped: { type: ["string", "null"], description: "The newest migration in the image" },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          "403": errorResponse,
        },
      },
    },

    "/api/stats": {
      get: {
        tags: ["Core"],
        summary: "Dashboard statistics",
        description: "Aggregate stats: message counts, token usage, 7-day chart data.",
        operationId: "getStats",
        parameters: [botQuery],
        responses: {
          "200": { description: "Dashboard stats object" },
          "500": errorResponse,
        },
      },
    },

    "/api/activity": {
      get: {
        tags: ["Core"],
        summary: "Recent activity events",
        description: "Returns the 50 most recent in-memory activity events plus aggregate stats.",
        operationId: "getActivity",
        responses: {
          "200": { description: "Activity events and stats" },
        },
      },
    },

    // ===================== Users =====================

    "/api/users": {
      get: {
        tags: ["Users"],
        summary: "User summaries",
        description: "Summarised list of all users with message/memory counts.",
        operationId: "getUsers",
        parameters: [botQuery],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { users: { type: "array", items: { type: "object" } } } } } } },
          "500": errorResponse,
        },
      },
      post: {
        tags: ["Users"],
        summary: "Create user",
        description: "Create a new user in the users table and provision a default thread.",
        operationId: "createUser",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", required: ["userId", "username", "botName"], properties: { userId: { type: "string", description: "Platform user ID (e.g. Slack ID)" }, username: { type: "string", description: "Display name" }, botName: { type: "string", description: "Bot name" } } } } },
        },
        responses: {
          "201": { description: "User created" },
          "400": errorResponse,
          "500": errorResponse,
        },
      },
    },

    "/api/users/{userId}/overview": {
      get: {
        tags: ["Users"],
        summary: "User overview",
        description: "Detailed overview for a single user: messages, memories, goals, tasks.",
        operationId: "getUserOverview",
        parameters: [pathId("userId", "Telegram user ID"), botQuery],
        responses: {
          "200": { description: "User overview object" },
          "400": errorResponse,
          "500": errorResponse,
        },
      },
    },

    "/api/user-settings/{userId}": {
      get: {
        tags: ["Users"],
        summary: "User settings",
        description: "Per-user settings (quiet hours, timezone, etc.).",
        operationId: "getUserSettings",
        parameters: [pathId("userId", "Telegram user ID")],
        responses: {
          "200": { description: "Settings object" },
          "400": errorResponse,
          "500": errorResponse,
        },
      },
    },

    // ===================== Messages =====================

    "/api/messages/{userId}": {
      get: {
        tags: ["Messages"],
        summary: "Recent messages for user",
        description: "Conversation messages for a user, optionally filtered by bot and thread.",
        operationId: "getMessages",
        parameters: [
          pathId("userId", "Telegram user ID"),
          limitQuery(50, 200),
          botQuery,
          { name: "thread", in: "query", schema: { type: "string" }, description: "Thread ID filter", required: false },
        ],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { messages: { type: "array", items: { $ref: "#/components/schemas/Message" } } } } } } },
          "400": errorResponse,
        },
      },
    },

    // ===================== Memory =====================

    "/api/memories": {
      get: {
        tags: ["Memory"],
        summary: "Recent memories",
        description: "Most recent memories across all users.",
        operationId: "getMemories",
        parameters: [limitQuery(20, 100), botQuery],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { memories: { type: "array", items: { $ref: "#/components/schemas/Memory" } } } } } } },
          "500": errorResponse,
        },
      },
    },

    "/api/memories/by-user": {
      get: {
        tags: ["Memory"],
        summary: "Memories grouped by user",
        description: "Memory counts and summaries grouped by user ID.",
        operationId: "getMemoriesByUser",
        parameters: [botQuery],
        responses: {
          "200": { description: "Grouped memory data" },
          "500": errorResponse,
        },
      },
    },

    "/api/memories/user/{userId}": {
      get: {
        tags: ["Memory"],
        summary: "Memories for a user",
        description: "All memories for a specific user.",
        operationId: "getMemoriesForUser",
        parameters: [pathId("userId", "User ID"), limitQuery(20, 100), botQuery],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { memories: { type: "array", items: { $ref: "#/components/schemas/Memory" } } } } } } },
          "400": errorResponse,
          "500": errorResponse,
        },
      },
    },

    "/api/memsearch": {
      get: {
        tags: ["Memory"],
        summary: "Search memories",
        description: "Hybrid, semantic, or text search across memories using embeddings.",
        operationId: "searchMemories",
        parameters: [
          { name: "q", in: "query", schema: { type: "string" }, description: "Search query", required: true },
          { name: "mode", in: "query", schema: { type: "string", enum: ["hybrid", "semantic", "text"], default: "hybrid" }, description: "Search mode", required: false },
          limitQuery(25, 100),
          botQuery,
          { name: "scope", in: "query", schema: { type: "string", enum: ["personal", "shared"] }, description: "Memory scope filter", required: false },
        ],
        responses: {
          "200": { description: "Search results with similarity scores" },
          "500": errorResponse,
        },
      },
    },

    "/api/memsearch-stats": {
      get: {
        tags: ["Memory"],
        summary: "Memory search statistics",
        description: "Embedding coverage and memory count stats.",
        operationId: "getMemsearchStats",
        parameters: [botQuery],
        responses: {
          "200": { description: "Search stats" },
          "500": errorResponse,
        },
      },
    },

    // ===================== Goals & Tasks =====================

    "/api/goals": {
      get: {
        tags: ["Goals & Tasks"],
        summary: "All goals",
        description: "All goals across users.",
        operationId: "getAllGoals",
        parameters: [botQuery],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { goals: { type: "array", items: { $ref: "#/components/schemas/Goal" } } } } } } },
          "500": errorResponse,
        },
      },
    },

    "/api/goals/{userId}": {
      get: {
        tags: ["Goals & Tasks"],
        summary: "Active goals for user",
        description: "Active goals for a specific user.",
        operationId: "getUserGoals",
        parameters: [pathId("userId", "User ID"), botQuery],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { goals: { type: "array", items: { $ref: "#/components/schemas/Goal" } } } } } } },
          "400": errorResponse,
        },
      },
    },

    "/api/tasks": {
      get: {
        tags: ["Goals & Tasks"],
        summary: "All scheduled tasks",
        description: "All scheduled tasks across users.",
        operationId: "getAllTasks",
        parameters: [botQuery],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { tasks: { type: "array", items: { $ref: "#/components/schemas/ScheduledTask" } } } } } } },
          "500": errorResponse,
        },
      },
    },

    "/api/scheduled-tasks/{userId}": {
      get: {
        tags: ["Goals & Tasks"],
        summary: "Scheduled tasks for user",
        description: "Scheduled tasks for a specific user.",
        operationId: "getUserScheduledTasks",
        parameters: [pathId("userId", "User ID"), botQuery],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { tasks: { type: "array", items: { $ref: "#/components/schemas/ScheduledTask" } } } } } } },
          "400": errorResponse,
        },
      },
    },

    // ===================== Threads =====================

    "/api/threads": {
      get: {
        tags: ["Threads"],
        summary: "List all threads",
        description: "All conversation threads, optionally filtered by bot.",
        operationId: "getThreads",
        parameters: [botQuery],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { threads: { type: "array", items: { $ref: "#/components/schemas/Thread" } } } } } } },
          "500": errorResponse,
        },
      },
    },

    "/api/threads/{id}": {
      delete: {
        tags: ["Threads"],
        summary: "Delete a thread",
        description: "Deletes a thread, its messages, the memories still linked to those messages, and its Jira drafts that were not saved. A memory whose message the chat-text retention (CHAT_TEXT_RETENTION_DAYS) already deleted stays, and so do goals. Cannot delete the 'main' thread.",
        operationId: "deleteThread",
        parameters: [pathId("id", "Thread UUID")],
        responses: {
          "200": { description: "Deleted", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" }, thread: { $ref: "#/components/schemas/Thread" } } } } } },
          "404": errorResponse,
          "500": errorResponse,
        },
      },
    },

    // ===================== Traces =====================

    "/api/traces": {
      get: {
        tags: ["Traces"],
        summary: "Recent traces",
        description: "Paginated list of recent request traces.",
        operationId: "getTraces",
        parameters: [
          limitQuery(50, 200),
          { name: "offset", in: "query", schema: { type: "integer", default: 0 }, description: "Pagination offset", required: false },
          botQuery,
          { name: "name", in: "query", schema: { type: "string" }, description: "Filter by trace name. Also matches a scheduler tick's work-unit child names (task:*, watcher:*, goal_reminders, goal_checkins, alert_digests, failure_alerts) — the names such ticks are renamed after in the list — so 'watcher:email' returns the ticks that ran the email watcher, while 'scheduler_tick' still returns every tick.", required: false },
          { name: "failed", in: "query", schema: { type: "string", enum: ["1"] }, description: "1: only the runs `/api/trace-stats` counts in `errorCount`, which failed or had a failed step in the last 24 hours.", required: false },
        ],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { traces: { type: "array", items: { type: "object" } } } } } } },
          "500": errorResponse,
        },
      },
    },

    "/api/traces/{traceId}": {
      get: {
        tags: ["Traces"],
        summary: "Get trace spans",
        description: "All spans for a specific trace, including child spans for tool calls.",
        operationId: "getTrace",
        parameters: [pathId("traceId", "Trace ID (UUID)")],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { spans: { type: "array", items: { type: "object" } } } } } } },
          "500": errorResponse,
        },
      },
    },

    "/api/prompts/{traceId}": {
      get: {
        tags: ["Traces"],
        summary: "Get prompt snapshot",
        description: "The full prompt snapshot (persona, memories, goals, history) used for a trace.",
        operationId: "getPromptSnapshot",
        parameters: [
          pathId("traceId", "Trace ID (UUID)"),
          {
            name: "pass",
            in: "query",
            required: false,
            schema: { type: "string" },
            description:
              "One pass of a multi-pass trace — a capture stores a row per model call (`claude`, and `claude:select` for the YouTube selection pass). Absent, the summary pass wins, then the chat pass.",
          },
        ],
        responses: {
          "200": { description: "Prompt snapshot object" },
          "404": errorResponse,
          "500": errorResponse,
        },
      },
    },

    "/api/trace-stats": {
      get: {
        tags: ["Traces"],
        summary: "Trace statistics",
        description: "Trace stats for the last 24 hours. `errorCount` is the runs that failed or had a failed step; `sleptCount` is how many of those failed only because the machine slept.",
        operationId: "getTraceStats",
        parameters: [botQuery],
        responses: {
          "200": { description: "Trace stats" },
          "500": errorResponse,
        },
      },
    },

    "/api/trace-filters": {
      get: {
        tags: ["Traces"],
        summary: "Trace filter options",
        description: "Available filter values for the traces UI (bot names, trace names — including the work-unit child names scheduler ticks are renamed after).",
        operationId: "getTraceFilters",
        responses: {
          "200": { description: "Filter options" },
          "500": errorResponse,
        },
      },
    },

    // ===================== Watchers =====================

    "/api/watchers": {
      get: {
        tags: ["Watchers"],
        summary: "All watchers",
        description: "All registered background watchers.",
        operationId: "getWatchers",
        parameters: [botQuery],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { watchers: { type: "array", items: { $ref: "#/components/schemas/Watcher" } } } } } } },
          "500": errorResponse,
        },
      },
    },

    // ===================== Slack =====================

    "/api/slack-analytics": {
      get: {
        tags: ["Slack"],
        summary: "Slack analytics",
        description: "Slack-specific usage analytics.",
        operationId: "getSlackAnalytics",
        parameters: [botQuery],
        responses: {
          "200": { description: "Slack analytics data" },
          "500": errorResponse,
        },
      },
    },

    // ===================== Usage =====================

    "/api/usage": {
      get: {
        tags: ["Usage"],
        summary: "Usage of the instance",
        description:
          "What the /usage page shows: active users per week (a count, never who), chat turns and failed turns per day, " +
          "the day, the bot and the conversation's address for the newest 50 thumbs-downs (`total` counts them all), and tool calls that failed or returned nothing. " +
          "`from` is the day of the oldest row a part rests on: a period before it is unknown, not zero. " +
          "A part that could not be read is null and named in `errors`. Admin-only; a read is audited where MUNINN_AUTH is entra.",
        operationId: "getUsage",
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },

    // ===================== Logs =====================

    "/api/logs/dates": {
      get: {
        tags: ["Logs"],
        summary: "Available log dates",
        description: "Lists dates for which JSONL log files exist.",
        operationId: "getLogDates",
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { dates: { type: "array", items: { type: "string", format: "date" } } } } } } },
        },
      },
    },

    "/api/logs": {
      get: {
        tags: ["Logs"],
        summary: "Read log entries",
        description: "All log entries for a specific date.",
        operationId: "getLogs",
        parameters: [
          { name: "date", in: "query", schema: { type: "string", format: "date" }, description: "Date in YYYY-MM-DD format", required: true },
        ],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { entries: { type: "array", items: { type: "object" } } } } } } },
          "400": errorResponse,
          "500": errorResponse,
        },
      },
    },

    "/api/logs/tail": {
      get: {
        tags: ["Logs"],
        summary: "Tail log entries",
        description: "Returns log entries after a given timestamp for live tailing.",
        operationId: "tailLogs",
        parameters: [
          { name: "date", in: "query", schema: { type: "string", format: "date" }, description: "Date in YYYY-MM-DD format", required: true },
          { name: "after", in: "query", schema: { type: "string" }, description: "ISO timestamp — return entries after this", required: true },
        ],
        responses: {
          "200": { description: "New log entries" },
          "400": errorResponse,
          "500": errorResponse,
        },
      },
    },

    // ===================== Knowledge Search =====================

    "/api/search/health": {
      get: {
        tags: ["Knowledge Search"],
        summary: "Knowledge API health",
        description: "Proxied health check for the external Knowledge API.",
        operationId: "searchHealth",
        responses: {
          "200": { description: "Healthy" },
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/search/collections": {
      get: {
        tags: ["Knowledge Search"],
        summary: "List collections",
        description: "Lists all document collections from the Knowledge API.",
        operationId: "searchCollections",
        responses: {
          "200": { description: "Collections list" },
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/search/search": {
      get: {
        tags: ["Knowledge Search"],
        summary: "Search knowledge base",
        description: "Full-text + semantic search across knowledge collections. Without a collection filter the results are not reranked.",
        operationId: "searchKnowledge",
        parameters: [
          { name: "q", in: "query", schema: { type: "string" }, description: "Search query", required: true },
          limitQuery(10, 100),
          { name: "collection", in: "query", schema: { type: "string" }, description: "Collection filter (repeatable)", required: false },
        ],
        responses: {
          "200": { description: "Search results" },
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/search/collection/{name}/documents": {
      get: {
        tags: ["Knowledge Search"],
        summary: "List collection documents",
        description: "All documents in a specific collection.",
        operationId: "searchCollectionDocuments",
        parameters: [pathId("name", "Collection name")],
        responses: {
          "200": { description: "Documents list" },
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/search/document/{collection}/{docPath}": {
      get: {
        tags: ["Knowledge Search"],
        summary: "Get document",
        description: "Retrieve a specific document by collection and document path.",
        operationId: "searchGetDocument",
        parameters: [
          pathId("collection", "Collection name"),
          pathId("docPath", "Document path (may contain slashes)"),
        ],
        responses: {
          "200": { description: "Document content" },
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/slides/search": {
      get: {
        tags: ["Knowledge Search"],
        summary: "Search the text on slides",
        description: "Finds the slides kept from saved videos by the words and figures written on them. One card for each video, the best first; without words the newest first. No model and no search at huginn.",
        operationId: "searchSlides",
        parameters: [
          { name: "q", in: "query", schema: { type: "string" }, description: "The words; the first 200 characters and twelve different words count", required: false },
          { name: "kind", in: "query", schema: { type: "string", enum: ["numbers", "text", "code", "screen", "little"] }, description: "Kind of slide", required: false },
          { name: "cat", in: "query", schema: { type: "string" }, description: "Category: the first folder of the saved document", required: false },
          { name: "n", in: "query", schema: { type: "integer", default: 48, maximum: 200 }, description: "Max cards; 0 gives the counts alone", required: false },
          { name: "for", in: "query", schema: { type: "string", enum: ["box"] }, description: "The find box: answers at once with the titles it has, and each card has the wiki page about its video (`page`) and the words around its line (`around`)", required: false },
        ],
        responses: {
          "200": { description: "Counts, and a card for each video" },
        },
      },
    },

    "/api/slides/video/{source}/{id}": {
      get: {
        tags: ["Knowledge Search"],
        summary: "One video's slides",
        description: "The slides kept from a video in order, each with its headline or else what it was said to show, what was said around it, the heading in the summary that shows it and the video at that second. What does not come in two seconds is left out.",
        operationId: "getSlideVideo",
        parameters: [pathId("source", "`youtube` or `vimeo`"), pathId("id", "The video's id at its source")],
        responses: {
          "200": { description: "The video's facts and its slides" },
          "404": { description: "No slides are kept of it" },
        },
      },
    },

    // ===================== Research =====================

    "/api/research/bots": {
      get: {
        tags: ["Research"],
        summary: "List research bots",
        description: "All discovered bots available for research. `firstBot` is the one a browser with no remembered bot opens on: `SUMMARIZER_BOT`, else the first.",
        operationId: "getResearchBots",
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { bots: { type: "array", items: { type: "object", properties: { name: { type: "string" } } } }, firstBot: { type: "string", nullable: true } } } } } },
        },
      },
    },

    "/api/research/bot-collections": {
      get: {
        tags: ["Research"],
        summary: "Bot knowledge collections",
        description: "Returns KNOWLEDGE_COLLECTIONS from a bot's .mcp.json env config.",
        operationId: "getResearchBotCollections",
        parameters: [botQuery],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { collections: { type: "array", items: { type: "string" } } } } } } },
        },
      },
    },

    "/api/research/tags": {
      get: {
        tags: ["Research"],
        summary: "Collection tags",
        description: "Tags for a knowledge collection.",
        operationId: "getResearchTags",
        parameters: [
          { name: "collection", in: "query", schema: { type: "string" }, description: "Collection name", required: true },
        ],
        responses: {
          "200": { description: "Tags list" },
          "400": errorResponse,
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/research/documents": {
      get: {
        tags: ["Research"],
        summary: "Collection documents",
        description: "All documents in a knowledge collection.",
        operationId: "getResearchDocuments",
        parameters: [
          { name: "collection", in: "query", schema: { type: "string" }, description: "Collection name", required: true },
        ],
        responses: {
          "200": { description: "Documents list" },
          "400": errorResponse,
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/research/document/{collection}/{docPath}": {
      get: {
        tags: ["Research"],
        summary: "Get research document",
        description: "Retrieve a single document from a collection.",
        operationId: "getResearchDocument",
        parameters: [
          pathId("collection", "Collection name"),
          pathId("docPath", "Document path"),
        ],
        responses: {
          "200": { description: "Document content" },
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/research/similar": {
      get: {
        tags: ["Research"],
        summary: "Similar documents",
        description: "Find similar documents by semantic search.",
        operationId: "getResearchSimilar",
        parameters: [
          { name: "q", in: "query", schema: { type: "string" }, description: "Search query", required: true },
          { name: "collection", in: "query", schema: { type: "string" }, description: "Collection filter", required: false },
        ],
        responses: {
          "200": { description: "Similar results" },
          "400": errorResponse,
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/research/chat": {
      post: {
        tags: ["Research"],
        summary: "Start research chat",
        description: "Creates a thread and queues a research prompt for bot processing. Returns a chat URL.",
        operationId: "postResearchChat",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  bot: { type: "string", description: "Bot name (defaults to first)" },
                  title: { type: "string", description: "Thread title (defaults to text excerpt)" },
                  text: { type: "string", description: "Research prompt / Jira content" },
                  userId: { type: "string", description: "User ID — required when multiple users exist for the bot" },
                  forceNew: { type: "boolean", description: "Create a new thread with timestamp suffix even if one with the same name exists" },
                },
                required: ["text"],
              },
            },
          },
        },
        responses: {
          ...inputRefusals,
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { threadId: { type: "string" }, conversationId: { type: "string" }, chatUrl: { type: "string" } } } } } },
          "400": { description: "Missing userId or user not found", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" }, needsUser: { type: "boolean" }, users: { type: "array", items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" } } } } } } } } },
          "409": { description: "Thread already exists (`threadExists`, with its id), or the name is a wiki page's Discuss thread (`nameTaken` with an `error`, no id)", content: { "application/json": { schema: { type: "object", properties: { threadExists: { type: "boolean" }, existingThreadId: { type: "string" }, nameTaken: { type: "boolean" }, error: { type: "string" }, existingThreadName: { type: "string" }, userId: { type: "string" }, botName: { type: "string" } } } } } },
          "500": errorResponse,
        },
      },
    },

    // ===================== MCP Debug =====================

    "/api/mcp/bots": {
      get: {
        tags: ["MCP Debug"],
        summary: "List MCP bots",
        description: "Bot names with MCP config available.",
        operationId: "getMcpBots",
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { bots: { type: "array", items: { type: "string" } } } } } } },
        },
      },
    },

    "/api/mcp/config": {
      get: {
        tags: ["MCP Debug"],
        summary: "Get bot MCP config",
        description: "Returns the .mcp.json configuration for a bot.",
        operationId: "getMcpConfig",
        parameters: [
          { name: "bot", in: "query", schema: { type: "string" }, description: "Bot name", required: true },
        ],
        responses: {
          "200": { description: "MCP config" },
          "400": errorResponse,
          "404": errorResponse,
        },
      },
    },

    "/api/mcp/connect": {
      post: {
        tags: ["MCP Debug"],
        summary: "Connect to MCP server",
        description: "Establishes a connection to a bot's MCP server and returns available tools.",
        operationId: "postMcpConnect",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  bot: { type: "string" },
                  server: { type: "string" },
                },
                required: ["bot", "server"],
              },
            },
          },
        },
        responses: {
          "200": { description: "Connection result with tools list" },
          "400": errorResponse,
          "404": errorResponse,
          "500": errorResponse,
        },
      },
    },

    "/api/mcp/call": {
      post: {
        tags: ["MCP Debug"],
        summary: "Call MCP tool",
        description: "Invokes a tool on a connected MCP server.",
        operationId: "postMcpCall",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  bot: { type: "string" },
                  server: { type: "string" },
                  tool: { type: "string" },
                  arguments: { type: "object" },
                },
                required: ["bot", "server", "tool"],
              },
            },
          },
        },
        responses: {
          "200": { description: "Tool result" },
          "400": errorResponse,
          "500": errorResponse,
        },
      },
    },

    "/api/mcp/disconnect": {
      post: {
        tags: ["MCP Debug"],
        summary: "Disconnect MCP server",
        description: "Disconnects from a bot's MCP server.",
        operationId: "postMcpDisconnect",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  bot: { type: "string" },
                  server: { type: "string" },
                },
                required: ["bot", "server"],
              },
            },
          },
        },
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" } } } } } },
          "400": errorResponse,
          "500": errorResponse,
        },
      },
    },

    // ===================== Summaries (merged view) =====================

    "/api/summaries/documents": {
      get: {
        tags: ["Summaries"],
        summary: "Merged summary archive",
        description:
          "All stored summaries across every source collection (youtube-summaries, x-articles, …), each document tagged with its `source`. Backs the unified /summaries page.",
        operationId: "getSummariesDocuments",
        responses: {
          "200": { description: "Merged, source-tagged documents list" },
        },
      },
    },

    "/api/summaries/prompt": {
      get: {
        tags: ["Summaries"],
        summary: "The prompt a stored summary was written from",
        description:
          "The capture's summary-pass prompt snapshot for `?url=`, as `{traceId, pass, systemPrompt, userPrompt, createdAt, traceExists}`. Addressed by the document url rather than by a trace id, because the trace is swept after 7 days while the snapshot is kept for 90 — `traceExists` is what says whether the `/traces#<traceId>/prompt/<pass>` waterfall link is still worth offering. 400 without `url`, 404 when the document has no snapshot (captured before this shipped, or past retention).",
        operationId: "getSummaryPromptSnapshot",
        parameters: [
          {
            name: "url",
            in: "query",
            required: true,
            schema: { type: "string" },
            description: "The captured document's source url, as stored on the summary.",
          },
        ],
        responses: {
          "200": { description: "The stored prompt" },
          "400": errorResponse,
          "403": errorResponse,
          "404": errorResponse,
          "500": errorResponse,
        },
      },
    },

    // ===================== Anthropic (Learning Center) =====================

    "/api/anthropic/candidates": {
      get: {
        tags: ["Anthropic"],
        summary: "Candidate inbox",
        description:
          "Gated discoveries captured by the Anthropic tracker (status `new`), ranked by score. Backs the candidate inbox on /summaries.",
        operationId: "getAnthropicCandidates",
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { candidates: { type: "array", items: { type: "object" } } } } } } },
          "500": errorResponse,
        },
      },
    },

    "/api/anthropic/candidates/stats": {
      get: {
        tags: ["Anthropic"],
        summary: "Candidate outcome calibration",
        description:
          "Read-only aggregation of the labeled candidate dataset: acceptance rates per (source, kind) and per 0.1 score band, plus a suggested per-kind capture floor. Backs the /summaries Calibration tab. Never writes watcher config. `?days=` adds the windowed `recent` block (captured / untriaged / triaged / accepted / rejected over a `created_at` window, plus the x-only repackaging-clamp miss count); a failure inside that block degrades to `recent: null` rather than failing the all-time views.",
        operationId: "getAnthropicCandidateStats",
        parameters: [
          {
            name: "days",
            in: "query",
            required: false,
            description:
              "Window length in days for the `recent` block. Parsed as `Number()` + round, clamped 1–90; absent/unparseable ⇒ 7.",
            schema: { type: "integer", minimum: 1, maximum: 90, default: 7 },
          },
        ],
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    byKind: { type: "array", items: { type: "object" } },
                    byBand: { type: "array", items: { type: "object" } },
                    suggestedFloors: { type: "array", items: { type: "object" } },
                    recent: {
                      type: "object",
                      nullable: true,
                      description:
                        "Windowed acceptance block, or null when the windowed aggregation failed (the all-time fields are still served).",
                      properties: {
                        windowDays: { type: "integer" },
                        since: { type: "string", format: "date-time" },
                        target: { type: "number" },
                        repackaging: {
                          type: "object",
                          description:
                            "Cap + effective floor for `repackagingShapedAbove08`. `since` = max(window start, clamp ship time); `floored` says the clamp ship time is the binding bound.",
                          properties: {
                            cap: { type: "number" },
                            since: { type: "string", format: "date-time" },
                            floored: { type: "boolean" },
                          },
                        },
                        bySource: { type: "array", items: { type: "object" } },
                      },
                    },
                  },
                },
              },
            },
          },
          "500": errorResponse,
        },
      },
    },

    "/api/anthropic/candidates/{id}/dismiss": {
      post: {
        tags: ["Anthropic"],
        summary: "Dismiss a candidate",
        description: "Marks a candidate `dismissed` so it drops out of the inbox.",
        operationId: "postAnthropicCandidateDismiss",
        parameters: [pathId("id", "Candidate id")],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" } } } } } },
          "400": errorResponse,
          "404": errorResponse,
          "500": errorResponse,
        },
      },
    },

    // ===================== YouTube =====================

    "/api/youtube/summarize": {
      post: {
        tags: ["YouTube"],
        summary: "Summarize a video",
        description:
          "Starts a background summarization job for a YouTube video: huginn's transcript, a summary on `SUMMARIZER_BOT`'s connector, then an ingest into `youtube-summaries`. With `frames: true` it first probes the video with yt-dlp and downloads a video-only ≤720p rendition, so the summary can quote slides inline. The body must be `application/json` (415 otherwise — a `text/plain` POST is a CORS-simple request, and this one spends a download, an ffmpeg pass and an image-reading model turn). Refusals happen before a job exists: a `video_id` outside YouTube's 11-character alphabet is 400 `bad_video_id` (checked before the huginn listing read), a non-boolean `frames` is 400 `bad_frames`, a `kind` that is not a string, is blank, or names a kind this instance does not offer is 400 `bad_kind`, and `frames: true` on a summarizer bot whose connector cannot read files is 503 `frames_unsupported` (503 `cli_too_old` on a claude-cli older than 2.1.303). An already-captured video answers 200 with `duplicate` and no `job_id`; a second POST while the same video is still capturing answers 200 with `in_flight` and the running job's id. Everything stored — the job, the ingest body's url, the dedup memory — is built from `video_id`; `url` is required but not stored.",
        operationId: "postYoutubeSummarize",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  title: { type: "string", description: "Capped at 300 characters." },
                  url: { type: "string", format: "uri" },
                  video_id: { type: "string", description: "11 URL-safe base64 characters." },
                  frames: {
                    type: "boolean",
                    description:
                      "Pull one 720p frame per cadence tick and let the summary quote slides inline. Default false; videos under 60 s or over 3 h skip frames and capture the transcript alone.",
                  },
                  kind: {
                    type: "string",
                    description:
                      "The summary kind this capture writes, from `GET /api/youtube/options`. Absent is `standard`; present but blank, non-string, or unoffered is 400 `bad_kind` — never a silent standard capture. It decides the prompt's structure, the model (`deep` runs the opus constant) and whether the 8k capture thinking cap applies.",
                  },
                  connector_id: {
                    type: "string",
                    format: "uuid",
                    description:
                      "A named connector (a `connectors` row, listed by `GET /api/youtube/options`) to run the capture on instead of `SUMMARIZER_BOT`'s own connector and model; its set fields win, the rest fall back to the bot. Absent or null is the bot as configured. Present but not a non-blank string, or naming no row, is 400 `bad_connector`; a failed lookup is 503 `connector_lookup_failed`. `kind` and `frames` are checked against the PICKED connector. When the row names a model, `deep` keeps that model and only raises the thinking budget.",
                  },
                },
                required: ["url", "video_id"],
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Capture started, already captured, or already in flight",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    job_id: { type: "string" },
                    dashboard_url: { type: "string" },
                    duplicate: { type: "boolean" },
                    document_id: { type: "string" },
                    existing_url: { type: "string" },
                    in_flight: { type: "boolean" },
                  },
                },
              },
            },
          },
          "400": errorResponse,
          "415": errorResponse,
          "500": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/youtube/options": {
      get: {
        tags: ["YouTube"],
        summary: "Capture options this instance offers",
        description:
          "The summary kinds `POST /api/youtube/summarize` accepts on this instance, and whether it can read slides at all — one resolution, so the extension popup's picker and the POST's 400 cannot disagree. The kinds are `SUMMARIZER_BOT`'s resolved preset set narrowed to those whose model AND thinking budget its connector can honour, so `deep` is absent on a `copilot-sdk` bot. `frames.supported` mirrors that bot's `supportsExtraDirs`. Read-only, with the same CORS disposition the POST applies (the caller is a Chrome extension whose Muninn URL is user-editable past the manifest's localhost grant), and a CORS-simple request, so no preflight is registered. No summarizer bot at all is 500 `no_bot`, not an empty picker. `connectors` lists every named connector with the kinds and `frames.supported` it would get, so the popup's connector picker can switch without a second request; it is absent when there are none or the listing fails.",
        operationId: "getYoutubeOptions",
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    kinds: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: { id: { type: "string" }, label: { type: "string" } },
                      },
                    },
                    default_kind: {
                      type: "string",
                      description: "The id a client sends for \"no pick\" — named, so no client assumes an order.",
                    },
                    frames: {
                      type: "object",
                      properties: { supported: { type: "boolean" } },
                    },
                    connectors: {
                      type: "object",
                      properties: {
                        default_label: { type: "string" },
                        options: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: {
                              id: { type: "string", format: "uuid" },
                              label: { type: "string" },
                              kinds: {
                                type: "array",
                                items: {
                                  type: "object",
                                  properties: { id: { type: "string" }, label: { type: "string" } },
                                },
                              },
                              frames: { type: "object", properties: { supported: { type: "boolean" } } },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          "500": errorResponse,
        },
      },
    },

    "/api/youtube/jobs": {
      get: {
        tags: ["YouTube"],
        summary: "Recent summarization jobs",
        description: "List recent YouTube summarization jobs.",
        operationId: "getYoutubeJobs",
        parameters: [limitQuery(20, 100)],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { jobs: { type: "array", items: { type: "object" } } } } } } },
        },
      },
    },

    "/api/youtube/document/{docPath}": {
      get: {
        tags: ["YouTube"],
        summary: "Get video summary",
        description: "A specific stored YouTube video summary document.",
        operationId: "getYoutubeDocument",
        parameters: [pathId("docPath", "Document path")],
        responses: {
          "200": { description: "Document content" },
          "400": errorResponse,
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/youtube/similar": {
      get: {
        tags: ["YouTube"],
        summary: "Similar videos",
        description: "Find similar YouTube summaries by semantic search.",
        operationId: "getYoutubeSimilar",
        parameters: [
          { name: "q", in: "query", schema: { type: "string" }, description: "Search query", required: true },
        ],
        responses: {
          "200": { description: "Similar results" },
          "400": errorResponse,
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    // ===================== TikTok =====================

    "/api/tiktok/options": {
      get: {
        tags: ["TikTok"],
        summary: "Capture options this instance offers",
        description:
          "The summary kinds `POST /api/tiktok/summarize` accepts on this instance, and whether that POST can run with frames on — one resolution, so a client's picker and the POST's 400 and 503 cannot disagree. The kinds are `SUMMARIZER_BOT`'s resolved preset set narrowed to those whose model AND thinking budget its connector can honour, so `deep` is absent on a `copilot-sdk` bot; `GET /api/x-articles/video-options` answers the same shape for the X-video half of the same capture job. `capture.supported` is the POST's own 503 pre-flight for the default capture (frames on) asked ahead of time, and `capture.reason` is that response's sentence: a frames-on job lets the model read its frames dir and nothing else, so a bot whose connector cannot express that fenced read, or a claude-cli bot on a CLI older than 2.1.303, cannot run it. A POST with `frames: false` runs with no tools and is never refused by this check. `frames.supported` is the same verdict under its older name, kept so an already-installed extension keeps reading the field it knows. Read-only, with the same CORS disposition the POST applies, and a CORS-simple request, so no preflight is registered. No summarizer bot at all is 500 `no_bot`, not an empty picker.",
        operationId: "getTiktokOptions",
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    kinds: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: { id: { type: "string" }, label: { type: "string" } },
                      },
                    },
                    default_kind: {
                      type: "string",
                      description: "The id a client sends for \"no pick\" — named, so no client assumes an order.",
                    },
                    frames: {
                      type: "object",
                      properties: { supported: { type: "boolean" } },
                      description: "The older spelling of `capture.supported`, kept for installed clients.",
                    },
                    capture: {
                      type: "object",
                      properties: {
                        supported: { type: "boolean" },
                        reason: {
                          type: "string",
                          description:
                            "Present only when unsupported — the sentence the 503 carries.",
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          "500": errorResponse,
        },
      },
    },

    "/api/tiktok/summarize": {
      post: {
        tags: ["TikTok"],
        summary: "Summarize a TikTok video",
        description:
          "Starts a background summarization job for a TikTok video (yt-dlp download → whisper transcript → ffmpeg keyframes → Claude vision summary). Requires yt-dlp on PATH. The job itself is shared with the X-video vertical (`POST /api/x-articles/summarize-video`); the two differ only in their spec.",
        operationId: "postTiktokSummarize",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  url: { type: "string", format: "uri" },
                  title: { type: "string" },
                  frames: {
                    type: "boolean",
                    description: "Extract keyframes for visual summarization (default true).",
                  },
                  kind: {
                    type: "string",
                    description:
                      "The summary kind, from `GET /api/tiktok/options`. Absent is `standard`; a non-string, a blank string or an id this instance does not offer is 400 `bad_kind`, refused above the duplicate lookup and above the job row. It lands on the ingest body as `summary_kind`.",
                  },
                },
                required: ["url"],
              },
            },
          },
        },
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { job_id: { type: "string" }, dashboard_url: { type: "string" } } } } } },
          "400": {
            ...errorResponse,
            description:
              "`bad_url`: the url is not an https link on `tiktok.com`, `www.`, `m.`, `vm.` or `vt.tiktok.com`, or carries a port, userinfo, a backslash, whitespace, a control character or a percent-escape in the host. Refused before the yt-dlp pre-flight, the duplicate lookup and the job row; downstream receives the parsed URL, never the raw string. A short link (any path on `vm.`/`vt.tiktok.com`, or `/t/<code>`) is resolved by the route one redirect at a time, each hop gated before it is requested; a chain that leaves TikTok or runs past 5 redirects is `bad_url` too. `no_video`: the short link resolved but does not name a video (a stale link lands on the home page). `bad_kind`: see `kind`. All three are answered before the duplicate lookup and the job row.",
          },
          "500": errorResponse,
          "502": {
            ...errorResponse,
            description:
              "`short_link_failed`: resolving a short link failed — a network error, a timeout, a redirect without a `Location`, or a hop answering a non-2xx, non-redirect status (429, 503, 403, 405, …), which the error names. No job is created.",
          },
          "503": {
            ...errorResponse,
            description:
              "Frames are on (the default) and the summarizer bot cannot run the fenced read of the frames dir: its connector cannot express one, or it is a claude-cli bot on a CLI older than 2.1.303. No job is created. `frames: false` is never refused here. `GET /api/tiktok/options` answers the same verdict ahead of time as `capture.supported`, with this response's sentence as `capture.reason`.",
          },
        },
      },
    },

    "/api/tiktok/jobs": {
      get: {
        tags: ["TikTok"],
        summary: "Recent summarization jobs",
        description: "List recent TikTok summarization jobs.",
        operationId: "getTiktokJobs",
        parameters: [limitQuery(20, 100)],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { jobs: { type: "array", items: { type: "object" } } } } } } },
        },
      },
    },

    "/api/tiktok/document/{docPath}": {
      get: {
        tags: ["TikTok"],
        summary: "Get TikTok summary",
        description: "A specific stored TikTok video summary document.",
        operationId: "getTiktokDocument",
        parameters: [pathId("docPath", "Document path")],
        responses: {
          "200": { description: "Document content" },
          "400": errorResponse,
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    "/api/tiktok/similar": {
      get: {
        tags: ["TikTok"],
        summary: "Similar TikToks",
        description: "Find similar TikTok summaries by semantic search.",
        operationId: "getTiktokSimilar",
        parameters: [
          { name: "q", in: "query", schema: { type: "string" }, description: "Search query", required: true },
        ],
        responses: {
          "200": { description: "Similar results" },
          "400": errorResponse,
          "502": errorResponse,
          "503": errorResponse,
        },
      },
    },

    // ===================== Vimeo =====================

    "/api/vimeo/summarize": {
      post: {
        tags: ["Vimeo"],
        summary: "Summarize a Vimeo video",
        description:
          "Starts a background capture of a Vimeo video: oEmbed metadata, then a headless-Chromium caption harvest, then a summary ingested into `vimeo-summaries`. Every refusal happens on oEmbed's answer, before a job exists — a private or deleted video is 422 `not_public`, an answer carrying no duration is 422 `duration_unknown`, past the 3h cap is 413, and an already-captured video answers 200 with `duplicate` and no `job_id`. A second POST while the same video is still capturing answers 200 with `in_flight` and the running job's id.",
        operationId: "postVimeoSummarize",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  url: {
                    type: "string",
                    format: "uri",
                    description:
                      "Any Vimeo video URL: `vimeo.com/<id>`, `vimeo.com/<id>/<hash>`, `player.vimeo.com/video/<id>`, `vimeo.com/channels/<channel>/<id>`, `?h=<hash>`.",
                  },
                },
                required: ["url"],
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Capture started, already captured, or already in flight",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    job_id: { type: "string" },
                    dashboard_url: { type: "string" },
                    duplicate: { type: "boolean" },
                    document_id: { type: "string" },
                    existing_url: { type: "string" },
                    in_flight: { type: "boolean" },
                  },
                },
              },
            },
          },
          "400": errorResponse,
          "413": errorResponse,
          "422": errorResponse,
          "500": errorResponse,
          "502": errorResponse,
        },
      },
    },

    // ===================== Chat (/chat prefix) =====================

    "/chat/knowledge-config": {
      get: {
        tags: ["Chat"],
        summary: "Knowledge viewable collections",
        description: "Collections config for rendering document links in chat.",
        operationId: "getChatKnowledgeConfig",
        responses: {
          "200": { description: "Viewable collections config" },
        },
      },
    },

    "/chat/bots": {
      get: {
        tags: ["Chat"],
        summary: "List chat bots",
        description: "Available bots with platform and model info. `firstBot` is the one a browser with no remembered bot opens on: `SUMMARIZER_BOT`, else the first.",
        operationId: "getChatBots",
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { bots: { type: "array", items: { type: "object" } }, firstBot: { type: "string", nullable: true } } } } } },
        },
      },
    },

    "/chat/conversations": {
      get: {
        tags: ["Chat"],
        summary: "List conversations",
        description: "All chat conversations with status and message count.",
        operationId: "getChatConversations",
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { conversations: { type: "array", items: { $ref: "#/components/schemas/Conversation" } } } } } } },
        },
      },
      post: {
        tags: ["Chat"],
        summary: "Create conversation",
        description: "Creates a new chat conversation for a bot/user/platform combination. Where users log in, only an administrator can open another type than `web`.",
        operationId: "postChatConversation",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  type: { type: "string", enum: ["telegram_dm", "slack_dm", "slack_channel", "slack_assistant", "web"] },
                  botName: { type: "string" },
                  userId: { type: "string" },
                  username: { type: "string" },
                  channelName: { type: "string" },
                },
                required: ["type", "botName"],
              },
            },
          },
        },
        responses: {
          ...inputRefusals,
          "201": { description: "Created", content: { "application/json": { schema: { type: "object", properties: { conversation: { $ref: "#/components/schemas/Conversation" } } } } } },
          "400": errorResponse,
          "403": errorResponse,
          "404": errorResponse,
        },
      },
    },

    "/chat/conversations/{id}": {
      get: {
        tags: ["Chat"],
        summary: "Get conversation",
        description: "Full conversation with all messages.",
        operationId: "getChatConversation",
        parameters: [pathId("id", "Conversation ID")],
        responses: {
          "200": { description: "Conversation with messages" },
          "404": errorResponse,
        },
      },
      delete: {
        tags: ["Chat"],
        summary: "Delete conversation",
        description: "Delete a chat conversation.",
        operationId: "deleteChatConversation",
        parameters: [pathId("id", "Conversation ID")],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" } } } } } },
          "404": errorResponse,
        },
      },
    },

    "/chat/conversations/{id}/messages": {
      get: {
        tags: ["Chat"],
        summary: "Get conversation messages",
        description: "Messages for a conversation, optionally filtered by thread.",
        operationId: "getChatMessages",
        parameters: [
          pathId("id", "Conversation ID"),
          { name: "thread", in: "query", schema: { type: "string" }, description: "Thread ID filter", required: false },
          { name: "raw", in: "query", schema: { type: "string", enum: ["true", "false"] }, description: "Return raw markdown (skip HTML formatting)", required: false },
        ],
        responses: {
          "200": { description: "Messages list" },
          "404": errorResponse,
        },
      },
      post: {
        tags: ["Chat"],
        summary: "Send message",
        description: "Send a message in a conversation — triggers async Claude processing. Response comes via WebSocket.",
        operationId: "postChatMessage",
        parameters: [pathId("id", "Conversation ID")],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  text: { type: "string" },
                  threadId: { type: "string" },
                  connector: { type: "string", enum: ["claude-cli", "copilot-sdk"] },
                },
                required: ["text"],
              },
            },
          },
        },
        responses: {
          "202": { description: "Accepted — processing asynchronously" },
          ...inputRefusals,
          "400": errorResponse,
          "404": errorResponse,
        },
      },
    },

    "/chat/threads": {
      post: {
        tags: ["Chat"],
        summary: "Create thread",
        description: "Create a new conversation thread for a user+bot.",
        operationId: "postChatThread",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  userId: { type: "string" },
                  botName: { type: "string" },
                  name: { type: "string" },
                },
                required: ["userId", "botName", "name"],
              },
            },
          },
        },
        responses: {
          ...inputRefusals,
          "201": { description: "Created", content: { "application/json": { schema: { type: "object", properties: { thread: { $ref: "#/components/schemas/Thread" } } } } } },
          "400": errorResponse,
          "404": errorResponse,
        },
      },
    },

    "/chat/threads/{userId}/{botName}": {
      get: {
        tags: ["Chat"],
        summary: "List user threads",
        description:
          "Threads for a user+bot combination (excludes Slack threads and closed wiki threads). May write: when a signed-in caller's own list for a known bot is empty, their «main» thread is created and returned. With auth off, or for an admin listing another user, nothing is created.",
        operationId: "getChatUserThreads",
        parameters: [
          pathId("userId", "User ID"),
          pathId("botName", "Bot name"),
        ],
        responses: {
          "403": { ...errorResponse, description: "Another user's id, for role `user`" },
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { threads: { type: "array", items: { $ref: "#/components/schemas/Thread" } } } } } } },
        },
      },
    },

    "/chat/threads/{id}": {
      delete: {
        tags: ["Chat"],
        summary: "Delete thread (chat)",
        description: "Deletes a thread with cascade — same as DELETE /api/threads/{id}.",
        operationId: "deleteChatThread",
        parameters: [pathId("id", "Thread UUID")],
        responses: {
          "200": { description: "Deleted", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" }, thread: { $ref: "#/components/schemas/Thread" } } } } } },
          "404": errorResponse,
          "500": errorResponse,
        },
      },
    },

    "/chat/pending/{threadId}": {
      get: {
        tags: ["Chat"],
        summary: "Consume pending message",
        description: "Consumes a one-time pending research message for a thread.",
        operationId: "getChatPending",
        parameters: [pathId("threadId", "Thread ID")],
        responses: {
          "200": { description: "Pending message or null" },
        },
      },
    },

    "/chat/reports/{botName}/{userId}/{issueKey}": {
      get: {
        tags: ["Chat"],
        summary: "Get research report",
        description: "Retrieve a saved research report markdown file.",
        operationId: "getChatReport",
        parameters: [
          pathId("botName", "Bot name"),
          pathId("userId", "User ID"),
          pathId("issueKey", "Jira issue key (e.g. PROJ-123)"),
        ],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { content: { type: "string" } } } } } },
          "400": errorResponse,
          "404": errorResponse,
        },
      },
      post: {
        tags: ["Chat"],
        summary: "Save research report",
        description: "Saves a research report as a markdown file in bots/<bot>/reports/<userId>/.",
        operationId: "postChatReport",
        parameters: [
          pathId("botName", "Bot name"),
          pathId("userId", "User ID"),
          pathId("issueKey", "Jira issue key (e.g. PROJ-123)"),
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  content: { type: "string", description: "Markdown content" },
                },
                required: ["content"],
              },
            },
          },
        },
        responses: {
          "201": { description: "Created", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" }, path: { type: "string" } } } } } },
          "400": errorResponse,
          "404": errorResponse,
        },
      },
    },
  },
} as const;
