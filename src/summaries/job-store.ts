import { getLog } from "../logging.ts";
import { agentStatus } from "../observability/agent-status.ts";
import { markAgentRunFailed } from "../db/traces.ts";
import type { AgentRunIdentity } from "../tracing/agent-run-trace.ts";

// Generic job store, held in memory, shared by the capture verticals (youtube,
// x-article, tiktok, anthropic, article). Each vertical's `state.ts` instantiates this
// with its own status union + identity fields and re-exports a vertical-typed
// API, so routes/summarizers keep importing from `<vertical>/state.ts` unchanged.

// --- Shared types ---

export interface SimilarArticle {
  title: string;
  url: string;
  snippet?: string;
  relevance?: number;
  id?: string;
}

/**
 * On a `complete` job whose summary huginn did not confirm storing. The text is
 * still shown, so the job is no error; `message` is what the reader is told, one
 * wording for every surface that shows the job.
 */
export interface SummaryNotSaved {
  /** The document may be on disk anyway (a timeout, a 5xx, an unreadable answer). */
  mayHaveWritten: boolean;
  message: string;
}

// The `complete` event carries an optional `summary`. Every vertical sets
// `completeReplacesText` below (`grep -rn "completeReplacesText: true" src/`)
// since the closing-takeaway check can rewrite what streamed; the branch that
// publishes a bare `{ type: "complete" }` is kept for a store without the flag.
export type JobEvent<S extends string> =
  | { type: "status"; status: S }
  | { type: "text_delta"; text: string }
  | { type: "category"; category: string }
  | { type: "similar"; articles: SimilarArticle[] }
  | { type: "complete"; summary?: string; notSaved?: SummaryNotSaved }
  | { type: "error"; message: string };

/** Fields every capture-vertical job shares. `F` adds the vertical-specific
 *  identity fields (videoId, articleId+author, candidateId, docId, …). */
export interface BaseJob<S extends string> {
  id: string;
  title: string;
  url: string;
  status: S;
  createdAt: number;
  /** Accumulated streaming text from Claude */
  text: string;
  category?: string;
  summary?: string;
  error?: string;
  similar?: SimilarArticle[];
  notSaved?: SummaryNotSaved;
}

export type Job<S extends string, F> = BaseJob<S> & F;

type JobSubscriber<S extends string> = (event: JobEvent<S>) => void;

/**
 * The two terminal states every capture-vertical job store settles into
 * (`completeJob` → "complete", `failJob` → "error"). Centralized so the SSE
 * route plumbing doesn't hardcode the set per vertical. Accepts a plain string
 * so it works on both a job `status` and a `JobEvent["type"]` — they share the
 * "complete"/"error" tokens.
 */
export function isTerminalStatus(value: string): boolean {
  return value === "complete" || value === "error";
}

const JOB_TTL_MS = 60 * 60 * 1000; // 1 hour
// An IN-FLIGHT job gets a longer grace than a settled one, because the TTL is
// measured from createdAt and the video verticals' own budgets now sum past an
// hour. Reaped mid-capture, a job vanishes from /summaries and every later
// updateStatus/appendText/completeJob silently no-ops against a deleted row
// while the huginn ingest still lands — a capture that looks abandoned and
// isn't. This is a leak bound, not a deadline: nothing should ever reach it,
// so it is sized off the LARGEST vertical rather than the typical one.
//
// X video is the largest, at its 10800s cap (src/x-article/video.ts): 600s
// download + 2160s wav extract + 10800s whisper + 2x5400s keyframes (two
// ffmpeg passes) + 1320s summarize = 25 680s = 7.13h. TikTok's 3600s cap sums
// the same way to 9 840s = 2.73h. 12h is that worst case plus ~68% headroom —
// picking 6h here left the very failure this guard exists to prevent reachable
// on X video, which a review caught by driving the real store at 7.1h.
//
// Re-derived against the dense-scan path as it stands (every term read off the
// function that bounds it, at YouTube's own 10800s cap). Its LONGEST path is a
// dense attempt that falls back, because that pays for both samplers: 1800s
// download + 360s scan + 360s sheets (ONE budget for all ten, not one each) +
// 600s selection + 150s re-grab + 210s cadence extraction + 1320s cadence
// summary = 4800s = 1.33h. The path that SUCCEEDS is shorter, at 4110s = 1.14h
// (840s of synthesis in place of the last two terms). So X video's 7.13h is
// still what this is sized against and the constant does not move.
const IN_FLIGHT_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

export interface JobStoreOptions<S extends string> {
  /** LogTape subsystem, e.g. "youtube" — category ["muninn", <subsystem>, "state"]. */
  subsystem: string;
  /** Human label for completeJob/failJob log lines, e.g. "YouTube", "TikTok". */
  label: string;
  /** Status a freshly created job starts in (every vertical uses "pending"). */
  initialStatus: S;
  /**
   * On completeJob, overwrite `job.text` with the clean parsed summary and ship
   * that summary on the `complete` event.
   *
   * For any vertical whose STORED summary is not what streamed — which since
   * the closing-takeaway check (`takeaway-check.ts`, run inside
   * `runCaptureOneShot`) is EVERY vertical, so every store sets it (`grep -rn
   * "completeReplacesText: true" src/`). Three had their own reason first:
   * TikTok, whose multi-turn frame-reading session leaks "let me read frame N"
   * chatter into the deltas; X-article, whose video path is that same session
   * pointed at an X status; and YouTube, whose visual-reference pass rewrites
   * the text after it has streamed (`src/youtube/state.ts`). Replacing
   * `job.text` means an SSE *replay* shows only the summary; the summary on the
   * `complete` event lets a *live* browser, which already accumulated the
   * superseded text, swap it out. Without the flag `completeJob` leaves
   * `job.text` untouched and publishes a bare `{ type: "complete" }`.
   */
  completeReplacesText?: boolean;
  /** Overridable only for tests — production always uses the module defaults. */
  ttlMs?: number;
  /** Grace for jobs that have NOT reached a terminal state. Overridable only
   *  for tests — production always uses the module defaults. */
  inFlightTtlMs?: number;
  /** Overridable only for tests — production always uses the module defaults. */
  cleanupIntervalMs?: number;
}

/** Run telemetry that can only be known once the model call settles — parked
 *  until the job's terminal transition, then handed to `completeRequest`. */
interface CompletedRunMeta {
  traceId?: string;
  inputTokens?: number;
  outputTokens?: number;
  numTurns?: number;
  toolCount?: number;
  costUsd?: number;
}

/** Telemetry late-bound onto a job's `/agents` run by `attachRun`. The first
 *  three are live (pushed onto the in-flight card); the rest ride
 *  {@link CompletedRunMeta} to completion. */
export interface RunMeta extends CompletedRunMeta {
  botName?: string;
  model?: string;
  connectorLabel?: string;
}

export interface JobStore<S extends string, F> {
  createJob(fields: F & { title: string; url: string }): string;
  /** Late-bind bot/model/trace/token telemetry onto the job's `/agents` run, and
   *  answer the run's identity for the trace root to carry. Unknown jobId (or a
   *  job whose run already completed) is a silent no-op that answers nothing. */
  attachRun(jobId: string, meta: RunMeta): AgentRunIdentity | undefined;
  getJob(jobId: string): Job<S, F> | undefined;
  getRecentJobs(limit?: number): Job<S, F>[];
  updateStatus(jobId: string, status: S): void;
  appendText(jobId: string, text: string): void;
  setCategory(jobId: string, category: string): void;
  setSimilar(jobId: string, articles: SimilarArticle[]): void;
  /** `notSaved` is `ingestSummary`'s answer: absent or null when the summary is stored. */
  completeJob(jobId: string, summary: string, category: string, notSaved?: SummaryNotSaved | null): void;
  failJob(jobId: string, error: string): void;
  subscribe(jobId: string, fn: JobSubscriber<S>): () => void;
}

export function createJobStore<S extends string, F>(
  opts: JobStoreOptions<S>,
): JobStore<S, F> {
  const log = getLog(opts.subsystem, "state");

  // --- State ---
  const jobs = new Map<string, Job<S, F>>();
  const subscribers = new Map<string, Set<JobSubscriber<S>>>();

  // AgentRun registry mirror (/agents dashboard). One hook in the shared factory
  // covers all the capture verticals (youtube / x-article / tiktok / anthropic / article):
  // createJob → startRequest(kind "capture"), the terminal completeJob/failJob →
  // completeRequest. `jobRuns` maps jobId → the run, for the completion lookup.
  // `opts.label` is the vertical name shown in the run name.
  //
  // The run starts at createJob — route level, BEFORE the summarizer bot is
  // resolved and before the model call — so bot/model/trace/tokens can't be known
  // yet. `attachRun` late-binds them once the summarizer has them (see
  // `runCaptureOneShot`): the live fields (bot/model/connector) are pushed
  // straight onto the run so the Running card is truthful mid-flight, while the
  // completion-only fields (traceId + token totals) are parked in `jobRunMeta`
  // and handed to `completeRequest` at the terminal transition — that snapshot is
  // what lands in the completed-runs ring, i.e. what `/agents` Recent shows.
  const jobRuns = new Map<string, { reqId: string; run: AgentRunIdentity }>();
  const jobRunMeta = new Map<string, CompletedRunMeta>();

  /** Short, single-line run name: "YouTube: <title-or-url>", capped for the card. */
  function runName(fields: { title?: string; url: string }): string {
    const subject = (fields.title || fields.url || "").trim();
    const short = subject.length > 60 ? `${subject.slice(0, 57)}…` : subject;
    return short ? `${opts.label}: ${short}` : opts.label;
  }

  function attachRun(jobId: string, meta: RunMeta): AgentRunIdentity | undefined {
    const live = jobRuns.get(jobId);
    if (!live) return undefined;
    const { reqId, run } = live;
    if (meta.botName) agentStatus.setBotName(reqId, meta.botName);
    if (meta.connectorLabel) agentStatus.setConnectorLabel(reqId, meta.connectorLabel);
    if (meta.model) agentStatus.setModel(reqId, meta.model);

    const { traceId, inputTokens, outputTokens, numTurns, toolCount, costUsd } = meta;
    if (traceId !== undefined) agentStatus.setLiveTraceId(reqId, traceId);
    if (
      traceId !== undefined || inputTokens !== undefined || outputTokens !== undefined ||
      numTurns !== undefined || toolCount !== undefined || costUsd !== undefined
    ) {
      const previous = jobRunMeta.get(jobId);
      // The five SPEND fields ACCUMULATE; `traceId` (and the identity fields
      // above) are last-write.
      //
      // A capture job used to be one model call, so overwriting was the same as
      // summing. The YouTube dense-scan path makes two — a frame SELECTION pass
      // and the summary itself, under one trace root and one `/agents` run — and
      // an overwrite there reports the second call's tokens as the job's whole
      // cost, which is the number a "what does Deep cost" question is asked of.
      // `toolCount` sums for the same reason and answers a sharper question: it
      // is the image READS, which is what the read cap bounds.
      //
      // Every single-pass vertical is unchanged by construction: with no previous
      // value the sum IS the value. What it does require is that a caller reports
      // each call's usage ONCE — `runCaptureOneShot` does, on its own success
      // tail, and its start-of-call `attachRun` carries no spend fields at all.
      const add = (next: number | undefined, before: number | undefined): number | undefined =>
        next === undefined ? before : (before ?? 0) + next;
      jobRunMeta.set(jobId, {
        ...previous,
        ...(traceId !== undefined ? { traceId } : {}),
        ...(add(inputTokens, previous?.inputTokens) !== undefined
          ? { inputTokens: add(inputTokens, previous?.inputTokens) }
          : {}),
        ...(add(outputTokens, previous?.outputTokens) !== undefined
          ? { outputTokens: add(outputTokens, previous?.outputTokens) }
          : {}),
        ...(add(numTurns, previous?.numTurns) !== undefined
          ? { numTurns: add(numTurns, previous?.numTurns) }
          : {}),
        ...(add(toolCount, previous?.toolCount) !== undefined
          ? { toolCount: add(toolCount, previous?.toolCount) }
          : {}),
        ...(add(costUsd, previous?.costUsd) !== undefined
          ? { costUsd: add(costUsd, previous?.costUsd) }
          : {}),
      });
    }
    return run;
  }

  function completeRun(jobId: string, outcome: { status: "ok" } | { status: "error"; error: string }): void {
    const live = jobRuns.get(jobId);
    if (!live) return;
    jobRuns.delete(jobId);
    const meta = jobRunMeta.get(jobId) ?? {};
    jobRunMeta.delete(jobId);
    agentStatus.completeRequest(live.reqId, { ...meta, status: outcome.status });
    // The root finished before this job's tail did, so it may still say ok.
    if (outcome.status === "error" && meta.traceId) {
      markAgentRunFailed(meta.traceId, live.run.name, outcome.error).catch((err) => {
        log.warn(`${opts.label} job {jobId}: could not mark its trace failed: {error}`, {
          jobId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }

  // --- Pub/Sub ---

  function publish(jobId: string, event: JobEvent<S>): void {
    const subs = subscribers.get(jobId);
    if (!subs) return;
    for (const fn of subs) {
      try {
        fn(event);
      } catch {
        // subscriber error (e.g. closed SSE connection) — ignore
      }
    }
  }

  /**
   * Subscribe to one job's events.
   *
   * The returned unsubscribe evicts the map entry only when the entry is STILL
   * the set this subscription joined. The closure captures that set; once the
   * set is empty the entry is dropped, and a LATER subscriber that arrived in
   * between is holding a DIFFERENT set under the same key — so deleting by key
   * alone unregistered a stranger.
   *
   * That is not a hypothetical ordering. The SSE route calls its unsubscribe
   * TWICE on every disconnect: once from `stream.onAbort`, and again after its
   * `while (alive)` loop exits, up to a second later. Measured against the
   * shipped route over a real socket: close one EventSource, open a second on
   * the same job inside that second, and the second received its state replay
   * and then not one live event — the reload / re-attach path of every capture
   * vertical, and the path a Vimeo re-paste takes.
   *
   * Deliberately the ONLY guard. A `released` latch fixes the same case and was
   * written first, but with both present neither can be mutation-killed: each
   * alone is sufficient, so a defect introduced into either survives every test.
   * This one is kept because it states the actual rule — an unsubscribe may not
   * evict a set it does not own — rather than a rule about how often callers
   * call it. Repeat calls stay safe: `Set.delete` is idempotent, and a stale
   * closure's set never matches the map again.
   */
  function subscribe(jobId: string, fn: JobSubscriber<S>): () => void {
    let subs = subscribers.get(jobId);
    if (!subs) {
      subs = new Set();
      subscribers.set(jobId, subs);
    }
    const own = subs;
    own.add(fn);
    return () => {
      own.delete(fn);
      if (own.size === 0 && subscribers.get(jobId) === own) subscribers.delete(jobId);
    };
  }

  // --- Job management ---

  function createJob(fields: F & { title: string; url: string }): string {
    const id = crypto.randomUUID();
    const job = {
      id,
      status: opts.initialStatus,
      createdAt: Date.now(),
      text: "",
      ...fields,
    } as Job<S, F>;
    jobs.set(id, job);
    const run: AgentRunIdentity = { kind: "capture", name: runName(fields) };
    const reqId = agentStatus.startRequest("", "running_task", undefined, run);
    jobRuns.set(id, { reqId, run });
    return id;
  }

  function getJob(jobId: string): Job<S, F> | undefined {
    return jobs.get(jobId);
  }

  function getRecentJobs(limit = 20): Job<S, F>[] {
    return [...jobs.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }

  function updateStatus(jobId: string, status: S): void {
    const job = jobs.get(jobId);
    if (!job) return;
    job.status = status;
    publish(jobId, { type: "status", status });
  }

  function appendText(jobId: string, text: string): void {
    const job = jobs.get(jobId);
    if (!job) return;
    job.text += text;
    publish(jobId, { type: "text_delta", text });
  }

  function setCategory(jobId: string, category: string): void {
    const job = jobs.get(jobId);
    if (!job) return;
    job.category = category;
    publish(jobId, { type: "category", category });
  }

  function setSimilar(jobId: string, articles: SimilarArticle[]): void {
    const job = jobs.get(jobId);
    if (!job) return;
    job.similar = articles;
    publish(jobId, { type: "similar", articles });
  }

  function completeJob(
    jobId: string,
    summary: string,
    category: string,
    notSaved?: SummaryNotSaved | null,
  ): void {
    const job = jobs.get(jobId);
    if (!job) return;
    job.status = "complete" as S;
    job.summary = summary;
    job.category = category;
    if (notSaved) job.notSaved = notSaved;
    const saveState = notSaved ? { notSaved } : {};
    if (opts.completeReplacesText) {
      // See `completeReplacesText` doc above.
      job.text = summary;
      publish(jobId, { type: "complete", summary, ...saveState });
    } else {
      publish(jobId, { type: "complete", ...saveState });
    }
    completeRun(jobId, { status: "ok" });
    log.info(`${opts.label} job {jobId} completed, category: {category}`, { jobId, category });
  }

  function failJob(jobId: string, error: string): void {
    const job = jobs.get(jobId);
    if (!job) return;
    job.status = "error" as S;
    job.error = error;
    publish(jobId, { type: "error", message: error });
    completeRun(jobId, { status: "error", error });
    log.error(`${opts.label} job {jobId} failed: {error}`, { jobId, error });
  }

  // --- TTL cleanup ---

  const ttlMs = opts.ttlMs ?? JOB_TTL_MS;
  const inFlightTtlMs = Math.max(ttlMs, opts.inFlightTtlMs ?? IN_FLIGHT_TTL_MS);
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [id, job] of jobs) {
      const maxAge = isTerminalStatus(job.status) ? ttlMs : inFlightTtlMs;
      if (now - job.createdAt > maxAge) {
        if (!isTerminalStatus(job.status)) {
          log.warn(
            `${opts.label} job {jobId} reaped after {ageMs}ms still in status {status} — it outran the in-flight grace`,
            { jobId: id, ageMs: now - job.createdAt, status: job.status },
          );
          // Publish BEFORE dropping the subscribers, or a browser still holding
          // the SSE stream never learns the job is gone and its card spins for
          // good. The warn alone is diagnosable server-side only.
          publish(id, {
            type: "error",
            message: "Capture abandoned — the job outran its time budget and was cleaned up.",
          });
        }
        jobs.delete(id);
        subscribers.delete(id);
        // Safety net: a job that never reached a terminal state would otherwise
        // leak its registry run (auto-clear only fires on completeRequest). A run
        // still live here was abandoned; a terminal job's run is already gone.
        completeRun(id, { status: "error", error: "the job outran its time budget and was cleaned up" });
      }
    }
  }, opts.cleanupIntervalMs ?? CLEANUP_INTERVAL_MS);

  // Prevent timer from keeping process alive
  if (cleanupTimer.unref) cleanupTimer.unref();

  return {
    createJob,
    attachRun,
    getJob,
    getRecentJobs,
    updateStatus,
    appendText,
    setCategory,
    setSimilar,
    completeJob,
    failJob,
    subscribe,
  };
}
