/**
 * How one sweep child ended, read from its stdout and exit code by the
 * contract in claude-skills `plan-status-sweep/SKILL.md` («The JSON contract»):
 * exit 0 with JSON is a success, exit 1 with JSON means only the facts write
 * failed, and anything else (exit 2, no JSON, another `version`) is a failure.
 * A run whose `meta.facts.searchFailures` names a key is partial too, whatever
 * its exit: those keys' PR searches failed (a rate limit, seen live), so their
 * untracked PRs went unchecked. `meta.facts.missing` does not count: it lists
 * refs that resolve to no PR, which every run has.
 *
 * Output cut at runProc's cap (it ends with `RUN_PROC_TRUNCATED_MARKER`) is a
 * failure that says so, not «no JSON».
 *
 * Only the parts muninn reads are checked: `version`, `meta` being an object,
 * and `report` being an array whose rows each carry a string `page`. Every
 * other field passes through untouched, so a field the script adds later is
 * kept, not refused.
 */

import { RUN_PROC_MAX_OUTPUT_BYTES, RUN_PROC_TRUNCATED_MARKER } from "../../utils/run-proc.ts";

/** The `version` this reader understands. */
export const SWEEP_JSON_VERSION = 1;

export interface SweepOutput {
  version: number;
  meta: Record<string, unknown>;
  report: Array<{ page: string } & Record<string, unknown>>;
}

export type SweepEnding =
  | { outcome: "success" | "partial"; output: SweepOutput; staleError: string | null; factsError: string | null; searchError: string | null }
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

/** `meta.facts.searchFailures` as one error (the count and the first key's
 *  message), or null when no search failed. The facts text reads it off the stored result too. */
export function searchFailuresError(meta: Record<string, unknown>): string | null {
  const facts = meta.facts;
  const failures = isObject(facts) && isObject(facts.searchFailures) ? Object.entries(facts.searchFailures) : [];
  const first = failures[0];
  if (!first) return null;
  const n = failures.length;
  return `${n} PR search${n === 1 ? "" : "es"} failed, first ${first[0]}: ${firstLine(String(first[1])) ?? "no message"}`;
}

/** Read one sweep's output; stdout is parsed whatever the exit code. */
export function readSweepEnding(stdout: string, stderr: string, exitCode: number): SweepEnding {
  const why = (what: string) => {
    const err = firstLine(stderr);
    return err ? `${what}: ${err}` : what;
  };
  if (stdout.endsWith(RUN_PROC_TRUNCATED_MARKER)) {
    const mb = Math.round(RUN_PROC_MAX_OUTPUT_BYTES / (1024 * 1024));
    return { outcome: "failed", error: why(`the sweep's output passed the ${mb} MB cap and was cut (exit ${exitCode})`) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { outcome: "failed", error: why(`the sweep printed no JSON (exit ${exitCode})`) };
  }
  if (!isObject(parsed)) return { outcome: "failed", error: why(`the sweep printed no JSON object (exit ${exitCode})`) };
  if (parsed.version !== SWEEP_JSON_VERSION) {
    return { outcome: "failed", error: why(`the sweep printed JSON version ${JSON.stringify(parsed.version ?? null)}; muninn reads version ${SWEEP_JSON_VERSION}`) };
  }
  if (!isObject(parsed.meta) || !Array.isArray(parsed.report) || !parsed.report.every((r) => isObject(r) && typeof r.page === "string")) {
    return { outcome: "failed", error: why(`the sweep's JSON lacks meta or a report of pages (exit ${exitCode})`) };
  }
  if (exitCode !== 0 && exitCode !== 1) return { outcome: "failed", error: why(`the sweep exited ${exitCode}`) };
  const output = parsed as unknown as SweepOutput;
  const factsError = nestedError(output.meta, "facts");
  const searchError = searchFailuresError(output.meta);
  return {
    outcome: exitCode === 0 && !searchError ? "success" : "partial",
    output,
    staleError: nestedError(output.meta, "stale"),
    factsError: exitCode === 1 ? (factsError ?? "the facts write failed (exit 1)") : factsError,
    searchError,
  };
}
