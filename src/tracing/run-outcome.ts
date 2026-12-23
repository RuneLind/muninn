/** What a trace knows about one span that ended in an error. */
export interface FailedSpan {
  id: string;
  parentId: string | null;
  name: string;
  error: string | null;
  /** The span's `sleptMs` attribute, as stored. */
  sleptMs?: unknown;
}

export interface RunFailure {
  /** `slept`: a sleep of the machine explains every failure in the run. */
  kind: "failed" | "slept";
  /** False: the run itself ended ok, and only steps in it failed. */
  own: boolean;
  /** The failed steps' names; empty when the run itself failed. */
  steps: string[];
}

/** muninn's own timeouts, which fire at wake-up when the machine slept past them. */
const TIMED_OUT = /\btimed out after \d|^Timeout after \d/;
/** The network was not there. A refused connection is left out: that is a local service that is down. */
const NO_NETWORK = /^Network request for '\w+' failed!|\b(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN)\b/;

const isSleep = (ms: unknown): boolean => typeof ms === "number" && ms > 0;

function sleepExplains(span: FailedSpan, sleptBeforeMs: unknown): boolean {
  const error = span.error ?? "";
  return (TIMED_OUT.test(error) && isSleep(span.sleptMs)) || (NO_NETWORK.test(error) && isSleep(sleptBeforeMs));
}

/**
 * The one rule for what counts as a failed run, from the run's spans that ended in an error;
 * `null` when there are none. `sleptBeforeMs` is the root's attribute: the machine slept since
 * the scheduler's tick before. A failed span inside another failed span is that one's cause, not
 * a failure of its own.
 */
export function runFailure(failed: readonly FailedSpan[], sleptBeforeMs: unknown): RunFailure | null {
  const ids = new Set(failed.map((s) => s.id));
  const outer = failed.filter((s) => s.parentId === null || !ids.has(s.parentId));
  if (outer.length === 0) return null;
  const own = outer.some((s) => s.parentId === null);
  return {
    kind: outer.every((s) => sleepExplains(s, sleptBeforeMs)) ? "slept" : "failed",
    own,
    steps: own ? [] : [...new Set(outer.map((s) => s.name))],
  };
}
