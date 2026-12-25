/**
 * Checks a web answer against the wiki once it is on the screen: started by
 * `processMessage`, stored in `answer_source_checks`, told through the hook.
 */
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import type { ToolCall } from "../types.ts";
import { runTrackedExtraction } from "../ai/extraction-tracker.ts";
import { checkAnswerSources, type AnswerSourcesResult } from "../answer-sources/check.ts";
import { SOURCE_CHECK_LIMIT_MS } from "../answer-sources/limits.ts";
import { shownClaims, shownMarks, type ShownClaim, type ShownMark } from "../answer-sources/shown.ts";
import { insertAnswerSourceCheck } from "../db/answer-source-checks.ts";
import { CLAIMS_VERSION } from "../format/claims.ts";
import { getLog } from "../logging.ts";
import { Tracer, type TraceContext } from "../tracing/index.ts";
import { plainSums } from "../web/plain-sums.ts";

const log = getLog("core", "source-check");

export interface SourceCheckUpdate {
  /** The answer's row. */
  messageId: string;
  state: "running" | "done" | "failed" | "left-out";
  /** Why it failed or was left out. */
  reason?: string;
  /** One per claim, in the answer's order; only when done. */
  marks?: ShownMark[];
  /** What stands on each claim's card, beside `marks`. */
  claims?: ShownClaim[];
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

/** Returns at once; the check runs in the background queue. */
export function startSourceCheck(turn: CheckedTurn): void {
  const answeredAt = performance.now();
  const { hook, config, userId, messageId } = turn;
  const setting = hook.bot.answerSources;
  if (!setting) return;
  const bot: BotConfig = setting.model ? { ...hook.bot, model: setting.model } : hook.bot;
  const props = { botName: bot.name, userId, messageId };

  const tell = (update: Omit<SourceCheckUpdate, "messageId">): void => {
    try {
      hook.onUpdate({ messageId, ...update });
    } catch (err) {
      log.error("Source check update failed: {error}", { ...props, error: err instanceof Error ? err.message : String(err) });
    }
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
      // The database's code only: its message can quote the row, which holds the claims.
      log.error("Source check not stored: {code}", { ...props, code: (err as { code?: string }).code ?? "unknown" });
    }
    // What a reload cannot show is not shown now either.
    if (!stored) return tell({ state: "failed", reason: "not_stored" });
    if (outcome.status === "done") return tell({ state: "done", marks: shownMarks(outcome.claims), claims: shownClaims(outcome.claims) });
    tell({ state: outcome.status === "failed" ? "failed" : "left-out", reason: outcome.reason });
  };

  const notMade = (reason: "queue" | "time_up"): Outcome =>
    ({ status: "failed", reason, model: bot.model ?? config.claudeModel, ms: 0, claimsVersion: CLAIMS_VERSION });

  tell({ state: "running" });
  const taken = runTrackedExtraction(async () => {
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
