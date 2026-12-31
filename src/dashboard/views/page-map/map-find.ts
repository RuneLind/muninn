/** The search and the lists: which pages, in which order. No DOM. */
import { foldText as fold } from "../components/wiki-find.ts";
import { wordsOf, type MapArea, type MapModel, type MapPage } from "./map-model.ts";

/** Too little to search for. */
export const isSearch = (text: string): boolean => text.trim().length > 1 && wordsOf(text).length > 0;

/**
 * The pages with every word of the text in their title, other names or tags,
 * the best first. A word is found from its start; one of a letter or two is a
 * whole word while any page has it («ai»), and one that starts no word on the
 * map is looked for inside them («gården» in «kjøkkengården»).
 */
export function findPages(map: MapModel, text: string): MapPage[] {
  const asked = fold(text).trim();
  const tests = wordsOf(text).map((word) => {
    const whole = (p: MapPage) => p.words.has(word);
    const starts = (p: MapPage) => whole(p) || [...p.words].some((w) => w.startsWith(word));
    if (word.length < 3) return map.pages.some(whole) ? whole : starts;
    return map.pages.some(starts) ? starts : (p: MapPage) => [...p.words].some((w) => w.includes(word));
  });
  if (!tests.length) return [];
  const words = wordsOf(text);
  const worth = (p: MapPage) => {
    const title = fold(p.title);
    const inTitle = words.every((w) => p.titleWords.some((t) => t.startsWith(w)));
    return (title === asked ? 900 : 0) + (title.startsWith(asked) ? 60 : 0) + (inTitle ? 80 : 0) + 3 * Math.sqrt(p.links) + (p.kind === "source" ? 0 : 12);
  };
  return map.pages
    .filter((p) => tests.every((has) => has(p)))
    .map((p) => ({ p, w: worth(p) }))
    .sort((a, b) => b.w - a.w)
    .map(({ p }) => p);
}

export const byNewest = (a: MapPage, b: MapPage): number => (a.day === b.day ? b.links - a.links : a.day < b.day ? 1 : -1);

/** The new pages, a group for each day, the newest first. */
export function newByDay(map: MapModel): { day: string; pages: MapPage[] }[] {
  const fresh = map.pages.filter((p) => p.fresh).sort(byNewest);
  return [...Map.groupBy(fresh, (p) => p.day)].map(([day, pages]) => ({ day, pages }));
}

export const largestFirst = (areas: readonly MapArea[]): MapArea[] => [...areas].sort((a, b) => b.count - a.count || a.index - b.index);
