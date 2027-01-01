/**
 * What the map's page gets: the saved spots (`page-map.ts`) joined with the wiki
 * as it is, so a title is always today's, a page that is gone is not there, and
 * one with no spot yet is counted. Pure.
 */
import { isAbbreviation } from "../../format/abbreviations.ts";
import { displayTitleOf } from "../core/wiki-filter.ts";
import { coverageKey } from "../index-coverage.ts";
import { normalizeRelPath, stripFrontmatter, type WikiIndex, type WikiPageMeta } from "../store.ts";
import { drawLand, type LandPage } from "./page-map-land.ts";
import { firstSentence, isMapPage } from "./page-map-place.ts";
import type { PageMapAnswer, PageMapArea, PageMapKind, PageMapPage, PageMapPlace } from "./page-map-types.ts";
import type { PageMap, PageMapLine } from "./page-map.ts";
import { addDays, createdDayOf } from "./theme-digest.ts";

/** A page is new for this many days, today among them. */
const NEW_DAYS = 14;
const SUBJECTS_MAX = 5;
const FIRST_MAX = 260;
/** How far a page counts when a name looks for a new spot. */
const NAME_SPREAD = { area: 0.07, place: 0.05 };

/** `isMapPage` lets only these four folders through. */
const KINDS: Record<string, PageMapKind> = { sources: "source", concepts: "concept", entities: "entity", analyses: "analysis" };
const kindOf = (relPath: string): PageMapKind => KINDS[relPath.split("/").at(-2)!]!;

type MapIndex = Pick<WikiIndex, "pages" | "backlinks">;

/** The page of the wiki with this path, when it has a spot on the map. */
export function pageOnMap(map: PageMap, index: Pick<WikiIndex, "pages">, relPath: string): WikiPageMeta | null {
  const key = coverageKey(relPath);
  if (!map.pages.some((l) => coverageKey(l.path) === key)) return null;
  return index.pages.find((p) => coverageKey(p.relPath) === key && isMapPage(p)) ?? null;
}

/** Is a page on the map unknown to the index, though the night did not find it gone? */
export function missesPages(map: PageMap, index: Pick<WikiIndex, "pages">): boolean {
  const known = new Set(index.pages.map((p) => coverageKey(p.relPath)));
  return map.pages.some((l) => !l.gone && !known.has(coverageKey(l.path)));
}

/** A single capital after a space, a bracket or a quote: «Ann B.», and not «R&D.». */
const INITIAL_RE = /[ \p{Ps}\p{Pi}\p{Pf}"']\p{Lu}$/u;

/** The night stops at «Dr.», and must: another sentence would be other words to place a page by. A reader's
 *  goes on after an initial and the short forms of `isAbbreviation`, but still stops at «Prof.» and «J.R.R.». */
function wholeSentence(text: string): string | undefined {
  for (const { 0: mark, index } of text.matchAll(/[.!?](?=\s|$)/g)) {
    if (index < 40) continue;
    const before = text.slice(0, index);
    const word = /[\p{L}\p{N}.]+$/u.exec(before)?.[0] ?? "";
    if (mark !== "." || !(INITIAL_RE.test(before) || isAbbreviation(word, text.slice(index + 1)))) return text.slice(0, index + 1);
  }
}

/** A page's first sentence, cut at a whole word with «…» when it is long. */
export function firstLines(content: string): string {
  const first = firstSentence(stripFrontmatter(content), wholeSentence).trim();
  if (first.length <= FIRST_MAX) return first;
  return `${first.slice(0, FIRST_MAX + 1).replace(/\s+\S*$/, "").replace(/[\s,;:–—(-]+$/, "").slice(0, FIRST_MAX)}…`;
}

/** For each area the others its pages link with, and how many pairs of pages do. */
function joinedAreas(pages: readonly PageMapPage[], backlinks: MapIndex["backlinks"]): Map<string, Map<string, number>> {
  const areaOf = new Map(pages.map((p) => [normalizeRelPath(p.path), p.area])), joined = new Map<string, Map<string, number>>();
  for (const [to, area] of areaOf) for (const from of new Set(backlinks.get(to))) {
    const other = areaOf.get(from);
    // Two that link to each other are one pair, counted where the path comes first.
    if (!other || other === area || (from > to && backlinks.get(from)?.includes(to))) continue;
    for (const [x, y] of [[area, other], [other, area]] as const) {
      const own = joined.get(x) ?? new Map<string, number>();
      joined.set(x, own.set(y, (own.get(y) ?? 0) + 1));
    }
  }
  return joined;
}

export async function pageMapAnswer(wiki: string, map: PageMap, index: MapIndex, today: string): Promise<PageMapAnswer> {
  const lines = new Map(map.pages.map((l) => [coverageKey(l.path), l]));
  const drawn: { page: WikiPageMeta; line: PageMapLine }[] = [];
  let waiting = 0;
  // One page for each key: a file may be listed under two spellings of its name.
  for (const [key, page] of new Map(index.pages.filter(isMapPage).map((p) => [coverageKey(p.relPath), p]))) {
    const line = lines.get(key);
    if (line) drawn.push({ page, line });
    else waiting++;
  }
  drawn.sort((a, b) => (a.line.path < b.line.path ? -1 : 1));

  const onMap = new Set(drawn.map(({ page }) => normalizeRelPath(page.relPath)));
  const pages = drawn.map(({ page, line }): PageMapPage => {
    const self = normalizeRelPath(page.relPath);
    const written = createdDayOf(page);
    return {
      path: page.relPath,
      title: displayTitleOf(page),
      names: page.aliases,
      tags: page.tags,
      kind: kindOf(page.relPath),
      day: written && written <= today ? written : line.day,
      at: line.at,
      area: line.area,
      place: line.place,
      links: new Set((index.backlinks.get(self) ?? []).filter((from) => from !== self && onMap.has(from))).size,
    };
  });

  const pathOf = new Map(pages.map((p) => [coverageKey(p.path), p.path]));
  const withRef = <T extends { ref?: string }>({ ref, ...name }: T) => {
    const page = ref && pathOf.get(coverageKey(ref));
    return { ...name, ...(page ? { ref: page } : {}) };
  };
  const newSince = addDays(today, 1 - NEW_DAYS);
  const newOf = (some: readonly PageMapPage[]) => some.filter((p) => p.day >= newSince).length;
  const land = await drawLand(pages satisfies LandPage[]);
  const byArea = Map.groupBy(pages, (p) => p.area);
  const joined = joinedAreas(pages, index.backlinks);
  const byPlace = Map.groupBy(pages, (p) => p.place);

  const areas = map.areas.flatMap((a): PageMapArea[] => {
    const own = byArea.get(a.id);
    if (!own) return [];
    const subjects = own.filter((p) => (p.kind === "concept" || p.kind === "entity") && p.links > 0).sort((x, y) => y.links - x.links);
    return [
      {
        ...withRef(a),
        at: land.nameSpot(a.at, a.id, own, NAME_SPREAD.area),
        count: own.length,
        newCount: newOf(own),
        land: land.areas.get(a.id)!,
        subjects: subjects.slice(0, SUBJECTS_MAX).map((p) => p.path),
        joined: map.areas.flatMap(({ id }) => { const pairs = joined.get(a.id)?.get(id); return pairs ? [{ area: id, pairs }] : []; }).sort((x, y) => y.pairs - x.pairs),
      },
    ];
  });
  const places = map.places.flatMap((p): PageMapPlace[] => {
    const own = byPlace.get(p.id);
    return own ? [{ ...withRef(p), at: land.nameSpot(p.at, p.area, own, NAME_SPREAD.place), count: own.length, newCount: newOf(own) }] : [];
  });
  const names = [...areas, ...places];
  return {
    wiki,
    newSince,
    newCount: newOf(pages),
    waiting,
    lastPlaced: map.pages.reduce<string | null>((last, l) => (last === null || l.day > last ? l.day : last), null),
    names: { total: names.length, claude: names.filter((n) => n.by === "claude").length },
    coast: land.coast,
    areas,
    places,
    pages,
  };
}
