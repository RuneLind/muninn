import type { Config } from "../config.ts";
import { saveScheduledTask, findSimilarTask, updateTaskPrompt, updateScheduledTask } from "../db/scheduled-tasks.ts";
import type { TaskType, Platform, ScheduledTask } from "../types.ts";
import { runHaikuExtraction } from "../ai/haiku-extraction.ts";
import type { TraceContext, Tracer } from "../tracing/index.ts";
import type { ConnectorType } from "../bots/config.ts";
import type { HaikuBackend } from "../ai/haiku-direct.ts";
import { getLog } from "../logging.ts";
import { fillTemplate } from "../utils/fill-template.ts";
import { neutralizePromptFence } from "../utils/prompt-fence.ts";
import type { Notify } from "../utils/chat-notice.ts";
import { scheduleNotice, type NoticeRow } from "./schedule-notice.ts";

const log = getLog("scheduler", "detector");

interface DetectionInput {
  userId: string;
  botName: string;
  userMessage: string;
  assistantResponse: string;
  platform?: Platform;
  connector?: ConnectorType;
  haikuBackend?: HaikuBackend;
  /** Tells the user in chat what was stored. */
  notify?: Notify;
}

interface DetectionResult {
  has_schedule: boolean;
  title?: string;
  task_type?: TaskType;
  hour?: number;
  minute?: number;
  days?: number[]; // 0=Sun..6=Sat
  interval_ms?: number;
  prompt?: string;
  timezone?: string;
}

interface GateResult {
  request?: unknown;
}

/** Reads the user's message alone, so nothing in the bot's answer can start a schedule. */
const GATE_PROMPT = `You sort one message a user wrote to their assistant. What does the message itself ask for?

- "new": it asks for something to happen repeatedly from now on: a recurring reminder, briefing, summary or other task ("remind me every morning at 8", "send me a weekly report", "gi meg også en briefing hver kveld").
- "change": it asks to change the time, days or content of a recurring reminder, briefing or task ("move my morning briefing to 9", "ta med nyheter i ukesrapporten").
- "accept": it only accepts an offer or answers a question from the assistant, so what it asks for depends on what the assistant said ("yes please", "ja, gjør det", "at 9 is fine").
- "none": anything else. That includes one-time reminders ("remind me in 10 minutes", "remind me on Friday"), questions, also about schedules or about what the assistant can do, complaints or comments about a reminder or briefing, telling about one's own habits, stopping or deleting a reminder, thanks, and requests for an answer now.

Respond with ONLY valid JSON (no markdown fences): {"request": "new"}, {"request": "change"}, {"request": "accept"} or {"request": "none"}

User said: """
{USER_MESSAGE}
"""`;

const DETECTION_PROMPT = `You are a schedule detection system. Analyze this conversation and decide if the user wants to set up a recurring scheduled task, reminder, or briefing.

Worth detecting: "remind me every morning at 8", "every Friday send me a summary", "every 2 hours remind me to stretch", "give me a daily briefing at 7am", "send me a weekly report every Monday".
NOT worth detecting: one-time reminders ("remind me in 10 minutes"), questions, vague wishes, or requests that aren't recurring.

For the task_type field:
- "reminder" — simple recurring reminders ("remind me to stretch every 2 hours")
- "briefing" — daily/weekly summaries or briefings ("morning briefing at 8am")
- "custom" — anything else that needs AI processing ("every Friday summarize my week")

For days: use 0=Sunday, 1=Monday, ..., 6=Saturday. Omit for every day.
For interval_ms: use for "every N hours/minutes" patterns instead of specific times. Convert to milliseconds.
hour/minute: use 24h format. For interval tasks, this is the first run time.
timezone: default to "Europe/Oslo" unless the user specifies otherwise.
prompt: what the task should contain or do. Leave the field out when the user does not say.

Respond with ONLY valid JSON (no markdown fences):
{"has_schedule": false}
or
{"has_schedule": true, "title": "Morning briefing", "task_type": "briefing", "hour": 8, "minute": 0, "days": [1,2,3,4,5], "prompt": "Include goals and calendar summary", "timezone": "Europe/Oslo"}
or for interval: {"has_schedule": true, "title": "Stretch reminder", "task_type": "reminder", "hour": 9, "minute": 0, "interval_ms": 7200000}
or when only the time moves, with no "prompt" field: {"has_schedule": true, "title": "Morning briefing", "task_type": "briefing", "hour": 9, "minute": 0}

User said: """
{USER_MESSAGE}
"""

Assistant replied: """
{ASSISTANT_RESPONSE}
"""`;

type ScheduleUpdate = {
  scheduleHour?: number;
  scheduleMinute?: number;
  scheduleDays?: number[] | null;
  scheduleIntervalMs?: number | null;
};

function daysEqual(a: number[] | null, b: number[] | null): boolean {
  // None and all seven both mean every day; order and repeats say nothing.
  const key = (days: number[] | null) => {
    const set = [...new Set(days ?? [])].sort();
    return set.length === 7 ? "" : set.join();
  };
  return key(a) === key(b);
}

/**
 * Compute which schedule fields the detector wants to change on an existing
 * task. Only fields the detector actually restated are compared — an omitted
 * field means "no opinion", not "clear it", so we never clobber an existing
 * days/interval just because the re-detected JSON left it out. Returns only the
 * fields that actually differ, so an unchanged schedule yields an empty object.
 */
export function diffScheduleFields(
  existing: Pick<ScheduledTask, "scheduleHour" | "scheduleMinute" | "scheduleDays" | "scheduleIntervalMs">,
  result: Pick<DetectionResult, "hour" | "minute" | "days" | "interval_ms">,
): ScheduleUpdate {
  const change: ScheduleUpdate = {};
  const intervalMs = result.interval_ms || null; // 0 is no interval
  if (result.hour != null && result.hour !== existing.scheduleHour) {
    change.scheduleHour = result.hour;
  }
  if (result.minute != null && result.minute !== existing.scheduleMinute) {
    change.scheduleMinute = result.minute;
  }
  if (result.days != null && !daysEqual(result.days, existing.scheduleDays)) {
    change.scheduleDays = result.days;
  }
  if (intervalMs != null && intervalMs !== existing.scheduleIntervalMs) {
    change.scheduleIntervalMs = intervalMs;
  }
  // Mode switch (interval → cron). computeNextRun checks scheduleIntervalMs
  // FIRST, so a stale interval keeps an interval task firing on its old cadence
  // even after the user restates it as a fixed-time schedule. The detector
  // always emits `hour`, so an ABSENT interval_ms *combined with an actual
  // cron-field change* is a positive signal of cron intent → clear the interval.
  // We require a cron field to have moved so a prompt-only restatement (which
  // may omit interval_ms) never silently drops a still-wanted interval. (The
  // reverse, cron → interval, is already covered above: a present interval_ms
  // sets the mode and computeNextRun then ignores the dormant cron fields.)
  const cronFieldChanged =
    change.scheduleHour !== undefined ||
    change.scheduleMinute !== undefined ||
    change.scheduleDays !== undefined;
  if (intervalMs == null && cronFieldChanged && existing.scheduleIntervalMs != null) {
    change.scheduleIntervalMs = null;
  }
  return change;
}

/** Whether others than the user read the chat. An unknown Slack chat counts as shared. */
const isSharedChat = (platform?: Platform) => platform === "slack_channel" || platform === "slack_unknown";

/**
 * Find a schedule the user asked for, store it, and tell the user what was stored.
 *
 * Two calls: the gate reads the user's message alone and decides whether anything may be
 * stored; only then does the second read the answer too, since that is where a time the
 * user left open is spelled out. It is started before the gate's extraction ends, so
 * `waitForPendingExtractions` never sees a gap between them.
 */
export function extractScheduleAsync(input: DetectionInput, _config: Config, traceContext?: TraceContext): void {
  const userMessage = neutralizePromptFence(input.userMessage);
  const shared = {
    source: "schedule",
    entrypoint: "jarvis-schedule-detector",
    botName: input.botName,
    userId: input.userId,
    connector: input.connector,
    haikuBackend: input.haikuBackend,
    log,
    traceContext,
  };

  runHaikuExtraction<GateResult | null>({
    ...shared,
    spanName: "schedule_gate",
    prompt: fillTemplate(GATE_PROMPT, { USER_MESSAGE: userMessage }),
    onResult: async (gate, gateTracer) => {
      const request = gate?.request;
      const asked = request === "new" || request === "change" || request === "accept";
      gateTracer?.finish("ok", { request: asked ? request : "none" });
      if (!asked) return;
      runHaikuExtraction<DetectionResult>({
        ...shared,
        spanName: "schedule_detection",
        prompt: fillTemplate(DETECTION_PROMPT, {
          USER_MESSAGE: userMessage,
          ASSISTANT_RESPONSE: neutralizePromptFence(input.assistantResponse),
        }),
        onResult: (result, tracer) => storeSchedule(input, result, tracer),
      });
    },
  });
}

async function storeSchedule(input: DetectionInput, result: DetectionResult, tracer?: Tracer): Promise<void> {
  if (!result.has_schedule || !result.title || result.hour == null) {
    tracer?.finish("ok", { hasSchedule: false });
    return;
  }

  const taskType = result.task_type ?? "reminder";
  const tell = async (row: NoticeRow, before?: NoticeRow) => {
    const notice = scheduleNotice(row, { shared: isSharedChat(input.platform), before });
    if (notice) await input.notify?.(notice);
  };

  // Check for existing similar task to avoid duplicates
  const existing = await findSimilarTask(
    input.userId,
    input.botName,
    result.title,
    taskType,
  );

  if (existing) {
    // Diff schedule + prompt fields. If only the prompt changed, a cheap
    // updateTaskPrompt suffices; if any schedule field moved, route through
    // updateScheduledTask so next_run_at is recomputed (updateTaskPrompt
    // alone leaves the task firing on the old cadence).
    const scheduleChange = diffScheduleFields(existing, result);
    // An omitted instruction means "no opinion", as an omitted time does; an empty one clears it.
    const newPrompt = result.prompt == null ? existing.prompt : result.prompt.trim() ? result.prompt : null;
    const promptChanged = (newPrompt || null) !== (existing.prompt || null);
    let updated: ScheduledTask | null = null;

    if (Object.keys(scheduleChange).length > 0) {
      updated = await updateScheduledTask(existing.id, {
        ...scheduleChange,
        ...(promptChanged ? { prompt: newPrompt } : {}),
      });
      log.info("Scheduled task rescheduled (duplicate detected): \"{title}\" ({taskType}, id: {taskId})", { botName: input.botName, title: result.title, taskType, taskId: existing.id });
    } else if (promptChanged) {
      updated = await updateTaskPrompt(existing.id, newPrompt);
      log.info("Scheduled task updated (duplicate detected): \"{title}\" ({taskType}, id: {taskId})", { botName: input.botName, title: result.title, taskType, taskId: existing.id });
    } else {
      log.info("Scheduled task skipped (duplicate): \"{title}\" ({taskType}, id: {taskId})", { botName: input.botName, title: result.title, taskType, taskId: existing.id });
    }
    tracer?.finish("ok", { hasSchedule: true, title: result.title, taskType, duplicate: true });
    if (updated) await tell(updated, existing); // null: the row was gone before the write
    return;
  }

  const row = {
    title: result.title,
    prompt: result.prompt?.trim() ? result.prompt : null,
    scheduleHour: result.hour,
    scheduleMinute: result.minute ?? 0,
    scheduleDays: result.days ?? null,
    scheduleIntervalMs: result.interval_ms || null,
    timezone: result.timezone ?? "Europe/Oslo",
    platform: input.platform ?? "telegram",
  };
  const taskId = await saveScheduledTask({ ...row, userId: input.userId, botName: input.botName, taskType });

  log.info("Scheduled task detected: \"{title}\" ({taskType}, id: {taskId})", { botName: input.botName, title: result.title, taskType, taskId });

  tracer?.finish("ok", { hasSchedule: true, title: result.title, taskType });
  await tell(row);
}
