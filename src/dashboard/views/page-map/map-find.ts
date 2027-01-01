/** The search and the lists: which areas and pages, in which order. No DOM. */
import { wordsOf, type MapArea, type MapModel, type MapPage, type MapPlace } from "./map-model.ts";

/** So many hits are shown before one asks for all. */
export const HITS_FIRST = 30;
/** How many of the pages are among those; the areas come before them. */
export const pagesFirst = ({ areas }: Pick<Found, "areas">): number => Math.max(0, HITS_FIRST - areas.length);

/** A search is no longer than this: 5,000 words held the page for over two seconds. */
export const FIND_MOST = 200;
/** Never with half a sign at its end, which an address cannot hold. */
export const cutSearch = (text: string): string => text.slice(0, FIND_MOST).replace(/[\uD800-\uDBFF]$/, "");

/** Too little to search for. */
export const isSearch = (text: string): boolean => text.trim().length > 1 && wordsOf(text).length > 0;

export interface Found {
  areas: MapArea[];
  pages: MapPage[];
}

/**
 * The areas with every word in their name, and the pages with every word in
 * their title, other names or tags. A word is found from its start; one of a
 * letter or two is a whole word while anything has it («ai»), and one that
 * starts no word on the map is looked for inside them («gården» in
 * «kjøkkengården»).
 */
export function findOnMap(map: MapModel, text: string): Found {
  const words = wordsOf(text);
  if (!words.length) return { areas: [], pages: [] };
  // An area is looked for as the pages are, but a page never misses out for an area that has the word.
  return { areas: largestFirst(map.areas.filter(has(words, [...map.areas, ...map.pages]))), pages: bestFirst(map.pages.filter(has(words, map.pages)), text, words) };
}

interface Worded {
  words: ReadonlySet<string>;
}
function has(words: readonly string[], among: readonly Worded[]): (of: Worded) => boolean {
  const tests = words.map((word) => {
    const whole = (o: Worded) => o.words.has(word);
    const starts = (o: Worded) => whole(o) || [...o.words].some((w) => w.startsWith(word));
    if (word.length < 3) return among.some(whole) ? whole : starts;
    return among.some(starts) ? starts : (o: Worded) => [...o.words].some((w) => w.includes(word));
  });
  return (o) => tests.every((t) => t(o));
}

/**
 * A page with just this title first. Then those with the words in their title,
 * and for a subject, a person or a product also in one of its other names;
 * among them the subject before a page from one source, and the more linked
 * first.
 */
function bestFirst(pages: readonly MapPage[], text: string, words: readonly string[]): MapPage[] {
  const asked = wordsOf(text).join(" ");
  const rank = (p: MapPage) => {
    const subject = p.kind !== "source", called = [p.titleWords, ...(subject ? p.names.map(wordsOf) : [])];
    return [p.titleWords.join(" ") === asked, called.some((of) => words.every((w) => of.some((t) => t.startsWith(w)))), subject, p.links].map(Number);
  };
  return pages
    .map((p) => ({ p, r: rank(p) }))
    .sort((a, b) => a.r.reduce((d, v, i) => d || b.r[i]! - v, 0) || byNewest(a.p, b.p))
    .map(({ p }) => p);
}

/** The area that most of the pages are in, when it has a third of them. */
export function mostIn(pages: readonly MapPage[]): { area: MapArea; count: number } | null {
  if (pages.length < 2) return null;
  const [area, some] = [...Map.groupBy(pages, (p) => p.inArea)].reduce((a, b) => (b[1].length > a[1].length ? b : a));
  return some.length * 3 >= pages.length ? { area, count: some.length } : null;
}

/** The areas the answer is about: where most of the pages are, and the one that was found when it is the only one. */
export const answerAreas = ({ areas, pages }: Found): MapArea[] => [...new Set([mostIn(pages)?.area, areas.length === 1 ? areas[0] : undefined])].filter((a) => a !== undefined);

export const byNewest = (a: MapPage, b: MapPage): number => (a.day === b.day ? b.links - a.links : a.day < b.day ? 1 : -1);

/** The new pages, a group for each day, the newest first. */
export function newByDay(map: MapModel): { day: string; pages: MapPage[] }[] {
  const fresh = map.pages.filter((p) => p.fresh).sort(byNewest);
  return [...Map.groupBy(fresh, (p) => p.day)].map(([day, pages]) => ({ day, pages }));
}

export const largestFirst = <T extends MapArea | MapPlace>(some: readonly T[]): T[] => [...some].sort((a, b) => b.count - a.count || a.index - b.index);
