/**
 * The Status row's facts as text, for a Discuss turn sent with `statusRow`
 * (mimir plan `muninn-wiki-status-loop`, PR 5). Built on the server from what
 * the row shows: the same `statusRow` over the stored sweep result and the
 * page as read now, so the text and the row cannot disagree. At most
 * `STATUS_FACTS_MAX` characters, cut with a marker. A missing fact (no stored
 * sweep, the page not in it, the page not an open plan, the run off for the
 * wiki) is said in the text, never left out.
 */

import { sha256, todayOslo } from "../../utils/date-hash.ts";
import { STATUS_FACTS_MAX } from "../discuss-bounds.ts";
import { pageHomeRepo, prMentions } from "../live-facts.ts";
import type { PrGrammar } from "../pr-grammar.ts";
import { parseFrontmatter, readPlanStatus, stripFrontmatter, type WikiIndex } from "../store.ts";
import { OPEN_PLAN_STATUSES } from "./open-statuses.ts";
import { contentHash, decodedStatusNote } from "./page-hash.ts";
import { searchFailuresError, SWEEP_JSON_VERSION } from "./parse.ts";
import { statusDayOfPage } from "./status-day.ts";
import { lookupKind, notCheckedPrs, onePerPr, rowLookupFailures, runLookupFailures, type LookupFailure, type LookupKind } from "./lookup-failures.ts";
import { nothingBehind } from "./nothing-behind.ts";
import { jiraSnapshotOf, statusRow, sweptAtOf, sweptRowFor, type StatusRow } from "./status-row.ts";
import { failedWords, type CurrentHalf, type VerdictContext } from "./verdicts.ts";

/** Does the wiki declare a Jira project? The Jira verdicts read only there. */
export function wikiHasJira(index: Pick<WikiIndex, "readerConfig"> | null): boolean {
  return (index?.readerConfig?.trackers ?? []).some((t) => t.id === "jira" && t.projects.length > 0);
}

/** A page the Status list shows: an open plan, `.md`/`.mdx`. */
export function isStatusListPlan(planStatus: string | null | undefined, relPath: string): boolean {
  return planStatus != null && OPEN_PLAN_STATUSES.has(planStatus) && /\.mdx?$/i.test(relPath);
}

/** The row's current half, read from the page's text (null: unreadable). */
export function currentHalfOf(text: string | null): CurrentHalf & { fileHash: string | null } {
  const fm = text === null ? null : parseFrontmatter(text);
  return {
    planStatus: fm ? (readPlanStatus(fm) ?? null) : null,
    statusDate: text === null ? null : statusDayOfPage(text),
    statusNote: text === null ? null : (decodedStatusNote(text) ?? null),
    contentHash: text === null ? null : contentHash(text),
    fileHash: text === null ? null : sha256(text),
  };
}

export interface StatusFactsInput {
  wiki: string;
  relPath: string;
  title: string;
  /** The page's text as read now. */
  text: string;
  /** The stored sweep result for the wiki, or null when there is none. */
  result: unknown;
  ctx: VerdictContext;
  /** Why no status run may start for this wiki now, or null when one may. */
  runOff: string | null;
  /** The wiki's `prGrammar`: how the page's short PR forms resolve, to match a failed lookup to the page. */
  prGrammar?: PrGrammar | null;
}

/** The facts' cut marker: what a reader of a cut text is told. */
export const STATUS_FACTS_CUT = `\n[… cut at ${STATUS_FACTS_MAX.toLocaleString("en-US")} characters: the row has more facts than this …]`;

/** Values come from GitHub and Jira titles: one line each, no backticks, bounded. */
const clean = (s: string, max = 120) => {
  const one = s.replace(/[\r\n\t]+/g, " ").replace(/`/g, "'").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

function prLine(p: StatusRow["prs"][number]): string {
  const release = p.state !== "MERGED" ? "" : p.inProd === true ? `, in release ${p.release ?? "(a published one)"}` : p.inProd === false ? ", in no published release yet" : ", release unknown";
  const merged = p.state === "MERGED" ? ` ${p.mergedDay ?? "(no merge day)"}` : "";
  return `- ${clean(p.id, 80)} ${clean(p.state, 20)}${merged}${release}${p.title ? ` — «${clean(p.title, 80)}»` : ""}`;
}

const OSLO_MINUTE = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "longOffset" });

/** An instant as Oslo wall time with its offset, so the model can set it beside the page's Oslo dates. */
function osloMinute(ms: number): string {
  const p = Object.fromEntries(OSLO_MINUTE.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} Oslo time (${(p.timeZoneName ?? "GMT").replace(/^GMT/, "UTC")})`;
}

/** `meta.checkedAt`: the sweep writes UTC as "YYYY-MM-DD HH:MM" with no zone (`toISOString().slice(0, 16)`). */
function sweptAtText(at: string | null): string {
  if (!at) return "(no time stored)";
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(at.trim());
  const ms = m ? Date.parse(`${m[1]}T${m[2]}:00Z`) : NaN;
  return Number.isNaN(ms) ? `${clean(at, 40)} (zone not stored)` : osloMinute(ms);
}

/** `meta.jiraSnapshot` ("…T08:56:40.380+0100") in Oslo time; as stored when it has no zone; null when missing or "none".
 *  It is the newest `updated` across the snapshot's issues, not when the snapshot was read. */
function snapshotText(at: string | null): string | null {
  const raw = at?.trim() ?? "";
  if (!raw || raw === "none") return null;
  const zoned = raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const ms = /(Z|[+-]\d{2}:\d{2})$/.test(zoned) ? Date.parse(zoned) : NaN;
  return Number.isNaN(ms) ? `${clean(raw, 40)} (zone not stored)` : osloMinute(ms);
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** Why the stored result is not one this muninn reads, or null when it is. */
function unreadableWhy(result: unknown): string | null {
  if (!isObj(result)) return "it is not a JSON object";
  if (result.version !== undefined && result.version !== SWEEP_JSON_VERSION) return `it is contract version ${clean(JSON.stringify(result.version) ?? "?", 20)}; this muninn reads version ${SWEEP_JSON_VERSION}`;
  if (!Array.isArray(result.report)) return "it has no report list";
  return null;
}

/** The keys whose PR search failed for this page (its `search-failed` flags). */
function searchFailedKeys(swept: Obj): string[] {
  const flags = Array.isArray(swept.flags) ? swept.flags : [];
  return flags.flatMap((f) => (isObj(f) && f.kind === "search-failed" && typeof f.key === "string" ? [clean(f.key, 40)] : []));
}

interface FailedLookup extends LookupFailure {
  kind: LookupKind;
  /** This page's row holds the PR (with a state). */
  inRow: boolean;
  /** The page names the PR. */
  onPage: boolean;
}

/** The run's failed lookups, each classified once, plus this row's own unanswered ones (a bare `#n` is only there);
 *  null when the result records neither. */
function failedLookups(meta: unknown, swept: Obj, rowIds: ReadonlySet<string>, pageIds: () => ReadonlySet<string>): FailedLookup[] | null {
  const run = runLookupFailures(meta);
  const unanswered = new Set(notCheckedPrs(swept));
  if (!run && !Array.isArray(swept.failedLookups)) return null;
  const all = onePerPr([...(run ?? []), ...rowLookupFailures(swept).filter((f) => unanswered.has(f.id))]);
  if (!all.length) return [];
  const named = pageIds();
  return all.map((f) => ({ ...f, kind: lookupKind(f.failure), inRow: rowIds.has(f.id), onPage: named.has(f.id) || unanswered.has(f.id) }));
}

/** The PRs the page names, as the sweep reads them (`prRefs`, mirrored by `prMentions`): its body's
 *  forms, plus frontmatter `prs:`; a bare `#n`, not known to be the page's, only with `bare`. */
function pagePrIds(text: string, grammar: PrGrammar | null, bare = false): Set<string> {
  const fm = parseFrontmatter(text) ?? {};
  const ids = new Set(prMentions(stripFrontmatter(text), grammar, pageHomeRepo(fm)).filter((m) => bare || m.form !== "bare").map((m) => m.id));
  for (const p of [fm.prs ?? []].flat()) {
    const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(String(p).trim());
    if (m) ids.add(`${m[1]}#${+m[2]!}`);
  }
  return ids;
}

/**
 * The swept row with its failed lookups. A script that keeps none on the row gives only the run's
 * list, so those are matched to the PRs the page names now, a bare `#n` included.
 */
export function withFailedLookups(result: unknown, swept: Obj | null, text: string | null, grammar: PrGrammar | null): Obj | null {
  if (!swept || Array.isArray(swept.failedLookups) || text === null) return swept;
  const run = runLookupFailures(isObj(result) ? result.meta : null)?.filter((f) => lookupKind(f.failure) !== "not-found");
  if (!run?.length) return swept;
  const ids = pagePrIds(text, grammar, true);
  return { ...swept, failedLookups: run.filter((f) => ids.has(f.id)) };
}

/** «n <noun>s…, first id: failure» over one kind of the run's failed lookups. */
const firstOf = (fs: readonly FailedLookup[]) => `first ${clean(fs[0]!.id, 80)}: ${clean(fs[0]!.failure, 160)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The run lines the failed lookups add: a lookup that failed to answer makes the run partial (with the failed searches);
 *  a PR GitHub does not know and a failed release lookup are named apart, as no gap and as «release unknown». */
function runLines(searches: string | null, lookups: readonly FailedLookup[]): string[] {
  const of = (k: LookupKind) => lookups.filter((f) => f.kind === k);
  const [noAnswer, notFound, release] = [of("no-answer"), of("not-found"), of("release")];
  const out: string[] = [];
  if (searches || noAnswer.length) {
    const what = [searches && clean(searches, 300), noAnswer.length && `${plural(noAnswer.length, "PR lookup")} failed to answer, ${firstOf(noAnswer)}`].filter(Boolean).join("; ");
    const means = [searches ? "PRs that name a failed key but not the page were not searched." : "", noAnswer.length ? "A PR whose lookup failed to answer has no state here unless the row lists it." : ""].filter(Boolean).join(" ");
    out.push(`This sweep was a partial run: ${what}. ${means}`);
  }
  if (notFound.length) out.push(`${plural(notFound.length, "PR reference")} on the swept pages ${notFound.length === 1 ? "does" : "do"} not resolve on GitHub, ${firstOf(notFound)}. That is not a gap in the run: GitHub has no such PR.`);
  if (release.length) out.push(`The release lookup failed for ${plural(release.length, "merged PR")}, ${firstOf(release)}. Such a PR was read, and a row that lists it shows «release unknown».`);
  return out;
}

/** A PR the page names that the row does not hold, by its lookup's kind. */
const LOST_LINE: Record<LookupKind, string> = {
  "no-answer": "named by the page, lookup failed to answer, state unknown",
  "not-found": "named by the page, not found on GitHub (no such PR or repository)",
  release: "named by the page, read by the sweep but not in this row (its release lookup failed), state unknown",
};

const PR_RANK = (p: StatusRow["prs"][number]) => (p.state === "OPEN" ? 0 : p.state !== "MERGED" ? 1 : 2);

/** Open, then other unmerged, then merges newest first (no day first: it may be new), so the cut takes the oldest merges. */
function prsForText(prs: readonly StatusRow["prs"][number][]): StatusRow["prs"][number][] {
  return [...prs].sort((a, b) => PR_RANK(a) - PR_RANK(b) || (PR_RANK(a) === 2 ? (b.mergedDay ?? "9999").localeCompare(a.mergedDay ?? "9999") : 0));
}

/** The PR counts by state, so «can this close» survives a cut list. */
function prSummary(prs: readonly StatusRow["prs"][number][], lost: readonly FailedLookup[]): string {
  const n = (state: string) => prs.filter((p) => p.state === state).length;
  const merged = n("MERGED");
  const other = prs.length - merged - n("OPEN") - n("CLOSED");
  const notOut = prs.filter((p) => p.state === "MERGED" && p.inProd === false).length;
  const unknown = prs.filter((p) => p.state === "MERGED" && p.inProd === null).length;
  const release = merged ? `; ${notOut} not in a published release yet${unknown ? `, ${unknown} release unknown` : ""}` : "";
  const notFound = lost.filter((f) => f.kind === "not-found").length;
  const unknownState = lost.length - notFound;
  const lostText = `${unknownState ? `, ${unknownState} lookup failed (state unknown)` : ""}${notFound ? `, ${notFound} not found on GitHub` : ""}`;
  return `PRs (${prs.length + lost.length}): ${merged} merged, ${n("OPEN")} open, ${n("CLOSED")} closed${other ? `, ${other} in another state` : ""}${lostText}${release}. Listed open and unmerged first${lost.length ? ", then failed lookups" : ""}, then merges newest first:`;
}

interface RunGaps {
  /** The run's failed PR searches (`searchFailuresError`), or null. */
  searches: string | null;
  /** The run's failed lookups, classified, or null when the result does not record them. */
  lookups: readonly FailedLookup[] | null;
}

/** The row as text, uncut. `failedKeys`: this page's failed key searches. */
function rowText(r: StatusRow, sweptAt: string | null, snapshotAt: string | null, gaps: RunGaps, failedKeys: readonly string[]): string[] {
  const out = [`Status sweep as of ${sweptAtText(sweptAt)}: the facts below are as of then; the page's status lines above are read now.`];
  out.push(...runLines(gaps.searches, gaps.lookups ?? []));
  // A failed key search touches only PRs off the page (`untracked`), which this text never lists.
  if (failedKeys.length) {
    const one = failedKeys.length === 1;
    out.push(`The PR search for this page's ${one ? "key" : "keys"} ${failedKeys.join(", ")} failed: PRs that name ${one ? "that key" : "those keys"} but not the page were not searched. The PRs below are only the ones the page names.`);
  }
  if (r.verdicts.length) {
    out.push("Verdicts (the Status tab's):");
    for (const v of r.verdicts) out.push(`- ${v.label}: ${clean(v.reason, 300)}`);
  } else if (nothingBehind(r)) out.push("Verdicts: none (nothing behind).");
  // The tab's chip rule: an undecided verdict or a changed page/note is not «nothing behind».
  else out.push("Verdicts: none decided, but the Status tab does not say nothing is behind:");
  const failed = failedWords(r.notChecked, r.releaseUnknown);
  if (failed) out.push(`Not known: ${clean(failed, 600)}.`);
  if (r.unknown.length) {
    out.push("Undecided (a fact the verdict needs is missing):");
    for (const v of r.unknown) out.push(`- ${v.label}: ${clean(v.reason, 300)}`);
  }
  if (r.pageChanged) out.push("The page's text changed since the sweep: the verdicts that read its lines are hidden.");
  if (r.noteChanged) out.push("The status note changed since the sweep: the prod claim verdict is hidden.");
  // Jira keys before PRs: a plan can name dozens of PRs, and the cut takes the end.
  if (r.jira.length) {
    // The stored time is the snapshot's newest issue change, not when it was read: never its age.
    const snap = snapshotText(snapshotAt);
    out.push(snap
      ? `Jira keys (${r.jira.length}), from huginn's Jira snapshot, whose newest Jira change is from ${snap}; when the snapshot was read is not stored, and Jira changes after it are not visible:`
      : `Jira keys (${r.jira.length}), from huginn's Jira snapshot; the sweep stored no newest Jira change for it, and Jira changes after the snapshot was read are not visible:`);
    for (const j of r.jira) out.push(`- ${clean(j.key, 40)} (${j.own ? "own" : "fallback"}) ${clean(j.status, 40)}, last changed ${j.changedDay ?? "(unknown)"}`);
  }
  // This page's PRs the row does not hold.
  const lost = (gaps.lookups ?? []).filter((f) => f.onPage && !f.inRow);
  if (r.prs.length || lost.length) out.push(prSummary(r.prs, lost));
  else out.push(gaps.lookups ? "PRs: none named by the page." : "PRs: none found by the sweep; this result does not record failed PR lookups, so the page may name PRs not listed.");
  const listed = prsForText(r.prs);
  const unmerged = listed.filter((p) => p.state !== "MERGED");
  for (const p of unmerged) out.push(prLine(p));
  // A failed lookup may be open: before the merges, which the cut takes first.
  for (const f of lost) out.push(`- ${clean(f.id, 80)}: ${LOST_LINE[f.kind]}`);
  for (const p of listed.slice(unmerged.length)) out.push(prLine(p));
  return out;
}

/** Cut `text` to the bound at a line end, with the marker. */
export function boundStatusFacts(text: string): string {
  if (text.length <= STATUS_FACTS_MAX) return text;
  const room = STATUS_FACTS_MAX - STATUS_FACTS_CUT.length;
  const head = text.slice(0, room);
  const nl = head.lastIndexOf("\n");
  return `${nl > room / 2 ? head.slice(0, nl) : head}${STATUS_FACTS_CUT}`;
}

/** The facts text for one page: always some text, never an error. */
export function statusFactsText(input: StatusFactsInput): string {
  const cur = currentHalfOf(input.text);
  const out = [`Status row of ${input.wiki}:${input.relPath} («${clean(input.title)}»).`];
  out.push(`The page now: plan_status ${cur.planStatus ?? "(none)"}, status_date ${cur.statusDate ?? "(none)"}.`);
  if (input.runOff) out.push(`The status run is off for this wiki (${clean(input.runOff, 200)}): no new sweep will refresh these facts.`);
  if (!isStatusListPlan(cur.planStatus, input.relPath)) {
    out.push("This page is not an open plan (proposed, ready, in-flight or blocked), so the Status tab has no row for it: no sweep facts are given.");
    return boundStatusFacts(out.join("\n"));
  }
  if (input.result === null || input.result === undefined) {
    out.push("No status sweep result is stored for this wiki: there are no PR, Jira or verdict facts to give.");
    return boundStatusFacts(out.join("\n"));
  }
  const unreadable = unreadableWhy(input.result);
  if (unreadable) {
    // Not «not swept yet»: an unknown shape says nothing about whether the page has a row.
    out.push(`The stored sweep result cannot be read (${unreadable}), so there are no PR, Jira or verdict facts to give, and whether the sweep has a row for this page is unknown.`);
    return boundStatusFacts(out.join("\n"));
  }
  const sweptAt = sweptAtOf(input.result);
  const swept = withFailedLookups(input.result, sweptRowFor(input.result, input.relPath), input.text, input.prGrammar ?? null);
  if (!swept) {
    out.push(`The stored sweep (as of ${sweptAtText(sweptAt)}) has no row for this page: it is not swept yet, so there are no PR, Jira or verdict facts.`);
    return boundStatusFacts(out.join("\n"));
  }
  const row = statusRow({ relPath: input.relPath, title: input.title }, cur, swept, { ...input.ctx, sweptAt, prGrammar: input.prGrammar });
  const meta = (input.result as Obj).meta;
  const lookups = failedLookups(meta, sweptRowFor(input.result, input.relPath) ?? {}, new Set(row.prs.map((p) => p.id)), () => pagePrIds(input.text, input.prGrammar ?? null));
  const gaps = { searches: isObj(meta) ? searchFailuresError(meta) : null, lookups };
  out.push(...rowText(row, sweptAt, jiraSnapshotOf(input.result), gaps, searchFailedKeys(swept)));
  return boundStatusFacts(out.join("\n"));
}

export interface StatusFactsDeps {
  /** The stored sweep result for a wiki, or null. */
  sweepResult: (wiki: string) => Promise<unknown>;
  prodClaimWikis: readonly string[];
  lineBehindWikis: readonly string[];
  /** Why no status run may start for the wiki, or null. */
  runOff: (wiki: string) => string | null;
  now: () => number;
}

/** {@link statusFactsText} with its reads; a read that throws is said in the text, never thrown. */
export async function statusFactsFor(
  page: { wiki: string; relPath: string; title: string; text: string; index: Pick<WikiIndex, "readerConfig"> | null },
  deps: StatusFactsDeps,
): Promise<string> {
  const named = (list: readonly string[]) => list.some((w) => w.toLowerCase() === page.wiki.toLowerCase());
  try {
    let runOff: string | null;
    try {
      runOff = deps.runOff(page.wiki);
    } catch (err) {
      runOff = `whether it runs could not be read: ${err instanceof Error ? err.message : String(err)}`;
    }
    return statusFactsText({
      wiki: page.wiki,
      relPath: page.relPath,
      title: page.title,
      text: page.text,
      result: await deps.sweepResult(page.wiki),
      ctx: { jiraOn: wikiHasJira(page.index), prodClaimOn: named(deps.prodClaimWikis), lineBehindOn: named(deps.lineBehindWikis), today: todayOslo(deps.now()) },
      runOff,
      prGrammar: page.index?.readerConfig?.prGrammar ?? null,
    });
  } catch (err) {
    return boundStatusFacts(`Status row of ${page.wiki}:${page.relPath}: the facts could not be read (${clean(err instanceof Error ? err.message : String(err), 300)}).`);
  }
}
