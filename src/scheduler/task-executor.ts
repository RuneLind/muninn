import type { Api } from "grammy";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import type { ScheduledTask } from "../types.ts";
import { computeNextRun, updateTaskLastRun } from "../db/scheduled-tasks.ts";
import { activityLog } from "../observability/activity-log.ts";
import { agentStatus, createProgressCallback, setConnectorInfo } from "../observability/agent-status.ts";
import { backendConnector, callHaikuMessageWithFallback } from "../ai/haiku-direct.ts";
import { resolveConnector } from "../ai/connector.ts";
import { buildBriefingPrompt } from "./briefing-prompt.ts";
import { saveMessage } from "../db/messages.ts";
import { getActiveThreadId } from "../db/threads.ts";
import { showsNothing } from "../bot/telegram-format.ts";
import { sendTelegramMarkdown } from "../bot/telegram-send.ts";
import { attachToolSpans } from "../core/tool-spans.ts";
import { Tracer, type TraceContext } from "../tracing/index.ts";
import { finishAgentRunTrace } from "../tracing/agent-run-trace.ts";
import { getLog } from "../logging.ts";
import { loggedError, loggedTitle } from "../observability/logged-error.ts";

const log = getLog("scheduler", "task-executor");

/** A message that is out: its task as it was read, when it was sent, and the next time after it. */
interface Sent { task: ScheduledTask; at: number; nextAt?: number }

/** Messages whose next time could not be written. Until that time the next tick writes it and sends nothing. */
const unstamped = new Map<string, Sent>();

/** What the owner can change, and the time the task was due. */
const asRead = (t: ScheduledTask) =>
  JSON.stringify([t.nextRunAt, t.title, t.taskType, t.prompt, t.scheduleHour, t.scheduleMinute, t.scheduleDays, t.scheduleIntervalMs, t.timezone]);

/** Whether this due message is out already. Then its next time is written again. */
async function sentBefore(task: ScheduledTask, tag: string): Promise<boolean> {
  const before = unstamped.get(task.id);
  if (!before) return false;
  if (asRead(before.task) !== asRead(task) || Date.now() >= (before.nextAt ?? Infinity)) {
    unstamped.delete(task.id);
    return false;
  }
  await stampSent(before, tag);
  return true;
}

/** Never throws: Telegram has the message, so an error here must not lead to a second one. Returns it as text. */
async function stampSent(sent: Sent, tag: string): Promise<string | undefined> {
  const { task, at } = sent;
  unstamped.set(task.id, sent);
  try {
    sent.nextAt ??= computeNextRun(task).getTime(); // throws on a time zone that is none
    await updateTaskLastRun(task, { at, nextAt: sent.nextAt });
    unstamped.delete(task.id);
  } catch (err) {
    log.error("Scheduled task {taskId} sent, but its next time could not be written, will try again: {error}", { botName: tag, taskId: task.id, error: loggedError(err) });
    return `sent, but its next time is not written: ${errText(err)}`;
  }
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `byHand`: the owner pressed Run, so each task is sent, also one whose last message is out. */
export async function runScheduledTasksFromList(api: Api, config: Config, botConfig: BotConfig, dueTasks: ScheduledTask[], traceContext?: TraceContext, { byHand = false } = {}): Promise<void> {
  const tag = botConfig.name;
  for (const task of dueTasks) {
    if (!byHand && (await sentBefore(task, tag))) continue;
    let requestId: string | undefined;
    // Per-task child tracer under the scheduler_tick trace — mirrors the watcher
    // runner's `watcher:<type>` span (child of the tick root). Absent when the
    // caller passes no context (the dashboard manual-trigger path in
    // data-routes.ts), in which case every tracer call is a null-guarded no-op
    // and behavior is byte-identical to before. Created here (not at function
    // entry via a shared span) because each due task is a real run — the tick
    // trace only opens when there IS work, so no phantom span per idle tick.
    let tt: Tracer | undefined;
    if (traceContext) {
      tt = new Tracer(`task:${task.taskType}`, {
        botName: tag,
        userId: task.userId,
        traceId: traceContext.traceId,
        parentId: traceContext.parentId,
      });
    }
    const run = { kind: "scheduled_task", name: task.title } as const;
    let spent: TaskResult["meta"] = {};
    try {
      agentStatus.set("running_task", task.title);
      requestId = agentStatus.startRequest(botConfig.name, "running_task", undefined, run);
      setConnectorInfo(requestId, botConfig, config.claudeModel);
      const { markdown, meta } = await executeTask(task, config, botConfig, requestId, tt);
      spent = meta;
      agentStatus.set("sending_telegram", task.title);
      agentStatus.updatePhase(requestId, "sending_telegram");
      const telegramMessageId = await sendTelegramMarkdown(api, task.userId, markdown, { botName: tag, name: loggedTitle(task.title, task.id) });
      const failures = [await stampSent({ task, at: Date.now() }, tag)].filter((text) => text !== undefined);
      try {
        const threadId = await getActiveThreadId(task.userId, tag);
        await saveMessage({
          userId: task.userId, botName: tag, role: "assistant", content: markdown,
          source: `task:${task.taskType}`, platform: "telegram", threadId,
          telegramChatId: task.userId, telegramMessageId,
        });
      } catch (err) {
        log.error("Scheduled task {taskId} sent, but not saved: {error}", { botName: tag, taskId: task.id, error: loggedError(err) });
        failures.push(`sent, but not saved: ${errText(err)}`);
      }
      const status = failures.length > 0 ? "error" : "ok";
      // traceId gives the ring-sourced Recent card its trace click-through,
      // same as the watcher runner's completeRequest.
      agentStatus.completeRequest(requestId, { status, traceId: tt?.traceId, ...meta });
      agentStatus.set("idle");
      activityLog.push(
        "system",
        `Scheduled task fired: ${task.title} (${task.taskType})`,
        { userId: task.userId, botName: tag },
      );
      log.info("Scheduled task fired: \"{title}\" ({taskType}) to user {userId}", { botName: tag, title: loggedTitle(task.title, task.id), taskType: task.taskType, userId: task.userId });
      // Settle the task span on success — last in the try, so a throw from any
      // trailing call can't reach the catch and double-settle it. The
      // `claude`/haiku token attrs land on this span for /traces. task:% is
      // deliberately NOT added to getRecentAgentTraces, whose rows have no way to
      // dedupe against the ring.
      if (tt) finishAgentRunTrace(tt, run, status, { taskType: task.taskType, ...meta, ...(failures.length > 0 && { error: failures.join("\n") }) });
    } catch (err) {
      if (requestId) agentStatus.clearRequest(requestId);
      agentStatus.set("idle");
      // Settle the task span on failure so it never leaks unfinished.
      if (tt) finishAgentRunTrace(tt, run, "error", { ...spent, error: errText(err) });
      log.error("Failed to execute scheduled task {taskId}: {error}", { botName: tag, taskId: task.id, error: loggedError(err) });

      // Still advance schedule to prevent infinite retry storms (same pattern as watchers), except
      // when the next time after an earlier message waits to be written: the next tick does that.
      if (unstamped.has(task.id)) continue;
      try {
        await updateTaskLastRun(task);
      } catch (updateErr) {
        log.error("Failed to update task last_run_at after error: {error}", { botName: tag, taskId: task.id, error: loggedError(updateErr) });
      }
    }
  }
}

/** Completion metadata threaded out of a task run so the caller can pass real
 *  token/turn counts to `completeRequest` and stamp them onto the `task:<type>`
 *  span. The briefing path has a full `ClaudeExecResult`; the reminder/custom
 *  Haiku paths surface their usage via the router's {@link HaikuMessageResult}.
 *  `model` rides here only for the span attrs — `completeRequest` ignores it, and the
 *  Recent row reads it off the span. */
interface TaskResult {
  markdown: string;
  meta: { inputTokens?: number; outputTokens?: number; numTurns?: number; toolCount?: number; model?: string; costUsd?: number; connector?: string };
}

async function executeTask(task: ScheduledTask, config: Config, botConfig: BotConfig, requestId: string, tracer?: Tracer): Promise<TaskResult> {
  switch (task.taskType) {
    case "reminder":
      return await runHaikuTask(
        `Generate a brief, natural reminder message (2-3 sentences max). Use markdown formatting (**bold**, *italic*). Be helpful, not pushy.\n\nReminder: "${task.title}"${task.prompt ? `\nContext: ${task.prompt}` : ""}`,
        `**Reminder:** ${task.title}`,
        "reminder",
        botConfig,
        tracer,
      );

    case "briefing":
      return await generateBriefing(task, config, botConfig, requestId, tracer);

    case "custom":
      if (!task.prompt) return { markdown: `**${task.title}**`, meta: {} };
      return await runHaikuTask(
        `${task.prompt}\n\nRespond using markdown formatting (**bold**, *italic*). Keep it concise.`,
        `**${task.title}**`,
        "task",
        botConfig,
        tracer,
      );
  }
}

/**
 * Reminder / custom tasks are short, TOOL-LESS Haiku prompts (no
 * `ClaudeExecResult`) — routed through the Haiku router
 * ({@link callHaikuMessageWithFallback}) rather than a raw `claude -p` spawn, so
 * the backend is picked from the bot's connector/haikuBackend (a claude-sdk bot's
 * reminders no longer pay a CLI cold-start; an anthropic/copilot Haiku backend
 * actually runs) and the trace stamps the REAL backend, not a hardcoded
 * `"claude-cli"`. Thread the per-task tracer so the `haiku_usage` row joins the
 * trace (the `trace_id` column, #267) and read the call's token usage + backend
 * back so the coarse `task:<type>` span + the `/agents` card carry real numbers.
 * No `claude` child span is stamped here — these paths run no tools, and the
 * totals ride on the task span's own attrs (via the caller's `tt.finish`). On a
 * router error the fallback text comes back with `usage: null` ⇒ empty meta
 * (byte-identical to before).
 */
async function runHaikuTask(
  prompt: string,
  fallback: string,
  source: string,
  botConfig: BotConfig,
  tracer?: Tracer,
): Promise<TaskResult> {
  const { text, usage } = await callHaikuMessageWithFallback(prompt, fallback, {
    source,
    botName: botConfig.name,
    connector: botConfig.connector,
    haikuBackend: botConfig.haikuBackend,
    // The bot persona, on EVERY backend — see generateReminderMessage in goal-runner.ts.
    system: botConfig.persona,
    ...(tracer ? { tracer } : {}),
  });
  return {
    markdown: text,
    // The token totals ride onto the task:<type> span's own attrs via the caller's
    // `tt.finish(..., { ...meta })` (this path stamps no `claude` child span), so
    // getRecentTraces' walk aggregate can read them. `connector` is the ACTUAL
    // Haiku backend that ran (cli/anthropic/copilot) — the read-side `connectorLabel`
    // maps those to Claude Code / Anthropic API / Copilot SDK, so the row is honest
    // after the flip. Stamped only when the call actually produced usage — a router
    // error yields empty meta and no fabricated connector (byte-identical to before).
    meta: usage
      ? {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          ...(usage.numTurns != null ? { numTurns: usage.numTurns } : {}),
          ...(usage.costUsd != null ? { costUsd: usage.costUsd } : {}),
          model: usage.model,
          ...(usage.backend ? { connector: backendConnector(usage.backend) } : {}),
        }
      : {},
  };
}

const BLANK_BRIEFING = "the model gave a blank answer";

async function generateBriefing(task: ScheduledTask, config: Config, botConfig: BotConfig, requestId: string, tracer?: Tracer): Promise<TaskResult> {
  const t0 = performance.now();
  const connectorType = botConfig.connector ?? "claude-cli";
  // Guards the catch's `tracer.end("claude")`: if buildBriefingPrompt throws
  // BEFORE the span is opened, ending an unstarted span throws (Timing.end), which
  // would swallow the fallback path. Only end what we started.
  let claudeStarted = false;
  let spent: TaskResult["meta"] = {};

  try {
    const { systemPrompt, userPrompt, meta } = await buildBriefingPrompt(
      task,
      botConfig.persona,
      botConfig.name,
    );

    log.info("Briefing prompt built in {ms}ms ({memoriesCount} memories, {goalsCount} goals, {tasksCount} tasks, {alertsCount} alerts)", {
      botName: botConfig.name, ms: Math.round(meta.buildMs), memoriesCount: meta.memoriesCount,
      goalsCount: meta.goalsCount, tasksCount: meta.scheduledTasksCount, alertsCount: meta.alertsCount,
    });

    // `claude` span around the connector call — mirrors the chat path
    // (message-processor.ts) and the capture path (summarizer-shared.ts): the
    // span carries model/tokens/cost and tool child spans hang off it.
    tracer?.start("claude", { connector: connectorType, requestedModel: botConfig.model ?? config.claudeModel });
    claudeStarted = true;
    const result = await resolveConnector(botConfig)(userPrompt, config, botConfig, systemPrompt, createProgressCallback(requestId, "running_task"));
    const toolCount = result.toolCalls?.length ?? 0;
    const blank = showsNothing(result.result);
    // NB: do NOT add `connector` to this briefing task-span meta — the nested
    // `claude` child span owns it. Stamping it here too would make the
    // read-side walk's connector-bearing token sum double-count briefing
    // tokens (parent + child both counted).
    spent = {
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      numTurns: result.numTurns,
      toolCount,
      model: result.model,
      costUsd: result.costUsd,
    };
    tracer?.end("claude", {
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      numTurns: result.numTurns,
      costUsd: result.costUsd,
      toolCount,
      ...(blank && { error: BLANK_BRIEFING }),
    }, blank ? "error" : "ok");
    claudeStarted = false;
    if (tracer) await attachToolSpans(tracer, result.toolCalls, !!config.tracingCaptureToolOutputs);
    if (blank) throw new Error(BLANK_BRIEFING);

    const totalMs = Math.round(performance.now() - t0);
    log.info("Briefing generated in {ms}ms (model: {model}, input: {input}, output: {output}, turns: {turns})", {
      botName: botConfig.name, ms: totalMs, model: result.model,
      input: result.inputTokens, output: result.outputTokens, turns: result.numTurns,
    });

    return {
      markdown: result.result.trim(),
      meta: spent,
    };
  } catch (err) {
    if (claudeStarted) tracer?.end("claude", { error: err instanceof Error ? err.message : String(err) }, "error");
    log.error("Briefing generation failed, using fallback: {error}", { botName: botConfig.name, error: loggedError(err) });
    const timeOfDay = task.scheduleHour < 12 ? "morning" : task.scheduleHour < 17 ? "afternoon" : "evening";
    return {
      markdown: `**Good ${timeOfDay}!**\nI wasn't able to generate your full briefing this time. Check back later!`,
      meta: spent,
    };
  }
}
