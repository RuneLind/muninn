/**
 * The rail's `group by effort` mode (plan `muninn-wiki-work-map`, P4, D8):
 * which effort each listed page belongs to, read off the work map through
 * `joinWorkMap`, and the mode's key in the folds store. `buildRail` folds the
 * Activity rows by it; this module owns no layout.
 */

import { isThemeMap, joinWorkMap, type AnyWorkMap, type JoinableEarlierList, type JoinablePage, type JoinedEarlierEffort, type JoinedEffortPage, type JoinedWorkMap } from "../../../wiki/work-map/join.ts";
import type { EarlierList } from "../../../wiki/work-map/earlier.ts";
import type { PreviewEffort } from "../../../wiki/work-map/earlier-preview.ts";
import { declaredEffortOf } from "../../../wiki/work-map/ids.ts";
import type { WorkSurfaceKind } from "../../../wiki/work-map/kind.ts";
import type { EffortState } from "../../../wiki/work-map/schema.ts";
import type { ThemeState } from "../../../wiki/work-map/theme-schema.ts";
import { normalizeRel } from "./wiki-nav.ts";
import { frameWords } from "./wiki-frame-words.ts";
import { effortNeedItems, openNeeds, WORK_MAP_LANES } from "./wiki-work-card.ts";
import type { WikiListing } from "./wiki-filter.ts";

/**
 * The mode's key in the folds store. The store reads a `toggle:` key as ON,
 * and this mode defaults ON wherever a map exists, so the key stores the
 * exception: present means the reader turned grouping OFF.
 */
export const EFFORTS_OFF_TOGGLE_KEY = "toggle:no-efforts";

/** An effort fold's key: `effort:<id>`. Its `closed:` spelling is written only
 *  for a fold that defaults open. */
export const EFFORT_FOLD_PREFIX = "effort:";

/** How many effort folds start open: the most recently active ones. */
export const EFFORTS_OPEN_DEFAULT = 3;

/** The effort states whose folds may start open (D14): the Moving lane of
 *  `WORK_MAP_LANES`, which only the rail reads. */
export const EFFORT_MOVING_STATES: readonly EffortState[] = WORK_MAP_LANES.find((l) => l.id === "moving")!.states;

/** The states whose folds may start open, per map kind: a themes map opens
 *  its `new` and `rising` themes (theme map P2). */
export const EFFORT_OPEN_STATES: { readonly [K in WorkSurfaceKind]: readonly string[] } = {
  work: EFFORT_MOVING_STATES,
  themes: ["new", "rising"] satisfies readonly ThemeState[],
};

/** May this effort's fold start open? A fold with no `kind` is a work map's. */
export function effortMayStartOpen(e: Pick<RailEffort, "state" | "kind">): boolean {
  return EFFORT_OPEN_STATES[e.kind ?? "work"].includes(e.state);
}

/** How many rows an open fold shows before «+N more», per rail lens (D4 in
 *  plan `muninn-wiki-rail-effort-headings`): All draws the lineage tree, so it
 *  needs room for a source and its derived pages; Overview is the calm rail. */
export const EFFORT_ROWS_SHOWN = { all: 8, overview: 3 } as const;

/** An open fold's «+N more» key: `effort-all:<id>`. Stored means every row
 *  shows; absent means the cut, `EFFORT_ROWS_SHOWN.all`. */
export const EFFORT_ALL_PREFIX = "effort-all:";

export function effortAllKey(id: string): string {
  return EFFORT_ALL_PREFIX + id;
}

export function effortFoldKey(id: string): string {
  return EFFORT_FOLD_PREFIX + id;
}

/** The fold keys of earlier work, apart from a living effort's (they have a
 *  budget of their own, `EARLIER_FOLDS_MAX`): an earlier effort in the Earlier
 *  tab, and a living effort's «Earlier in this effort». Both start closed;
 *  `-all` is the open fold's «+N more». */
export const EARLIER_FOLD_PREFIX = "earlier:";
export const EARLIER_IN_FOLD_PREFIX = "earlier-in:";
export const earlierFoldKeys = (id: string) => ({ fold: EARLIER_FOLD_PREFIX + id, all: `earlier-all:${id}` });
export const earlierInFoldKeys = (id: string) => ({ fold: EARLIER_IN_FOLD_PREFIX + id, all: `earlier-in-all:${id}` });
export const EARLIER_KEY_PREFIXES = [EARLIER_FOLD_PREFIX, EARLIER_IN_FOLD_PREFIX, "earlier-all:", "earlier-in-all:"] as const;

/** What an effort fold row says about its effort. */
export interface RailEffort {
  id: string;
  name: string;
  state: EffortState | ThemeState;
  /** The map's kind; absent reads as `work`. Picks the default-open states. */
  kind?: WorkSurfaceKind;
  /** The parent effort's id (a work map's sub-effort); absent on a top-level
   *  effort and on every theme. The Efforts tab indents it under its parent. */
  parent?: string;
  /** The map's one-line summary, raw: `⟦relPath⟧` markers and all. The
   *  painter renders it as plain text through the card's `proseText`. */
  oneLine: string;
  /** The keys (`needKey`) of the map's Needs-you items for this effort; the
   *  painter subtracts the ones ✓ on the card, as the effort page does. */
  needs: string[];
  /** Page key (normalized relPath) → the page's role in this effort. */
  roles: ReadonlyMap<string, string>;
  /** The map's Next and «why together», raw like `oneLine` (a work map only):
   *  the ⓘ popover reads them (D3). */
  next?: string;
  why?: string;
  /** A theme's takeaway and disagreement, raw (a themes map only, D10). */
  takeaway?: string;
  disagreement?: string;
  /** Page key → the key of the page it was derived from, when the map says so
   *  and that page is in this effort. Absent: every row is a root. */
  derivedFrom?: ReadonlyMap<string, string>;
  /** Page key → its index in the map's page list: a source's derived pages
   *  are drawn in this order (D4). Absent: the order they were handed in. */
  mapOrder?: ReadonlyMap<string, number>;
  /** Set on an effort that left the map: it draws in the Earlier tab, with
   *  «earlier» and this day in place of its stored state word. */
  earlier?: { lastWorkMs: number };
}

/** Where one row of an open fold hangs on the derived-from tree (D4). */
export interface RailTreeSpot {
  /** 0 for a root (a row hanging off the heading), one more per source. */
  depth: number;
  /** `lasts[i]`: the row's ancestor at depth `i` (the row itself at `depth`)
   *  is the last of its siblings, so no guide line continues below it at
   *  that level. Length `depth + 1`. */
  lasts: boolean[];
  /** The row has a derived row below it in the shown set. */
  kids: boolean;
}

/** The rail indents a fold's tree at most this many levels (D4). A deeper
 *  row is drawn at the last level, where every row at or past the cap shares
 *  one column: its elbow is ├ while anything drawn in that column follows. */
export const EFFORT_TREE_LEVELS = 3;

/** What the painter draws left of one row in an open fold's tree. */
export interface RailTreeDraw {
  /** The drawn indent level, 0 to `EFFORT_TREE_LEVELS - 1` for a lineage
   *  row; one more than its row's for an attachment child. */
  level: number;
  /** `lines[i]`: a guide line runs the row's full height at level `i`. */
  lines: boolean[];
  /** The row's own elbow at `level`: ├ (`mid`), └ (`end`), or none (an
   *  attachment child, which hangs under its row, not on the tree). */
  elbow: "mid" | "end" | null;
}

/** A lineage row's drawing: the levels above it continue where their row is
 *  not the last of its siblings. Every row at or past the cap is drawn in the
 *  cap's column, so that column's line runs on past this row while the row or
 *  any ancestor from the cap down has a later sibling, or while a row at the
 *  cap has derived rows to come (they are drawn in the same column). */
export function treeDraw(spot: RailTreeSpot): RailTreeDraw {
  const cap = EFFORT_TREE_LEVELS - 1;
  const level = Math.min(spot.depth, cap);
  const lines = spot.lasts.slice(0, level).map((last) => !last);
  const continues = spot.lasts.slice(level).some((last) => !last) || (spot.depth >= cap && spot.kids);
  return { level, lines, elbow: continues ? "mid" : "end" };
}

/** An attachment child under a row drawn as `parent`: one level deeper, no
 *  elbow, keeping every line that continues past its row — the row's own
 *  level when the row has a later sibling, and the level below when the row
 *  has derived rows still to come (`kids`). A row at the cap draws its
 *  derived rows in its own column, which its `mid` elbow already carries, so
 *  no line goes past the cap. */
export function attachDraw(parent: RailTreeDraw, kids: boolean): RailTreeDraw {
  const lines = [...parent.lines];
  if (parent.elbow !== null) lines.push(parent.elbow === "mid");
  if (kids && parent.elbow !== null && parent.level < EFFORT_TREE_LEVELS - 1) lines.push(true);
  return { level: parent.level + 1, lines, elbow: null };
}

/**
 * The shown rows of an open fold in lineage order (D4), as `lineageOrder` in
 * `wiki-effort-page.ts` orders an effort page's pages, but over the SHOWN set
 * only: a row whose source is not shown is a root. `rows` come newest first;
 * roots are ordered by the newest row in their subtree, a source's derived
 * rows by map order. A self-reference is a root; a row no root reaches (a
 * `derivedFrom` cycle) follows as a root, first in map order, as there. `trunkContinues` says something is
 * drawn after the last root on the trunk (the fold's «+N more»), so the last
 * root is not the trunk's last.
 */
export function railLineageOrder<T>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  effort: Pick<RailEffort, "derivedFrom" | "mapOrder">,
  trunkContinues = false,
): { row: T; spot: RailTreeSpot }[] {
  const rank = new Map(rows.map((r, i) => [keyOf(r), i] as const));
  const sourceOf = (k: string): string | undefined => {
    const src = effort.derivedFrom?.get(k);
    return src !== undefined && src !== k && rank.has(src) ? src : undefined;
  };
  const order = (k: string) => effort.mapOrder?.get(k) ?? Number.MAX_SAFE_INTEGER;
  const childrenOf = new Map<string, T[]>();
  for (const r of rows) {
    const src = sourceOf(keyOf(r));
    if (src === undefined) continue;
    childrenOf.set(src, [...(childrenOf.get(src) ?? []), r]);
  }
  for (const list of childrenOf.values()) list.sort((a, b) => order(keyOf(a)) - order(keyOf(b)) || rank.get(keyOf(a))! - rank.get(keyOf(b))!);
  // The newest rank in each root's subtree, over the rows a walk reaches.
  const reached = new Set<string>();
  const newestUnder = (r: T): number => {
    const k = keyOf(r);
    if (reached.has(k)) return Number.MAX_SAFE_INTEGER;
    reached.add(k);
    return Math.min(rank.get(k)!, ...(childrenOf.get(k) ?? []).map(newestUnder));
  };
  const roots = rows
    .filter((r) => sourceOf(keyOf(r)) === undefined)
    .map((r) => ({ r, newest: newestUnder(r) }))
    .sort((a, b) => a.newest - b.newest)
    .map((x) => x.r);
  // A cycle: no root reaches it. Each such row becomes a root in map order,
  // as `lineageOrder` walks the effort page's leftovers.
  const byMap = [...rows].sort((a, b) => order(keyOf(a)) - order(keyOf(b)) || rank.get(keyOf(a))! - rank.get(keyOf(b))!);
  for (const r of byMap) {
    if (reached.has(keyOf(r))) continue;
    newestUnder(r);
    roots.push(r);
  }
  const out: { row: T; spot: RailTreeSpot }[] = [];
  const seen = new Set<string>();
  const walk = (r: T, lasts: boolean[]): void => {
    const k = keyOf(r);
    if (seen.has(k)) return;
    seen.add(k);
    const kids = (childrenOf.get(k) ?? []).filter((c) => !seen.has(keyOf(c)) && !roots.includes(c));
    out.push({ row: r, spot: { depth: lasts.length - 1, lasts, kids: kids.length > 0 } });
    kids.forEach((c, i) => walk(c, [...lasts, i === kids.length - 1]));
  };
  roots.forEach((r, i) => walk(r, [i === roots.length - 1 && !trunkContinues]));
  return out;
}

/** ✋ on a fold: the effort's Needs-you items not in `done`, which in the reader is
 *  `workMapSettledSet`: marked done on the card, or struck by its GitHub check. */
export function effortNeedsOpen(effort: Pick<RailEffort, "needs">, done: ReadonlySet<string>): number {
  return openNeeds(effort.needs.map((key) => ({ key })), done).length;
}

/** The efforts that fold (D14): those with a page in Activity. Computed once,
 *  in `railInputFor`, and handed to `buildRail` as `RailInput.effortFolds`. */
export function foldedEffortIds(activity: readonly { page: WikiListing }[], efforts: ReadonlyMap<string, RailEffort>): Set<string> {
  const out = new Set<string>();
  for (const r of activity) {
    const e = efforts.get(normalizeRel(r.page.relPath));
    if (e) out.add(e.id);
  }
  return out;
}

/** The fold that lists `p`, or undefined. A culled page is never listed: it
 *  stays where culled pages go with retired shown (X2). */
export function effortFoldOf(p: WikiListing, efforts: ReadonlyMap<string, RailEffort>, folded: ReadonlySet<string>): RailEffort | undefined {
  if (p.culled) return undefined;
  const e = efforts.get(normalizeRel(p.relPath));
  return e && folded.has(e.id) ? e : undefined;
}

/** View options' `group by effort` checkbox, in the map's own words: a themes
 *  map folds by theme. The work strings are the page shell's markup. */
export function effortsToggleWords(themes: boolean): { label: string; title: string } {
  const w = frameWords();
  return themes ? { label: w.byTheme, title: w.byThemeTitle } : { label: w.byEffort, title: w.byEffortTitle };
}

/** Is the reader's mode on? Off on a wiki with no map, whatever is stored. */
export function effortsOn(openFolds: readonly string[], hasMap: boolean): boolean {
  // The folds store's own comparison (`isFoldOpen`), inlined: `wiki-recents.ts`
  // imports this module, so importing it back would be a cycle.
  return hasMap && !openFolds.some((k) => normalizeRel((k || "").trim()) === EFFORTS_OFF_TOGGLE_KEY);
}

/**
 * Page key (normalized relPath) → its effort, over the live listing. A
 * sub-effort is its own entry, as flat as its parent (the rail does not
 * nest). A page two efforts list belongs to the first one in map order, so a
 * page sits in one fold.
 */
export function railEffortIndex(
  map: AnyWorkMap,
  pages: readonly WikiListing[],
  now: number,
  opts: { folders?: boolean } = {},
): Map<string, RailEffort> {
  const out = new Map<string, RailEffort>();
  const themes = isThemeMap(map);
  const lineage = new Map<RailEffort, Map<string, string>>();
  for (const e of joinWorkMap(map, pages, now).efforts) {
    const roles = new Map<string, string>();
    const needs = effortNeedItems(map.needsYou, e.id).map((n) => n.key);
    const derivedFrom = new Map<string, string>();
    const mapOrder = new Map<string, number>();
    const prose =
      "takeaway" in e
        ? { takeaway: e.takeaway ?? "", disagreement: e.disagreement ?? "" }
        : { next: (e as { next?: string }).next ?? "", why: (e as { why?: string }).why ?? "" };
    const parent = themes ? undefined : (e as { parent?: string }).parent;
    const effort: RailEffort = {
      id: e.id, name: e.name, state: e.state, oneLine: e.oneLine, needs, roles, ...prose, derivedFrom, mapOrder,
      ...(themes ? { kind: "themes" as const } : {}),
      ...(parent && parent !== e.id ? { parent } : {}),
    };
    e.pages.forEach((p, i) => {
      const key = normalizeRel(p.page.relPath);
      if (out.has(key)) return;
      out.set(key, effort);
      roles.set(key, p.role);
      mapOrder.set(key, i);
      if (p.derivedFrom !== undefined) derivedFrom.set(key, normalizeRel(p.derivedFrom));
    });
    lineage.set(effort, derivedFrom);
  }
  // `folders` (the rail only, a work map only): a page no effort lists, in a
  // folder named after a page one does (`plans/<stem>/…` beside
  // `plans/<stem>.mdx`), joins that page's effort, derived from it. Without
  // this, 131 unlisted control reports filled melosys-kode-wiki's 10 Activity
  // rows on 2026-12-13 and no fold formed. The head card leaves it off: its
  // tree lists the map's pages only. A page whose `effort:` names another
  // effort the map knows, live or retired, stays out of the folder: it stays
  // wherever the join left it, which may be no effort. One naming the
  // owner's effort, or a slug the map does not know, takes the folder's
  // effort.
  if (!opts.folders || themes) return out;
  joinFolders(map, pages, out, (effort, key, owner) => {
    out.set(key, effort);
    lineage.get(effort)!.set(key, owner);
  });
  return out;
}

/** The `folders` rule: hands `join` each page outside `listed` that sits in a
 *  folder named after a page inside it, with that page's effort and key.
 *  `others`: efforts the map does not know whose declared pages stay out too. */
function joinFolders(
  map: AnyWorkMap,
  pages: readonly WikiListing[],
  held: ReadonlyMap<string, RailEffort>,
  join: (effort: RailEffort, key: string, owner: string) => void,
  others: readonly string[] = [],
): void {
  const listed = new Map(held);
  const known = new Set([...(map.efforts ?? []).map((e) => e.id), ...(map.retired ?? []).map((r) => r.id), ...others]);
  for (const p of pages) {
    const key = normalizeRel(p.relPath);
    if (listed.has(key)) continue;
    const owner = folderOwner(key, listed);
    if (!owner) continue;
    const effort = listed.get(owner)!;
    const declared = declaredEffortOf(p as JoinablePage);
    if (declared !== undefined && declared !== effort.id && known.has(declared)) continue;
    join(effort, key, owner);
  }
}

/** What the tabs draw when the wiki has an earlier list (plan
 *  `muninn-wiki-rail-tabs`, PR 2). A page is in at most one of the three. */
export interface RailEarlier {
  /** Page key → its living effort: `railEffortIndex` with `folders`, minus
   *  the folder pages an entry holds, since an entry claims before a folder. */
  efforts: Map<string, RailEffort>;
  /** Page key → the earlier effort that holds it. */
  earlier: Map<string, RailEffort>;
  /** Page key → the living effort whose «Earlier in this effort» holds it,
   *  with the sub-fold's own roles and tree. */
  within: Map<string, RailEffort>;
  /** The list has the series script's mark: every series is in an effort, so
   *  the tabs draw no shelf (PR 3, D26). */
  placed?: true;
  /** With the mark: the same three without the pages the placing rule put in an
   *  entry. Only the series' newest-plan dots read it, so placing a series
   *  moves none. A `map` page a person's `effort:` key moved reads as in no
   *  entry, since the list does not say where it was: its series can get a dot
   *  it did not have. */
  beforePlacing?: RailEarlier;
}

/** A placed list without the placing rule's pages (`isPlacedPage`, which a
 *  browser bundle cannot import: its file reads the disk) and without the mark. */
function beforePlacing({ placed: _, ...list }: JoinableEarlierList): JoinableEarlierList {
  return { ...list, entries: list.entries.map((e) => ({ ...e, pages: e.pages.filter((p) => p.source !== "series" && p.source !== "declared") })) };
}

/** {@link RailEarlier} of a work map and its earlier list. A page is claimed by
 *  the first of: a living effort, an entry, the folder of a page one of those
 *  two holds. */
export function railEarlierOf(map: AnyWorkMap, pages: readonly WikiListing[], now: number, list: JoinableEarlierList): RailEarlier {
  const out: RailEarlier = {
    efforts: railEffortIndex(map, pages, now),
    earlier: new Map(),
    within: new Map(),
    ...(list.placed ? { placed: true as const, beforePlacing: railEarlierOf(map, pages, now, beforePlacing(list)) } : {}),
  };
  const joined = joinWorkMap(map, pages, now, list) as JoinedWorkMap<WikiListing>;
  const fold = (into: Map<string, RailEffort>, base: Omit<RailEffort, "roles" | "derivedFrom" | "mapOrder">, held: readonly JoinedEffortPage<WikiListing>[]) => {
    const roles = new Map<string, string>();
    const derivedFrom = new Map<string, string>();
    const mapOrder = new Map<string, number>();
    const effort: RailEffort = { ...base, roles, derivedFrom, mapOrder };
    held.forEach((p, i) => {
      const key = normalizeRel(p.page.relPath);
      into.set(key, effort);
      roles.set(key, p.role);
      mapOrder.set(key, i);
      if (p.derivedFrom !== undefined) derivedFrom.set(key, normalizeRel(p.derivedFrom));
    });
  };
  for (const e of joined.efforts) {
    if (!e.earlierPages?.length) continue;
    const { id, name, state, oneLine, next, why, parent } = e;
    const needs = effortNeedItems(map.needsYou, id).map((n) => n.key);
    fold(out.within, { id, name, state, oneLine, needs, next, why, ...(parent && parent !== id ? { parent } : {}) }, e.earlierPages);
  }
  for (const e of joined.earlier ?? []) {
    const { id, name, state, oneLine, parent, lastWorkMs } = e satisfies JoinedEarlierEffort<WikiListing>;
    fold(out.earlier, { id, name, state, oneLine, needs: [], ...(parent && parent !== id ? { parent } : {}), earlier: { lastWorkMs } }, e.pages);
  }
  const maps = [out.efforts, out.within, out.earlier];
  joinFolders(
    map,
    pages,
    new Map(maps.flatMap((m) => [...m])),
    (effort, key, owner) => {
      maps.find((m) => m.get(owner) === effort)!.set(key, effort);
      (effort.derivedFrom as Map<string, string>).set(key, owner);
    },
    list.entries.map((e) => e.id),
  );
  return out;
}

/** A preview of the run over the rest as the Earlier tab draws it (plan
 *  `muninn-wiki-rail-tabs`, PR 4): nothing in it is written yet, so no other
 *  surface reads it. */
export interface RailPreview {
  /** The new efforts, then the efforts that get pages, each with only those
   *  pages: they are its `roles`. */
  efforts: readonly { effort: RailEffort; isNew: boolean }[];
  /** What the preview holds, for the line above the list. */
  totals: { created: number; gets: number; pages: number };
}

export function railPreviewOf(sent: readonly PreviewEffort[], pages: readonly WikiListing[]): RailPreview {
  const listed = new Set(pages.filter((p) => !p.culled).map((p) => normalizeRel(p.relPath)));
  const created = sent.filter((e) => e.isNew).length;
  return {
    efforts: sent.map(({ id, name, oneLine, isNew, pages: gets, from }) => {
      const here = gets.map((p) => ({ key: normalizeRel(p.id), role: p.role })).filter((p) => listed.has(p.key));
      return {
        isNew,
        effort: {
          id, name, oneLine, state: "quiet" as const, needs: [],
          roles: new Map(here.map((p) => [p.key, p.role])),
          mapOrder: new Map(here.map((p, i) => [p.key, i])),
          derivedFrom: new Map(from.map(([page, source]) => [normalizeRel(page), normalizeRel(source)])),
        },
      };
    }),
    totals: { created, gets: sent.length - created, pages: sent.reduce((n, e) => n + e.pages.length, 0) },
  };
}

const OWNER_EXTS = [".mdx", ".md", ".html"];

/** The nearest map-listed page whose stem names one of `key`'s folders. */
function folderOwner(key: string, listed: ReadonlyMap<string, RailEffort>): string | undefined {
  const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
  for (let dir = parent(key); dir; dir = parent(dir)) {
    const hit = OWNER_EXTS.map((ext) => dir + ext).find((k) => listed.has(k));
    if (hit) return hit;
  }
  return undefined;
}

// ── The rail's tabs (plan `muninn-wiki-rail-tabs`, PR 1, D2, D13) ─────────

/** The three tabs effort mode draws, in their order on screen. */
export const RAIL_TABS = ["efforts", "latest", "earlier"] as const;
export type RailTab = (typeof RAIL_TABS)[number];

/** A stored tab name, or `efforts` (the tab that opens first) for anything else. */
export function parseRailTab(raw: unknown): RailTab {
  return (RAIL_TABS as readonly unknown[]).includes(raw) ? (raw as RailTab) : "efforts";
}

/** The Earlier tab's chips on a placed list (PR 3, D30), in their order on
 *  screen; one is on at a time. */
export const EARLIER_CHIPS = ["all", "open", "finished", "none"] as const;
/** `preview` (PR 4) is drawn after them, and only while there is a preview. */
export type EarlierChip = (typeof EARLIER_CHIPS)[number] | "preview";

export function parseEarlierChip(raw: unknown): EarlierChip {
  return raw === "preview" || (EARLIER_CHIPS as readonly unknown[]).includes(raw) ? (raw as EarlierChip) : "all";
}

/** A tab's label: the first tab says Themes on a themes map. */
export function railTabLabel(tab: RailTab, themes: boolean): string {
  const w = frameWords();
  return tab === "efforts" ? (themes ? w.tabThemes : w.tabEfforts) : tab === "latest" ? w.tabLatest : w.tabEarlier;
}

/**
 * The efforts the Efforts tab lists, in its order (PR 1): every effort of
 * the index with a page in `pages` (the listing under the facets) that is not
 * culled, by last work, newest first; a sub-effort right under its parent.
 * A parent's place is the newest work in it or any effort below it, so a fresh
 * sub-effort does not sit under a stale parent far down the list. A sub-effort
 * whose parent lists no page here is a top-level effort. `ageOf` is a page's
 * age (smaller is newer); a tie keeps map order. `within` (the pages under
 * «Earlier in this effort») adds an effort only when `index` has no page of it
 * here: its earlier pages would otherwise be on no heading.
 */
export function orderRailEfforts(
  index: ReadonlyMap<string, RailEffort>,
  pages: readonly WikiListing[],
  ageOf: (p: WikiListing) => number,
  within?: ReadonlyMap<string, RailEffort>,
): RailEffort[] {
  const age = new Map<string, number>();
  const byId = new Map<string, RailEffort>();
  const mapOrder = new Map<string, number>();
  for (const from of [index, within]) {
    const before = new Set(byId.keys());
    for (const e of from?.values() ?? []) if (!mapOrder.has(e.id)) mapOrder.set(e.id, mapOrder.size);
    for (const p of pages) {
      const e = from?.get(normalizeRel(p.relPath));
      if (!e || p.culled || before.has(e.id)) continue;
      byId.set(e.id, e);
      age.set(e.id, Math.min(age.get(e.id) ?? Infinity, ageOf(p)));
    }
  }
  const kids = new Map<string, RailEffort[]>();
  const roots: RailEffort[] = [];
  for (const e of byId.values()) {
    if (e.parent && e.parent !== e.id && byId.has(e.parent)) kids.set(e.parent, [...(kids.get(e.parent) ?? []), e]);
    else roots.push(e);
  }
  const newest = new Map<string, number>();
  const seen = new Set<string>();
  const subtree = (e: RailEffort): number => {
    if (newest.has(e.id)) return newest.get(e.id)!;
    if (seen.has(e.id)) return Infinity;
    seen.add(e.id);
    const v = Math.min(age.get(e.id) ?? Infinity, ...(kids.get(e.id) ?? []).map(subtree));
    newest.set(e.id, v);
    return v;
  };
  const order = (list: RailEffort[]) =>
    [...list].sort((a, b) => subtree(a) - subtree(b) || mapOrder.get(a.id)! - mapOrder.get(b.id)!);
  const out: RailEffort[] = [];
  const placed = new Set<string>();
  const walk = (e: RailEffort): void => {
    if (placed.has(e.id)) return;
    placed.add(e.id);
    out.push(e);
    for (const k of order(kids.get(e.id) ?? [])) walk(k);
  };
  for (const r of order(roots)) walk(r);
  // A parent cycle reaches no root: each such effort follows, in map order.
  for (const e of order([...byId.values()])) walk(e);
  return out;
}
