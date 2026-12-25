/**
 * Checks a web answer against the wiki once it is on the screen: started by
 * `processMessage`, stored in `answer_source_checks`, told through the hook.
 */
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import type { ToolCall } from "../types.ts";
import { createTaskQueue } from "../ai/extraction-tracker.ts";
import { checkAnswerSources, type AnswerSourcesResult } from "../answer-sources/check.ts";
import { SOURCE_CHECK_LIMIT_MS } from "../answer-sources/limits.ts";
import { shownMarks, type ShownMark } from "../answer-sources/shown.ts";
import { insertAnswerSourceCheck } from "../db/answer-source-checks.ts";
import { getMessageById } from "../db/messages.ts";
import { CLAIMS_VERSION } from "../format/claims.ts";
import { getLog } from "../logging.ts";
import { Tracer, type TraceContext } from "../tracing/index.ts";
import { plainSums } from "../web/plain-sums.ts";

const log = getLog("core", "source-check");

/** Not the memory readings' queue: a check can hold its place for the whole of its
 *  limit. Few may wait, because the wait takes from that limit too. */
export const sourceCheckQueue = createTaskQueue({ what: "source check", maxActive: 4, maxQueued: 20 });

export interface SourceCheckUpdate {
  /** The answer's row. */
  messageId: string;
  /** `none`: not checked, as every later read says too. */
  state: "running" | "done" | "failed" | "left-out" | "none";
  /** Why it failed or was left out. */
  reason?: string;
  /** One per claim, in the answer's order; only when done. */
  marks?: ShownMark[];
}

export interface SourceCheckHook {
  /** The bot as its own config.json has it, never with the connector or model
   *  somebody picked for the conversation: only the bot's own passed the test. */
  bot: BotConfig;
  /** Called after the turn has ended too. */
  onUpdate: (update: SourceCheckUpdate) => void;
}

export interface CheckedTurn {
  hook: SourceCheckHook;
  config: Config;
  /** The turn's trace, which the check's spans join. */
  trace: TraceContext;
  userId: string;
  messageId: string;
  question: { id: string | null; text: string };
  earlier: { id: string; text: string } | null;
  /** The text the page shows. */
  answer: string;
  toolCalls: readonly Pick<ToolCall, "name" | "output">[];
}

type Outcome = AnswerSourcesResult | (Pick<AnswerSourcesResult, "model" | "ms" | "claimsVersion"> & { status: "failed"; reason: "queue" | "time_up" });

/** Never throws: the turn goes on whatever the listener does. */
export function tellSourceCheck(hook: SourceCheckHook, update: SourceCheckUpdate): void {
  try {
    hook.onUpdate(update);
  } catch (err) {
    log.error("Source check update failed: {error}", { botName: hook.bot.name, messageId: update.messageId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Returns at once; the check runs in {@link sourceCheckQueue}. */
export function startSourceCheck(turn: CheckedTurn): void {
  const answeredAt = performance.now();
  const { hook, config, userId, messageId } = turn;
  const setting = hook.bot.answerSources;
  if (!setting) return;
  const bot: BotConfig = setting.model ? { ...hook.bot, model: setting.model } : hook.bot;
  const props = { botName: bot.name, userId, messageId };

  const tell = (update: Omit<SourceCheckUpdate, "messageId">): void => tellSourceCheck(hook, { messageId, ...update });

  /** The database's code only: its message can quote the row, which holds the claims.
   *  Nothing at a shutdown, which waits for no check before it closes the pool. */
  const logDbError = (message: string, err: unknown): void => {
    if (!sourceCheckQueue.stopped) log.error(message, { ...props, code: (err as { code?: string }).code ?? "unknown" });
  };

  const finish = async (outcome: Outcome): Promise<void> => {
    let stored = false;
    try {
      stored = await insertAnswerSourceCheck({
        messageId,
        questionId: turn.question.id,
        earlierId: turn.earlier?.id ?? null,
        state: outcome.status,
        reason: outcome.status === "done" ? null : outcome.reason,
        claims: outcome.status === "done" ? outcome.claims : null,
        model: outcome.model,
        ms: outcome.ms,
        claimsVersion: outcome.claimsVersion,
      });
    } catch (err) {
      logDbError("Source check not stored: {code}", err);
    }
    // Every later read finds no row, so this is what it says.
    if (!stored) return tell({ state: "none" });
    if (outcome.status === "done") return tell({ state: "done", marks: shownMarks(outcome.claims) });
    tell({ state: outcome.status === "failed" ? "failed" : "left-out", reason: outcome.reason });
  };

  const notMade = (reason: "queue" | "time_up"): Outcome =>
    ({ status: "failed", reason, model: bot.model ?? config.claudeModel, ms: 0, claimsVersion: CLAIMS_VERSION });

  /** False also when we cannot tell: a deleted text must not reach the model. */
  const answerIsThere = (): Promise<boolean> => getMessageById(messageId).then(
    (row) => row !== null,
    (err) => {
      logDbError("Source check not made, its answer could not be looked up: {code}", err);
      return false;
    },
  );

  if (sourceCheckQueue.stopped) return tell({ state: "none" });
  tell({ state: "running" });
  const taken = sourceCheckQueue.run(async () => {
    if (!(await answerIsThere())) return tell({ state: "none" });
    // The page counts from the answer, so the wait for a place is part of the time.
    const limitMs = SOURCE_CHECK_LIMIT_MS - (performance.now() - answeredAt);
    if (limitMs <= 0) return finish(notMade("time_up"));
    const tracer = new Tracer("source_check", { botName: bot.name, userId, ...turn.trace });
    const outcome = await checkAnswerSources({
      config,
      bot,
      wikiTools: setting.tools,
      tracer,
      question: turn.question.text,
      earlier: turn.earlier?.text ?? null,
      answer: plainSums(turn.answer),
      toolCalls: turn.toolCalls,
      limitMs,
    });
    await finish(outcome);
    tracer.finish(outcome.status === "failed" ? "error" : "ok", {
      status: outcome.status,
      ...(outcome.status === "done" ? { claims: outcome.claims.length } : { reason: outcome.reason }),
    });
  });
  if (!taken) {
    void finish(notMade("queue"));
  }
}
