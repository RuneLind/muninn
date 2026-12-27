/**
 * FAMILIES and MONTHS — the rail's second grouping layer, behind the head's
 * `group families` toggle. Pure and dependency-free (the `wiki-filter.ts`
 * discipline): the rule is a function of the listing's `relPath`s, the pairing
 * the store already made, and the wiki's own project names.
 *
 * ⚠️ **This module must never import `src/wiki/store.ts`.** It is bundled into
 * the browser through `wiki-browser.ts`, and a `store.ts` import pulls `node:os`
 * in through `lockfile.ts`: the build fails and the memoized bundle accessor then
 * serves `/wiki` no client script at all. `wiki-filter.ts` says the same thing
 * about itself, for the same measured reason.
 *
 * Why a NAME heuristic. A slate of work is written as one stem prefix
 * (`alpha-beta-one`, `alpha-beta-two`, …) and the rail lists every piece of it
 * as a peer row, so ten rows of finished work sit between the two pages the
 * reader is actually moving between. The exact signal is which sessions wrote
 * which pages (layer 3 of the plan), which the listing does not carry yet; a
 * name prefix is what the listing has today, and the toggle is off by default,
 * so a weak family costs one click and never a lost page.
 *
 * `buildRail` (`wiki-recents.ts`) ARRANGES these groups; it does not compute
 * them — the same split `activity` already has, so the rail stays one enumerable
 * arrangement rule and the grouping stays testable without a rail.
 */

import {
  STATUS_ORDER,
  isMetaPage,
  isRecencySort,
  localDay,
  pageDateSignal,
  pageFolder,
  pageWorkState,
  pageStemOf,
  recencyKeyFor,
  recencyKindFor,
  workedShownSignal,
  workedSignal,
  workedSortSignal,
  type WikiListing,
  type WorkedTouch,
  type WikiRecencyFields,
  type WikiSortMode,
} from "./wiki-filter.ts";
import { normalizeRel } from "./wiki-nav.ts";

/** How many PARENT rows a prefix needs before it is a family. Two pages are a
 *  coincidence of naming; three are a slate. */
export const FAMILY_MIN = 3;
/**
 * The most members a family may hold — and the one rule that separates a slate
 * from a FOLDER. A subsystem prefix (`alpha-wiki-*`, 16 pages on the wiki this
 * was measured against) is not one piece of work, and folding it reproduces the
 * folder select one level down while hiding every page the reader came for.
 *
 * Judged on the prefix's TOTAL member count — parents plus the superseded
 * children counted with them — so a slate does not start folding because some
 * of it was retired.
 */
export const FAMILY_MAX = 12;

/**
 * The folder facet whose rows fold by MONTH instead of by family. An archive is
 * a time series: its pages are named for the day they were written and almost
 * never share a stem prefix, so the family rule finds nothing and the month is
 * the grouping that means something.
 *
 * A folder name rather than a wiki-declared field, deliberately: the reader
 * ontology (`.wiki-reader.json`) has no "this folder is a time series" concept
 * and inventing one for a single boolean is a schema change no wiki asked for.
 * A wiki with no `archive/` folder simply never reaches this branch.
 */
export const MONTH_FOLDER = "archive";

/**
 * The toggle's own key in the folds store (`muninn.wiki.folds.v1:<wiki>`), a
 * third spelling in that flat namespace beside a parent's relPath and the
 * `section:` sentinel — which is exactly what the store's key-space note said
 * PR 2 would add, so nothing about the store, the toggle or the parse changes.
 *
 * Presence means ON: grouping is OFF by default, and the stored list is the
 * exceptions, the same settlement every other fold key makes.
 */
export const GROUP_FAMILIES_TOGGLE_KEY = "toggle:families";

/**
 * The second spelling a GROUP key can take in the folds store: `closed:<key>`.
 *
 * The store holds the reader's exceptions, and a group has two possible
 * defaults — closed for every family and every month but one, open for the
 * newest month that renders. One key cannot carry both without changing meaning
 * when the default moves, which is exactly what the first cut did: the newest
 * month's key meant CLOSED, so the day a new month landed (or a facet filtered
 * the newest away) the reader's deliberate close silently became an open.
 *
 * So each spelling means ONE thing forever: `month:2026-09` is OPEN,
 * `closed:month:2026-09` is CLOSED, and a key of the spelling that does not
 * match the group's current default is ignored rather than reinterpreted. The
 * `closed:` form is only ever WRITTEN for the group that defaults open — the
 * painter puts that spelling in its `data-fold-key`, so the one generic toggle
 * handler flips the right key with no branch of its own.
 */
export const CLOSED_FOLD_PREFIX = "closed:";

/** The CLOSED spelling of a group's fold key. */
export function closedFoldKey(key: string): string {
  return CLOSED_FOLD_PREFIX + key;
}

/** The word a page carrying no `plan_status` counts under in a family roll-up.
 *  Not "other" (which reads as another status) and not "unknown" (which reads as
 *  a failure): the page simply never declared one, which is true of most pages
 *  on most wikis. */
export const NO_STATUS_WORD = "unmarked";

export type RailGroupKind = "family" | "month" | "series";

/**
 * One group the rail may fold. Built here, arranged by `buildRail`.
 */
export interface RailGroup {
  kind: RailGroupKind;
  /**
   * The fold key, in the folds store's flat namespace: `family:<folder>/<prefix>`,
   * `month:<YYYY-MM>` or `series:<key>`.
   *
   * The FOLDER rides the family key although the plan wrote `family:<prefix>`:
   * families are scoped to one folder, so two folders can hold a family of the
   * same prefix at once (they do on the wiki this was measured against), and a
   * bare-prefix key would make one reader's click open both.
   */
  key: string;
  /** What the group's row says: `alpha-beta-*`, the month as `YYYY-MM`, or a
   *  series' `series_label:` (its key when no member carries one). */
  label: string;
  /**
   * The rows this group folds.
   *
   * A family's and a month's are in the order the caller's sort gave them, so
   * the reader's own sort decides what the fold opens into. A SERIES is always
   * newest-first by {@link workedDateSignal}, whatever the sort: the fold is a
   * timeline of one piece of work and "where do I go now" is its first row —
   * re-ordering it by backlink count or title would answer a different question
   * from the one the `▸` and the reader header answer.
   *
   * ⚠️ That key falls back per page, so a series' fold order is worked-first in
   * EVERY sort mode whenever the ledger memo is warm — and unchanged from
   * {@link seriesDateMs}'s day for a wiki the ledger has nothing for. Two
   * instances reading one wiki, one warm and one cold, can therefore open the
   * same fold in two orders under "Recently updated". Accepted: the alternative
   * is a fold whose order depends on a sort the fold does not show.
   */
  members: WikiListing[];
  /**
   * Rule-4 children (`pairedBy: "superseded"`) whose SUCCESSOR is a member of
   * this family. They render inside the family body, under that successor — one
   * indent further in, which is where the store's one-level-deep invariant puts
   * them — and count toward the roll-up and toward the cap. Always empty for a
   * month.
   *
   * The successor decides membership, not the child's own name: a retired page
   * whose successor sits in another folder (or in another family) is a piece of
   * THAT work, and counting it here would put one page in two slates while it
   * renders in neither's body.
   */
  supersededChildren: WikiListing[];
  /**
   * SERIES only: how many members the series holds in the WHOLE listing, before
   * any facet narrowed it. The row says `N of M shown` when this exceeds what is
   * on screen, so a reader under a folder facet is told the series continues
   * elsewhere rather than being shown a fold that silently lost half its
   * members. Absent on a family or a month, whose members are a fact about the
   * filtered set by construction.
   */
  total?: number;
  /**
   * SERIES only: the normalized relPath of the NEWEST PLAN in the series — the
   * one row that earns the `▸` glyph. Computed over every member in the whole
   * listing, not the filtered set: "which plan do I continue at" is a fact about
   * the work, and a facet must not move the marker onto a different page.
   *
   * Absent when no member carries a `plan_status` — a series of blogs and
   * archive pages has no latest plan, and marking one would invent a claim.
   * A culled plan is skipped too ({@link seriesContinuePlan}).
   */
  latestRel?: string;
  /** SERIES only: the state the «Earlier work» shelf draws ({@link seriesState}),
   *  over every member in the whole listing. */
  state?: SeriesState;
}

/** A series' state (D3 in plan `muninn-wiki-rail-earlier-work`). `parked` is a
 *  proposed series whose newest proposed plan nobody worked on for
 *  {@link SERIES_PARKED_DAYS} days; the shelf says «parked?». */
export type SeriesStateKind = "in-flight" | "blocked" | "proposed" | "parked" | "done";

export interface SeriesState {
  kind: SeriesStateKind;
  /** How many plans are proposed (or ready); the «N proposed» word. */
  proposed: number;
  /** The ✋ count summed over the members (`movesYou`). */
  moves: number;
  /** The page line two reads (D4): the newest open plan, else the newest
   *  plan, else the newest member. */
  head?: WikiListing;
  /** The newest member's {@link workedDateSignal} day, 0 when none dates. */
  newestMs: number;
}

/** D3: a proposed series is «parked?» past this many days without work. */
export const SERIES_PARKED_DAYS = 60;

/** Plan statuses that leave a series open. `ready` sits with `proposed`: not
 *  started, not done. Any other status (shipped, superseded, abandoned, a
 *  word nobody defined) counts as done, as does no status. */
const SERIES_OPEN_STATUSES: readonly string[] = ["in-flight", "blocked", "parked", "proposed", "ready"];

/**
 * A series' state from every member's `plan_status` (D3): in flight if any plan
 * is; else blocked if any is blocked or parked; else proposed if any is
 * proposed or ready, and parked when the newest of those was last worked on
 * more than {@link SERIES_PARKED_DAYS} days before `now`; else done. Pure:
 * order-independent, one clock passed in.
 *
 * `lastWorkMs`: the day «parked» is dated by in place of the members' own
 * times, for a listing whose times are a mirror's upload times (an earlier
 * entry's `lastWork` in the pod's slim effort file; 0 when it has none).
 */
export function seriesState(members: readonly WikiListing[], now: number, lastWorkMs?: number): SeriesState {
  const sorted = [...members].sort((a, b) => byWorkedDateDesc(a, b, now));
  const has = (...s: string[]) => sorted.some((m) => !!m.plan_status && s.includes(m.plan_status));
  const proposedPlans = sorted.filter((m) => m.plan_status === "proposed" || m.plan_status === "ready");
  let kind: SeriesStateKind = "done";
  if (has("in-flight")) kind = "in-flight";
  else if (has("blocked", "parked")) kind = "blocked";
  else if (proposedPlans.length) {
    const newest = lastWorkMs ?? workedDateSignal(proposedPlans[0]!, now).ms;
    kind = now - newest > SERIES_PARKED_DAYS * 86_400_000 ? "parked" : "proposed";
  }
  const head =
    sorted.find((m) => !!m.plan_status && SERIES_OPEN_STATUSES.includes(m.plan_status)) ??
    sorted.find((m) => !!m.plan_status) ??
    sorted[0];
  return {
    kind,
    proposed: proposedPlans.length,
    moves: sorted.reduce((n, m) => n + (m.movesYou ?? 0), 0),
    ...(head ? { head } : {}),
    newestMs: sorted.length ? workedDateSignal(sorted[0]!, now).ms : 0,
  };
}

/** D4: an open end is a series in flight, blocked or proposed, or one with a
 *  ✋ where the rail shows ✋ (`personal`). A parked series is finished. */
export function isSeriesOpenEnd(state: SeriesState, personal: boolean): boolean {
  return state.kind === "in-flight" || state.kind === "blocked" || state.kind === "proposed" || (personal && state.moves > 0);
}

/** The state word the shelf draws (D4, D5). */
export function seriesStateWord(state: SeriesState): string {
  switch (state.kind) {
    case "in-flight":
      return "in flight";
    case "proposed":
      return `${state.proposed} proposed`;
    case "parked":
      return "parked?";
    default:
      return state.kind;
  }
}

/** The fold key for a family in one folder. */
export function familyFoldKey(folder: string, prefix: string): string {
  return "family:" + (folder ? folder + "/" : "") + prefix;
}

/** The fold key for one `YYYY-MM`. */
export function monthFoldKey(month: string): string {
  return "month:" + month;
}

/**
 * The authored `series:` slug on a page — trimmed, and `""` for a page in no
 * series. The ONE reader of that field, so the trim cannot drift between the
 * grouping, the membership helper, the reader header and the lint's series
 * checks (which read it off the server's `WikiPageMeta`, hence the structural
 * parameter).
 */
export function seriesKeyOf(p: Pick<WikiListing, "series">): string {
  return (p.series || "").trim();
}

/**
 * The fold key for one series — `series:<key>` with the key TRIMMED AND
 * LOWER-CASED.
 *
 * The folds store compares its keys through `normalizeRel`, which lower-cases,
 * so a key that kept its case minted a fold key the store could not tell from
 * another spelling's: `Alpha` and `alpha` produced two groups whose `data-fold-key`
 * was the same string, the second registration overwrote the first, one series'
 * pages vanished from the rail and the other's rendered twice. Folding the case
 * HERE (and in {@link groupSeries}, which groups on the same fold) is what makes
 * one key one series. Reporting the two spellings is the wiki linter's job — it
 * reads the index, not the rail, so nothing is hidden by merging them here.
 */
export function seriesFoldKey(key: string): string {
  return "series:" + key.trim().toLowerCase();
}

/**
 * The key {@link seriesMembersByFoldKey} files a series under — trimmed and
 * lower-cased, and **without** {@link seriesFoldKey}'s `series:` prefix.
 *
 * Two keys, one fold, and the difference is what they are keys INTO:
 * `seriesFoldKey` writes into the folds STORE, whose namespace is flat and
 * shared with `family:`/`month:`/`section:` keys, so it needs the prefix; this
 * one keys a census map that holds nothing else. Spelled once because a caller
 * that looked a series up with the prefixed form got `undefined` and silently
 * fell back — measured on the lint's 8.3(c) rule, which then wrote the wrong
 * spelling of the key.
 */
export function seriesCensusKey(key: string): string {
  return key.trim().toLowerCase();
}

/**
 * The spelling a WRITER puts on disk for `wanted` — the one an existing member
 * already uses whenever the two fold together, else `wanted`'s own trimmed form.
 *
 * The editor's counterpart to {@link seriesCensusKey}. The rail folds `Alpha`
 * and `alpha` into one series, so a reader joining "alpha" from the menu of an
 * existing `Alpha` must not write the second spelling: the fold would be
 * unchanged and the wiki linter's 8.3(a) would then report a variant the reader
 * never chose. Only the WRITE normalizes — the store keeps whatever is on disk,
 * which is what leaves the lint something to report on a wiki edited by hand.
 *
 * First match in listing order wins, which is deterministic for one listing and
 * only reachable when a wiki ALREADY holds two spellings — exactly the state the
 * lint exists to clear.
 */
export function normalizeSeriesKey<T extends Pick<WikiListing, "series">>(
  all: readonly T[],
  wanted: string,
): string {
  const key = wanted.trim();
  if (!key) return "";
  const fold = seriesCensusKey(key);
  for (const p of all) {
    const existing = seriesKeyOf(p);
    if (existing && seriesCensusKey(existing) === fold) return existing;
  }
  return key;
}

/**
 * The word a SERIES roll-up counts a member under when it declares no
 * `plan_status` — its folder, for the two folders that mean something.
 *
 * A series spans folders by definition (that is the whole reason it is not a
 * family), so `2 in-flight · 3 unmarked` would report the blog and the archive
 * report as the same nothing. `1 in-flight · 1 shipped · 1 blog` is the sentence
 * the fold exists to say.
 *
 * Deliberately SERIES-only: a family lives in one folder, so the word would be
 * the same on every member and say nothing, and changing its roll-up would move
 * a number the family rules are measured against.
 */
function seriesStatusWord(p: WikiListing): string {
  if (p.plan_status) return p.plan_status;
  const folder = pageFolder(p).toLowerCase();
  if (folder === "blogs") return "blog";
  if (folder === "archive") return "archive";
  return NO_STATUS_WORD;
}

/** `YYYY-MM-DD` at UTC midnight, or `null` for anything that is not that exact
 *  shape. The store validates `status_date` to a real calendar day, so this only
 *  has to parse it. */
function calendarDayMs(day: string | undefined): number | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms = Date.parse(day + "T00:00:00Z");
  return Number.isFinite(ms) ? ms : null;
}

/** How much a series date is WORTH when two members land on the same day: an
 *  authored `status_date` outranks a git touch, which outranks an mtime. Only
 *  the order matters; the numbers are the rungs of the fallback chain. */
export const SERIES_DATE_RANK = { asserted: 3, git: 2, mtime: 1, none: 0 } as const;

/**
 * The fields {@link seriesDateSignal} reads — a structural subset rather than
 * `WikiListing`, so the SERVER's `WikiPageMeta` satisfies it too. `Related work`
 * (`src/wiki/related.ts`) orders its rows by this same signal, computed on the
 * single-page route: two surfaces that both claim to show the newest page of a
 * piece of work must not disagree about which one that is, and the way they end
 * up disagreeing is a second spelling of the fallback chain.
 */
export type PageDateFields = Pick<WikiListing, "status_date" | "gitTouchedMs" | "mtimeMs">;

/** A member's series date, as the three things the rail and the reader header
 *  both need: the day it sorts on, the day it PRINTS, and which rung of the
 *  fallback chain that came from. */
export interface SeriesDateSignal {
  /** The day at UTC midnight — the sort key. `0` when the page carries no date
   *  signal at all. */
  ms: number;
  /** The same day as `YYYY-MM-DD`, or `""`. What a date cell renders. */
  day: string;
  /** Which rung answered, for the same-day tie-break. */
  rank: number;
}

/**
 * The date a series orders its members by, at DAY granularity: the plan's own
 * `status_date`, else the durable git touch date, else the file's mtime.
 *
 * `status_date` first because it is what a plan ASSERTS about itself — the day
 * the status was last affirmed — while a git touch moves on a typo fix.
 *
 * **The granularity is the day, and that is a fix.** The first cut compared a
 * calendar day at UTC midnight against a real INSTANT, so on the day a plan
 * affirmed its status, any sibling git touched later that same day sorted above
 * it — measured on mimir, the chain strip's own `2026-09-17` lost to a
 * sibling's 09:29Z touch and the `▸` named whichever page git happened to
 * rewrite last. Both rungs are floored to their local day (the spelling every
 * other rendered date in the reader uses, {@link localDay}), and a tie on the
 * day is broken by the RUNG — an asserted date beats a touch — then by relPath,
 * so the order is the same on every render.
 *
 * **The day is the PROCESS's local day, not a universal one.** `localDay` reads
 * the calendar of whatever timezone this code runs in, so a touch just either
 * side of UTC midnight floors to one day in Oslo and to another in a UTC pod —
 * two machines can order the same two pages differently. The rendered date cell
 * says which day it used, so the order always matches what is on screen.
 */
export function seriesDateSignal(p: PageDateFields): SeriesDateSignal {
  const asserted = calendarDayMs(p.status_date);
  if (asserted !== null) {
    return { ms: asserted, day: p.status_date!, rank: SERIES_DATE_RANK.asserted };
  }
  for (const [ms, rank] of [
    [p.gitTouchedMs, SERIES_DATE_RANK.git],
    [p.mtimeMs, SERIES_DATE_RANK.mtime],
  ] as const) {
    if (typeof ms !== "number" || !Number.isFinite(ms)) continue;
    const day = localDay(new Date(ms));
    return { ms: calendarDayMs(day) ?? 0, day, rank };
  }
  return { ms: 0, day: "", rank: SERIES_DATE_RANK.none };
}

/** The day a series orders `p` by, at UTC midnight. See {@link seriesDateSignal}. */
export function seriesDateMs(p: PageDateFields): number {
  return seriesDateSignal(p).ms;
}

/** What {@link bySeriesDateDesc} needs: the date chain plus the relPath that
 *  breaks a tie on both. */
type PageDateOrder = PageDateFields & Pick<WikiListing, "relPath">;

/** What {@link newestSeriesPlan} needs — the ordering fields plus the one status
 *  it filters on. A structural subset for the same reason {@link PageDateFields}
 *  is one: the server's `WikiPageMeta` satisfies it without being a listing. */
export type SeriesPlanFields = PageDateOrder & Pick<WikiListing, "plan_status">;

/** Newest first, ties broken by the date's own rung and then by relPath, so two
 *  members sharing a day order the same way on every render. Which day a git
 *  touch falls on is the process's own timezone question — see
 *  {@link seriesDateSignal}.
 *
 *  Exported for `src/wiki/related.ts`, which breaks a `Related work`
 *  strength tie the same way. */
export function bySeriesDateDesc(a: PageDateOrder, b: PageDateOrder): number {
  const sa = seriesDateSignal(a);
  const sb = seriesDateSignal(b);
  return (
    sb.ms - sa.ms ||
    sb.rank - sa.rank ||
    normalizeRel(a.relPath).localeCompare(normalizeRel(b.relPath))
  );
}

/**
 * The rung a WORKED date sits on, above every rung {@link SERIES_DATE_RANK}
 * holds. Its own constant rather than a fifth key in that object, because that
 * object is read by the write-deciding chain (`seriesHead`, `newestSeriesPlan`,
 * `lint-series.ts`) and this rung must never reach it.
 *
 * It is the TOP of the fallback chain, not a second value in a binary one:
 * below it the fold keeps {@link seriesDateSignal}'s own rungs
 * (`asserted` > `git` > `mtime`), so two uncovered members sharing a day still
 * order authored-date-first rather than by relPath. Fix round 1 collapsed the
 * rank to two values and lost that tiebreak with it.
 */
const SERIES_WORKED_RANK = 4;

/** What {@link byWorkedDateDesc} reads: the worked key the rail's own chip is
 *  computed from, PLUS the fields the fold falls back through. A structural
 *  subset for {@link PageDateFields}' reason — the server's `WikiPageMeta`
 *  satisfies it too. */
type WorkedDateFields = WikiRecencyFields & PageDateFields;

/**
 * The DISPLAY order of a series, at DAY granularity: a thin day-floored wrapper
 * over {@link workedSignal} — the same key, the same future guard and the same
 * per-page fallback the rail row's own date chip reads.
 *
 * ── One key, because two of them disagreed in three measured ways ───────────
 * This was a second chain (worked-or-{@link seriesDateSignal}, with no future
 * guard) beside the rail's (worked-or-`updatedSignal`, guarded). On live mimir
 * that produced: a `workedMs` of 2027 falling back in the rail while sorting
 * first and printing `2027-06-01` in the fold and the strip; a series the
 * SECTION placed by one chain whose fold cells were printed by the other; and an
 * expanded fold reading `09-21, 09-17, 09-17, 09-20, 09-15`, because its members
 * sorted on a date their own chips did not show. The four surfaces — the rail
 * row in worked mode, the Series section's order, the fold's members via
 * {@link describeSeries}, and the reader strip — read one signal now.
 *
 * ⚠️ The chain is worked-then-{@link seriesDateSignal}, and the second rung is
 * the fix round 2 correction. Fix round 1 fell an uncovered member back to the
 * rail's UPDATE chain, which on a COLD instance — no ledger, the mini, the first
 * build after boot, and 537 of mimir's 549 pages even when warm — lands on
 * `gitTouchedMs`, a date ordinary 1–3-file commits flatten: measured on a mimir
 * clone, 23 of 30 series folds reordered against `origin/main` and 25 of 30
 * collapsed to one tie-day, i.e. to alphabetical, with the reader strip then
 * reading reverse-alphabetical. `seriesDateSignal` reads the authored
 * `status_date:` first, which is the chronology the pages themselves assert.
 *
 * The cost, stated so nobody files it: in Worked-on mode an UNCOVERED member is
 * ordered by the series chain while its own row chip still shows the update
 * date, so a fold can read non-monotonic across covered and uncovered members.
 * The authored chronology wins over a flat git date.
 *
 * ── Order, never identity ───────────────────────────────────────────────────
 * It is a second COMPARATOR rather than a change to `seriesDateSignal`, and that
 * split is the Decision the plan turns on. `seriesDateSignal` decides which page
 * a series IS about — the head, the `▸`, `lint-series.ts`'s proposed head,
 * `related.ts`'s panel — and `workedMs` comes off a network memo that is absent
 * on a cold boot and on an unreachable service. Folding it into that chain would
 * let two lint runs over one corpus propose two different heads, and a gardener
 * Accept then writes different bytes.
 *
 * What may legitimately disagree, stated so nobody files it: the fold's FIRST
 * ROW need not be its head or its `▸`. Those answer "which page names this
 * work"; the order answers "what happened most recently".
 */
export function workedDateSignal(p: WorkedDateFields, now?: number): SeriesDateSignal {
  // The WORKED rung comes through `workedSortSignal` — the ONE guarded worked
  // key (the newest focus event, a touched page's pre-touch position or
  // creation, else the ledger's write), future guard and all — rather than
  // through a second `p.workedMs` read, so the rail's sort and this comparator
  // can never disagree about whether the ledger answered for a page. `worked`
  // is that answer; anything else means the guard rejected it or the ledger
  // holds nothing. T and T0 members take the worked rung at their sort instant.
  const signal = workedSortSignal(p, now);
  if (signal.worked && signal.ms > 0) return workedRung(signal.ms, signal.day);
  return seriesDateSignal(p);
}

/** A ledger instant floored to its LOCAL day — the same split
 *  `seriesDateSignal` makes between an authored day and an observed one. An
 *  authored `day` (a T0 page's `created:`) is echoed as is. */
function workedRung(ms: number, authored?: string): SeriesDateSignal {
  const day = authored ?? localDay(new Date(ms));
  return { ms: calendarDayMs(day) ?? 0, day, rank: SERIES_WORKED_RANK };
}

/**
 * The day a member's strip cell PRINTS: the shown instant's day (D22). On a page
 * with a focus event, or none at all, that is {@link workedDateSignal}'s own day.
 * A T or T0 page shows today's chain — its ledger write, else the update —
 * marked `touched`, so the strip reads out of order at that row (a stated
 * exception to D9, like the Series section's).
 */
export function workedShownDay(p: WorkedDateFields, now?: number): { day: string; touched?: WorkedTouch } {
  const shown = workedShownSignal(p, now);
  if (!shown.touched) return { day: workedDateSignal(p, now).day };
  // The shown instant's own label, the day the row chip and header print.
  return { day: /^\d{4}-\d{2}-\d{2}/.exec(shown.label)?.[0] ?? "", touched: shown.touched };
}

/** Newest WORKED day first, then the rung, then the worked INSTANT, then relPath —
 *  {@link bySeriesDateDesc} one axis over. See {@link workedDateSignal} for why it is
 *  a second comparator. The instant only splits two worked-rung members sharing a
 *  day, so the strip's day cells stay monotonic and same-day work reads newest first.
 *
 *  `now` is optional and captured ONCE per sort by its callers, for `sortPages`'
 *  reason: the future guard compares against it, so a per-comparison clock read
 *  makes the comparator impure at the 48h boundary. */
export function byWorkedDateDesc(
  a: WorkedDateFields & Pick<WikiListing, "relPath">,
  b: WorkedDateFields & Pick<WikiListing, "relPath">,
  now?: number,
): number {
  const sa = workedDateSignal(a, now);
  const sb = workedDateSignal(b, now);
  const bothWorked = sa.rank === SERIES_WORKED_RANK && sb.rank === SERIES_WORKED_RANK;
  return (
    sb.ms - sa.ms ||
    sb.rank - sa.rank ||
    (bothWorked ? workedSortSignal(b, now).ms - workedSortSignal(a, now).ms : 0) ||
    (bothWorked ? workedShownSignal(b, now).ms - workedShownSignal(a, now).ms : 0) ||
    normalizeRel(a.relPath).localeCompare(normalizeRel(b.relPath))
  );
}

/**
 * The reader strip's own order: the fold's, REVERSED.
 *
 * One exported spelling rather than an inline `[...members].reverse()` in the
 * view, because that reversal IS the strip's whole invariant — the rail answers
 * "where do I go now" and the strip "how did this get here", and the two must
 * never sequence one series two ways. De-reversing the view's copy left 370
 * tests green; this one is pinned.
 */
export function seriesStripOrder<T>(members: readonly T[]): T[] {
  return [...members].reverse();
}

/**
 * The plan statuses that are an END rather than a place to continue. A
 * superseded plan has a successor and an abandoned one has nobody working in
 * it; both routinely carry a `status_date` NEWER than the plan that replaced
 * them, because retiring a page is the last edit it gets.
 *
 * The other five of `STATUS_ORDER` (`proposed`, `ready`, `in-flight`,
 * `blocked`, `shipped`) are all live readings — a shipped plan is still the
 * page a reader continues in, which is why it is not here.
 */
export const SERIES_TERMINAL_STATUSES: readonly string[] = ["superseded", "abandoned"];

/**
 * The NEWEST PLAN of a series: the member carrying a NON-TERMINAL `plan_status`,
 * newest by {@link seriesDateMs}. `undefined` when no member declares one.
 *
 * Generic over the structural subset it reads, for {@link seriesDateSignal}'s own
 * reason: the SERVER's `WikiPageMeta` has to satisfy it too, because the lint's
 * series checks (`src/wiki/lint-series.ts`) pick a proposed series' head with this
 * function rather than a second spelling of the rule.
 *
 * A blog and an archive report are members of the work but never "the latest":
 * they record what happened, and "continue at" has to name a page the reader can
 * continue IN. That is why the test is `plan_status` rather than the `plans/`
 * folder — a plan filed elsewhere still counts, and a blog in `plans/` does not.
 * A `superseded` or `abandoned` plan fails the same test one step further on:
 * see {@link SERIES_TERMINAL_STATUSES}.
 */
export function newestSeriesPlan<T extends SeriesPlanFields>(
  members: readonly T[],
): T | undefined {
  return [...members]
    .filter((m) => !!m.plan_status && !SERIES_TERMINAL_STATUSES.includes(m.plan_status))
    .sort(bySeriesDateDesc)[0];
}

/**
 * The plan the READER is pointed at — the `▸` and `continue at:` — which is
 * {@link newestSeriesPlan} over the LIVE members only. A culled plan is hidden
 * from the rail by default, so pointing at one sends the reader to a row that
 * is not there. Falls back to no pointer when no live plan remains.
 *
 * A second function rather than a filter inside {@link newestSeriesPlan}: that
 * one feeds {@link seriesHead} and lint 8.3, which count culled members on
 * purpose (a culled page can still name the fold).
 */
export function seriesContinuePlan<T extends SeriesPlanFields & Pick<WikiListing, "culled">>(
  members: readonly T[],
): T | undefined {
  return newestSeriesPlan(members.filter((m) => !m.culled));
}

/**
 * The HEAD of a series — the member whose `series_label:` names it.
 *
 * Absent, the newest plan; absent that too, the newest member. The label is read
 * off the head, so this is what decides whether the fold says `Wiki provenance`
 * or falls back to the bare key. The fallback chain matters because it is what a
 * series gets for free before anyone writes a label at all.
 *
 * Culled members count (plan M2): a culled page can be the head and name the
 * fold. The rail fold, the reader header, the `⋯` series menu and lint 8.3(b)
 * read this function; lint 8.3(a)/(c) read `headOf` (no label rung), and the
 * editor's one-label check scans raw pages rather than the census. The lint
 * never EDITS a culled head; it moves the LIVE members to it instead.
 *
 * Generic over the structural subset it reads, for {@link newestSeriesPlan}'s
 * reason: the lint's duplicate-label rule (`src/wiki/lint-series.ts`) decides
 * which `series_label:` to KEEP with this function, over the server's
 * `WikiPageMeta`, rather than a second spelling of the rail's head rule.
 */
export function seriesHead<T extends SeriesPlanFields & Pick<WikiListing, "seriesLabel">>(
  members: readonly T[],
): T | undefined {
  const sorted = [...members].sort(bySeriesDateDesc);
  return (
    sorted.find((m) => !!m.seriesLabel) ?? newestSeriesPlan(sorted) ?? sorted[0]
  );
}

/**
 * How much of the next plan's title the reader header's `continue at:` shows
 * before the ellipsis. The strip is one wrapping line of 12px text and a mimir
 * plan title runs past 100 characters, which took the whole second line for one
 * link; 64 is the width at which two plans of one series are still told apart.
 */
export const SERIES_CONTINUE_MAX = 64;

/**
 * A title clipped to {@link SERIES_CONTINUE_MAX}, by CODE POINT (the
 * `truncateUnits` rule — a title ending in an emoji must not be cut through a
 * surrogate pair). The caller keeps the whole title on the element's `title=`,
 * so nothing is lost, only folded.
 */
export function clipSeriesTitle(title: string): string {
  const chars = [...title];
  return chars.length <= SERIES_CONTINUE_MAX
    ? title
    : chars.slice(0, SERIES_CONTINUE_MAX).join("").trimEnd() + "…";
}

/** What one series holds, and the two members every surface reads off it. */
export interface SeriesMembers {
  /** Every member in the listing handed in, NEWEST FIRST
   *  ({@link workedDateSignal} — the worked day, falling back per page). */
  members: WikiListing[];
  /** The member the label is read off — see {@link seriesHead}. */
  head?: WikiListing;
  /** The member the `▸` and `continue at:` name — see {@link seriesContinuePlan}. */
  latest?: WikiListing;
}

/**
 * MEMBERSHIP — the one rule, for one listing.
 *
 * A page is a member of `key` when it carries that key (compared trimmed and
 * case-insensitively, see {@link seriesFoldKey}) AND either
 *
 *  - it is a parent row, or
 *  - it is a `superseded` child whose SUCCESSOR is itself a member.
 *
 * A child of any other pairing rule is an attachment of its parent — a
 * prototype, a figure, an exported twin — not a piece of the work, so it counts
 * nowhere however its frontmatter reads. A retired page whose successor is
 * outside the series counts nowhere either: it renders under that successor, and
 * counting it here would put one page in a census of a body it is not in.
 *
 * ⚠️ **This function is the whole reason the rail and the reader header agree.**
 * The header used to re-derive the set with its own `allPages.filter(key ===)`,
 * which folded no case, applied no attachment rule and ran no successor test —
 * so `N pages` disagreed with the fold's own total, and an attachment child
 * carrying a `series_label:` could rename the header alone.
 */
export function seriesMembersOf(
  all: readonly WikiListing[],
  key: string,
  now?: number,
): SeriesMembers {
  const members = seriesMembersByFoldKey(all).get(seriesCensusKey(key)) ?? [];
  return describeSeries(members, now);
}

/** `members` sorted newest first, with the head and the newest plan read off
 *  them — the derivation {@link groupSeries} and {@link seriesMembersOf} share.
 *
 *  The ORDER is {@link byWorkedDateDesc}; the head and the newest plan are NOT.
 *  Both re-sort what they are handed with {@link bySeriesDateDesc}, whose last
 *  tiebreak is the relPath and so is a TOTAL order — meaning neither can depend
 *  on the order it was given. That is what lets the display order move here
 *  without moving one identity with it, and it is the property the invariant
 *  test pins.
 *
 *  ONE clock read per call, threaded into every comparison — the caller's
 *  server-anchored instant where it has one. A `Date.now()` inside the
 *  comparator is impure at the future guard's 48h boundary, and the bare
 *  default is the VIEWER's clock, which a >48h-slow machine would use to judge
 *  every frontmatter date in the wiki implausible at once. */
function describeSeries(members: readonly WikiListing[], nowMs?: number): SeriesMembers {
  const now = nowMs ?? Date.now();
  const sorted = [...members].sort((a, b) => byWorkedDateDesc(a, b, now));
  return { members: sorted, head: seriesHead(sorted), latest: seriesContinuePlan(sorted) };
}

/** What {@link seriesMembersByFoldKey} reads off a page: the key, the pairing
 *  fields the attachment/retirement rules test, and the ordering fields the head
 *  and the newest plan are picked with. A structural subset for
 *  {@link SeriesPlanFields}' reason — the SERVER's `WikiPageMeta` has to satisfy
 *  it, because the lint's series checks census a series with this rule rather
 *  than a second spelling of it. */
export type SeriesMemberFields = SeriesPlanFields &
  Pick<WikiListing, "series" | "parent" | "pairedBy">;

/**
 * Every series in `all`, keyed on the FOLD key (trimmed, lower-cased), by the
 * membership rule {@link seriesMembersOf} states. Two passes, because the
 * successor test needs the parent members of the series first.
 *
 * **Exported** because it is the ONE census of a series: the rail folds on it,
 * the reader header counts on it, and `src/wiki/lint-series.ts` decides which
 * pages a `series:` finding may rewrite with it. A lint that censused the series
 * with its own `filter(key ===)` would propose removing the very
 * `series_label:` the rail reads — the head it picked would be an attachment
 * child the rail excludes.
 */
export function seriesMembersByFoldKey<T extends SeriesMemberFields>(
  all: readonly T[],
): Map<string, T[]> {
  const byKey = new Map<string, T[]>();
  const retired = new Map<string, T[]>();
  for (const p of all) {
    const key = seriesKeyOf(p);
    if (!key) continue;
    const fold = seriesCensusKey(key);
    if (p.parent) {
      if (p.pairedBy !== "superseded") continue;
      const arr = retired.get(fold);
      if (arr) arr.push(p);
      else retired.set(fold, [p]);
      continue;
    }
    const arr = byKey.get(fold);
    if (arr) arr.push(p);
    else byKey.set(fold, [p]);
  }
  for (const [fold, children] of retired) {
    const parents = byKey.get(fold);
    if (!parents) continue;
    const parentKeys = new Set(parents.map((m) => normalizeRel(m.relPath)));
    for (const c of children) {
      if (parentKeys.has(normalizeRel(c.parent ?? ""))) parents.push(c);
    }
  }
  return byKey;
}

/**
 * The SERIES groups among `pages` — the rail's third grouping layer, and the
 * only one that is AUTHORED rather than inferred.
 *
 * Two page sets, and the split is the whole rule:
 *
 *  - `pages` is the FILTERED set: it decides which members render and where the
 *    group sits in the reader's own sort (first-appearance order, like
 *    `groupMonths`' `order`);
 *  - `all` is the whole listing: it decides the LABEL, the member `total` and
 *    which member is the newest plan. Each of those is a fact about the series
 *    rather than about the filter — a folder facet that hid the head page would
 *    otherwise rename the fold, and one that hid the newest plan would move the
 *    `▸` onto a page that is not the latest anything.
 *
 * Membership is {@link seriesMembersOf}'s rule, applied to each of the two sets
 * in turn, so one page can never be in two blocks and the reader header can
 * never disagree with the fold about who is in the series.
 *
 * **A key is ONE series however it is spelled** — trimmed and compared without
 * case, the fold the store's own key comparison already makes. See
 * {@link seriesFoldKey} for what keeping the case did.
 *
 * No minimum and no cap. A series is a name someone wrote, not a heuristic over
 * filenames: a one-member series is a series with one page in it so far, and a
 * twenty-member one is twenty pages of one piece of work — neither is the
 * accidental folder-shaped fold `FAMILY_MAX` exists to refuse.
 */
export function groupSeries(
  pages: readonly WikiListing[],
  all: readonly WikiListing[] = pages,
  nowMs?: number,
): RailGroup[] {
  // ONE clock read for every comparison in this build — see `describeSeries`.
  const now = nowMs ?? Date.now();
  /** fold key → every member in the WHOLE listing — what the label, the total
   *  and the newest plan are read from. */
  const whole = seriesMembersByFoldKey(all);
  if (!whole.size) return [];

  /** fold key → the members present HERE, in the caller's sort order, split the
   *  way a family splits them. */
  const order: string[] = [];
  const parents = new Map<string, WikiListing[]>();
  const children = new Map<string, WikiListing[]>();
  for (const p of pages) {
    const key = seriesKeyOf(p);
    if (!key) continue;
    const fold = seriesCensusKey(key);
    if (!whole.has(fold)) continue;
    const isSuperseded = p.pairedBy === "superseded";
    if (p.parent && !isSuperseded) continue;
    if (!parents.has(fold)) {
      parents.set(fold, []);
      children.set(fold, []);
      order.push(fold);
    }
    (p.parent ? children : parents).get(fold)!.push(p);
  }

  const groups: RailGroup[] = [];
  for (const fold of order) {
    const members = parents.get(fold)!;
    const memberKeys = new Set(members.map((m) => normalizeRel(m.relPath)));
    // A retired member whose successor is not on screen here renders as an
    // ordinary row under its own parent; counting it in this roll-up would put
    // it in a census of a body it is not in.
    const supersededChildren = children
      .get(fold)!
      .filter((c) => memberKeys.has(normalizeRel(c.parent ?? "")));
    if (!members.length && !supersededChildren.length) continue;
    const described = describeSeries(whole.get(fold)!, now);
    const head = described.head;
    groups.push({
      kind: "series",
      key: seriesFoldKey(fold),
      // The label is the head's: its `series_label:` where it wrote one, else
      // its OWN spelling of the key — so a series nobody has labelled renders
      // under the spelling of the page that heads it rather than under whichever
      // variant happened to sort first.
      label: head?.seriesLabel || (head ? seriesKeyOf(head) : fold),
      // The FOLD's order — the second of the three display surfaces, moved with
      // `describeSeries`'s above and the reader strip's below, because the strip
      // is this order reversed and one moving without the others is exactly how
      // one series gets sequenced two ways.
      members: [...members].sort((a, b) => byWorkedDateDesc(a, b, now)),
      supersededChildren,
      total: described.members.length,
      ...(described.latest ? { latestRel: normalizeRel(described.latest.relPath) } : {}),
      state: seriesState(described.members, now),
    });
  }
  return groups;
}

/**
 * Every page a series has CLAIMED, keyed on the normalized relPath — the set the
 * remainder is taken from before `groupMonths`/`groupFamilies` see it.
 *
 * Its own function because the claim is what makes the two dissolution cases
 * real: a family that drops below `FAMILY_MIN` once the series takes a member
 * stops forming and its remaining pages render as plain rows, and a prefix that
 * was over `FAMILY_MAX` may drop to the cap and form. Both are accepted — the
 * series is the stronger statement, being the one a person wrote — and both are
 * pinned by unit tests.
 */
export function seriesClaimedKeys(seriesGroups: readonly RailGroup[]): Set<string> {
  const out = new Set<string>();
  for (const g of seriesGroups) {
    for (const m of [...g.members, ...g.supersededChildren]) out.add(normalizeRel(m.relPath));
  }
  return out;
}

/** `pages` minus everything {@link seriesClaimedKeys} claimed — what the family
 *  and month rules are computed over. */
export function withoutSeriesMembers(
  pages: readonly WikiListing[],
  seriesGroups: readonly RailGroup[],
): WikiListing[] {
  const claimed = seriesClaimedKeys(seriesGroups);
  return claimed.size ? pages.filter((p) => !claimed.has(normalizeRel(p.relPath))) : [...pages];
}

/**
 * The SERIES SECTION's own row order — a deliberate divergence from the rail's
 * "a group sits where the reader's sort put its first member" contract.
 *
 * First-appearance is what the rail does everywhere else, and it is what produced
 * the tie this exists to break: measured on mimir 2026-09-22, its 30 series carry
 * only 14 distinct newest-member days under `seriesDateSignal`, 15 of them sharing
 * one — so half the section was ordered by nothing but the title of whichever
 * member happened to sort first, which reads as unsorted. Keyed on each group's
 * newest member's key FOR THE MODE ON SCREEN, the worked axis resolves the same
 * corpus to a day per series.
 *
 * Per mode, and each answer is the one the reader's sort is already asking for:
 *
 *  - `worked` orders by `max(workedDateSignal)` — the FOLD's own comparator, so
 *    the section and the fold cannot place one group two ways — and `updated` /
 *    `created` by `max(recencyKeyFor(mode))`, the mode's own row key, over the
 *    members PRESENT in this render, newest first;
 *  - `title` orders alphabetically by the group's label, which is what that mode
 *    means one level up;
 *  - `backlinks` keeps FIRST APPEARANCE — under that sort it already means "the
 *    group holding the most-connected page first", and link counts do not tie the
 *    way a corpus of same-day dates does.
 *
 * Ties in the recency modes fall back to the label, so the order is stable rather
 * than scan order. The members INSIDE a fold are untouched: they are always
 * newest-first by {@link byWorkedDateDesc} whatever the sort.
 */
export function orderSeriesGroups(
  groups: readonly RailGroup[],
  opts: { sort: WikiSortMode; now?: number },
): RailGroup[] {
  if (opts.sort === "backlinks") return [...groups];
  const byLabel = (a: RailGroup, b: RailGroup) => a.label.localeCompare(b.label);
  if (opts.sort === "title") return [...groups].sort(byLabel);
  const newest = seriesOrderDates(groups, opts)!;
  return [...groups].sort((a, b) => newest.get(normalizeRel(b.key))! - newest.get(normalizeRel(a.key))! || byLabel(a, b));
}

/**
 * Each group's date in a recency sort — its newest present member's key for
 * the mode on screen — keyed on the normalized fold key; `null` under Title
 * and Most linked, which order by no date. {@link orderSeriesGroups} sorts on
 * it, and the «Earlier work» shelf's month labels and ages read it (D5), so a
 * label can never disagree with the order it sits in.
 *
 * In WORKED mode the key is THIS fold's own comparator, so a group is never
 * placed by a date its fold does not print. The two other recency modes keep
 * the mode's own row key: there the section follows the row chips and the
 * fold follows the worked-first series chronology, so the two can differ for
 * any member (see {@link workedDateSignal}).
 */
export function seriesOrderDates(
  groups: readonly RailGroup[],
  opts: { sort: WikiSortMode; now?: number },
): Map<string, number> | null {
  if (opts.sort === "backlinks" || opts.sort === "title") return null;
  const key =
    opts.sort === "worked"
      ? (m: WikiListing, now?: number) => workedDateSignal(m, now).ms
      : recencyKeyFor(opts.sort);
  const newest = new Map<string, number>();
  for (const g of groups) {
    let best = 0;
    for (const m of [...g.members, ...g.supersededChildren]) {
      const ms = key(m, opts.now);
      if (ms > best) best = ms;
    }
    newest.set(normalizeRel(g.key), best);
  }
  return newest;
}

/**
 * The group that defaults to OPEN in one render: the newest month among the
 * groups that actually RENDER, or `null` when none of them is a month.
 *
 * Computed over the rendered set, after the Activity/Pinned lift, and that is
 * the whole fix: choosing the newest month up front meant that on a real
 * archive — where every page of the newest month is also the freshest thing on
 * the wiki, so Activity lifts all of it — the group carrying the default was
 * not on screen and NO month was open (measured under "Recently added").
 *
 * Families never default open: a slate is one piece of work among many, while
 * an archive is read from the near end.
 */
export function defaultOpenGroupKey(rendered: readonly RailGroup[]): string | null {
  let best: string | null = null;
  for (const g of rendered) {
    if (g.kind !== "month") continue;
    if (best === null || g.label.localeCompare(best) > 0) best = g.label;
  }
  return best === null ? null : monthFoldKey(best);
}

/** The directory part of a relPath — the family scope. `""` for a page sitting
 *  in the wiki root. Note this is the FULL directory (`archive/project`), not
 *  `pageFolder`'s first segment, which is the facet's unit rather than the
 *  naming scope. */
function folderOf(relPath: string): string {
  const rel = (relPath || "").replace(/\\/g, "/");
  const slash = rel.lastIndexOf("/");
  return slash === -1 ? "" : rel.slice(0, slash).toLowerCase();
}

/** A markdown page — the only kind that can be a family member. An `.html` page
 *  is an attachment or an explainer; neither is a piece of the slate. */
function isMarkdown(relPath: string): boolean {
  return /\.mdx?$/i.test(relPath || "");
}

/**
 * The fix-round report shape, `<YYYY-MM-DD>-<n>-fix-rounds-<prs>`: never a
 * family and never a family member. These pages audit a PR rather than carrying
 * a piece of the work, and pairing them with the plan they audit is layer 3's
 * job (the `prs:` intersection), not a name prefix's — they all share a date
 * prefix with every other archive page written that month, which is a family the
 * rule would otherwise invent.
 */
const FIX_ROUNDS_RE = /^\d{4}-\d{2}-\d{2}-.+-fix-rounds(?:-|$)/i;

/**
 * The leading `YYYY-MM-DD` an archive page carries in its filename.
 *
 * The month and the day are VALIDATED, because an invalid one is not a date:
 * `2026-13-02-topic` is a name that happens to start with digits, and reading a
 * month `13` off it files the page under a bucket no other page can join. It
 * falls back to the date the rail is sorting on instead.
 *
 * The tail is `-` OR END, so `archive/2026-09-02.md` — a page whose whole name
 * is the day — still buckets by its filename rather than by its stamp.
 */
const DATED_NAME_RE = /^(\d{4})-(0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:-|$)/;

/**
 * A prefix that is nothing but a date (`2026-07`, `2026-07-15`) is never a
 * family candidate. A month is what `groupMonths` owns, and letting the family
 * rule mint one too was wrong in three measured ways on the live wiki: the same
 * label formed TWICE (two subfolders of one month), a 13-page month went over
 * the cap and BANNED a genuine 3-page slate nested under it, and the rail said
 * "these pages were written in July", which is the one thing a date sort already
 * says on every row.
 *
 * Deliberately permissive about the numbers (unlike `DATED_NAME_RE`, which has
 * to pick a real bucket): "this prefix is not a family" is the safe direction,
 * so `9999-99` is excluded too.
 */
const DATE_PREFIX_RE = /^\d{4}-\d{2}(?:-\d{2})?$/;

/** Every dash-separated prefix of `stem` with at least `minSegments` segments,
 *  the whole stem included — a page named exactly `alpha-beta` shares the prefix
 *  `alpha-beta` with its siblings, and leaving it out would count a slate one
 *  member short. Shortest first.
 *
 *  An EMPTY segment ends the walk: `a--b` and `-x` are the only shapes that
 *  produce one, and the prefixes they used to mint (`a-`, `-x`) are not names —
 *  they rendered as malformed labels (`a--*`) over families whose own members
 *  could not carry them. Everything BEFORE the empty segment is still a real
 *  prefix of the stem, so `a-b--c` keeps `a-b`. */
function prefixesOf(stem: string, minSegments: number): string[] {
  const parts = stem.split("-");
  const out: string[] = [];
  for (let n = minSegments; n <= parts.length; n++) {
    if (parts.slice(0, n).some((s) => s === "")) break;
    out.push(parts.slice(0, n).join("-"));
  }
  return out;
}

/** Is `outer` a strictly shorter dash-prefix of `inner`? */
function isPrefixOf(outer: string, inner: string): boolean {
  return inner.length > outer.length && inner.startsWith(outer + "-");
}

function projectNameSet(projects: Record<string, number> | readonly string[]): Set<string> {
  const names = Array.isArray(projects) ? projects : Object.keys(projects);
  const out = new Set<string>();
  for (const n of names) {
    const v = String(n || "").trim().toLowerCase();
    if (v) out.add(v);
  }
  return out;
}

/**
 * The families among `pages`, one folder at a time.
 *
 * **The rule.** A family is the SHORTEST dash-separated stem prefix of two or
 * more segments that three or more and at most twelve pages in the same folder
 * share, excluding a prefix equal to a project name, with no nesting in either
 * direction:
 *
 *  - **Two or more segments**, because a one-segment prefix is a project name by
 *    construction on a wiki that files work by project (`alpha-*` is most of the
 *    folder), and folding it reproduces the folder select.
 *  - **Not a project name**, for the same reason one level up: `alpha-tools-*`
 *    may be a real project with 38 pages, and segment count alone cannot tell it
 *    from `alpha-search-*`, a real slate of 8. The project list is the wiki's own
 *    (`/api/wiki/pages` `projects`), so a wiki that declares none loses only this
 *    exclusion.
 *  - **Not a bare DATE** (`2026-07`, `2026-07-15`): a month is what `groupMonths`
 *    owns. See `DATE_PREFIX_RE` for the three things that went wrong without it.
 *  - **Three or more PARENT rows**, judged on parents alone: two pages plus a
 *    retired one is not a slate, it is a page and its predecessor, which the
 *    attachment layer already folds.
 *  - **At most twelve members in TOTAL**, parents plus the rule-4 children
 *    counted with them, so a slate does not start folding because part of it was
 *    superseded — and so the cap means the same number however the work was
 *    filed.
 *  - **No nesting**: once `alpha-beta` qualifies, `alpha-beta-north` is not a
 *    second family; and no family forms under a prefix that is itself a family
 *    CANDIDATE (two or more segments, not a project name) and exceeded the cap,
 *    so a 3-member `alpha-wiki-ask` does not fold under the 16-member
 *    `alpha-wiki` while a 10-member `alpha-tools-live` still forms under the
 *    over-cap PROJECT name `alpha-tools`, which is never a candidate.
 *
 * **Formed over parent rows only** — `.md`/`.mdx` pages that are nobody's child.
 * Every child renders under its own parent (the store's rule); only a rule-4
 * child whose SUCCESSOR is a member counts toward that family's roll-up and cap,
 * and an `.html` page never counts at all. Meta pages (`index`, `log`, `CLAUDE`)
 * are out: they are per-folder plumbing and the rail sinks them under
 * `Bookkeeping`.
 *
 * Member order is the input order, so the caller's sort decides what the family
 * opens into and where the rail puts it.
 *
 * **Labels are disambiguated last**, across every folder at once: see the pass
 * at the bottom of this function.
 */
export function groupFamilies(
  pages: readonly WikiListing[],
  projects: Record<string, number> | readonly string[],
): RailGroup[] {
  const projectNames = projectNameSet(projects);
  /** folder → the rows that may FORM a family (parents) and the rule-4 children
   *  that COUNT with one of them. */
  const byFolder = new Map<string, { parents: WikiListing[]; children: WikiListing[] }>();
  for (const p of pages) {
    // The meta test is a BELT-AND-BRACES mirror of the rail's own `Bookkeeping`
    // section, and it is unobservable today: every meta stem (`index`, `log`,
    // `CLAUDE`) is one segment, so it mints no two-segment prefix and carries
    // none either. That is a fact about `isMetaStem` in another module, not
    // about this rule, which is why the guard stays rather than being tested.
    if (!isMarkdown(p.relPath) || isMetaPage(p)) continue;
    const stem = pageStemOf(p.relPath);
    if (FIX_ROUNDS_RE.test(stem)) continue;
    const isSuperseded = p.pairedBy === "superseded";
    // A child of any OTHER rule is not counted at all: it is an attachment of
    // its parent, not a piece of the slate.
    if (p.parent && !isSuperseded) continue;
    const folder = folderOf(p.relPath);
    let bucket = byFolder.get(folder);
    if (!bucket) byFolder.set(folder, (bucket = { parents: [], children: [] }));
    if (p.parent) bucket.children.push(p);
    else bucket.parents.push(p);
  }

  const groups: Array<RailGroup & { folder: string; prefix: string }> = [];
  for (const [folder, bucket] of byFolder) {
    /** normalized relPath → the PARENT row at it, so a rule-4 child can be
     *  resolved to its successor. Only this folder's parents: a successor
     *  somewhere else is outside every family here, by the rule below. */
    const parentByRel = new Map<string, WikiListing>();
    for (const p of bucket.parents) parentByRel.set(normalizeRel(p.relPath), p);
    /** prefix → how many PARENT rows carry it (the formation threshold). */
    const parentCount = new Map<string, number>();
    /** prefix → how many members carry it in total (the cap, and the ban). */
    const totalCount = new Map<string, number>();
    const bump = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1);
    for (const p of bucket.parents) {
      for (const prefix of prefixesOf(pageStemOf(p.relPath).toLowerCase(), 2)) {
        bump(totalCount, prefix);
        bump(parentCount, prefix);
      }
    }
    // ⚠️ A rule-4 child counts under its SUCCESSOR's prefixes, never its own.
    // Membership is "my successor is in this family" (see `supersededChildren`),
    // so counting the child's own name would let it push a prefix over the cap
    // that it is not a member of — and leave the prefix it IS a member of one
    // short. A child whose successor is not a parent here counts nowhere.
    for (const c of bucket.children) {
      const successor = parentByRel.get(normalizeRel(c.parent ?? ""));
      if (!successor) continue;
      for (const prefix of prefixesOf(pageStemOf(successor.relPath).toLowerCase(), 2)) {
        bump(totalCount, prefix);
      }
    }
    /** A prefix the rule would ever consider — the test the over-cap BAN is
     *  judged with too, which is why it is its own predicate: `alpha-tools` is
     *  over the cap and bans nothing, because a project name is never a family
     *  candidate in the first place. A pure DATE prefix is excluded the same way
     *  and for the same reason — it is the month grouping's unit, not a slate. */
    const isCandidate = (prefix: string): boolean =>
      !projectNames.has(prefix) && !DATE_PREFIX_RE.test(prefix);
    const overCapAncestor = (prefix: string): boolean => {
      for (const ancestor of prefixesOf(prefix, 2)) {
        if (ancestor === prefix) continue;
        if (isCandidate(ancestor) && (totalCount.get(ancestor) ?? 0) > FAMILY_MAX) return true;
      }
      return false;
    };
    // Shortest first, so "the shortest prefix wins" is the walk order rather
    // than a comparison; the lexical tie-break makes the outcome independent of
    // the input order for two prefixes of the same length.
    const candidates = [...parentCount.keys()]
      .filter(isCandidate)
      .sort((a, b) => a.split("-").length - b.split("-").length || a.localeCompare(b));
    const taken: string[] = [];
    for (const prefix of candidates) {
      if ((parentCount.get(prefix) ?? 0) < FAMILY_MIN) continue;
      if ((totalCount.get(prefix) ?? 0) > FAMILY_MAX) continue;
      if (taken.some((t) => isPrefixOf(t, prefix))) continue;
      if (overCapAncestor(prefix)) continue;
      taken.push(prefix);
    }
    for (const prefix of taken) {
      const carries = (p: WikiListing): boolean => {
        const stem = pageStemOf(p.relPath).toLowerCase();
        return stem === prefix || stem.startsWith(prefix + "-");
      };
      const members = bucket.parents.filter(carries);
      const memberKeys = new Set(members.map((m) => normalizeRel(m.relPath)));
      groups.push({
        kind: "family",
        folder,
        prefix,
        key: familyFoldKey(folder, prefix),
        label: prefix + "-*",
        members,
        // Membership by SUCCESSOR: the child belongs to the slate its successor
        // belongs to, wherever its own name points.
        supersededChildren: bucket.children.filter((c) =>
          memberKeys.has(normalizeRel(c.parent ?? "")),
        ),
      });
    }
  }
  // ⚠️ The LABEL is only unique per folder, and the rail renders every folder at
  // once on the whole-wiki view. Two `beta-flow-*` rows with identical labels,
  // identical `title=` and identical `aria-label` are two controls a reader — or
  // a screen reader — cannot tell apart, so an ambiguous prefix takes its folder
  // with it, exactly as the store's display titles disambiguate a duplicate page
  // name. A unique prefix is unchanged: most wikis never hit this.
  const prefixUses = new Map<string, number>();
  for (const g of groups) prefixUses.set(g.prefix, (prefixUses.get(g.prefix) ?? 0) + 1);
  return groups.map(({ folder, prefix, ...g }) => ({
    ...g,
    label:
      (prefixUses.get(prefix) ?? 0) > 1
        ? // The wiki ROOT has no folder name, so its `""` gives `/beta-flow-*` —
          // which is what the folder facet calls the root (`ROOT_FOLDER`) anyway.
          folder + "/" + prefix + "-*"
        : prefix + "-*",
  }));
}

/**
 * The months among `pages` — the archive folder's grouping under a date sort.
 *
 * The key is `YYYY-MM` from the FILENAME's date prefix where there is one, and
 * from the date the rail is sorting on where there is not. The filename first
 * because that is the date the page is ABOUT: an archive page is named for the
 * day the work happened, while its `updated` stamp moves every time someone
 * fixes a typo in it, and a month grouping that reshuffles on an edit is not a
 * grouping the reader can navigate by.
 *
 * A page with neither is left out of every month and renders as an ordinary
 * row — an "undated" bucket would be a group whose only rule is that the rail
 * knows nothing about its members.
 *
 * Which month starts OPEN is not decided here: it is the newest month that
 * really RENDERS, which only the rail knows (see `defaultOpenGroupKey`).
 */
export function groupMonths(
  pages: readonly WikiListing[],
  which: "added" | "updated" | "worked",
  now?: number,
): RailGroup[] {
  const order: string[] = [];
  const members = new Map<string, WikiListing[]>();
  for (const p of pages) {
    // A child renders under its parent, wherever that parent lands; a meta page
    // sinks to `Bookkeeping`. Neither is a row a month may claim.
    if (p.parent || isMetaPage(p)) continue;
    const named = DATED_NAME_RE.exec(pageStemOf(p.relPath));
    let month = named ? named[1] + "-" + named[2] : "";
    if (!month) {
      // Worked-on files a page under its SORT instant's month (D22), never the
      // shown one: a touched page is filed where it sorts.
      const sort = which === "worked" && pageWorkState(p) ? workedSortSignal(p, now) : null;
      const signal = sort
        ? sort.ms > 0 ? { label: sort.day ?? localDay(new Date(sort.ms)) } : null
        : pageDateSignal(p, which, now);
      if (!signal?.label) continue;
      const m = /^(\d{4})-(\d{2})/.exec(signal.label);
      if (!m) continue;
      month = m[1] + "-" + m[2];
    }
    const arr = members.get(month);
    if (arr) arr.push(p);
    else {
      members.set(month, [p]);
      order.push(month);
    }
  }
  // NEWEST MONTH FIRST, by the KEY — a month's place in the list is a fact about
  // the month, not about the rows inside it. The rail's ordinary rule (a group
  // sits where its first remaining member sorts) puts the months in the order of
  // their newest EDITED page, which on a real archive is neither chronological
  // nor explicable: measured on the wiki this was built against, five months
  // came out 08 · 05 · 07 · 09 · 06, because an old page edited last week pulls
  // its whole month to the top. `orderPagesForGroups` is what makes this order
  // the rendered one.
  order.sort((a, b) => b.localeCompare(a));
  return order.map((month) => ({
    kind: "month" as const,
    key: monthFoldKey(month),
    label: month,
    members: members.get(month)!,
    supersededChildren: [],
  }));
}

/**
 * Re-order `pages` so the rail's own placement rule reproduces `groups`' order:
 * every member of the first group, then of the second, and so on, with the rows
 * inside each group left in the order the caller's sort gave them and the
 * ungrouped rows last.
 *
 * **For MONTHS, and deliberately not for families.** A family interleaves with
 * single pages by age (the plan's rule, and the useful one: a slate is news or
 * it is not), so it must take its position from its members. A month is a time
 * series whose order is its own; see `groupMonths`.
 */
export function orderPagesForGroups(
  pages: readonly WikiListing[],
  groups: readonly RailGroup[],
): WikiListing[] {
  // Keyed on the normalized relPath, not on object identity: the groups and the
  // page list are built from one array today, and a rule that silently degrades
  // to "everything ungrouped" the day they are not is not one worth relying on.
  const rank = new Map<string, number>();
  groups.forEach((g, i) => {
    for (const m of g.members) {
      const key = normalizeRel(m.relPath);
      if (!rank.has(key)) rank.set(key, i);
    }
  });
  const last = groups.length;
  return pages
    .map((p, i) => ({ p, i, rank: rank.get(normalizeRel(p.relPath)) ?? last }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((e) => e.p);
}

/**
 * The groups for one render: months in the archive folder under a date sort,
 * families everywhere else.
 *
 * The two never nest. A month inside a family (or the other way round) is a
 * second level of fold, and the rail renders one — a group inside a closed group
 * is rows nothing on screen can open, which is the failure the attachment layer's
 * one-level-deep invariant exists to prevent.
 */
export function railGroups(
  pages: readonly WikiListing[],
  opts: {
    folder: string;
    sort: WikiSortMode;
    projects: Record<string, number> | readonly string[];
    now?: number;
  },
): RailGroup[] {
  // `isRecencySort`, not a two-value test: this gate silently turned the archive's
  // month folding OFF in any mode it had not been told about, which is a feature
  // disappearing rather than a branch failing. It is a type PREDICATE, so the
  // mode goes straight to `recencyKindFor` rather than to a second spelling of
  // the mode→kind map beside the test.
  // Lower-cased on both sides, like `folderOf` and every other relPath
  // comparison in the rail: a facet value of `Archive` is the same folder.
  if ((opts.folder || "").toLowerCase() === MONTH_FOLDER && isRecencySort(opts.sort)) {
    return groupMonths(pages, recencyKindFor(opts.sort), opts.now);
  }
  return groupFamilies(pages, opts.projects);
}

/**
 * Is this render's grouping the MONTH one? The question `orderPagesForGroups`
 * answers for — months decide their own order and the rows are re-sorted to
 * match, families take their position from their members.
 *
 * Exported so the caller asks the grouping rather than sniffing
 * `groups[0]?.kind`, which silently stops applying the day a family can precede
 * a month in the array.
 */
export function isMonthGrouping(groups: readonly RailGroup[]): boolean {
  return groups.some((g) => g.kind === "month");
}

/**
 * What a group's row SAYS about what it holds.
 *
 * A family carries a status ROLL-UP — `9 shipped · 1 superseded` — because the
 * question a folded slate raises is "is this finished?", and a bare count
 * answers it with a number the reader then has to open the fold to read. The
 * counts are `plan_status` verbatim, in the facet's own order, with the pages
 * declaring none last — unknown words, that neutral one included, after the
 * known statuses in their own alphabetical order. Superseded children count
 * wherever the rail happens to draw them; `buildRail` decides which of them this
 * render is a census OF (only the LIFT takes one out).
 *
 * A SERIES carries the same roll-up as a family, over the folder-aware word: it
 * raises the same question one folder up, and `1 in-flight · 1 shipped · 1 blog`
 * is what says the work is live and already written about.
 *
 * A month carries the count, because every page in it says the same thing about
 * itself — that it happened that month.
 *
 * The COMPACT form is the counts alone, in the same order and with the same
 * separator, for the chip's container-query swap (`wiki-rail-width.ts`): the
 * words are moved to the hover at narrow rails, never dropped.
 *
 * `parts` is the label unjoined, for a series row, which draws the roll-up as
 * its own line with each status coloured rather than as a chip.
 */
export function groupRollup(
  kind: RailGroupKind,
  members: readonly WikiListing[],
  supersededChildren: readonly WikiListing[] = [],
): { label: string; compact: string; wide: boolean; parts: { n: number; word: string }[] } {
  if (kind === "month") {
    const n = members.length;
    const word = "page" + (n === 1 ? "" : "s");
    return { label: n + " " + word, compact: String(n), wide: false, parts: [{ n, word }] };
  }
  const counts = new Map<string, number>();
  for (const p of [...members, ...supersededChildren]) {
    // A SERIES spans folders, so a member with no `plan_status` counts under its
    // folder's word (`blog`, `archive`) rather than under the neutral one — see
    // `seriesStatusWord`. A family lives in one folder and keeps the plain rule.
    const status = kind === "series" ? seriesStatusWord(p) : p.plan_status || NO_STATUS_WORD;
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  const order = [...counts.keys()].sort((a, b) => {
    const ia = STATUS_ORDER.indexOf(a);
    const ib = STATUS_ORDER.indexOf(b);
    // Unknown words (the neutral one, and any status a future server adds) sort
    // after the known ones, in their own alphabetical order.
    return (ia === -1 ? STATUS_ORDER.length : ia) - (ib === -1 ? STATUS_ORDER.length : ib) ||
      a.localeCompare(b);
  });
  const parts = order.map((word) => ({ n: counts.get(word)!, word }));
  return {
    label: parts.map((p) => p.n + " " + p.word).join(" · "),
    compact: parts.map((p) => String(p.n)).join(" · "),
    wide: order.length > 1,
    parts,
  };
}
