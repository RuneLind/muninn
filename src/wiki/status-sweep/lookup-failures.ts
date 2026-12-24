/**
 * The sweep's failed PR lookups, read one way for the run's ending (`parse.ts`), the verdicts
 * (`verdicts.ts`) and the Discuss facts (`status-facts.ts`).
 *
 * They reach muninn twice. `report[].failedLookups` (`{id, failure}`) holds a page's own, a bare
 * `#n` and a PR only its status note names included. `meta.facts.missing`/`kept` holds the run's,
 * by PR and without those two, and is all an older script prints.
 */

/** The PR or repo does not resolve on GitHub, the lookup failed to answer, or the PR was read and its release lookup failed. */
export type LookupKind = "not-found" | "no-answer" | "release";

export interface LookupFailure {
  id: string;
  failure: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The kind from the sweep's texts (`getPR`'s «gh pr view failed…», `prodState`'s release list or compare,
 *  `lostMergeSha`'s merge commit lookup); an unrecognised text is «failed to answer». */
export function lookupKind(failure: string): LookupKind {
  if (/^(release list for \S+|compare \S+ in \S+|merge commit lookup on \S+ in \S+) failed$/.test(failure)) return "release";
  return /^gh pr view failed\b[\s\S]*Could not resolve to a (PullRequest|Repository)\b/.test(failure) ? "not-found" : "no-answer";
}

function readList(v: unknown): LookupFailure[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((e) => (isObj(e) && typeof e.id === "string" ? [{ id: e.id, failure: typeof e.failure === "string" ? e.failure : "no message" }] : []));
}

/** The run's failed lookups (`meta.facts`), one per PR; null when the result does not record them. */
export function runLookupFailures(meta: unknown): LookupFailure[] | null {
  const facts = isObj(meta) ? meta.facts : null;
  if (!isObj(facts) || (!Array.isArray(facts.missing) && !Array.isArray(facts.kept))) return null;
  return onePerPr([...readList(facts.missing), ...readList(facts.kept)]);
}

/** A report row's own failed lookups. */
export const rowLookupFailures = (row: unknown): LookupFailure[] => (isObj(row) ? readList(row.failedLookups) : []);

export function onePerPr(list: readonly LookupFailure[]): LookupFailure[] {
  const out = new Map<string, LookupFailure>();
  for (const f of list) if (!out.has(f.id)) out.set(f.id, f);
  return [...out.values()];
}

/** The PRs of a report row whose lookup failed to answer, so their state is not known. */
export function notCheckedPrs(row: unknown): string[] {
  return onePerPr(rowLookupFailures(row))
    .filter((f) => lookupKind(f.failure) === "no-answer")
    .map((f) => f.id);
}

/** The PRs of a report row that were read but whose release lookup failed, so whether they are in prod is not
 *  known. One the row holds with an answer (`inProd` true or false: only a later compare failed; or not merged) is left out. */
export function releaseUnknownPrs(row: unknown): string[] {
  const prs = isObj(row) && Array.isArray(row.prs) ? row.prs.filter(isObj) : [];
  const told = new Set(prs.filter((p) => typeof p.inProd === "boolean" || (typeof p.state === "string" && p.state !== "MERGED")).map((p) => `${p.repo}#${p.number}`));
  return onePerPr(rowLookupFailures(row))
    .filter((f) => lookupKind(f.failure) === "release" && !told.has(f.id))
    .map((f) => f.id);
}
