/** ⚠️ `"entra"` is written by raw SQL in `src/db/user-identities.ts` (the value
 *  of `ENTRA_PROVIDER`, used as `users.platform` for a provisioned NAV
 *  identity), so leaving it out of the union did not stop the rows existing —
 *  it only made `mapRow` hand callers a `Platform` that is not one. */
export type Platform = "telegram" | "slack_dm" | "slack_channel" | "slack_assistant" | "slack_unknown" | "web" | "entra";

export interface UserIdentity {
  name: string;
  displayName?: string;
  title?: string;
}

export type ActivityEventType = "message_in" | "message_out" | "error" | "system" | "slack_channel_post";

export interface TimingMetadata {
  totalMs?: number;
  startupMs?: number;
  apiMs?: number;
  promptBuildMs?: number;
  sttMs?: number;
  ttsMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  model?: string;
  numTurns?: number;
  /** On `message_in` / `message_out`: what a thread delete finds the row by. */
  threadId?: string;
  /** Extra metadata (e.g. Slack channel name) */
  [key: string]: unknown;
}

export interface ActivityEvent {
  id: string;
  type: ActivityEventType;
  timestamp: number;
  userId?: string;
  username?: string;
  botName?: string;
  text: string;
  durationMs?: number;
  costUsd?: number;
  metadata?: TimingMetadata;
}

export interface ToolCall {
  id: string;
  name: string;        // e.g. "mcp__gmail__search_emails"
  displayName: string; // e.g. "search_emails (gmail)"
  durationMs: number;
  startOffsetMs: number; // offset from Claude CLI start (for waterfall positioning)
  input?: string;      // abbreviated JSON, max 500 chars
  /**
   * True when the call never got its result. Set by consumers that rebuild tool calls from the progress channel
   * (the fact-check claim fan-out's timeout path) and by the claude-cli
   * `StreamParser` for a `tool_use` with no matching `tool_result` at end of
   * stream (which still emits a `tool_end` progress event for it, so a
   * progress-channel consumer sees it as finished). `durationMs` on such a call runs to the failure (or stream-end)
   * instant, not to a real result, and `output` is necessarily undefined.
   */
  unterminated?: boolean;
  /** No loaded server has a tool of this name, so it can be any text the model wrote. Only `openai-compat` says so. */
  unknown?: true;
  /**
   * Tool result captured from the connector. JSON-stringified, capped at 16 KB.
   * If the original exceeded the cap, the value is `{"_truncated":true,"_originalBytes":N,"head":"..."}`.
   * Set whatever `TRACING_CAPTURE_TOOL_OUTPUTS` says: that setting only decides what the trace stores
   * (`attachToolSpans`). "" when the tool returned nothing, undefined when the connector could not surface a result.
   */
  output?: string;
  /**
   * Parsed Huginn search trace (when the tool call returned one). The connector
   * is expected to peel this off the raw tool output so it doesn't pollute the
   * `output` snapshot or the LLM context. Surfaces in the inspector under
   * `attributes.searchTrace`. See src/ai/huginn-trace.ts.
   */
  searchTrace?: unknown;
  /**
   * Phase 2 trace channel: a fetch URL the connector parsed from a
   * `huginn-trace-id`/`huginn-trace-url` pointer line in the tool result.
   * Set when the tool ran but `searchTrace` is not yet resolved — message-processor
   * awaits {@link searchTraceFetch} (started eagerly by the connector at peel time)
   * and merges the result into the span. See src/ai/huginn-trace-pointer.ts.
   */
  searchTracePointer?: string;
  /**
   * In-flight fetch for {@link searchTracePointer}, started by the connector the
   * moment the pointer is extracted. Huginn's trace store has a short TTL, so a
   * deferred fetch (waiting for the full claude session to end) returns 404 for
   * pointers emitted at the start of long multi-tool sessions. Eagerly kicking
   * off the fetch keeps the latency near zero. Resolves to `null` on any error
   * (404, timeout, network) — see {@link fetchHuginnTrace}.
   */
  searchTraceFetch?: Promise<unknown | null>;
  /**
   * The connector's own word for how the call ended: true for a denied permission,
   * an MCP result with `isError` or an unknown tool. Absent when no result came. The
   * email watcher's Gmail liveness predicate counts a failed call as not reached.
   */
  isError?: boolean;
  /** Whether the tool was among those the run was given. False is no proof that the
   *  tool does not exist: its server may have connected later. Absent when not known. */
  offered?: boolean;
}

export interface ClaudeResult {
  result: string;
  costUsd: number;
  durationMs: number;
  durationApiMs: number;
  startupMs?: number;
  numTurns: number;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Last turn's input tokens — actual context window consumption (vs cumulative inputTokens) */
  contextTokens?: number;
  /** Cache-read input tokens (cumulative across turns). Subset of inputTokens. */
  cacheReadTokens?: number;
  /** Cache-creation input tokens (cumulative across turns). Subset of inputTokens. */
  cacheCreationTokens?: number;
  toolCalls?: ToolCall[];
  /** The CLI's `stop_reason` of the last turn; `max_tokens` when an earlier one was cut and the CLI went on by itself. */
  stopReason?: string;
}

export interface ChatMessage {
  role: "user" | "assistant" | "peer";
  text: string;
  timestamp: number;
  userId?: string;
}

export interface ConversationMessage extends ChatMessage {
  id: string;
  username?: string;
  costUsd?: number;
  durationMs?: number;
  model?: string;
}

export type MemoryScope = 'personal' | 'shared';

export interface Memory {
  id: string;
  userId: string;
  content: string;
  summary: string;
  tags: string[];
  scope?: MemoryScope;
  createdAt: number;
  similarity?: number;
}

export type TaskType = "reminder" | "briefing" | "custom";

export interface ScheduledTask {
  id: string;
  userId: string;
  botName: string;
  title: string;
  taskType: TaskType;
  prompt: string | null;
  scheduleHour: number;
  scheduleMinute: number;
  scheduleDays: number[] | null; // 0=Sun..6=Sat, null=every day
  scheduleIntervalMs: number | null; // alternative: repeat every N ms
  timezone: string;
  platform?: Platform;
  enabled: boolean;
  lastRunAt: number | null; // epoch ms
  nextRunAt: number | null; // epoch ms
  createdAt: number;
  updatedAt: number;
}

export type WatcherType = "email" | "calendar" | "github" | "news" | "goal" | "x" | "anthropic" | "wiki-gardener" | "wiki-linter" | "wiki-committer" | "consolidation-gardener" | "youtube-discovery";

export interface Watcher {
  id: string;
  userId: string;
  botName: string;
  name: string;
  type: WatcherType;
  config: Record<string, unknown>;
  intervalMs: number;
  enabled: boolean;
  lastRunAt: number | null;
  /**
   * When the checker last completed a TRUSTWORTHY run — not moved by a
   * failure or a quiet-hours skip, both of which advance `lastRunAt` (a row that
   * waits the quiet hours out, `waitsOutQuietHours`, moves neither). `null`
   * until the first success (including on every row migrated in), so readers
   * must treat `null` as "no watermark" and fall back, never as epoch 0.
   */
  lastSuccessAt: number | null;
  lastNotifiedIds: string[];
  forceNextRun: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WatcherAlert {
  id: string;
  source: string;
  summary: string;
  urgency: "low" | "medium" | "high";
  sender?: string;
  subject?: string;
  /** A post of its own also says which one it is: a held alert's line in the digest is built from these. */
  headline?: string;
  url?: string;
  score?: number;
  /** Extra IDs to track in lastNotifiedIds for dedup (e.g. individual tweet IDs in a digest) */
  trackingIds?: string[];
  /** Whether the mail search returned the id the model gave; false: `id` is made from the mail instead. Absent when nobody can tell. */
  idConfirmed?: boolean;
  /** If true, the runner persists trackingIds but skips sending/saving. Used by quiet-mode digests that evaluated tweets but chose not to surface them. */
  silent?: boolean;
}

export interface UserSettings {
  userId: string;
  quietStart: number | null;
  quietEnd: number | null;
  timezone: string;
}

export type GoalStatus = "active" | "completed" | "cancelled";

export interface Goal {
  id: string;
  userId: string;
  botName: string;
  title: string;
  description: string | null;
  status: GoalStatus;
  deadline: number | null; // epoch ms
  tags: string[];
  sourceMessageId: string | null;
  platform?: Platform;
  lastCheckedAt: number | null;
  reminderSentAt: number | null;
  createdAt: number;
  updatedAt: number;
}
