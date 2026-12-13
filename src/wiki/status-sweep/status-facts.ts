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
import { nothingBehind } from "./nothing-behind.ts";
import { jiraSnapshotOf, statusRow, sweptAtOf, sweptRowFor, type StatusRow } from "./status-row.ts";
import type { CurrentHalf, VerdictContext } from "./verdicts.ts";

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

/** The run's failed PR lookups (`owner/repo#n` → why): the sweep's facts report lists them under
 *  `missing` (no older facts entry) and `kept` (one). Null when the result does not record them. */
function failedLookups(meta: unknown): Map<string, string> | null {
  const facts = isObj(meta) ? meta.facts : null;
  if (!isObj(facts) || (!Array.isArray(facts.missing) && !Array.isArray(facts.kept))) return null;
  const out = new Map<string, string>();
  for (const e of [...(Array.isArray(facts.missing) ? facts.missing : []), ...(Array.isArray(facts.kept) ? facts.kept : [])]) {
    if (isObj(e) && typeof e.id === "string" && !out.has(e.id)) out.set(e.id, typeof e.failure === "string" ? e.failure : "no message");
  }
  return out;
}

/** The PRs the page names, as the sweep reads them (`prRefs`, mirrored by `prMentions`): its body's
 *  forms but a bare `#n` (a failed one is not known to be the page's), plus frontmatter `prs:`. */
function pagePrIds(text: string, grammar: PrGrammar | null): Set<string> {
  const fm = parseFrontmatter(text) ?? {};
  const ids = new Set(prMentions(stripFrontmatter(text), grammar, pageHomeRepo(fm)).filter((m) => m.form !== "bare").map((m) => m.id));
  for (const p of [fm.prs ?? []].flat()) {
    const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(String(p).trim());
    if (m) ids.add(`${m[1]}#${+m[2]!}`);
  }
  return ids;
}

/** The run line's lookup clause: the count and the first failure, or null when none failed. */
function lookupFailuresText(failed: ReadonlyMap<string, string> | null): string | null {
  const first = failed ? [...failed][0] : undefined;
  if (!first) return null;
  return `${failed!.size} PR lookup${failed!.size === 1 ? "" : "s"} failed, first ${clean(first[0], 80)}: ${clean(first[1], 160)}`;
}

const PR_RANK = (p: StatusRow["prs"][number]) => (p.state === "OPEN" ? 0 : p.state !== "MERGED" ? 1 : 2);

/** Open, then other unmerged, then merges newest first (no day first: it may be new), so the cut takes the oldest merges. */
function prsForText(prs: readonly StatusRow["prs"][number][]): StatusRow["prs"][number][] {
  return [...prs].sort((a, b) => PR_RANK(a) - PR_RANK(b) || (PR_RANK(a) === 2 ? (b.mergedDay ?? "9999").localeCompare(a.mergedDay ?? "9999") : 0));
}

/** The PR counts by state, so «can this close» survives a cut list. */
function prSummary(prs: readonly StatusRow["prs"][number][], failed: number): string {
  const n = (state: string) => prs.filter((p) => p.state === state).length;
  const merged = n("MERGED");
  const other = prs.length - merged - n("OPEN") - n("CLOSED");
  const notOut = prs.filter((p) => p.state === "MERGED" && p.inProd === false).length;
  const unknown = prs.filter((p) => p.state === "MERGED" && p.inProd === null).length;
  const release = merged ? `; ${notOut} not in a published release yet${unknown ? `, ${unknown} release unknown` : ""}` : "";
  const lost = failed ? `, ${failed} lookup failed (state unknown)` : "";
  return `PRs (${prs.length + failed}): ${merged} merged, ${n("OPEN")} open, ${n("CLOSED")} closed${other ? `, ${other} in another state` : ""}${lost}${release}. Listed open and unmerged first${failed ? ", then failed lookups" : ""}, then merges newest first:`;
}

interface RunGaps {
  /** The run's failed PR searches (`searchFailuresError`), or null. */
  searches: string | null;
  /** The run's failed PR lookups, or null when the result does not record them. */
  lookups: ReadonlyMap<string, string> | null;
  /** This page's PRs whose lookup failed: named by the page, not in the row. */
  pageLost: readonly string[];
}

/** The row as text, uncut. `failedKeys`: this page's failed key searches. */
function rowText(r: StatusRow, sweptAt: string | null, snapshotAt: string | null, gaps: RunGaps, failedKeys: readonly string[]): string[] {
  const out = [`Status sweep as of ${sweptAtText(sweptAt)}: the facts below are as of then; the page's status lines above are read now.`];
  const lookups = lookupFailuresText(gaps.lookups);
  if (gaps.searches || lookups) {
    const what = [gaps.searches && clean(gaps.searches, 300), lookups].filter(Boolean).join("; ");
    const means = [gaps.searches ? "PRs that name a failed key but not the page were not searched." : "", lookups ? "A PR whose lookup failed has no state here." : ""].filter(Boolean).join(" ");
    out.push(`This sweep was a partial run: ${what}. ${means}`);
  }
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
  const lost = gaps.pageLost;
  if (r.prs.length || lost.length) out.push(prSummary(r.prs, lost.length));
  else out.push(gaps.lookups ? "PRs: none named by the page." : "PRs: none found by the sweep; this result does not record failed PR lookups, so the page may name PRs not listed.");
  const listed = prsForText(r.prs);
  const unmerged = listed.filter((p) => p.state !== "MERGED");
  for (const p of unmerged) out.push(prLine(p));
  // A failed lookup may be open: before the merges, which the cut takes first.
  for (const id of lost) out.push(`- ${clean(id, 80)}: named by the page, lookup failed, state unknown`);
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
  const swept = sweptRowFor(input.result, input.relPath);
  if (!swept) {
    out.push(`The stored sweep (as of ${sweptAtText(sweptAt)}) has no row for this page: it is not swept yet, so there are no PR, Jira or verdict facts.`);
    return boundStatusFacts(out.join("\n"));
  }
  const row = statusRow({ relPath: input.relPath, title: input.title }, cur, swept, input.ctx);
  const meta = (input.result as Obj).meta;
  const lookups = failedLookups(meta);
  const inRow = new Set(row.prs.map((p) => p.id));
  const named = lookups && lookups.size ? pagePrIds(input.text, input.prGrammar ?? null) : new Set<string>();
  const pageLost = lookups ? [...lookups.keys()].filter((id) => named.has(id) && !inRow.has(id)) : [];
  const gaps = { searches: isObj(meta) ? searchFailuresError(meta) : null, lookups, pageLost };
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
