/**
 * Judges one summary at a time (`looks.ts`) and keeps the verdicts. The background
 * job (`job.ts`) and `scripts/compare-summaries.ts` both judge through here.
 */
import { describeFailure } from "../../ai/failure.ts";
import { failureSentence } from "../../ai/failure-text.ts";
import { backendConnector, callHaikuWithFallback, resolveBackend, type HaikuBackend } from "../../ai/haiku-direct.ts";
import { ModelTimeoutError } from "../../ai/connectors/openai-compat-errors.ts";
import type { BotConfig } from "../../bots/config.ts";
import { nearestOlderPoints, type SummaryDocKey } from "../../db/summary-points.ts";
import {
  countComparisonTries,
  countGivenUp,
  nextSummaryToJudge,
  noteComparisonTry,
  storeComparisonFailure,
  storeVerdicts,
  summaryToJudge,
  type SummaryToJudge,
  type VerdictCounts,
} from "../../db/summary-verdicts.ts";
import { getLog } from "../../logging.ts";
import { agentStatus } from "../../observability/agent-status.ts";
import { loggedFacts } from "../../observability/logged-error.ts";
import { finishAgentRunTrace } from "../../tracing/agent-run-trace.ts";
import { Tracer } from "../../tracing/index.ts";
import { todayOslo } from "../../utils/date-hash.ts";
import { EMBED_MODEL } from "./embed-client.ts";
import {
  ComparisonFailed,
  judgePoints,
  sumTold,
  titleOf,
  type AskModel,
  type JudgedPoint,
  type LookObserver,
  type LookReport,
  type ModelQuestion,
  type PointToJudge,
} from "./looks.ts";

const log = getLog("summaries", "compare");

/** Summaries saved before this day are compared against, and never judged by the job. */
export const JUDGE_SINCE = "2026-12-18";
export const COMPARISONS_A_DAY = 60;
/** The letters the first look can name: a to d. */
const NEAREST = 4;
const NEAREST_LIMIT_MS = 120_000;
/** For one call, a fall back to the CLI with it. */
const CALL_LIMIT_MS = 180_000;
/** Thinking counts inside it. The largest of 25 real answers took 12,856 tokens. */
const MAX_TOKENS = 32_000;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MAX_ATTEMPTS = 5;
const NIGHT_HOUR = 3;

/** When a comparison that failed `attempts` times in a row is tried again, epoch ms; null: never. */
export function nextTryAt(attempts: number, now: number): number | null {
  if (attempts >= MAX_ATTEMPTS) return null;
  if (attempts === 1) return now + 10 * MINUTE_MS;
  if (attempts === 2) return now + HOUR_MS;
  const night = new Date(now);
  night.setHours(NIGHT_HOUR, 0, 0, 0);
  while (night.getTime() < now + HOUR_MS) night.setDate(night.getDate() + 1);
  return night.getTime();
}

type AskingBot = Pick<BotConfig, "name" | "haikuBackend" | "connector"> | undefined;

/** Why no model can be asked now, or null. Vertex serves none of the three models by the names used
 *  here, and the router would then hand the text to the CLI, out of the region. */
export function askRefusal(bot: AskingBot, opts: { backend?: HaikuBackend } = {}): string | null {
  return resolveBackend({ ...opts, haikuBackend: bot?.haikuBackend, connector: bot?.connector }) === "vertex"
    ? "the backend is vertex, which does not serve these models"
    : null;
}

/** Ask through the summarizer bot's own backend, or through `backend`. */
export function routerAsk(bot: AskingBot, opts: { backend?: HaikuBackend } = {}): JudgeDeps["ask"] {
  return async ({ look, model, system, prompt, signal }, tracer) => {
    const refusal = askRefusal(bot, opts);
    if (refusal) throw new ComparisonFailed("backend", `No model was asked: ${refusal}`);
    return callHaikuWithFallback(prompt, {
      source: `summary-compare-${look}`,
      botName: bot?.name,
      haikuBackend: bot?.haikuBackend,
      connector: bot?.connector,
      backend: opts.backend,
      model,
      system,
      maxTokens: MAX_TOKENS,
      timeoutMs: CALL_LIMIT_MS,
      deadlineAt: Date.now() + CALL_LIMIT_MS,
      backendMayUseAll: true,
      signal: signal ?? new AbortController().signal,
      tracer,
    });
  };
}

export interface JudgeDeps {
  ask: (question: ModelQuestion, tracer?: Tracer) => ReturnType<AskModel>;
  now(): number;
  botName?: string;
}

export interface Comparison extends SummaryDocKey {
  /** `changed`: its points, page or saved time changed under way, or it was removed, so the answer was thrown away. */
  outcome: "done" | "failed" | "changed";
  counts?: VerdictCounts;
  error?: ComparisonError;
  looks: LookReport[];
  points: (JudgedPoint & Pick<PointToJudge, "heading" | "text">)[];
}

/** A summary's points, each with the older ones it is compared with. */
export async function pointsToJudge(summary: SummaryToJudge): Promise<PointToJudge[]> {
  const near = await nearestOlderPoints(summary, { limit: NEAREST, statementTimeoutMs: NEAREST_LIMIT_MS });
  return summary.points.map((p) => ({ ...p, older: near.get(p.n) ?? [] }));
}

/** `cause`: the facts of an error whose `text` is the chat's sentence. */
interface ComparisonError { code: string; text: string; cause?: string }

function failureOf(err: unknown, fromModel: boolean): ComparisonError {
  if (err instanceof ComparisonFailed) return { code: err.code, text: err.message };
  const code = err instanceof ModelTimeoutError ? "late" : "error";
  const facts = loggedFacts(err);
  const said = fromModel ? describeFailure(err) : null;
  return said && ["limit", "busy", "down", "login"].includes(said.kind) ? { code, text: failureSentence(said), cause: facts } : { code, text: facts };
}

/** Judge one summary and store what came of it. Throws only when stopped, or when the database does. */
export async function judgeSummary(key: SummaryDocKey, deps: JudgeDeps, signal?: AbortSignal): Promise<Comparison | null> {
  signal?.throwIfAborted();
  const summary = await summaryToJudge(key);
  if (!summary) return null;
  const run = openRun(summary, deps.botName);
  const looks: LookReport[] = [];
  const observer: LookObserver = {
    started: run.lookStarted,
    ended(report, failed) {
      looks.push(report);
      run.lookEnded(report, failed);
    },
  };
  const base = { ...key, looks, points: [] };
  let result: Comparison;
  let modelError: unknown;
  try {
    const points = await pointsToJudge(summary);
    const judged = await judgePoints(
      { title: titleOf(key.docId), author: summary.author, day: todayOslo(summary.savedAt), points },
      (question) => deps.ask(question, run.tracer).catch((err: unknown) => {
        run.callFailed();
        throw (modelError = err);
      }),
      { signal, observer },
    );
    signal?.throwIfAborted();
    const counts = await storeVerdicts(summary, judged.points, {
      now: deps.now(), models: [...new Set(looks.flatMap((l) => l.models))],
    });
    result = counts
      ? { ...base, outcome: "done", counts, points: judged.points.map((p, i) => ({ ...p, heading: points[i]!.heading, text: points[i]!.text })) }
      : { ...base, outcome: "changed" };
  } catch (err) {
    if (signal?.aborted) {
      run.close("stopped", looks);
      throw err;
    }
    const error = failureOf(err, err === modelError);
    run.close("failed", looks, error);
    const attempts = await storeComparisonFailure(summary, error, (n) => nextTryAt(n, deps.now()));
    const which = attempts === 0 ? "its finished comparison stands" : "try {attempts} of {max}";
    log.warn(`A summary could not be compared with what was saved before ({code}, ${which}): {error}${error.cause ? " ({cause})" : ""}`, {
      code: error.code, attempts: attempts ?? 0, max: MAX_ATTEMPTS, error: error.text, cause: error.cause, collection: key.collection, docId: key.docId,
    });
    return attempts === null ? { ...base, outcome: "changed" } : { ...base, outcome: "failed", error };
  }
  run.close(result.outcome, looks, undefined, result.counts);
  return result;
}

/** One comparison as a run on `/agents` and a trace, its looks as child spans. */
function openRun(summary: SummaryToJudge, botName = "") {
  const identity = { kind: "summary_compare", name: "Summary compare" } as const;
  const facts = { collection: summary.collection, docId: summary.docId, points: summary.points.length };
  const tracer = new Tracer("summary-compare", { botName: botName || undefined, attributes: facts });
  const request = agentStatus.startRequest(botName, "calling_claude", undefined, identity);
  const span = (look: number) => `look-${look}`;
  /** Calls that failed or were given up: by it `/agents` knows that the price is not the whole. */
  let modelErrors = 0;
  return {
    tracer,
    callFailed: () => void modelErrors++,
    lookStarted: (look: number, asked: number) => void tracer.start(span(look), { points: asked }),
    lookEnded(r: LookReport, failed: boolean) {
      const { models, look: _look, ...numbers } = r;
      const [connector, another] = r.backends.map((b) => backendConnector(b as HaikuBackend));
      tracer.end(
        span(r.look),
        { ...numbers, model: models.join(", "), connector: another ? "mixed" : connector },
        failed ? "error" : "ok",
      );
    },
    close(outcome: Comparison["outcome"] | "stopped", looks: readonly LookReport[], error?: ComparisonError, counts?: VerdictCounts) {
      const usage = {
        inputTokens: sumTold(looks.map((l) => l.inputTokens)),
        outputTokens: sumTold(looks.map((l) => l.outputTokens)),
        costUsd: sumTold(looks.map((l) => l.costUsd)),
      };
      const status = outcome === "failed" ? "error" : "ok";
      finishAgentRunTrace(tracer, identity, status, { ...usage, modelErrors, outcome, ...counts, ...(error ? { code: error.code, error: error.text, cause: error.cause } : {}) });
      agentStatus.completeRequest(request, { ...usage, status, traceId: tracer.traceId });
    },
  };
}

/**
 * One turn of the job: at most one summary, so that new saves are read between two of them, and none
 * while older ones are still to be read: a finished comparison is not made again.
 * `unread`: `ReadRun.left`, or null when there is nothing new to say of it, and the collections they are in. `refusal`: {@link askRefusal}.
 */
export function createSummaryJudge(deps: JudgeDeps & { refusal(): string | null }): (unread: number | null, signal?: AbortSignal, unreadIn?: readonly string[]) => Promise<Comparison | null> {
  let lastUnread: number | null = null;
  let lastUnreadIn: readonly string[] = [];
  const told = new Map<string, number>();
  const toldToday = (why: string) => deps.now() - (told.get(why) ?? -Infinity) < DAY_MS;
  const standsStill = (why: "refused" | "unlisted" | "unread" | "limit", tell: () => void): null => {
    if (!toldToday(why)) {
      told.set(why, deps.now());
      tell();
    }
    return null;
  };
  const tellGivenUp = async () => {
    const count = toldToday("given up") ? 0 : await countGivenUp();
    if (count === 0) return;
    told.set("given up", deps.now());
    log.warn("Summaries given up after {max} failed tries: {count}. scripts/compare-summaries.ts tries them again", { max: MAX_ATTEMPTS, count });
  };
  return async (unread, signal, unreadIn = []) => {
    await tellGivenUp();
    if (unread !== null) [lastUnread, lastUnreadIn] = [unread, unreadIn];
    const refusal = deps.refusal();
    if (refusal) return standsStill("refused", () => log.warn("No summary is judged: {refusal}", { refusal }));
    if (lastUnread === null) return standsStill("unlisted", () => log.warn("No summary is judged: huginn has listed none of the collections since the start"));
    if (lastUnread > 0) return standsStill("unread", () => log.warn("No summary is judged: {unread} are still to be read first, in {collections}", { unread: lastUnread, collections: lastUnreadIn.join(", ") }));
    const now = deps.now();
    const key = await nextSummaryToJudge({ since: JUDGE_SINCE, model: EMBED_MODEL, now });
    if (!key || signal?.aborted) return null;
    if ((await countComparisonTries(now - DAY_MS, now)) >= COMPARISONS_A_DAY) {
      return standsStill("limit", () =>
        log.warn("{limit} summaries were judged in 24 hours, which is the limit: the rest wait", { limit: COMPARISONS_A_DAY }),
      );
    }
    await noteComparisonTry(now, now - DAY_MS);
    try {
      return await judgeSummary(key, deps, signal);
    } catch (err) {
      if (signal?.aborted) return null; // stopped, not failed
      throw err;
    }
  };
}
