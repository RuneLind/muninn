/** What a trace knows about one span that ended in an error. */
export interface FailedSpan {
  id: string;
  parentId: string | null;
  name: string;
  error: string | null;
  /** The span's own marks (`Tracer`), as stored: slept while it was open, and before it opened. */
  sleptMs?: unknown;
  sleptBeforeMs?: unknown;
}

export interface RunFailure {
  /** `slept`: a sleep of the machine explains every failure in the run. */
  kind: "failed" | "slept";
  /** False: the run itself ended ok, and only steps in it failed. */
  own: boolean;
  /** The failed steps' names; empty when the run itself failed. */
  steps: string[];
}

// Both read the whole of a one-line text. A CLI's stderr and a digest step's texts can hold a real
// failure beside a timeout or a network line, and a wrong `slept` would hide it.
/** muninn's own timeouts, which fire at wake-up when the machine slept past them. */
const TIMED_OUT = /^(?:(?:Watcher ".*"|[^:\n]+) )?timed out after \d.*$|^Timeout after \d.*$/;
/** The network was not there: grammy's text, the Claude CLI's, and the system's codes. Bun's own
 *  `fetch` has one text for no DNS and for a local service that is down, so that one is left out. */
const NO_NETWORK =
  /^Network request for '\w+' failed!.*$|^(?:Claude (?:Agent SDK )?error: |Claude (?:Haiku )?exited with code \d+: )?API Error: (?:Can't reach the API server|Unable to connect to API)\b.*$|^(?:connect|getaddrinfo) (?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN)\b.*$/;

const isSleep = (ms: unknown): boolean => typeof ms === "number" && ms > 0;

/** A timeout is the span's own time running out, so only a sleep during it counts. The network can
 *  be gone after any sleep since the scheduler's tick before. */
function sleepExplains(span: FailedSpan, error: string, tickSleptBeforeMs: unknown): boolean {
  if (TIMED_OUT.test(error)) return isSleep(span.sleptMs);
  return NO_NETWORK.test(error) && [span.sleptMs, span.sleptBeforeMs, tickSleptBeforeMs].some(isSleep);
}

/**
 * The one rule for what counts as a failed run, from the run's spans that ended in an error;
 * `null` when there are none. `tickSleptBeforeMs` is the root's `sleptBeforeMs`.
 *
 * `slept` needs a sleep behind every one of those spans, so one failure without it, at any depth,
 * makes the run `failed`. A step with no error text has none; a run that itself ended without a
 * text is what its steps say.
 */
export function runFailure(failed: readonly FailedSpan[], tickSleptBeforeMs: unknown): RunFailure | null {
  if (failed.length === 0) return null;
  const own = failed.some((s) => s.parentId === null);
  const told = failed.filter((s) => s.parentId !== null || s.error !== null);
  const slept = told.length > 0 && told.every((s) => s.error !== null && sleepExplains(s, s.error.trim(), tickSleptBeforeMs));
  // A failed step inside another failed step is not named beside it.
  const ids = new Set(failed.map((s) => s.id));
  const outer = failed.filter((s) => !ids.has(s.parentId ?? ""));
  return { kind: slept ? "slept" : "failed", own, steps: own ? [] : [...new Set(outer.map((s) => s.name))] };
}
