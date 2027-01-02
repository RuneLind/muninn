import { getLog } from "../logging.ts";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import type { ClaudeExecResult } from "../ai/executor.ts";
import type { StreamProgressCallback } from "../ai/stream-parser.ts";
import { executeOneShot, connectorCapabilities } from "../ai/one-shot.ts";
import type { ToolSurface } from "../ai/tool-surface.ts";
import { Tracer } from "../tracing/tracer.ts";
import { finishAgentRunTrace, type AgentRunIdentity } from "../tracing/agent-run-trace.ts";
import { tracedOneShot } from "../core/traced-one-shot.ts";
import { getConnectorLabel } from "../observability/agent-status.ts";
import type { RunMeta, SimilarArticle, SummaryNotSaved } from "./job-store.ts";
import { groundTakeaway, splitClosingTakeaway, type GroundTakeawayOptions } from "./takeaway-check.ts";
import { demoteLinksHeadings } from "./links-section.ts";
import { notifySummaryDocumentStored } from "./document-stored.ts";
import {
  joinPromptPieces,
  summarySystemPromptPieces,
  windowedTranscriptRider,
  type SummaryEnvelopeSlots,
} from "./prompt-pieces.ts";
import { CAPTURE_EFFORT, CAPTURE_THINKING_MAX_TOKENS } from "./presets.ts";

/**
 * Two values this seam OWNED and two leaves now hold, re-exported so no importer
 * moved: `CAPTURE_THINKING_MAX_TOKENS` is what a preset's `thinking: "capped"`
 * MEANS (`./presets.ts`), and the windowed rider is a prompt fragment both video
 * verticals' builders need (`./prompt-pieces.ts`). Reading either from here is a
 * value import of a module that pulls in `executeOneShot` and the tracer, which
 * is not a dependency a page composing strings may acquire.
 */
export { CAPTURE_THINKING_MAX_TOKENS, windowedTranscriptRider };

const log = getLog("summaries", "ingest");
const captureLog = getLog("summaries", "capture");


/**
 * The floor every capture's summarize call is given, before the per-frame term
 * {@link summarizeTimeoutFor} adds on top of it.
 *
 * 600 s is what that function gives a 30-frame short video, and it is the right
 * floor for a transcript-only capture too: the whole input is one transcript,
 * and a 3-hour talk's is ~200 KB of text — large for a prompt, but nothing like
 * multi-turn image reading. It bounds a background job nothing waits on.
 *
 * ONE constant, in the seam both video verticals already import: Vimeo and
 * YouTube each declared their own `600_000` with the same paragraph over it,
 * which is exactly the two-literals shape `src/video/media.ts` documents for the
 * frame budget — where a raised ceiling stayed inert behind the second copy.
 */
export const CAPTURE_SUMMARIZE_TIMEOUT_FLOOR_MS = 600_000;


export interface CaptureOneShotOptions {
  /** Vertical id — names the trace root span, e.g. `capture:youtube`. */
  source: string;
  jobId: string;
  /** Job subject — stamped on the trace so `/traces` rows are readable. */
  title: string;
  url: string;
  prompt: string;
  systemPrompt: string;
  config: Config;
  botConfig: BotConfig;
  /** The vertical's job-store `attachRun` — late-binds telemetry onto the run and
   *  answers the identity the trace root carries. */
  attachRun: (jobId: string, meta: RunMeta) => AgentRunIdentity | undefined | void;
  onProgress?: StreamProgressCallback;
  timeoutMs?: number;
  /** The tools the pass may reach — required, forwarded to `tracedOneShot`. */
  toolSurface: ToolSurface;
  /**
   * Thinking budget. Defaults to {@link CAPTURE_THINKING_MAX_TOKENS}; pass
   * `null` to inherit the bot's own budget, which is what the `deep` KIND asks
   * for (`captureThinkingFor`). The two short-video verticals pass `null` on
   * EVERY kind (`SHORT_VIDEO_THINKING` in `src/video/short-video-kinds.ts`):
   * their multi-turn frame reading is genuine visual reasoning, and a ~10-min
   * background job has no first-token latency to protect. The 8k knee was
   * measured on a text-only transcript, not on a frame-reading session, so
   * they keep the budget they always had; the prompts page reads the same
   * constant for its chip.
   */
  thinkingMaxTokens?: number | null;
  /**
   * Extra string attributes stamped onto the `claude` span (alongside model /
   * tokens), for vertical-specific observability — e.g. the X path records its
   * link-enrichment outcome (`enrichment: youtube|article|none|failed`). Other
   * verticals pass nothing and are unaffected.
   */
  extraTraceAttrs?: Record<string, string>;
  /**
   * Attributes computed from the model's FINAL text (after the takeaway check)
   * and stamped on the trace root when this seam finishes it — the YouTube
   * vertical's `bodyUrls` / `bodyUrlsUnlisted`. Ignored when a caller owns the
   * root (`parentTracer`): that caller finishes it and stamps its own.
   */
  rootFinishAttrs?: (text: string) => Record<string, unknown>;
  /**
   * The label of the model span this call opens. Defaults to `claude`, which is
   * the label every read-side fast path keys off — `/models`' observed-model
   * query and `src/db/traces.ts` both join on `c.name = 'claude'` — so a caller
   * that makes TWO calls under one root labels only the SECONDARY one
   * (`claude:select`) and leaves the summary call as `claude`. Two spans sharing
   * a label would also clobber each other: `Tracer` keys its spans by label.
   */
  pass?: string;
  /**
   * The closing-takeaway grounding check (`takeaway-check.ts`), on by default:
   * after the model call, the closer is checked against the text above it and
   * rewritten when it asserts what the body does not. It runs where the
   * result carries a `> 💬 **Takeaway:**` block, which is every summary pass
   * and never the YouTube selection pass. `false` skips it; a function
   * replaces the Haiku-router call (tests, the eval harness).
   */
  takeawayCheck?: boolean | GroundTakeawayOptions["call"];
  /**
   * A trace root the CALLER owns, for a job that makes more than one model call.
   *
   * With one set, this seam opens no root of its own and — the load-bearing half
   * — calls no `tracer.finish`: `Tracer.finish` has no idempotence guard, so a
   * root finished by both the seam and its caller is written twice, and the
   * second write is whichever finished last rather than whichever is true. The
   * caller then owns the root on EVERY exit path, success and failure alike.
   *
   * Passed ONLY on a genuinely multi-pass path. A frames-off capture, a
   * cadence capture and every other vertical stay single-pass and keep the
   * seam's own root — two trace-ownership paths, by design, because the
   * alternative is every single-pass caller growing a `finish` it cannot forget.
   */
  parentTracer?: Tracer;
  /**
   * Handed the in-flight prompt-snapshot write, synchronously, right after it
   * is started.
   *
   * The seam waits for that write only up to {@link SNAPSHOT_WRITE_BUDGET_MS}
   * (see `saveCapturePromptSnapshot`), so a test that read the row straight
   * after this function resolves would be racing a write that outran the
   * budget. This is the only handle on the whole promise; production callers
   * pass nothing, and it never rejects — the writer catches and warns.
   */
  onSnapshotSettled?: (pending: Promise<void>) => void;
  /** Test seams — production callers pass neither. */
  oneShot?: typeof executeOneShot;
  tracer?: Tracer;
}

/**
 * The trace root a capture job runs under — the name and the attributes spelled
 * ONCE, so a two-pass caller that has to build its own root cannot build a
 * differently-shaped one than {@link runCaptureOneShot} would have.
 */
export function createCaptureTracer(source: string, botConfig: BotConfig, startedAt?: number): Tracer {
  return new Tracer(captureTraceName(source), {
    botName: botConfig.name,
    platform: "capture",
    startedAt,
  });
}

/**
 * The trace-root NAME for a capture vertical. Its own function because a
 * `Tracer` does not expose the name it was built with, so this is the only
 * place the string is checkable — and it is what `/traces` rows are read by.
 */
export function captureTraceName(source: string): string {
  return `capture:${source}`;
}

/**
 * Leave a failed trace for a capture that stopped before its model call. That call
 * is what opens a capture's trace, so without this the failure lives only in the
 * job store, for an hour. Call it before `failJob`, which settles the job's run.
 */
export function traceFailedCapture(opts: {
  source: string;
  jobId: string;
  title: string;
  url: string;
  error: string;
  /** When the step that failed began, epoch ms. */
  startedAt: number;
  config: Config;
  botConfig: BotConfig;
  attachRun: CaptureOneShotOptions["attachRun"];
}): void {
  const { source, jobId, title, url, error, startedAt, config, botConfig, attachRun } = opts;
  const tracer = createCaptureTracer(source, botConfig, startedAt);
  const run = attachRun(jobId, {
    botName: botConfig.name,
    ...(config.tracingEnabled ? { traceId: tracer.traceId } : {}),
  });
  finishAgentRunTrace(tracer, run, "error", { source, title, url, error });
}

/**
 * Run a capture vertical's model call with observability attached.
 *
 * The capture summarizers (youtube / vimeo / x-article / short-video / anthropic / article)
 * used to call `executeOneShot` bare: no `Tracer`, so a user-triggered summarize left
 * NOTHING on `/traces`, and its `/agents` row carried no bot, model, tokens or
 * trace link. This is the one seam they all route through, so a capture job now
 * traces like a chat turn does — a `capture:<source>` root with a `claude` child
 * span carrying model + tokens + cost, tool child spans underneath it (the short-video verticals'
 * frame Reads), and the same telemetry mirrored onto the `/agents` card.
 *
 * Fail-soft by construction: the trace is stamped `error` and re-thrown, so the
 * caller's existing `failJob` path is unchanged.
 */
export async function runCaptureOneShot(opts: CaptureOneShotOptions): Promise<ClaudeExecResult> {
  const { source, jobId, title, url, config, botConfig, attachRun } = opts;

  // `parentTracer` first: a caller that owns the root has already opened it, and
  // the test seam (`tracer`) is the single-pass shape. Whether this seam FINISHES
  // the root is the same question, asked once here.
  const tracer = opts.parentTracer ?? opts.tracer ?? createCaptureTracer(source, botConfig);
  const ownsRoot = opts.parentTracer === undefined;

  const connectorLabel = getConnectorLabel(botConfig.connector ?? "claude-cli");
  // Bind what's already known so the *in-flight* card is truthful; the model
  // string is the configured one here and is overwritten below with what the
  // connector actually reported. The trace link is only offered when tracing is
  // on — a Tracer still mints a traceId with TRACING_ENABLED=false, and stamping
  // that would give the /agents card a "Trace" link to a trace nobody wrote.
  const run = attachRun(jobId, {
    botName: botConfig.name,
    connectorLabel,
    ...(botConfig.model ? { model: botConfig.model } : {}),
    ...(config.tracingEnabled ? { traceId: tracer.traceId } : {}),
  });

  // Only cap thinking where the field IS a thinking budget: on openai-compat it
  // is the request's max_tokens, so overriding it would clamp the summary's
  // length instead (and there is no thinking dead-air there to buy back).
  const thinking = !connectorCapabilities(botConfig).supportsThinkingBudget
    ? null
    : opts.thinkingMaxTokens === undefined
      ? CAPTURE_THINKING_MAX_TOKENS
      : opts.thinkingMaxTokens;
  // The budget is ignored on adaptive-thinking models; effort carries the cap
  // there. Only the default cap gets it: an explicit budget or `null` (inherit) does not.
  const effort = thinking !== null && opts.thinkingMaxTokens === undefined ? CAPTURE_EFFORT : undefined;

  try {
    // The `claude` span (start/end + tool child spans) is owned by the shared
    // seam; this wrapper keeps only the capture-specific parts — the thinking cap
    // above, the job-store `attachRun` mirror, and the trace-root finish.
    const result = await tracedOneShot(tracer, opts.pass ?? "claude", opts.prompt, config, botConfig, {
      systemPrompt: opts.systemPrompt,
      ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
      ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      toolSurface: opts.toolSurface,
      ...(thinking !== null ? { thinkingMaxTokens: thinking } : {}),
      ...(effort ? { effort } : {}),
      ...(opts.oneShot ? { oneShot: opts.oneShot } : {}),
      startAttrs: {
        source,
        title,
        url,
        ...(thinking !== null ? { thinkingMaxTokens: thinking } : {}),
        ...(effort ? { effort } : {}),
        ...(opts.extraTraceAttrs ?? {}),
      },
    });

    // Started here, waited for only within the budget — see
    // `saveCapturePromptSnapshot`. The call is on its OWN line rather than
    // inside `opts.onSnapshotSettled?.(…)`: optional CALL short-circuits its
    // arguments, so the inline form would skip the write entirely whenever the
    // seam is absent, which is every production caller.
    const snapshotWrite = saveCapturePromptSnapshot(tracer.traceId, opts);
    opts.onSnapshotSettled?.(snapshotWrite);
    await withinSnapshotBudget(snapshotWrite);

    const usage = {
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      numTurns: result.numTurns,
      toolCount: result.toolCalls?.length ?? 0,
      costUsd: result.costUsd,
    };

    attachRun(jobId, usage);

    // The closer check, a child span of the capture. It rewrites the RAW text
    // (the envelope parser runs after this in every vertical), so an
    // ungrounded closer never reaches the store, the ingest or the card. A
    // failed check keeps the text and stamps the outcome; it never fails the
    // capture. A result with no closer opens no span: the selection pass never
    // has one, so it is silent there, while the SUMMARY pass records the
    // absence as an event — a marker the model has drifted away from would
    // otherwise look, on /traces, exactly like a check that passed everywhere.
    // It runs AFTER the summary call and OUTSIDE the YouTube two-pass budget,
    // bounded by the router's own timeout (and its CLI fallback); the usage is
    // accumulated onto the run, since the run's spend fields are the whole job.
    // A level-2 heading the model wrote that starts with *Links* is demoted
    // here, on every vertical: `## Links` is muninn's own section
    // (`links-section.ts`), and a model-written one would be read as it — left
    // out of the fact-check and carried over by a re-run.
    let text = demoteLinksHeadings(result.result);
    if (opts.takeawayCheck !== false && splitClosingTakeaway(text) === null) {
      if (opts.pass === undefined) tracer.event("claude:takeaway-check", { takeaway: "no-takeaway" });
    } else if (opts.takeawayCheck !== false) {
      const spanLabel = `${opts.pass ?? "claude"}:takeaway-check`;
      tracer.start(spanLabel, { source });
      const checked = await groundTakeaway(text, {
        botName: botConfig.name,
        connector: botConfig.connector,
        haikuBackend: botConfig.haikuBackend,
        tracer,
        entrypoint: `capture:${source}`,
        ...(typeof opts.takeawayCheck === "function" ? { call: opts.takeawayCheck } : {}),
      });
      tracer.end(spanLabel, {
        takeaway: checked.outcome,
        ...(checked.issues.length > 0 ? { takeawayIssues: checked.issues.join(" | ") } : {}),
        ...(checked.usage ?? {}),
      });
      // Spend only: the run's model/connector identity is the summary call's.
      if (checked.usage) attachRun(jobId, { inputTokens: checked.usage.inputTokens, outputTokens: checked.usage.outputTokens });
      if (checked.outcome === "rewritten" || checked.outcome === "removed") {
        captureLog.info("Capture {source} job {jobId}: closing takeaway {outcome} ({count} unsupported clause(s))", {
          outcome: checked.outcome,
          source,
          jobId,
          count: checked.issues.length,
        });
      }
      text = checked.text;
    }

    if (ownsRoot) finishAgentRunTrace(tracer, run, "ok", { source, ...usage, ...(opts.rootFinishAttrs?.(text) ?? {}) });

    return text === result.result ? result : { ...result, result: text };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (ownsRoot) finishAgentRunTrace(tracer, run, "error", { source, error: message });
    captureLog.warn("Capture summarize failed for {source} job {jobId}: {error}", {
      source,
      jobId,
      error: message,
    });
    throw err;
  }
}

/**
 * Store what this pass was actually sent, keyed on (trace, pass).
 *
 * AFTER the model call rather than before it, so a snapshot exists only for a
 * pass that ran — and per PASS, because a YouTube dense-scan capture runs this
 * seam twice under one trace root and the two prompts are different questions
 * (which frames to look at; how to summarize what came back).
 *
 * **Awaited only within {@link SNAPSHOT_WRITE_BUDGET_MS}.** The summary is
 * already produced by the time this runs, so a Postgres that is slow, locked or
 * gone must not hold a capture job open behind a debugging artefact — every
 * capture, on every pass. But a write left entirely unattended settles WHEREVER
 * the event loop next goes, and in a single-process `bun test` chunk that is
 * inside somebody else's test: a capture case with a made-up trace id fired an
 * INSERT Postgres rejected a turn later, and the warn below landed inside
 * `src/summaries/frames.test.ts`'s log capture, whose assertion is that its own
 * warning list is empty (four such records in the failed run) — a CI red for a
 * line belonging to a test that had already passed.
 *
 * The budget buys back both: a write that answers or fails INSIDE the budget —
 * every healthy INSERT, and a rejection that arrives fast, which is what an
 * unparseable id or a refused column gives — settles inside the call that
 * started it, and a write that is genuinely stuck costs that pass the budget
 * and no more (a two-pass capture can pay it twice). Past it the promise is
 * simply abandoned by this caller; it keeps running with the `catch` below
 * still attached, so a late failure is still said out loud — and lands wherever
 * the loop is by then. That residual is real: a `statement_timeout`, a
 * `lock_timeout` or a reset connection rejects AFTER the budget, and in a
 * single-process test chunk that warn can still reach another test. What closed
 * the measured red was the tests using real UUIDs; the budget bounds the
 * production cost. `CaptureOneShotOptions.onSnapshotSettled` is how a TEST gets
 * hold of the WHOLE promise; production callers pass nothing.
 *
 * Gated on tracing, because the row is keyed on a trace id: a `Tracer` mints one
 * even with `TRACING_ENABLED=false`, and a snapshot under an id no trace was
 * ever written for is unreachable from every reader that starts at `/traces`.
 * The by-url lookup would still find it, which is exactly the confusion — an
 * instance with tracing off would grow prompt rows nothing can place.
 *
 * Fail-soft, like the ingest below it: a capture that summarized correctly must
 * not fail because a debugging artefact could not be stored. The tracing gate is
 * INSIDE the `try` for that reason — it dereferences `opts.config`, and this
 * promise is documented as one that never rejects.
 *
 * The import is LAZY so this seam — which every vertical and most of their unit
 * tests load — does not pull `db/client.ts` and the postgres driver into its
 * import graph for the sake of one optional write.
 */
async function saveCapturePromptSnapshot(traceId: string, opts: CaptureOneShotOptions): Promise<void> {
  try {
    if (!opts.config.tracingEnabled) {
      log.debug("Tracing off — no prompt snapshot for {source} job {jobId}", {
        source: opts.source,
        jobId: opts.jobId,
      });
      return;
    }
    const { savePromptSnapshot } = await import("../db/prompt-snapshots.ts");
    await savePromptSnapshot({
      traceId,
      pass: opts.pass ?? "claude",
      systemPrompt: opts.systemPrompt,
      userPrompt: opts.prompt,
      kind: "capture",
      sourceUrl: opts.url,
    });
  } catch (err) {
    captureLog.warn("Prompt snapshot failed for {source} job {jobId}: {error}", {
      source: opts.source,
      jobId: opts.jobId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * How long a capture waits for its own prompt snapshot before walking away.
 *
 * Sized as "long enough that no healthy write is ever abandoned, short enough
 * that a stuck one is not worth noticing": the INSERT is a single row on an
 * indexed table and measures in single-digit milliseconds locally, so 1.5 s is
 * three orders of magnitude of headroom and still a delay a user would not
 * attribute to the capture.
 */
export const SNAPSHOT_WRITE_BUDGET_MS = 1_500;

/** {@link SNAPSHOT_WRITE_BUDGET_MS}, applied. Never rejects: neither branch can. */
async function withinSnapshotBudget(write: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SNAPSHOT_WRITE_BUDGET_MS);
  });
  try {
    await Promise.race([write, budget]);
  } finally {
    // Or a capture that finished in 20 ms would hold the process open for the
    // rest of the budget — which, in a `bun test` file, is the whole run.
    clearTimeout(timer);
  }
}

/**
 * `SUMMARY_STRUCTURE_BULLETS` lives in the dependency-free `summary-structure.ts`
 * leaf now (the capture presets interpolate it and must stay IO-free); it is
 * re-exported here because every vertical imports it by this path.
 */
export { SUMMARY_STRUCTURE_BULLETS } from "./summary-structure.ts";
import { SUMMARY_STRUCTURE_BULLETS } from "./summary-structure.ts";

/**
 * {@link summarySystemPromptPieces}, JOINED — the shared CATEGORY:/SUMMARY:
 * scaffold as one string.
 *
 * **No production caller, deliberately.** Every vertical composes its system
 * prompt from the PIECES instead (`src/<vertical>/prompt.ts` →
 * `…SystemPromptPieces` → `joinPromptPieces`), because `/summaries/prompts`
 * tints each line of a composed prompt by the part that produced it and the only
 * honest source for that is the construction. What this function is for is the
 * TESTS: `prompt-pieces.test.ts` and `summarizer-shared.test.ts` pin the joined
 * scaffold against a literal, which is the change-detector for a reword nobody
 * meant. Keeping the join defined AS the join is what keeps that one template
 * rather than two.
 *
 * The scaffold itself: only the intro sentence and the category allowlist vary,
 * and the CATEGORY-line + blank-line + SUMMARY-line contract is identical
 * everywhere so the shared `parseSummaryResponse` works unchanged. The
 * short-video verticals sit on the `before`/`after` SLOTS
 * ({@link SummaryEnvelopeSlots}) — frame-reading rules numbered ahead of the
 * CATEGORY step, no-commentary rule after the structure — which is what their
 * hand-rolled envelope used to spell out. A caller that passes no slots gets
 * exactly what it got before the slots existed, bytes and pieces alike.
 */
export function buildSummarySystemPrompt(
  intro: string,
  categories: readonly string[],
  /**
   * The structure bullets, one per line — a capture KIND's instruction
   * (`src/summaries/presets.ts`). Defaults to the shared rules, so every
   * vertical that has no kind picker is unchanged.
   */
  structure: string = SUMMARY_STRUCTURE_BULLETS.join("\n"),
  slots: SummaryEnvelopeSlots = {},
): string {
  return joinPromptPieces(summarySystemPromptPieces(intro, categories, structure, slots));
}

/** How long an ingest of a body this size may take. */
const INGEST_TIMEOUT_FLOOR_MS = 15_000;
/** One extra second per this many bytes of body. */
const INGEST_TIMEOUT_BYTES_PER_SECOND = 64 * 1024;
/** The ceiling: past here the ingest is hung, not slow. */
const INGEST_TIMEOUT_MAX_MS = 120_000;

/**
 * The abort budget for one ingest POST, sized from the body it is posting.
 *
 * 15 s is a fine budget for the 6 KB summary this endpoint was written for and
 * a coin flip for the 2 MiB one a windowed `## Transcript` produces: huginn
 * writes the document and runs a similarity search before it answers (the
 * reindex is a background task that runs after the response), and an abort
 * that drops the RESPONSE loses the stored doc id — the only place it ever appears, and
 * what the verticals' reindex-window dedup maps are keyed on. The document is
 * written either way, so the timeout does not undo the ingest; it just makes
 * this process forget that it happened.
 *
 * A rate, not a curve: one second per 64 KiB (a 2 MiB body gets 47 s), floored
 * at today's 15 s so every small caller is byte-identical, and capped at 120 s
 * because past that the far end is hung rather than slow.
 */
export function ingestTimeoutFor(bodyBytes: number): number {
  const bytes = Number.isFinite(bodyBytes) ? Math.max(0, bodyBytes) : 0;
  const scaled = INGEST_TIMEOUT_FLOOR_MS + Math.floor(bytes / INGEST_TIMEOUT_BYTES_PER_SECOND) * 1_000;
  return Math.min(INGEST_TIMEOUT_MAX_MS, scaled);
}

/** What one ingest POST answered — returned rather than logged. */
export type SummaryIngestResponse =
  /** A 2xx whose body parsed as JSON. `data` is whatever it parsed to: `null`
   *  for an empty body (Bun's `res.json()` over a socket), or any JSON value. */
  | { ok: true; status: number; data: unknown }
  | {
      ok: false;
      /** The HTTP status, or `null` when no response arrived. A 2xx here is an
       *  answer whose body could not be read or parsed. */
      status: number | null;
      error: string;
      /** The request may have gone out, so the document may be on disk: a 5xx, a
       *  timeout, a dropped connection, or a 2xx whose body was lost. `false` for
       *  a 4xx and for a request that provably never left. */
      mayHaveWritten: boolean;
    };

/** The ingest seam: one POST, its answer returned. */
export type SummaryIngest = (opts: {
  knowledgeApiUrl: string;
  ingestPath: string;
  body: Record<string, unknown>;
  timeoutMs?: number;
}) => Promise<SummaryIngestResponse>;

function isTimeout(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

/**
 * No connection was made, so nothing was sent: a refused port, or a name that does
 * not resolve. Proof only for a fetch with `keepalive: false`: on a reused connection
 * Bun resends by itself, and reports the resend's refusal after huginn read the first.
 */
export const NEVER_SENT = new Set(["ConnectionRefused", "FailedToOpenSocket"]);

/**
 * One POST to a huginn `<vertical>/ingest`, its answer RETURNED: the blocking
 * form, which the shared save (`summary-save.ts`) waits on, and the one
 * {@link ingestSummary} is expressed through. Bounded by
 * {@link ingestTimeoutFor} over the serialized body's bytes unless the caller
 * passes a budget; the budget covers the body read too.
 *
 * `mayHaveWritten` follows huginn's ingest route (`main/routes/ingest.py`):
 * every 4xx it sends is raised before the write, while a 500 can follow it (the
 * similarity search and the reindex enqueue run after the write, inside the
 * same error wrapper).
 */
export const postSummaryIngest: SummaryIngest = async (opts) => {
  const payload = JSON.stringify(opts.body);
  // BYTES, not code units: the budget bounds what goes on the WIRE, and a
  // windowed `## Transcript` of a Japanese or Norwegian talk is mostly
  // multi-byte — `.length` would hand a 3 MB POST the budget of a 1 MB one.
  const payloadBytes = Buffer.byteLength(payload);
  const timeoutMs = opts.timeoutMs ?? ingestTimeoutFor(payloadBytes);
  // Debug rather than info: one line per ingest, and the only place the
  // resolved budget is visible (an AbortSignal does not report its deadline).
  log.debug("Ingesting {bytes} bytes into {path} with a {timeoutMs} ms budget", {
    bytes: payloadBytes,
    path: opts.ingestPath,
    timeoutMs,
  });
  let res: Response;
  try {
    res = await fetch(`${opts.knowledgeApiUrl}${opts.ingestPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: false, // see NEVER_SENT
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // A timeout aborts the WAIT, not huginn: the request was sent, so the
    // document may be on disk.
    if (isTimeout(err)) {
      return { ok: false, status: null, error: `Ingest timed out after ${timeoutMs} ms`, mayHaveWritten: true };
    }
    const code = String((err as { code?: unknown } | null)?.code);
    // Bun's own text for a drop is advice to a programmer, and a save shows this to the user.
    const why = code === "ECONNRESET" ? "the connection closed before an answer arrived" : err instanceof Error ? err.message : String(err);
    return { ok: false, status: null, error: `Ingest failed: ${why}`, mayHaveWritten: !NEVER_SENT.has(code) };
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return {
      ok: false,
      status: res.status,
      error: `Ingest returned ${res.status}${text ? `: ${text.slice(0, 300)}` : ""}`,
      mayHaveWritten: res.status >= 500,
    };
  }
  try {
    return { ok: true, status: res.status, data: await res.json() };
  } catch (err) {
    return {
      ok: false,
      status: res.status,
      error: isTimeout(err)
        ? `Ingest answered ${res.status}, and reading its response body timed out after ${timeoutMs} ms`
        : `Ingest answered ${res.status} with a body that is not JSON`,
      mayHaveWritten: true,
    };
  }
};

/**
 * The document a 2xx ingest answer says it stored, or null when it names none. huginn's
 * own 200 always carries the path it wrote (new, overwritten or forked), so an answer
 * without one confirms nothing.
 */
export function ingestedFilePath(data: unknown): string | null {
  const path = (data as { file_path?: unknown } | null)?.file_path;
  return typeof path === "string" && path !== "" ? path : null;
}

/** The two things a reader is told about a summary huginn did not confirm storing. */
function notSaved(mayHaveWritten: boolean): SummaryNotSaved {
  return {
    mayHaveWritten,
    // huginn lists from its index, so a document it just wrote is missing until a reindex.
    message: mayHaveWritten
      ? "This summary may not have been saved. A saved summary can take a while to show up in the summaries list, so check there before you capture it again."
      : "This summary was not saved. Capture it again to save it.",
  };
}

/**
 * Best-effort POST of a finished summary to a Huginn `<vertical>/ingest`
 * endpoint, shared by every capture summarizer. A failure
 * here never fails the job (the summary already streamed to the client) — it
 * logs a warn and skips the "similar" enrichment. On success, any returned
 * `similar` articles are handed back via `onSimilar`.
 *
 * Returns `null` when huginn stored the summary, else what the finished job must
 * say about it: the caller hands the answer to `completeJob`. A callback that
 * throws after huginn accepted is still a stored summary.
 *
 * The POST itself is {@link postSummaryIngest}, whose blocking answer the
 * shared save path reads. anthropic's ingest still posts inline (blocking, it
 * fails the job on a non-ok response); moving it onto `postSummaryIngest` is a
 * follow-up.
 */
export async function ingestSummary(opts: {
  knowledgeApiUrl: string;
  /** Ingest path, e.g. "/api/youtube/ingest". */
  ingestPath: string;
  /** The huginn collection that path writes to. */
  collection: string;
  /** JSON body — the caller assembles title/url/summary/category/date (+author). */
  body: Record<string, unknown>;
  /** Called with the returned similar articles when the ingest succeeds. */
  onSimilar: (similar: SimilarArticle[]) => void;
  /**
   * Called on a successful ingest with the stored doc's `file_path` — huginn's
   * wiki-relative doc id (`<category>/<title-slug>.md`), the SAME id the run-now
   * source drafter lists as `newest.id`. The auto source-drafter threads this so
   * both entry points key their proposal off the identical doc id (no duplicate
   * proposal, and the consumed-set crediting `<collection>/<docId>` matches).
   */
  onIngested?: (info: { filePath: string }) => void;
  /** Abort timeout. Absent ⇒ {@link ingestTimeoutFor} over the serialized body. */
  timeoutMs?: number;
}): Promise<SummaryNotSaved | null> {
  const res = await postSummaryIngest({
    knowledgeApiUrl: opts.knowledgeApiUrl,
    ingestPath: opts.ingestPath,
    body: opts.body,
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
  });
  if (!res.ok) {
    // A non-2xx status is the only "returned" warn; a lost or unreadable body
    // warns as a failure, as it did when this function read the body itself.
    if (res.status !== null && (res.status < 200 || res.status > 299)) {
      log.warn("Knowledge API ingest returned {status}", { status: res.status });
    } else {
      log.warn("Knowledge API ingest failed: {error}", { error: res.error });
    }
    return notSaved(res.mayHaveWritten);
  }
  const filePath = ingestedFilePath(res.data);
  if (filePath === null) {
    log.warn("Knowledge API ingest failed: {error}", {
      error: `Ingest answered ${res.status} without naming the document it stored`,
    });
    return notSaved(true);
  }
  notifySummaryDocumentStored({ collection: opts.collection, id: filePath });
  // The callbacks run inside the try, so a throw never reaches the capture job:
  // best-effort means nothing here can fail it.
  try {
    const data = res.data as { similar?: SimilarArticle[] };
    if (data.similar && data.similar.length > 0) {
      opts.onSimilar(data.similar);
    }
    opts.onIngested?.({ filePath });
  } catch (err) {
    log.warn("Knowledge API ingest failed: {error}", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return null;
}
