/**
 * `joinWorkMap(map, pages)` — the one helper every work-map surface joins the
 * stored map to the live listing through. By relPath, so a page renamed or
 * deleted since the run drops out of its effort rather than linking nowhere.
 */

import path from "node:path";

import { normalizeRelPath } from "../rel-path.ts";
import {
  authoredHeadsOf,
  declaredEffortOf,
  effortHead,
  labelMovedAway,
  pageNewerThanRun,
  pageNewestMs,
  roleFromFolder,
  sameEffortName,
  type DatedPage,
  type EffortHeadPage,
} from "./ids.ts";
import type { WorkMap, WorkMapEffort } from "./schema.ts";
import type { ThemeMap, ThemeMapTheme } from "./theme-schema.ts";

/** Either stored kind, as the GET serves it (`map-file.ts` parses by `kind`). */
export type AnyWorkMap = WorkMap | ThemeMap;

/** A themes map: the one stored kind that carries `kind`. */
export function isThemeMap(map: AnyWorkMap): map is ThemeMap {
  return (map as { kind?: unknown }).kind === "themes";
}

type PageRole = WorkMapEffort["pages"][number]["role"] | ThemeMapTheme["pages"][number]["role"];

export interface JoinedEffortPage<P, R extends PageRole = WorkMapEffort["pages"][number]["role"]> {
  id: string;
  role: R;
  derivedFrom?: string;
  page: P;
  /** Placed by the reader from the page's `effort:`, not by the run (P6). */
  joined?: true;
}

type JoinedOf<E extends { pages: { role: PageRole }[] }, P> = Omit<E, "pages"> & {
  pages: JoinedEffortPage<P, E["pages"][number]["role"]>[];
  /** Map pages of this effort that now declare another effort, and where to. */
  movedOut: { id: string; to: string }[];
};

export type JoinedEffort<P> = JoinedOf<WorkMapEffort, P>;
/** A theme joined: the theme fields (`takeaway`, `hubs`, `weekly`, …) kept. */
export type JoinedTheme<P> = JoinedOf<ThemeMapTheme, P>;

type JoinedMapOf<M extends AnyWorkMap, E, P> = Omit<M, "efforts" | "loose" | "needsYou"> & {
  efforts: E[];
  needsYou: (M["needsYou"][number] & { pages: string[] })[];
  loose: P[];
};

export type JoinedWorkMap<P> = JoinedMapOf<WorkMap, JoinedEffort<P>, P>;
export type JoinedThemeMap<P> = JoinedMapOf<ThemeMap, JoinedTheme<P>, P>;
export type JoinedAnyMap<P> = JoinedWorkMap<P> | JoinedThemeMap<P>;

/** The listing fields the join reads; the head-page fields (effort-names P2)
 *  are what `effortHead` orders and overlays by. */
export type JoinablePage = { relPath: string; effort?: string; plan_status?: string; culled?: boolean } & DatedPage & EffortHeadPage;

/**
 * Keep only map pages the listing still holds, each joined to its page; a
 * `derivedFrom` naming a page that dropped out is cleared. An effort left with
 * no pages stays (the card can still say it existed); a page's relPath is
 * rewritten to the listing's spelling. A prose marker `⟦relPath⟧` to a page
 * the listing no longer holds becomes its file stem (the map keeps no titles).
 * A duplicate effort id keeps the first effort, so every surface sees unique ids.
 *
 * Declared pages (P6) join at once, so a page written today shows under its
 * effort before the next run. For a listed page whose valid `effort:` names S,
 * where S is in the map's `efforts` or `retired`:
 * - a map page (in an effort or in loose) declaring another effort leaves it
 *   (recorded in that effort's `movedOut`) and, when S is in `efforts`, joins
 *   S keeping its role but not its `derivedFrom`;
 * - a page the map does not hold joins S only when it is newer than the run
 *   ({@link pageNewerThanRun}), with its folder's role; older declared pages
 *   stay out of the reader as they stay out of the map;
 * - a page declaring a retired id shows on that id's effort page only.
 * Joined pages list first in their effort, newest first ({@link pageNewestMs}:
 * an uncommitted edit counts its mtime). `now` is the future-date guard's
 * clock. An unknown or invalid id moves nothing.
 *
 * A themes map joins the same way: a theme has no `why`/`next` (left absent),
 * its prose fields `takeaway` and `disagreement` get the marker rewrite, and
 * every other theme field rides through. A page declaring a theme joins it as
 * a `source`.
 */
export function joinWorkMap<P extends JoinablePage>(map: WorkMap, pages: readonly P[], now?: number): JoinedWorkMap<P>;
export function joinWorkMap<P extends JoinablePage>(map: ThemeMap, pages: readonly P[], now?: number): JoinedThemeMap<P>;
export function joinWorkMap<P extends JoinablePage>(map: AnyWorkMap, pages: readonly P[], now?: number): JoinedAnyMap<P>;
export function joinWorkMap<P extends JoinablePage>(anyMap: AnyWorkMap, pages: readonly P[], now: number = Date.now()): JoinedAnyMap<P> {
  // One code path for both kinds; the work branch reads exactly what it read
  // before, so a work map joins byte-identically.
  const themes = isThemeMap(anyMap);
  const map = anyMap as WorkMap;
  // Anchored to the run: a viewer clock behind it must not make post-run dates look future.
  const clock = Math.max(now, map.runAtMs);
  const byKey = new Map(pages.map((p) => [normalizeRelPath(p.relPath), p]));
  const find = (rel: string) => byKey.get(normalizeRelPath(rel));
  const text = (s: string) =>
    s.replace(/⟦([^⟧]+)⟧/g, (_m, rel: string) => {
      const page = find(rel);
      return page ? `⟦${page.relPath}⟧` : path.posix.basename(rel).replace(/\.[^.]+$/, "");
    });
  // Effort-names P2: the head page's live label is the effort's name at once.
  const heads = themes ? null : authoredHeadsOf(map.efforts);
  const efforts: JoinedEffort<P>[] = map.efforts
    .filter((e, i, all) => all.findIndex((x) => x.id === e.id) === i)
    .map((e) => {
      const joined: JoinedEffortPage<P>[] = [];
      for (const pg of e.pages) {
        const page = find(pg.id);
        if (!page) continue;
        const from = pg.derivedFrom !== undefined ? find(pg.derivedFrom) : undefined;
        joined.push({ id: page.relPath, role: pg.role, ...(from ? { derivedFrom: from.relPath } : {}), page });
      }
      const t = e as unknown as Partial<ThemeMapTheme>;
      return {
        ...e,
        ...(heads ? authoredOverlay(e, pages, heads, find) : {}),
        oneLine: text(e.oneLine),
        ...(themes
          ? { takeaway: text(t.takeaway ?? ""), disagreement: text(t.disagreement ?? "") }
          : { why: text(e.why), next: text(e.next), ...(e.proposedWhy !== undefined && proposalShown(e, pages, heads!, find) ? { proposedWhy: text(e.proposedWhy) } : {}) }),
        related: e.related.map((r) => ({ ...r, why: text(r.why) })),
        pages: joined,
        movedOut: [],
      };
    });
  let loose = map.loose.map(find).filter((p): p is P => !!p);

  const byId = new Map(efforts.map((e) => [e.id, e]));
  const retired = new Set((map.retired ?? []).map((r) => r.id));
  const looseKeys = new Set(loose.map((p) => normalizeRelPath(p.relPath)));
  const arrivals = new Map<string, JoinedEffortPage<P>[]>();
  for (const page of pages) {
    const slug = declaredEffortOf(page);
    if (slug === undefined || (!byId.has(slug) && !retired.has(slug))) continue;
    const key = normalizeRelPath(page.relPath);
    const home = efforts.find((e) => e.pages.some((p) => normalizeRelPath(p.id) === key));
    if (home?.id === slug) continue;
    const inMap = home !== undefined || looseKeys.has(key);
    if (!inMap && !pageNewerThanRun(page, map.runAtMs, clock)) continue;
    let role: JoinedEffortPage<P>["role"] = themes ? ("source" as unknown as JoinedEffortPage<P>["role"]) : roleFromFolder(page.relPath);
    if (home) {
      const at = home.pages.findIndex((p) => normalizeRelPath(p.id) === key);
      role = home.pages[at]!.role;
      home.pages.splice(at, 1);
      home.movedOut.push({ id: page.relPath, to: slug });
    }
    if (looseKeys.has(key)) loose = loose.filter((p) => normalizeRelPath(p.relPath) !== key);
    if (!byId.has(slug)) continue;
    arrivals.set(slug, [...(arrivals.get(slug) ?? []), { id: page.relPath, role, page, joined: true }]);
  }
  for (const [slug, list] of arrivals) {
    const target = byId.get(slug)!;
    list.sort((a, b) => pageNewestMs(b.page, clock) - pageNewestMs(a.page, clock));
    target.pages = [...list, ...target.pages];
  }

  return {
    ...map,
    summary: text(map.summary),
    efforts,
    needsYou: map.needsYou.map((n) => ({
      ...n,
      title: text(n.title),
      why: text(n.why),
      action: text(n.action),
      ...("waits" in n && typeof n.waits === "string" ? { waits: text(n.waits) } : {}),
      pages: n.pages.map(find).filter((p): p is P => !!p).map((p) => p.relPath),
    })),
    loose,
  } as JoinedAnyMap<P>;
}

/** The live authored name of a stored effort: its head page's label, else,
 *  when that page moved to another effort with its label, the stored
 *  `authoredName`; undefined for an effort with neither. */
function liveLabel<P extends JoinablePage>(
  e: WorkMapEffort,
  pages: readonly P[],
  heads: ReadonlyMap<string, string>,
  find: (rel: string) => P | undefined,
): { name: string; declined?: string } | undefined {
  const head = effortHead(pages, e.id, heads);
  if (head) return { name: head.effortLabel!, ...(head.effortLabelDeclined ? { declined: head.effortLabelDeclined } : {}) };
  if (e.authoredName !== undefined && e.authoredHead !== undefined && labelMovedAway(find(e.authoredHead), e.id)) {
    return { name: e.authoredName, ...(e.authoredDeclined !== undefined ? { declined: e.authoredDeclined } : {}) };
  }
  return undefined;
}

/** Whether the stored proposal still shows: not when the live label differs
 *  from the one the run saw (`authoredName`), and not when it equals the live
 *  name or the declined value. */
function proposalShown<P extends JoinablePage>(
  e: WorkMapEffort,
  pages: readonly P[],
  heads: ReadonlyMap<string, string>,
  find: (rel: string) => P | undefined,
): boolean {
  if (e.proposedName === undefined) return false;
  const live = liveLabel(e, pages, heads, find);
  if (live?.name !== e.authoredName) return false;
  if (live && (sameEffortName(e.proposedName, live.name) || (live.declined !== undefined && sameEffortName(e.proposedName, live.declined)))) return false;
  return true;
}

/** The name and proposal fields a work-map effort joins with (effort-names P2). */
function authoredOverlay<P extends JoinablePage>(
  e: WorkMapEffort,
  pages: readonly P[],
  heads: ReadonlyMap<string, string>,
  find: (rel: string) => P | undefined,
): Partial<WorkMapEffort> {
  const live = liveLabel(e, pages, heads, find);
  const shown = proposalShown(e, pages, heads, find);
  return {
    ...(live ? { name: live.name } : {}),
    ...(shown ? {} : { proposedName: undefined, proposedWhy: undefined }),
  };
}

/**
 * What the listing says about declared pages that a join reads: each valid
 * declaration with whether the page is newer than the run. The card re-joins
 * when this changes though the run did not.
 */
export function declarationKey(pages: readonly JoinablePage[], runAtMs: number, now: number = Date.now()): string {
  const at = Math.max(now, runAtMs);
  return pages
    .flatMap((p) => {
      const slug = declaredEffortOf(p);
      return slug === undefined
        ? []
        : [`${normalizeRelPath(p.relPath)}\u0000${slug}\u0000${pageNewerThanRun(p, runAtMs, at) ? 1 : 0}\u0000${pageNewestMs(p, at)}\u0000${p.effortLabel ?? ""}\u0000${p.effortLabelDeclined ?? ""}`];
    })
    .sort()
    .join("\u0001");
}
