import type { Config } from "../config.ts";
import { saveScheduledTask, findSimilarTask, getScheduledTasksForUser, updateTaskPrompt, updateScheduledTask } from "../db/scheduled-tasks.ts";
import type { TaskType, Platform, ScheduledTask } from "../types.ts";
import { runHaikuExtraction } from "../ai/haiku-extraction.ts";
import type { TraceContext } from "../tracing/index.ts";
import type { ConnectorType } from "../bots/config.ts";
import type { HaikuBackend } from "../ai/haiku-direct.ts";
import { getLog } from "../logging.ts";
import { fillTemplate } from "../utils/fill-template.ts";
import { neutralizePromptFence, toPromptLine } from "../utils/prompt-fence.ts";
import { describeSchedule, scheduleNotice, SCHEDULE_NOT_SAVED_NOTICE } from "./schedule-notice.ts";

const log = getLog("scheduler", "detector");

interface DetectionInput {
  userId: string;
  botName: string;
  userMessage: string;
  assistantResponse: string;
  platform?: Platform;
  connector?: ConnectorType;
  haikuBackend?: HaikuBackend;
  /** Sends the user a line in chat once the turn is over. Must not throw. */
  notify?: (text: string) => Promise<void>;
}

interface DetectionResult {
  has_schedule: boolean;
  /** Without a schedule: the message only accepts or completes something said earlier. */
  refers_back?: boolean;
  title?: string;
  task_type?: TaskType;
  hour?: number;
  minute?: number;
  days?: number[]; // 0=Sun..6=Sat
  interval_ms?: number;
  prompt?: string;
  timezone?: string;
}

const DETECTION_PROMPT = `You are a schedule detection system. Read one message a user wrote to their assistant and decide if the user wants to set up or change a recurring scheduled task, reminder, or briefing.

Worth detecting: "remind me every morning at 8", "every Friday send me a summary", "every 2 hours remind me to stretch", "give me a daily briefing at 7am", "send me a weekly report every Monday".
NOT worth detecting: one-time reminders ("remind me in 10 minutes"), questions, vague wishes, stopping or deleting a schedule, or requests that aren't recurring.

For the task_type field:
- "reminder" — simple recurring reminders ("remind me to stretch every 2 hours")
- "briefing" — daily/weekly summaries or briefings ("morning briefing at 8am")
- "custom" — anything else that needs AI processing ("every Friday summarize my week")

For days: use 0=Sunday, 1=Monday, ..., 6=Saturday. Omit for every day.
For interval_ms: use for "every N hours/minutes" patterns instead of specific times. Convert to milliseconds.
hour/minute: use 24h format. For interval tasks, this is the first run time.
timezone: default to "Europe/Oslo" unless the user specifies otherwise.
prompt: what the task should contain or do, in the user's own terms. Omit it if the message does not say.
{EXISTING_SCHEDULES}
If has_schedule is false, set refers_back to true when the message only accepts or completes something the assistant said earlier ("yes, do that", "ja, gjør det", "at 9 is fine", "move it to 9"), otherwise false.

Respond with ONLY valid JSON (no markdown fences):
{"has_schedule": false, "refers_back": false}
or
{"has_schedule": true, "title": "Morning briefing", "task_type": "briefing", "hour": 8, "minute": 0, "days": [1,2,3,4,5], "prompt": "Include goals and calendar summary", "timezone": "Europe/Oslo"}
or for interval: {"has_schedule": true, "title": "Stretch reminder", "task_type": "reminder", "hour": 9, "minute": 0, "interval_ms": 7200000}

User said: """
{USER_MESSAGE}
"""`;

/** Asks one yes/no question about the answer, so no field of a schedule can come from it. */
const ANSWER_PROMPT = `Below is a reply from an assistant to its user. Does it say that a recurring reminder, briefing or other recurring schedule is now set up or changed, or will be? A one-time reminder, a question, an offer, or a mention of a schedule that already runs does not count.

Respond with ONLY valid JSON (no markdown fences): {"recurring_schedule": true} or {"recurring_schedule": false}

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
  // None and all seven both mean every day; the order says nothing.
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
  if (result.hour != null && result.hour !== existing.scheduleHour) {
    change.scheduleHour = result.hour;
  }
  if (result.minute != null && result.minute !== existing.scheduleMinute) {
    change.scheduleMinute = result.minute;
  }
  if (result.days != null && !daysEqual(result.days, existing.scheduleDays)) {
    change.scheduleDays = result.days;
  }
  if (result.interval_ms != null && result.interval_ms !== existing.scheduleIntervalMs) {
    change.scheduleIntervalMs = result.interval_ms;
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
  if (result.interval_ms == null && cronFieldChanged && existing.scheduleIntervalMs != null) {
    change.scheduleIntervalMs = null;
  }
  return change;
}

/** The user's schedules for the detection prompt, so "move my briefing to 9" names the row that `findSimilarTask` finds. */
async function existingSchedulesBlock(input: DetectionInput): Promise<string> {
  try {
    const tasks = await getScheduledTasksForUser(input.userId, input.botName);
    if (tasks.length === 0) return "";
    const line = (text: string) => neutralizePromptFence(toPromptLine(text));
    const lines = tasks.map((t) => [
      `- title "${line(t.title)}", task_type ${t.taskType}, ${describeSchedule(t)}`,
      t.scheduleIntervalMs ? ` (interval_ms ${t.scheduleIntervalMs}, hour ${t.scheduleHour}, minute ${t.scheduleMinute})` : "",
      t.prompt ? `, prompt "${line(t.prompt)}"` : "",
    ].join(""));
    return `
The user's existing schedules:
${lines.join("\n")}
Asking to change the time, days or content of one of these is also worth detecting when the message says which one ("move my briefing to 9", "only news in the briefing"). A message that says only "it" does not count: it may be about something else. For a change has_schedule is true: copy the title and task_type exactly, repeat the hour and minute if they stay the same, and give days as the full new list. Give prompt only when the content changes, as the full new instruction with the parts that stay.
`;
  } catch (err) {
    // Non-critical: the detector still runs, and a change may then be saved as a new schedule.
    log.debug("Failed to load schedules for detection: {error}", { botName: input.botName, error: err instanceof Error ? err.message : String(err) });
    return "";
  }
}

/**
 * Find a schedule in the user's own message, store it, and tell the user.
 *
 * The answer is never in the detection prompt: it can quote text that is not the user's.
 * A message that only agrees ("yes, do that") stores nothing; the user is asked to write it out.
 */
export function extractScheduleAsync(input: DetectionInput, _config: Config, traceContext?: TraceContext): void {
  detectSchedule(input, traceContext).catch((err) => {
    log.error("Schedule detection failed: {error}", { botName: input.botName, error: err instanceof Error ? err.message : String(err) });
  });
}

async function detectSchedule(input: DetectionInput, traceContext?: TraceContext): Promise<void> {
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
  const prompt = fillTemplate(DETECTION_PROMPT, {
    EXISTING_SCHEDULES: await existingSchedulesBlock(input),
    USER_MESSAGE: neutralizePromptFence(input.userMessage),
  });

  runHaikuExtraction<DetectionResult>({
    ...shared,
    spanName: "schedule_detection",
    prompt,
    onResult: async (result, tracer) => {
      if (!result.has_schedule || !result.title) {
        tracer?.finish("ok", { hasSchedule: false });
        if (!result.has_schedule && result.refers_back === true) {
          runHaikuExtraction<{ recurring_schedule?: boolean }>({
            ...shared,
            spanName: "schedule_answer_check",
            prompt: fillTemplate(ANSWER_PROMPT, { ASSISTANT_RESPONSE: neutralizePromptFence(input.assistantResponse) }),
            onResult: async (check, checkTracer) => {
              const claimed = check.recurring_schedule === true;
              checkTracer?.finish("ok", { claimed });
              if (claimed) await input.notify?.(SCHEDULE_NOT_SAVED_NOTICE);
            },
          });
        }
        return;
      }

      const taskType = result.task_type ?? "reminder";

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
        // An omitted prompt means "no opinion", as an omitted time does.
        const newPrompt = result.prompt || existing.prompt;
        const promptChanged = toPromptLine(newPrompt ?? "") !== toPromptLine(existing.prompt ?? "");
        const scheduleChanged = Object.keys(scheduleChange).length > 0;

        if (scheduleChanged) {
          await updateScheduledTask(existing.id, {
            ...scheduleChange,
            ...(promptChanged ? { prompt: newPrompt } : {}),
          });
          log.info("Scheduled task rescheduled (duplicate detected): \"{title}\" ({taskType}, id: {taskId})", { botName: input.botName, title: result.title, taskType, taskId: existing.id });
        } else if (promptChanged) {
          await updateTaskPrompt(existing.id, newPrompt);
          log.info("Scheduled task updated (duplicate detected): \"{title}\" ({taskType}, id: {taskId})", { botName: input.botName, title: result.title, taskType, taskId: existing.id });
        } else {
          log.info("Scheduled task skipped (duplicate): \"{title}\" ({taskType}, id: {taskId})", { botName: input.botName, title: result.title, taskType, taskId: existing.id });
        }
        tracer?.finish("ok", { hasSchedule: true, title: result.title, taskType, duplicate: true });
        if (scheduleChanged || promptChanged) {
          await input.notify?.(scheduleNotice({ ...existing, ...scheduleChange, kind: "changed", prompt: promptChanged ? newPrompt : null }));
        }
        return;
      }

      // Only a new schedule needs a time; a change to an existing one may leave it out.
      if (result.hour == null) {
        tracer?.finish("ok", { hasSchedule: false });
        return;
      }
      const schedule = {
        title: result.title,
        prompt: result.prompt ?? null,
        scheduleHour: result.hour,
        scheduleMinute: result.minute ?? 0,
        scheduleDays: result.days ?? null,
        scheduleIntervalMs: result.interval_ms ?? null,
        timezone: result.timezone ?? "Europe/Oslo",
      };
      const taskId = await saveScheduledTask({
        ...schedule,
        userId: input.userId,
        botName: input.botName,
        taskType,
        platform: input.platform,
      });

      log.info("Scheduled task detected: \"{title}\" ({taskType}, id: {taskId})", { botName: input.botName, title: result.title, taskType, taskId });

      tracer?.finish("ok", { hasSchedule: true, title: result.title, taskType });
      await input.notify?.(scheduleNotice({ ...schedule, kind: "saved" }));
    },
  });
}
