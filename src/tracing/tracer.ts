import { Timing, type TimingExtras } from "../utils/timing.ts";
import { saveSpan, updateSpan } from "../db/traces.ts";
import { loadConfig } from "../config.ts";
import { getLog } from "../logging.ts";
import { watchSleep } from "../utils/slept.ts";
import { loggedError } from "../observability/logged-error.ts";

const log = getLog("tracing");

// Cached on first access — won't pick up env changes at runtime, which is fine
// since tracing is a startup-time configuration concern.
let _tracingEnabled: boolean | null = null;
function isTracingEnabled(): boolean {
  if (_tracingEnabled === null) {
    try {
      _tracingEnabled = loadConfig().tracingEnabled;
    } catch {
      _tracingEnabled = true;
    }
  }
  return _tracingEnabled;
}

export interface TraceContext {
  traceId: string;
  parentId: string;
}

interface TracerOpts {
  botName?: string;
  userId?: string;
  username?: string;
  platform?: string;
  traceId?: string;   // for child tracers (background tasks)
  parentId?: string;
  /** When the traced work began (epoch ms), for a trace opened after the fact. */
  startedAt?: number;
  /** Stored with the root span at once, so a run that never ends has them too. */
  attributes?: Record<string, unknown>;
}

interface SpanEntry {
  id: string;
  startedAt: Date;
  // Resolves when this span's INSERT has landed. end() chains the UPDATE on it
  // so the UPDATE can never race ahead of the INSERT on a different pool
  // connection (zero-duration spans would otherwise update 0 rows).
  insertPromise: Promise<unknown>;
  sleptMs: () => number | undefined;
}

/**
 * A span's closing attributes, with `sleptMs` when the machine slept while it was open. Its
 * duration leaves the sleep out, so a 60 s timeout that fired at wake-up can read as 3 s.
 */
function withSleep(attributes: Record<string, unknown> | undefined, sleptMs: number | undefined): Record<string, unknown> | undefined {
  return sleptMs === undefined ? attributes : { ...attributes, sleptMs };
}

export class Tracer {
  private timing: Timing;
  /**
   * The root span's name, as it was constructed.
   *
   * Exposed because it is otherwise write-only: it goes into the INSERT and is
   * never readable again, so a caller that builds a root under the wrong name —
   * one `/traces` does not group by — is unassertable from outside the database.
   */
  readonly name: string;
  readonly traceId: string;
  private rootSpanId: string;
  private spans = new Map<string, SpanEntry>();
  private opts: TracerOpts;
  private enabled: boolean;
  /** How long the work had run when this tracer was made. */
  private headStartMs: number;
  /** Counts from when this tracer was made: a head start is not sleep. */
  private sleptMs = watchSleep();
  // Resolves when the root span's INSERT has landed. finish()/error() chain the
  // root UPDATE on it so it can't race ahead of the INSERT.
  private rootInsertPromise: Promise<unknown> = Promise.resolve();

  constructor(name: string, opts: TracerOpts = {}) {
    this.timing = new Timing();
    this.name = name;
    this.opts = opts;
    this.enabled = isTracingEnabled();
    const now = Date.now();
    const startedAt = opts.startedAt ?? now;
    this.headStartMs = now - startedAt;
    this.traceId = opts.traceId ?? crypto.randomUUID();
    this.rootSpanId = crypto.randomUUID();

    if (this.enabled) {
      this.rootInsertPromise = saveSpan({
        id: this.rootSpanId,
        traceId: this.traceId,
        parentId: opts.parentId ?? null,
        name,
        kind: opts.parentId ? "span" : "root",
        botName: opts.botName,
        userId: opts.userId,
        username: opts.username,
        platform: opts.platform,
        startedAt: new Date(startedAt),
        attributes: opts.attributes,
      });
      // Standalone catch: keeps a never-finished trace from leaking an unhandled
      // rejection. Deliberate tradeoff: if finish() also runs, an insert failure
      // is logged twice (here + the chained update's catch).
      this.rootInsertPromise.catch(logError);
    }
  }

  /** Start a named span — same API as Timing.start() + writes span to DB */
  start(label: string, attributes?: Record<string, unknown>): string {
    this.timing.start(label);
    const id = crypto.randomUUID();
    // ONE clock read for both copies of this span. Two `new Date()` calls can
    // straddle a millisecond boundary, and then the span PERSISTED for this label
    // and the span `addChildSpan` anchors its `startOffsetMs` against start a
    // millisecond apart — so a tool span renders 1 ms off its parent in the
    // waterfall. Caught as a CI-only test failure (`Expected 1789551516298,
    // Received …299`); the race needs the two reads to land either side of a tick,
    // which a loaded runner hits and a developer's machine essentially never does.
    const startedAt = new Date();
    // The network can still be gone in a step that opens right after a wake.
    const sleptBeforeMs = this.sleptMs();

    let insertPromise: Promise<unknown> = Promise.resolve();
    if (this.enabled) {
      insertPromise = saveSpan({
        id,
        traceId: this.traceId,
        parentId: this.rootSpanId,
        name: label,
        kind: "span",
        botName: this.opts.botName,
        userId: this.opts.userId,
        startedAt,
        attributes: sleptBeforeMs === undefined ? attributes : { ...attributes, sleptBeforeMs },
      });
      // Same deliberate double-log tradeoff as the root insert above: a span
      // that is never end()ed must not leak an unhandled rejection.
      insertPromise.catch(logError);
    }

    this.spans.set(label, { id, startedAt, insertPromise, sleptMs: watchSleep() });

    return id;
  }

  /** End a named span — same API as Timing.end() + updates span in DB.
   *  `status` defaults to "ok"; a caller that ends a span on a failure passes
   *  "error" so /traces renders it red. Never inferred from `attributes`. */
  end(label: string, attributes?: Record<string, unknown>, status: "ok" | "error" = "ok"): number {
    const durationMs = this.timing.end(label);
    const span = this.spans.get(label);

    if (this.enabled && span) {
      const closing = withSleep(attributes, span.sleptMs());
      // Chain the UPDATE on the span's INSERT so it can never run first on a
      // different pool connection (zero-duration spans would lose their update).
      span.insertPromise
        .then(() =>
          updateSpan(span.id, {
            durationMs: Math.round(durationMs),
            status,
            attributes: closing,
          }),
        )
        .catch(logError);
    }

    return durationMs;
  }

  /** Merge attributes into an OPEN (already-started, not-yet-ended) span without
   *  ending it or touching its duration/status. Use when a value becomes known
   *  mid-span (e.g. the Haiku backend resolved inside a seam call, while the
   *  enclosing stage span stays open). No-op if tracing is disabled or the span
   *  isn't currently open; the later `end()` merges its own attrs on top. */
  annotate(label: string, attributes: Record<string, unknown>): void {
    const span = this.spans.get(label);
    if (!this.enabled || !span) return;
    // Chain on the INSERT so the attribute UPDATE can't race ahead of it.
    span.insertPromise
      .then(() => updateSpan(span.id, { attributes }))
      .catch(logError);
  }

  /** Create a completed child span under a named parent span (for pre-computed durations like tool calls).
   *  If startOffsetMs is provided, the span's start time is offset from the parent span's start.
   *  Status defaults to 'ok' in the DB schema.
   *  Returns the new span id (or a fresh uuid if tracing is disabled, so callers can chain regardless). */
  addChildSpan(
    parentLabel: string,
    name: string,
    durationMs: number,
    attributes?: Record<string, unknown>,
    startOffsetMs?: number,
  ): string {
    const id = crypto.randomUUID();
    if (!this.enabled) return id;

    const parentSpan = this.spans.get(parentLabel);
    const parentId = parentSpan?.id ?? this.rootSpanId;

    // No offset → anchor the bar's right edge at "now" (the call just ended).
    const startedAt = startOffsetMs != null && parentSpan
      ? new Date(parentSpan.startedAt.getTime() + startOffsetMs)
      : nowMinusDuration(durationMs);

    saveSpan({
      id,
      traceId: this.traceId,
      parentId,
      name,
      kind: "span",
      botName: this.opts.botName,
      userId: this.opts.userId,
      startedAt,
      durationMs: Math.round(durationMs),
      attributes,
    }).catch(logError);

    return id;
  }

  /** Create a completed child span under an arbitrary parent span id.
   *  Use when the parent isn't a label-tracked span — e.g. when nesting stage spans
   *  under a tool span that was itself produced by addChildSpan.
   *  startOffsetMs is anchored to parentStartedAt if provided, else "now − duration". */
  addSubSpan(
    parentSpanId: string,
    name: string,
    durationMs: number,
    attributes?: Record<string, unknown>,
    opts?: { startOffsetMs?: number; parentStartedAt?: Date },
  ): string {
    const id = crypto.randomUUID();
    if (!this.enabled) return id;

    const offset = opts?.startOffsetMs ?? 0;
    const anchor = opts?.parentStartedAt ?? nowMinusDuration(durationMs);
    const startedAt = new Date(anchor.getTime() + offset);

    saveSpan({
      id,
      traceId: this.traceId,
      parentId: parentSpanId,
      name,
      kind: "span",
      botName: this.opts.botName,
      userId: this.opts.userId,
      startedAt,
      durationMs: Math.round(durationMs),
      attributes,
    }).catch(logError);

    return id;
  }

  /** Point-in-time event (no duration) */
  event(label: string, attributes?: Record<string, unknown>): void {
    if (!this.enabled) return;

    saveSpan({
      id: crypto.randomUUID(),
      traceId: this.traceId,
      parentId: this.rootSpanId,
      name: label,
      kind: "event",
      botName: this.opts.botName,
      userId: this.opts.userId,
      startedAt: new Date(),
      durationMs: 0,
      attributes,
    }).catch(logError);
  }

  /** End root span with success */
  finish(status: "ok" | "error" = "ok", attributes?: Record<string, unknown>): void {
    if (!this.enabled) return;
    const closing = withSleep(attributes, this.sleptMs());

    // Chain the root UPDATE on the root INSERT to avoid the same start/end race.
    this.rootInsertPromise
      .then(() =>
        updateSpan(this.rootSpanId, {
          durationMs: Math.round(this.totalMs()),
          status,
          attributes: closing,
        }),
      )
      .catch(logError);
  }

  /** End root span with error */
  /**
   * `attrs` lets a caller keep the work the span DID do when it ends in failure —
   * token/model attributes that otherwise only the success tail attaches, leaving
   * an expensive failed run looking free on /agents and /traces. `error` stays last
   * so a caller cannot accidentally overwrite the message.
   */
  error(err: Error | string, attrs?: Record<string, unknown>): void {
    const message = err instanceof Error ? err.message : err;
    this.finish("error", { ...attrs, error: message });
  }

  // Backward compat — delegates to Timing
  totalMs(): number {
    return this.headStartMs + this.timing.totalMs();
  }

  summary(): Record<string, number> {
    return this.timing.summary();
  }

  formatTelegram(extras?: TimingExtras): string {
    return this.timing.formatTelegram(extras);
  }

  /** Context for passing to background tasks (memory/goal/schedule extractors) */
  get context(): TraceContext {
    return { traceId: this.traceId, parentId: this.rootSpanId };
  }

  /** Start time of a label-tracked span, or undefined if not started.
   *  Useful when synthesizing sub-spans that need to anchor against a known parent. */
  spanStartedAt(label: string): Date | undefined {
    return this.spans.get(label)?.startedAt;
  }
}

function logError(err: unknown): void {
  log.error("Failed to write span: {error}", { error: loggedError(err) });
}

function nowMinusDuration(durationMs: number): Date {
  return new Date(Date.now() - Math.round(durationMs));
}
