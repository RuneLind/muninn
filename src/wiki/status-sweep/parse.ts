/**
 * How one sweep child ended, read from its stdout and exit code by the
 * contract in claude-skills `plan-status-sweep/SKILL.md` («The JSON contract»):
 * exit 0 with JSON is a success, exit 1 with JSON means only the facts write
 * failed, and anything else (exit 2, no JSON, another `version`) is a failure.
 *
 * Only the parts muninn reads are checked: `version`, `meta` being an object,
 * and `report` being an array whose rows each carry a string `page`. Every
 * other field passes through untouched, so a field the script adds later is
 * kept, not refused.
 */

/** The `version` this reader understands. */
export const SWEEP_JSON_VERSION = 1;

export interface SweepOutput {
  version: number;
  meta: Record<string, unknown>;
  report: Array<{ page: string } & Record<string, unknown>>;
}

export type SweepEnding =
  | { outcome: "success" | "partial"; output: SweepOutput; staleError: string | null; factsError: string | null }
  | { outcome: "failed"; error: string };

/** The first non-blank line of `text`, trimmed, or null. */
export function firstLine(text: string): string | null {
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (t) return t.length > 300 ? `${t.slice(0, 300)}…` : t;
  }
  return null;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** `meta.<key>.error` when it is a non-empty string, else null. */
function nestedError(meta: Record<string, unknown>, key: string): string | null {
  const v = meta[key];
  return isObject(v) && typeof v.error === "string" && v.error ? v.error : null;
}

/** Read one sweep's output; stdout is parsed whatever the exit code. */
export function readSweepEnding(stdout: string, stderr: string, exitCode: number): SweepEnding {
  const why = (what: string) => {
    const err = firstLine(stderr);
    return err ? `${what}: ${err}` : what;
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { outcome: "failed", error: why(`the sweep printed no JSON (exit ${exitCode})`) };
  }
  if (!isObject(parsed)) return { outcome: "failed", error: why(`the sweep printed no JSON object (exit ${exitCode})`) };
  if (parsed.version !== SWEEP_JSON_VERSION) {
    return { outcome: "failed", error: `the sweep printed JSON version ${JSON.stringify(parsed.version ?? null)}; muninn reads version ${SWEEP_JSON_VERSION}` };
  }
  if (!isObject(parsed.meta) || !Array.isArray(parsed.report) || !parsed.report.every((r) => isObject(r) && typeof r.page === "string")) {
    return { outcome: "failed", error: why(`the sweep's JSON lacks meta or a report of pages (exit ${exitCode})`) };
  }
  if (exitCode !== 0 && exitCode !== 1) return { outcome: "failed", error: why(`the sweep exited ${exitCode}`) };
  const output = parsed as unknown as SweepOutput;
  const factsError = nestedError(output.meta, "facts");
  return {
    outcome: exitCode === 0 ? "success" : "partial",
    output,
    staleError: nestedError(output.meta, "stale"),
    factsError: exitCode === 1 ? (factsError ?? "the facts write failed (exit 1)") : factsError,
  };
}
