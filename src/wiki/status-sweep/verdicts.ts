/**
 * The Status tab's verdicts (mimir plan `muninn-wiki-status-loop`, PR 3,
 * «Design» → «Verdicts»). Pure: one row in, its verdicts out.
 *
 * A row has two halves. The SWEPT half is the stored sweep result's row for the
 * page (up to a day old, shape: claude-skills `plan-status-sweep` SKILL.md «The
 * JSON contract»). The CURRENT half is read from the page file each time the
 * list is built: `plan_status`, `status_date`, the decoded `status_note`, the
 * content hash (`page-hash.ts`) and the whole file's hash a write is checked
 * against. Every verdict reads raw dates, statuses and flag fields, never a
 * flag's `text`: the sweep's own «after status_date» flags were built against
 * the date the page had when it was swept.
 *
 * {@link VERDICT_TABLE} is the plan's table, one entry per verdict, in its order:
 *
 * | Verdict | Reads | Hidden or off |
 * |---|---|---|
 * | Close the plan? | current status in-flight/blocked/ready; swept own keys (source `owns`/`strong`): at least one, every one done, none missing from the snapshot | Jira off |
 * | Jira task done | current status as above; swept: no own key, a `fallback` key, done | Jira off |
 * | A line is behind | rule L below | off unless the wiki is opted in; hidden once the content hash changed |
 * | Prod claim to check | swept `prod-claim` flags | off unless the wiki is opted in; hidden once the status note changed |
 * | Jira is behind | rule J below | Jira off |
 * | Facts moved | rule F below | — |
 * | PR not on the page | rule P below | Jira off; hidden once the content hash changed |
 * | Quiet | rule Q below | — |
 *
 * «Done» is «Ferdig», «Lukket» or «Produksjonsatt»; a key the snapshot lacks
 * has status `?`. A swept field a verdict needs that is missing or of another
 * type makes that verdict `unknown`, never «nothing behind». A plan with no
 * swept row is «not swept yet» and gets no verdict, Quiet included.
 *
 * A merged PR counts for an own key ({@link prCountsFor}, shared with the Copy
 * Jira comment): with one own key, every merged PR; with two or more, a PR whose
 * title names the key in full ({@link titleNamesKey}: its project in any case,
 * `-`, its number, no letter, digit or `_` on either side); a title naming no
 * own key counts for none, and a PR with no title «might» count for each.
 *
 * Rule J, «Jira is behind», checked in this order (first match decides):
 * 1. Jira off → off. 2. No Jira rows → unknown. 3. No own key → no.
 * 4. No PR list, or a merged PR with no merge day → unknown.
 * 5. Per own key: skip it when no merged PR counts or might count for it; its
 *    status missing or `?` → unknown for it; done → skip; no change day →
 *    unknown for it; changed before the newest PR that counts for it → behind;
 *    else changed before a PR that might count → unknown for it.
 * 6. Any key behind → yes; else any key unknown → unknown; else no.
 *
 * Rule F, «Facts moved»: 1. No PR list, or a merged PR with no merge day →
 * unknown. 2. Jira on: no Jira rows → unknown; an own key not `?` with no change
 * day → unknown. 3. The events: merge days, and (Jira on) own keys' change days
 * (`?` keys skipped). None → no, whatever the date. 4. No `status_date` →
 * unknown. 5. An event after `status_date` → yes; else no.
 *
 * Rule P, «PR not on the page»: 1. Jira off → off. 2. No Jira rows, or no
 * `untracked` list → unknown. 3. No own key → no. 4. A merged `untracked` PR
 * whose title carries an own key → (no content hash → unknown; hash changed →
 * hidden; else yes). 5. No flags list → unknown. 6. A `search-failed` flag for an
 * own key → unknown, naming the key. 7. Else no.
 *
 * Rule L, «A line is behind»: 1. The wiki not in `STATUS_LINE_BEHIND_WIKIS` →
 * off (the plan shows it only where a hand check found no false row). 2. No
 * flags list → unknown. 3. No `line-says` flag → no. 4. Either content hash
 * missing → unknown. 5. Hash changed → hidden. 6. Else yes, naming each line
 * `L<n> of the page as swept`, always: the content hash skips the status lines
 * and the blank, `#`-led, `-`-led and indented lines after them, so such lines
 * come and go with hash and values unchanged and the body moves; nothing the
 * sweep row keeps records the swept page's line layout.
 *
 * Rule Q, «Quiet»: 1. Current status not in-flight → no. 2. Another verdict yes
 * or hidden → no. 3. No `status_date` → unknown. 4. `status_date` 30 days old or
 * less (or in the future) → no. 5. Another verdict unknown → unknown, naming
 * it. 6. A failed lookup (rule U) → unknown. 7. Else yes. Off and no do not hold it back.
 *
 * Rule U, a failed lookup (`lookup-failures.ts`; a PR GitHub does not know is an answer, not a
 * failure). It turns only a «no» into unknown, naming the PR, where that PR could have made it a
 * yes. The PR's own lookup failed: «Facts moved», unless `status_date` is the sweep's day or later
 * (no merge the sweep could have seen is after it); «Jira is behind» with an own key not done; «A
 * line is behind» where it is on. The PR was read but its release lookup failed: «A line is behind»
 * where it is on and the row holds the PR; the first two read no release state. A PR whose row
 * tells whether it is in prod is no failed release lookup ({@link releaseUnknownPrs}). Either: «Prod
 * claim to check» where it is on and the swept note can name the PR ({@link noteNamesPr}). Whatever is on,
 * Quiet is never yes on such a row, nor does it read «nothing behind».
 *
 * Rule D, the current `status_date` (`statusDayOfPage`, `status-day.ts`: which
 * line it reads, then the value).
 */

import { prMentions } from "../live-facts.ts";
import { qualifyRepo, type PrGrammar } from "../pr-grammar.ts";
import { notCheckedPrs, releaseUnknownPrs } from "./lookup-failures.ts";
import { CLOSABLE_PLAN_STATUSES } from "./open-statuses.ts";

export const VERDICT_IDS = ["close-plan", "jira-done", "line-behind", "prod-claim", "jira-behind", "facts-moved", "pr-not-on-page", "quiet"] as const;
export type VerdictId = (typeof VERDICT_IDS)[number];

export const VERDICT_LABELS: Readonly<Record<VerdictId, string>> = {
  "close-plan": "Close the plan?",
  "jira-done": "Jira task done",
  "line-behind": "A line is behind",
  "prod-claim": "Prod claim to check",
  "jira-behind": "Jira is behind",
  "facts-moved": "Facts moved",
  "pr-not-on-page": "PR not on the page",
  quiet: "Quiet",
};

export interface Verdict {
  id: VerdictId;
  label: string;
  /** Why, from the raw fields: shown on demand. */
  reason: string;
}

/** The page as read now. A field the page lacks, or a page that could not be read, is null. */
export interface CurrentHalf {
  planStatus: string | null;
  statusDate: string | null;
  /** Decoded as the sweep decodes it (`decodedStatusNote`); null when absent. */
  statusNote: string | null;
  contentHash: string | null;
}

export interface VerdictContext {
  /** The wiki declares a Jira project (`.wiki-reader.json` `trackers`). */
  jiraOn: boolean;
  /** The wiki is listed in `STATUS_PROD_CLAIM_WIKIS`. */
  prodClaimOn: boolean;
  /** The wiki is listed in `STATUS_LINE_BEHIND_WIKIS`. */
  lineBehindOn: boolean;
  /** Today, YYYY-MM-DD (Europe/Oslo). */
  today: string;
  /** The sweep's `meta.checkedAt` (UTC, as merge days are); absent: the day it ran is not known. */
  sweptAt?: string | null;
  /** The wiki's `prGrammar`: how the status note's short PR forms resolve. */
  prGrammar?: PrGrammar | null;
}

export interface RowVerdicts {
  swept: boolean;
  verdicts: Verdict[];
  /** Verdicts a missing or unknown swept field kept from deciding. */
  unknown: Verdict[];
  /** PRs (`owner/repo#n`) whose lookup failed in the sweep: the row is not checked against them. */
  notChecked: string[];
  /** PRs the sweep read whose release lookup failed: whether they are in prod is not known. */
  releaseUnknown: string[];
  /** The content hash differs from the swept one: page-text verdicts are hidden. */
  pageChanged: boolean;
  /** The status note differs from the swept one, on a wiki with the prod claim on: that verdict is hidden. */
  noteChanged: boolean;
}

type Decision = { kind: "yes"; reason: string } | { kind: "no" } | { kind: "unknown"; reason: string } | { kind: "off" } | { kind: "hidden"; by: "page" | "note" };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

export const DONE_STATUSES: ReadonlySet<string> = new Set(["Ferdig", "Lukket", "Produksjonsatt"]);
/** The statuses Close and Jira task done may fire on (never `proposed`). */
const CLOSABLE = CLOSABLE_PLAN_STATUSES;
/** The Jira row sources that are own keys to muninn; `fallback` and `mention` are not. */
export const OWN_SOURCES: ReadonlySet<string> = new Set(["owns", "strong"]);
/** A key the Jira snapshot does not hold. */
const NOT_IN_SNAPSHOT = "?";
export const QUIET_AFTER_DAYS = 30;

const day = (iso: string | null): string | null => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);
const shortPr = (repo: string, n: number | string) => `${repo.split("/").pop()}#${n}`;
/** `owner/repo#n` as `repo#n`. */
export const shortPrId = (id: string) => id.replace(/^[^#]*\//, "");

interface JiraRow {
  key: string;
  source: string;
  status: string | null;
  changed: string | null;
}
interface MergedPr {
  id: string;
  mergedDay: string;
  title: string | null;
}

/** The swept Jira rows, or null when the field is missing or not a list of keyed rows. */
function jiraRows(swept: Obj): JiraRow[] | null {
  if (!Array.isArray(swept.jira)) return null;
  const out: JiraRow[] = [];
  for (const r of swept.jira) {
    if (!isObj(r) || !str(r.key) || !str(r.source)) return null;
    out.push({ key: r.key as string, source: r.source as string, status: str(r.status), changed: day(str(r.updated)) });
  }
  return out;
}

/** The swept merged PRs, or a reason they cannot be read. */
function mergedPrs(swept: Obj): MergedPr[] | { unknown: string } {
  if (!Array.isArray(swept.prs)) return { unknown: "the sweep kept no PR list" };
  const out: MergedPr[] = [];
  for (const p of swept.prs) {
    if (!isObj(p) || p.state !== "MERGED") continue;
    const id = str(p.repo) && (typeof p.number === "number" || typeof p.number === "string") ? shortPr(p.repo as string, p.number as number) : "a PR";
    const d = day(str(p.mergedAt));
    if (!d) return { unknown: `${id} is merged with no merge day` };
    out.push({ id, mergedDay: d, title: str(p.title) });
  }
  return out;
}

const ownRows = (rows: JiraRow[]) => rows.filter((r) => OWN_SOURCES.has(r.source));
const statusWords = (r: JiraRow) => `${r.key} «${r.status}»`;

/** `titleCarriesKey` (sweep-lib.ts): the key's number as a whole number in the title. «PR not on the page» only, whose hits the sweep's key search already chose. */
export function titleCarriesKey(title: string, key: string): boolean {
  const n = key.match(/-(\d+)$/)?.[1];
  return !!n && new RegExp(`(?<![0-9A-Za-z_])${n}(?![0-9A-Za-z_])`).test(title);
}

/** The title names `key` in full: the project in any case, `-`, the number, with the sweep's `keyRe` edges. A key of another shape is named by no title. */
export function titleNamesKey(title: string, key: string): boolean {
  const m = key.match(/^([A-Za-z][A-Za-z0-9]*)-([0-9]+)$/);
  return !!m && new RegExp(`(?<![A-Za-z0-9_])${m[1]}-${m[2]}(?![A-Za-z0-9_])`, "i").test(title);
}

/** Does a merged PR count for own key `key`, of `ownCount` own keys? The header's attribution rule. */
export function prCountsFor(title: string | null, key: string, ownCount: number): "yes" | "no" | "maybe" {
  if (ownCount === 1) return "yes";
  if (title === null) return "maybe";
  return titleNamesKey(title, key) ? "yes" : "no";
}

/** The swept flags of one kind, or null when the field is missing. */
function flagsOf(swept: Obj, kind: string): Obj[] | null {
  if (!Array.isArray(swept.flags)) return null;
  return swept.flags.filter((f): f is Obj => isObj(f) && f.kind === kind);
}

/** Has the page text changed since the sweep? null when either hash is missing. */
function pageChanged(swept: Obj, cur: CurrentHalf): boolean | null {
  const before = str(swept.contentHash);
  if (!before || !cur.contentHash) return null;
  return before !== cur.contentHash;
}

interface DecideInput {
  swept: Obj;
  cur: CurrentHalf;
  ctx: VerdictContext;
}

function closeRule(want: "own" | "fallback") {
  return ({ swept, cur, ctx }: DecideInput): Decision => {
    if (!ctx.jiraOn) return { kind: "off" };
    if (!cur.planStatus) return { kind: "unknown", reason: "the page's plan_status could not be read" };
    if (!CLOSABLE.has(cur.planStatus)) return { kind: "no" };
    const rows = jiraRows(swept);
    if (!rows) return { kind: "unknown", reason: "the sweep kept no Jira rows" };
    const own = ownRows(rows);
    const keys = want === "own" ? own : own.length ? [] : rows.filter((r) => r.source === "fallback");
    if (!keys.length) return { kind: "no" };
    const unread = keys.find((r) => r.status === null);
    if (unread) return { kind: "unknown", reason: `${unread.key} has no status in the sweep` };
    if (keys.some((r) => r.status === NOT_IN_SNAPSHOT)) return { kind: "no" };
    if (!keys.every((r) => DONE_STATUSES.has(r.status!))) return { kind: "no" };
    const words = keys.map(statusWords).join(", ");
    return want === "own"
      ? { kind: "yes", reason: `${words} in Jira, and the plan is ${cur.planStatus}` }
      : { kind: "yes", reason: `${words} in Jira: the page names no key of its own, and this is its most-mentioned key` };
  };
}

const SAYS: Record<string, string> = { open: "open", merged: "merged", "not-in-prod": "not in prod" };

/** The plan's table, in its order. Quiet reads the others' answers and is decided last. */
export const VERDICT_TABLE: Readonly<Record<Exclude<VerdictId, "quiet">, (i: DecideInput) => Decision>> = {
  "close-plan": closeRule("own"),
  "jira-done": closeRule("fallback"),
  "line-behind": ({ swept, cur, ctx }) => {
    if (!ctx.lineBehindOn) return { kind: "off" };
    const flags = flagsOf(swept, "line-says");
    if (!flags) return { kind: "unknown", reason: "the sweep kept no flags" };
    if (!flags.length) return { kind: "no" };
    const changed = pageChanged(swept, cur);
    if (changed === null) return { kind: "unknown", reason: "no content hash to tell whether the page changed since the sweep" };
    if (changed) return { kind: "hidden", by: "page" };
    const parts = flags.map((f) => {
      const pr = str(f.pr);
      const says = SAYS[str(f.says) ?? ""] ?? str(f.says) ?? "?";
      const where = typeof f.line !== "number" ? "a line" : `L${f.line} of the page as swept`;
      return `${where} says ${pr ? `${shortPrId(pr)} is ` : ""}«${says}»`;
    });
    return { kind: "yes", reason: `${parts.join("; ")}, which its PR state contradicts` };
  },
  "prod-claim": ({ swept, cur, ctx }) => {
    if (!ctx.prodClaimOn) return { kind: "off" };
    const flags = flagsOf(swept, "prod-claim");
    if (!flags) return { kind: "unknown", reason: "the sweep kept no flags" };
    if (!flags.length) return { kind: "no" };
    const before = str(swept.status_note);
    if (before === null) return { kind: "unknown", reason: "the sweep kept no status note" };
    if ((cur.statusNote ?? "") !== before) return { kind: "hidden", by: "note" };
    // The claim's PR is read from the flag alone: it can be a PR prs[] does not hold (a note-only PR).
    const prs = flags.map((f) => str(f.pr)).filter((p): p is string => !!p).map(shortPrId);
    return { kind: "yes", reason: `the status note says ${prs.join(", ") || "a PR"} is «${str(flags[0]!.says) ?? "in prod"}», and no published release holds it` };
  },
  "jira-behind": ({ swept, ctx }) => {
    if (!ctx.jiraOn) return { kind: "off" };
    const rows = jiraRows(swept);
    if (!rows) return { kind: "unknown", reason: "the sweep kept no Jira rows" };
    const own = ownRows(rows);
    if (!own.length) return { kind: "no" };
    const merged = mergedPrs(swept);
    if ("unknown" in merged) return { kind: "unknown", reason: merged.unknown };
    let unknown: string | null = null;
    const behind: string[] = [];
    for (const r of own) {
      const counts = (p: MergedPr) => prCountsFor(p.title, r.key, own.length);
      const mine = merged.filter((p) => counts(p) === "yes");
      const maybe = merged.filter((p) => counts(p) === "maybe");
      if (!mine.length && !maybe.length) continue;
      if (r.status === null || r.status === NOT_IN_SNAPSHOT) {
        unknown ??= `${r.key} ${r.status === null ? "has no status in the sweep" : "is not in the Jira snapshot"}`;
        continue;
      }
      if (DONE_STATUSES.has(r.status)) continue;
      if (!r.changed) {
        unknown ??= `${r.key} has no last-changed day`;
        continue;
      }
      const newest = mine.reduce<MergedPr | null>((a, b) => (!a || b.mergedDay > a.mergedDay ? b : a), null);
      const untitled = maybe.find((p) => r.changed! < p.mergedDay);
      if (newest && r.changed < newest.mergedDay) behind.push(`${statusWords(r)} last changed ${r.changed}, before ${newest.id} merged ${newest.mergedDay}`);
      else if (untitled) unknown ??= `${untitled.id} has no title to tell which own key it is for`;
    }
    if (behind.length) return { kind: "yes", reason: behind.join("; ") };
    return unknown ? { kind: "unknown", reason: unknown } : { kind: "no" };
  },
  "facts-moved": ({ swept, cur, ctx }) => {
    const merged = mergedPrs(swept);
    if ("unknown" in merged) return { kind: "unknown", reason: merged.unknown };
    const events = merged.map((p) => ({ day: p.mergedDay, what: `${p.id} merged ${p.mergedDay}` }));
    if (ctx.jiraOn) {
      const rows = jiraRows(swept);
      if (!rows) return { kind: "unknown", reason: "the sweep kept no Jira rows" };
      for (const r of ownRows(rows)) {
        if (r.status === NOT_IN_SNAPSHOT) continue;
        if (!r.changed) return { kind: "unknown", reason: `${r.key} has no last-changed day` };
        events.push({ day: r.changed, what: `${r.key} changed ${r.changed}` });
      }
    }
    if (!events.length) return { kind: "no" };
    if (!cur.statusDate) return { kind: "unknown", reason: `the page has no status_date to compare ${events[0]!.what} with` };
    const after = events.filter((e) => e.day > cur.statusDate!).map((e) => e.what);
    if (!after.length) return { kind: "no" };
    const shown = after.slice(0, 3).join(", ") + (after.length > 3 ? ` and ${after.length - 3} more` : "");
    return { kind: "yes", reason: `${shown}, after status_date ${cur.statusDate}` };
  },
  "pr-not-on-page": ({ swept, cur, ctx }) => {
    if (!ctx.jiraOn) return { kind: "off" };
    const rows = jiraRows(swept);
    if (!rows) return { kind: "unknown", reason: "the sweep kept no Jira rows" };
    if (!Array.isArray(swept.untracked)) return { kind: "unknown", reason: "the sweep kept no list of PRs off the page" };
    const own = ownRows(rows);
    if (!own.length) return { kind: "no" };
    const hits: string[] = [];
    for (const u of swept.untracked) {
      if (!isObj(u) || String(u.state ?? "").toLowerCase() !== "merged") continue;
      const title = str(u.title) ?? "";
      const key = own.find((r) => titleCarriesKey(title, r.key));
      if (key && str(u.repo)) hits.push(`${shortPr(u.repo as string, u.number as number)} names ${key.key}`);
    }
    if (!hits.length) {
      const failedFlags = flagsOf(swept, "search-failed");
      if (!failedFlags) return { kind: "unknown", reason: "the sweep kept no flags" };
      const failed = own.filter((r) => failedFlags.some((f) => f.key === r.key)).map((r) => r.key);
      return failed.length ? { kind: "unknown", reason: `the PR search for ${failed.join(", ")} failed` } : { kind: "no" };
    }
    const changed = pageChanged(swept, cur);
    if (changed === null) return { kind: "unknown", reason: "no content hash to tell whether the page changed since the sweep" };
    if (changed) return { kind: "hidden", by: "page" };
    return { kind: "yes", reason: `merged ${hits.join("; ")}, and the page does not name it` };
  },
};

/** Whole days from `from` to `to` (both YYYY-MM-DD), or null. */
export function daysBetween(from: string, to: string): number | null {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86_400_000) : null;
}

/** Rule Q. `others`: every other verdict's answer; `gap`: rule U's failed lookups in words, or null. */
function quiet(cur: CurrentHalf, ctx: VerdictContext, others: ReadonlyMap<VerdictId, Decision>, gap: string | null): Decision {
  if (cur.planStatus !== "in-flight") return { kind: "no" };
  const all = [...others.values()];
  if (all.some((d) => d.kind === "yes" || d.kind === "hidden")) return { kind: "no" };
  if (!cur.statusDate) return { kind: "unknown", reason: "the page has no status_date" };
  const age = daysBetween(cur.statusDate, ctx.today);
  if (age === null || age <= QUIET_AFTER_DAYS) return { kind: "no" };
  const waiting = [...others].filter(([, d]) => d.kind === "unknown").map(([id]) => VERDICT_LABELS[id]);
  if (waiting.length) return { kind: "unknown", reason: `status_date ${cur.statusDate} is ${age} days old, but ${waiting.join(", ")} could not be told` };
  if (gap) return { kind: "unknown", reason: `status_date ${cur.statusDate} is ${age} days old, but ${gap}` };
  return { kind: "yes", reason: `in-flight, status_date ${cur.statusDate} is ${age} days old, and nothing else moved` };
}

/** The failed lookups in words, or null when there is none. */
export function failedWords(notChecked: readonly string[], releaseUnknown: readonly string[]): string | null {
  const shown = (ids: readonly string[]) => ids.slice(0, 3).map(shortPrId).join(", ") + (ids.length > 3 ? ` and ${ids.length - 3} more` : "");
  const one = notChecked.length === 1;
  const parts = [
    notChecked.length && `the ${one ? "lookup" : "lookups"} of ${shown(notChecked)} failed, so ${one ? "its" : "their"} state is not known`,
    releaseUnknown.length && `the release lookup of ${shown(releaseUnknown)} failed, so whether ${releaseUnknown.length === 1 ? "it is" : "they are"} in prod is not known`,
  ].filter(Boolean);
  return parts.length ? parts.join("; ") : null;
}

/**
 * Can the status note name PR `id` (`owner/repo#n`)? Every number `n` in it can, unless it is written
 * with another repo as the sweep's reader (`prRefs`) reads one: a pull URL, `owner/repo#n`, or before
 * `#n` an alias or a lowercase hyphenated name. Any other word (`PR-en`, `TEST-9`, `nr.`) names no
 * repo. Short forms are read here, not by `prMentions`: that one skips a one-digit `lib #7`.
 */
function noteNamesPr(note: string, id: string, grammar: PrGrammar | null): boolean {
  const [repo, n] = id.toLowerCase().split("#") as [string, string];
  const read = prMentions(note, null, null);
  if (read.some((m) => m.id.toLowerCase() === id.toLowerCase())) return true;
  for (const m of note.matchAll(/(?:(?<![\w/.-])([a-z]\w*(?:-\w+)*)\s?(?:PR\s)?)?(?:#|\/pull\/)(\d+)/g)) {
    const end = m.index + m[0].length;
    if (m[2] !== n || read.some((r) => r.start < end && r.end >= end)) continue;
    const word = m[1] ?? "";
    const named = grammar && Object.hasOwn(grammar.aliases, word) ? grammar.aliases[word]! : word.includes("-") ? word : null;
    if (!named || qualifyRepo(grammar?.owner ?? repo.split("/")[0]!, named)!.toLowerCase() === repo) return true;
  }
  return false;
}

/** Rule U, for a verdict that decided «no» (so it is on): the unknown a failed lookup makes of it, or null. */
function uncheckedNo(id: VerdictId, { swept, cur, ctx }: DecideInput, notChecked: readonly string[], releaseUnknown: readonly string[]): Decision | null {
  if (id === "prod-claim") {
    const note = str(swept.status_note) ?? "";
    const claimed = [...notChecked, ...releaseUnknown].filter((p) => noteNamesPr(note, p, ctx.prGrammar ?? null));
    if (!claimed.length) return null;
    return { kind: "unknown", reason: `the status note names ${claimed.map(shortPrId).join(", ")}, whose lookup failed` };
  }
  let reason: string | null = null;
  if (id === "line-behind") {
    const held = new Set((Array.isArray(swept.prs) ? swept.prs : []).filter(isObj).map((p) => `${p.repo}#${p.number}`));
    reason = failedWords(notChecked, releaseUnknown.filter((p) => held.has(p)));
  } else if (id === "facts-moved") {
    const sweptDay = day(ctx.sweptAt ?? null);
    if (!cur.statusDate || !sweptDay || cur.statusDate < sweptDay) reason = failedWords(notChecked, []);
  } else if (id === "jira-behind" && ownRows(jiraRows(swept) ?? []).some((r) => !DONE_STATUSES.has(r.status ?? ""))) reason = failedWords(notChecked, []);
  return reason ? { kind: "unknown", reason } : null;
}

/** One row's verdicts. `swept` is the stored sweep result's row for the page, or null when the page was not swept. */
export function planVerdicts(swept: unknown, cur: CurrentHalf, ctx: VerdictContext): RowVerdicts {
  if (!isObj(swept)) return { swept: false, verdicts: [], unknown: [], notChecked: [], releaseUnknown: [], pageChanged: false, noteChanged: false };
  const verdicts: Verdict[] = [];
  const unknown: Verdict[] = [];
  const take = (id: VerdictId, d: Decision) => {
    if (d.kind === "yes") verdicts.push({ id, label: VERDICT_LABELS[id], reason: d.reason });
    else if (d.kind === "unknown") unknown.push({ id, label: VERDICT_LABELS[id], reason: d.reason });
  };
  const others = new Map<VerdictId, Decision>();
  const notChecked = notCheckedPrs(swept);
  const releaseUnknown = releaseUnknownPrs(swept);
  for (const id of VERDICT_IDS) {
    if (id === "quiet") continue;
    const input = { swept, cur, ctx };
    const d = VERDICT_TABLE[id](input);
    others.set(id, (d.kind === "no" ? uncheckedNo(id, input, notChecked, releaseUnknown) : null) ?? d);
  }
  for (const [id, d] of others) take(id, d);
  take("quiet", quiet(cur, ctx, others, failedWords(notChecked, releaseUnknown)));
  const before = str(swept.status_note);
  return {
    swept: true,
    verdicts,
    unknown,
    notChecked,
    releaseUnknown,
    pageChanged: pageChanged(swept, cur) === true,
    // Only the prod claim reads the note, so a changed note is news only where that verdict is on.
    noteChanged: ctx.prodClaimOn && before !== null && (cur.statusNote ?? "") !== before,
  };
}
