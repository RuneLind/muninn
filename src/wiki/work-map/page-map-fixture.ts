/** A made-up garden wiki and its page map, for the page map's tests. */
import type { WikiIndex, WikiPageMeta } from "../store.ts";
import type { PageMap, PageMapLine } from "./page-map.ts";
import type { MapPage } from "./page-map-place.ts";

/** Four subjects, a direction each; `mix` leans a page towards the next one. */
export const vectorOf = (subject: number, mix = 0): number[] => [0, 1, 2, 3].map((i) => (i === subject ? 1 : i === (subject + 1) % 4 ? mix : 0));

const AREAS = ["trees", "bread"];
const at = (area: number, i: number): [number, number] => [area * 1 + (i % 4) * 0.05, Math.floor(i / 4) * 0.05];

/** Twelve pages in each of two areas; the first six of an area stand in its first place. */
export function gardenMap(): PageMap {
  const pages = AREAS.flatMap((area, a) =>
    Array.from({ length: 12 }, (_, i): PageMapLine => {
      const nn = String(i + 1).padStart(2, "0");
      return { path: `sources/${area}-${nn}.md`, title: `${area} ${nn}`, at: at(a, i), area, place: `${area}-${i < 6 ? 1 : 2}`, day: "2026-05-01" };
    }),
  );
  return {
    version: 1,
    areas: AREAS.map((id, a) => ({ id, name: `All about ${id}`, hue: 40 + a, at: [a, 0.05], by: "claude" })),
    places: AREAS.flatMap((area, a) => [1, 2].map((n) => ({ id: `${area}-${n}`, area, name: `${area} ${n}`, at: [a, n / 10] as [number, number], by: "page", ref: `sources/${area}-01.md` }))),
    pages: pages.sort((x, y) => (x.path < y.path ? -1 : 1)),
  };
}

export const pagesOf = (map: PageMap): MapPage[] => map.pages.map(({ path, title, day }) => ({ path, title, day }));

/** The subject a path or a text is about: trees 0 and 1, bread 2 and 3, by its place. */
export function gardenVector(text: string): number[] {
  const n = Number(/(\d\d)/.exec(text)?.[1] ?? 1);
  return vectorOf((/bread/i.test(text) ? 2 : 0) + (n <= 6 ? 0 : 1), (n % 6) / 50);
}

export const indexOf = (pages: readonly MapPage[], outgoing: [string, string[]][] = []): Pick<WikiIndex, "pages" | "outgoing"> => ({
  pages: pages.map((p) => ({ relPath: p.path, title: p.title, tags: [], type: "source", created: p.day }) as unknown as WikiPageMeta),
  outgoing: new Map(outgoing),
});
