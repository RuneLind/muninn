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

// Each pattern is one whole text that says one thing. A CLI's stderr, an SDK's joined errors and a
// digest step's texts can hold a real failure beside a timeout or a network line, and a wrong
// `slept` would hide it. A form that is missing here reads `failed`.
/** muninn's own timeouts, which fire at wake-up when the machine slept past them. */
const TIMED_OUT = /^(?:The answer stopped after \d+ characters: )?(?:(?:Watcher ".*"|[^:;\n]+) )?timed out after \d[^;\n]*$|^Timeout after \d[^;\n]*$/;
/** The one timeout that says how long the call was awake. */
const AWAKE_OF_BUDGET = /^Haiku timed out after (\d+)ms \(budget (\d+)ms\)$/;
/** The network was not there. Bun's own `fetch` has one text for no DNS and for a local service that
 *  is down, so that one is left out. */
const NO_NETWORK: readonly RegExp[] = [
  /^Network request for '\w+' failed!$/, // grammy
  /^(?:connect|getaddrinfo) (?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN)(?: \S+)?$/,
  // The Claude CLI, by the code it ends with: its certificate and sign-in errors open the same way.
  /^(?:Claude (?:Agent SDK )?error: |Claude (?:Haiku )?exited with code \d+: )?API Error: (?:[^:;\n]* \((?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN)\)|Unable to connect to API \(ConnectionRefused\))$/,
];

const isSleep = (ms: unknown): boolean => typeof ms === "number" && ms > 0;

/** Only a sleep during the span makes its timeout fire early. The network can be gone after any sleep
 *  since the scheduler's tick before. */
function sleepExplains(span: FailedSpan, error: string, tickSleptBeforeMs: unknown): boolean {
  if (TIMED_OUT.test(error)) return isSleep(span.sleptMs) && !wasAwakeForItsBudget(error);
  return NO_NETWORK.some((re) => re.test(error)) && [span.sleptMs, span.sleptBeforeMs, tickSleptBeforeMs].some(isSleep);
}

/** The mail check makes up to two calls in one span, so the sleep can have been in the other one.
 *  Within a second of the budget counts as all of it. */
function wasAwakeForItsBudget(error: string): boolean {
  const [, awake, budget] = AWAKE_OF_BUDGET.exec(error) ?? [];
  return Number(awake) > Number(budget) - 1_000; // false for any other text: NaN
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
