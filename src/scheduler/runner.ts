import type { Api } from "grammy";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import {
  getGoalsNeedingReminder,
  getGoalsNeedingCheckin,
} from "../db/goals.ts";
import { getTasksDueNow } from "../db/scheduled-tasks.ts";
import { runWatchers, getDueWatchers, sendWaitingFailureAlerts } from "../watchers/runner.ts";
import { hasDigestWork, sendDueDigests } from "../watchers/digest-sender.ts";
import { botsSendingLateAlerts, hasFailureAlertsDue } from "../watchers/run-health.ts";
import { TICK_TIMEOUT_MS } from "../watchers/timeout.ts";
import { Tracer } from "../tracing/index.ts";
import { runScheduledTasksFromList } from "./task-executor.ts";
import { runGoalRemindersFromList, runGoalCheckinsFromList, forgetChangedGoals, waitingCheckins } from "./goal-runner.ts";
import { maybeRefreshInterestProfile } from "./profile-refresh.ts";
import { getLog } from "../logging.ts";
import { watchSleep } from "../utils/slept.ts";
import { loggedError } from "../observability/logged-error.ts";

const log = getLog("scheduler");

const intervals = new Map<string, ReturnType<typeof setInterval>>();
const tickRunning = new Map<string, boolean>();
/** Per bot: how long the machine has slept since the bot's last tick started. */
const sleptSinceTick = new Map<string, () => number | undefined>();
// TICK_TIMEOUT_MS lives in ../watchers/timeout.ts — checkers derive completion budgets
// from `min(watcher net, tick)` and importing it from here would close an import cycle.

/** How long a shutdown waits for the ticks. One owner's photo may use 3 s of it (`BEST_SAVE_LIMIT_MS`) and comparing
 *  headlines 5 s (`COMPARE_LIMIT_MS`): that leaves 2 s to send the digest under way and close it. */
export const SHUTDOWN_TICK_WAIT_MS = 10_000;

// Store scheduler contexts so the dashboard can trigger manual runs
const schedulerContexts = new Map<string, { api: Api; config: Config; botConfig: BotConfig }>();

export function getSchedulerContext(botName: string) {
  return schedulerContexts.get(botName);
}

export function startScheduler(api: Api, config: Config, botConfig: BotConfig): void {
  schedulerContexts.set(botConfig.name, { api, config, botConfig });

  if (!config.schedulerEnabled) {
    log.info("Scheduler disabled", { botName: botConfig.name });
    return;
  }

  const intervalMs = config.schedulerIntervalMs;
  const tag = botConfig.name;
  log.info("Unified scheduler started (interval: {interval}s)", { botName: tag, interval: intervalMs / 1000 });

  const id = setInterval(() => {
    if (tickRunning.get(tag)) {
      log.warn("Scheduler tick skipped — previous tick still running", { botName: tag });
      return;
    }
    tickRunning.set(tag, true);

    let timeoutId: ReturnType<typeof setTimeout>;
    const tickWithTimeout = Promise.race([
      runSchedulerTick(api, config, botConfig),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(`Scheduler tick timed out after ${TICK_TIMEOUT_MS}ms`)), TICK_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(timeoutId));

    tickWithTimeout
      .catch((err) => {
        log.error("Scheduler tick failed: {error}", { botName: tag, error: loggedError(err) });
      })
      .finally(() => {
        tickRunning.set(tag, false);
      });
  }, intervalMs);

  intervals.set(tag, id);
}

export function stopScheduler(): void {
  for (const [tag, id] of intervals) {
    clearInterval(id);
    log.info("Scheduler stopped", { botName: tag });
  }
  intervals.clear();
}

/** A late failure alert can outlive its tick. */
function pendingBots(): string[] {
  const ticking = [...tickRunning.entries()].filter(([, v]) => v).map(([k]) => k);
  return [...new Set([...ticking, ...botsSendingLateAlerts()])];
}

export async function waitForPendingTicks(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pendingBots().length === 0) return;
    await Bun.sleep(200);
  }
  const running = pendingBots();
  if (running.length > 0) {
    log.warn("Shutdown: timed out waiting for scheduler ticks: {bots}", { bots: running.join(", ") });
  }
}

/** Exported for tests. */
export async function runSchedulerTick(api: Api, config: Config, botConfig: BotConfig): Promise<void> {
  const botName = botConfig.name;
  // Every tick starts a new count, an idle one too: the network is back a minute after a wake.
  // The first tick has only its own count, from here on.
  const sleptSinceThis = watchSleep();
  const sleptSinceLast = sleptSinceTick.get(botName) ?? sleptSinceThis;
  sleptSinceTick.set(botName, sleptSinceThis);

  // Check if there's anything to do before creating a trace. Watchers are the
  // most failure-prone component, so fold due-watcher presence into hasWork too —
  // a watcher-only tick still gets a trace (its primary debug surface). The
  // resolved list is handed to runWatchers below to avoid a second DB round-trip.
  const dueTasks = await getTasksDueNow(botName);
  const goalReminders = await getGoalsNeedingReminder(24, botName);
  await forgetChangedGoals(botName);
  const staleGoals = await getGoalsNeedingCheckin(3, botName, waitingCheckins());
  const dueWatchers = await getDueWatchers(botName);
  const digestWork = await hasDigestWork(botConfig);
  const failureAlerts = await hasFailureAlertsDue(botName);
  const hasWork =
    dueTasks.length > 0 || goalReminders.length > 0 || staleGoals.length > 0 || dueWatchers.length > 0 || digestWork || failureAlerts;

  // Only create a trace if something will actually run
  let t: Tracer | undefined;
  if (hasWork) {
    const sleptBeforeMs = sleptSinceLast(); // read here, so a sleep during the queries above is in it
    t = new Tracer("scheduler_tick", {
      botName, platform: "scheduler", attributes: sleptBeforeMs === undefined ? undefined : { sleptBeforeMs },
    });
  }

  try {
    // 1. Run due scheduled tasks. Pass the tick's trace context so each due task
    //    opens its own `task:<type>` child span under the tick (mirrors how
    //    runWatchers receives t?.context) — replacing the old coarse
    //    `scheduled_tasks` count span, which produced no model/tokens per task.
    if (dueTasks.length > 0) {
      await runScheduledTasksFromList(api, config, botConfig, dueTasks, t?.context);
    }

    // 2. Goal deadline reminders (24h ahead)
    if (goalReminders.length > 0) {
      t?.start("goal_reminders");
      await runGoalRemindersFromList(api, config, botConfig, goalReminders);
      t?.end("goal_reminders", { count: goalReminders.length });
    }

    // 3. Goal check-ins (stale goals, max 1 per tick)
    if (staleGoals.length > 0) {
      t?.start("goal_checkins");
      await runGoalCheckinsFromList(api, config, botConfig, staleGoals);
      t?.end("goal_checkins", { count: Math.min(staleGoals.length, 1) });
    }

    // 4. Held watcher alerts whose slot has passed. After the tasks, so a digest without sound
    //    follows its briefing; before the watchers, whose new alerts belong to the next slot.
    if (digestWork) {
      t?.start("alert_digests");
      const result = await sendDueDigests(api, botConfig);
      t?.end("alert_digests", { ...result }, result.failed > 0 ? "error" : "ok");
    }

    // 5. Alerts that a watcher failed and that did not get out. They follow no slot. Before the
    //    watchers, so that one failing again now finds its alert sent.
    let alertsTried: ReadonlyMap<string, string> | undefined;
    if (failureAlerts) {
      t?.start("failure_alerts");
      const step = sendWaitingFailureAlerts(api, botName);
      alertsTried = step.tried;
      // The span ends with the step, which can be after this tick: until then it reads as unfinished.
      void step.ended.then((result) => t?.end("failure_alerts", { ...result }, result.failed > 0 ? "error" : "ok"));
      if (!(await step.inTime)) t?.annotate("failure_alerts", { outlastedTick: true });
    }

    // 6. Watchers (email, calendar, etc.) — reuse the already-resolved due list, except after step 4
    //    or 5: step 4 can take minutes and step 5 seconds, and a later tick may have run those watchers meanwhile.
    await runWatchers(api, botConfig, t?.context, digestWork || failureAlerts ? await getDueWatchers(botName) : dueWatchers, alertsTried);

    // 7. Interest-profile refresh (fire-and-forget). Keeps the profile that
    //    personalizes the watcher gate prompts in sync with the user's goals +
    //    memories. Gated by a "stale > 7 days" DB predicate so it only spends a
    //    Haiku call about weekly, not every tick.
    await maybeRefreshInterestProfile(botConfig);

    t?.finish("ok");
  } catch (err) {
    t?.error(err instanceof Error ? err : String(err));
    throw err;
  }
}
