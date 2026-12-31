import { describe, expect, test } from "bun:test";
import { normalizeRelPath, type WikiIndex, type WikiPageMeta } from "../store.ts";
import { firstLines, missesPages, pageMapAnswer, pageOnMap } from "./page-map-answer.ts";
import { gardenMap } from "./page-map-fixture.ts";
import { insideRings } from "./page-map-land.ts";
import type { PageMap } from "./page-map.ts";

const TODAY = "2026-06-20";
type Extra = Partial<WikiPageMeta>;

/** The garden's wiki as it is today; `change` adds to a page, or takes it away with null. */
function garden(change: Record<string, Extra | null> = {}, links: [from: string, to: string][] = [], map: PageMap = gardenMap()) {
  const meta = (relPath: string, title: string, extra: Extra = {}) => ({ relPath, title, tags: [], aliases: [], type: "source", ...extra }) as unknown as WikiPageMeta;
  const listed = new Set(map.pages.map((l) => l.path));
  const pages = [
    ...map.pages.flatMap((l) => (change[l.path] === null ? [] : [meta(l.path, l.title, { created: l.day, ...change[l.path] })])),
    ...Object.entries(change).flatMap(([p, extra]) => (extra && !listed.has(p) ? [meta(p, p, { created: TODAY, ...extra })] : [])),
  ];
  const backlinks = new Map<string, string[]>();
  for (const [from, to] of links) backlinks.set(normalizeRelPath(to), [...(backlinks.get(normalizeRelPath(to)) ?? []), normalizeRelPath(from)]);
  const index = { pages, backlinks } as unknown as WikiIndex;
  return { map, index, answer: () => pageMapAnswer("garden", map, index, TODAY) };
}
const pageOf = <T extends { path: string }>(a: { pages: T[] }, path: string) => a.pages.find((p) => p.path === path);
const area = <T extends { id: string }>(a: { areas: T[] }, id: string) => a.areas.find((x) => x.id === id);

describe("the join", () => {
  test("title, other names, tags, day and links are the wiki's today; the spot, the area and the place are the file's", async () => {
    const answer = await garden({ "sources/trees-01.md": { title: "Oaks", aliases: ["Oak tree"], tags: ["shade"], created: "2026-06-19T08:00" } }, [
      ["sources/trees-02.md", "sources/trees-01.md"],
      ["sources/bread-02.md", "sources/trees-01.md"],
      ["sources/trees-01.md", "sources/trees-01.md"],
      ["index.md", "sources/trees-01.md"],
    ]).answer();
    expect(pageOf(answer, "sources/trees-01.md")).toEqual({
      path: "sources/trees-01.md", title: "Oaks", names: ["Oak tree"], tags: ["shade"], kind: "source",
      day: "2026-06-19", at: [0, 0], area: "trees", place: "trees-1", links: 2,
    });
    expect([answer.wiki, answer.pages.length, answer.waiting]).toEqual(["garden", 24, 0]);
  });

  test("a page the reader shows under a longer title has that one here", async () => {
    const answer = await garden({ "sources/trees-01.md": { displayTitle: "trees 01 (garden)" } }).answer();
    expect(pageOf(answer, "sources/trees-01.md")!.title).toBe("trees 01 (garden)");
  });

  test("a page that is gone is not drawn, with and without its mark", async () => {
    const map = gardenMap();
    map.pages.find((l) => l.path === "sources/trees-02.md")!.gone = "2026-06-10";
    const answer = await garden({ "sources/trees-01.md": null, "sources/trees-02.md": null }, [], map).answer();
    expect(answer.pages.map((p) => p.path).filter((p) => p.startsWith("sources/trees-0")).slice(0, 2)).toEqual(["sources/trees-03.md", "sources/trees-04.md"]);
    expect([answer.pages.length, area(answer, "trees")!.count, answer.waiting]).toEqual([22, 10, 0]);
  });

  test("a page with a mark that is back in the wiki is drawn", async () => {
    const map = gardenMap();
    map.pages[0]!.gone = "2026-06-10";
    expect((await garden({}, [], map).answer()).pages).toHaveLength(24);
  });

  test("a page with no spot is counted and not drawn; one that never gets a spot is neither", async () => {
    const answer = await garden({ "sources/trees-20.md": {}, "life/concepts/bread-20.md": {}, "plans/oven.md": {}, "sources/old.md": { culled: true } }).answer();
    expect([answer.waiting, answer.pages.length]).toEqual([2, 24]);
  });

  test("«å» written in two ways is one page, and the answer has the wiki's spelling", async () => {
    const map = gardenMap();
    const [composed, apart] = ["sources/tr\u00e5d.md", "sources/tra\u030ad.md"];
    map.pages[0]!.path = composed;
    const { index, answer } = garden({ [composed]: null, [apart]: { title: "Thread" } }, [], map);
    expect([(await answer()).waiting, pageOf(await answer(), apart)?.title]).toEqual([0, "Thread"]);
    expect([pageOnMap(map, index, composed)?.relPath, pageOnMap(map, index, apart)?.relPath]).toEqual([apart, apart]);
    expect(missesPages(map, index)).toBe(false);
  });

  test("an area and a place with no page left are not in the answer, and their names are not counted", async () => {
    const map = gardenMap();
    const gone = Object.fromEntries(map.pages.filter((l) => l.area === "bread" || l.place === "trees-2").map((l) => [l.path, null]));
    const answer = await garden(gone).answer();
    expect([answer.areas.map((a) => a.id), answer.places.map((p) => p.id), answer.names]).toEqual([["trees"], ["trees-1"], { total: 2, claude: 1 }]);
  });

  test("a wiki with none of the map's pages is an empty map", async () => {
    const map = gardenMap();
    const answer = await garden(Object.fromEntries(map.pages.map((l) => [l.path, null]))).answer();
    expect([answer.coast, answer.areas, answer.places, answer.pages, answer.newCount]).toEqual([[], [], [], [], 0]);
  });
});

describe("what is new", () => {
  test("the last 14 days with today among them, by the page's day, in all and for each area and place", async () => {
    const answer = await garden({ "sources/trees-01.md": { created: "2026-06-07" }, "sources/trees-02.md": { created: "2026-06-06" }, "sources/bread-12.md": { created: TODAY } }).answer();
    expect([answer.newSince, answer.newCount]).toEqual(["2026-06-07", 2]);
    expect(answer.areas.map((a) => [a.id, a.count, a.newCount])).toEqual([["trees", 12, 1], ["bread", 12, 1]]);
    expect(answer.places.map((p) => [p.id, p.count, p.newCount])).toEqual([["trees-1", 6, 1], ["trees-2", 6, 0], ["bread-1", 6, 0], ["bread-2", 6, 1]]);
  });

  test("a page with no day of its own, or one that has not come, has the day it got its spot", async () => {
    const answer = await garden({ "sources/trees-01.md": { created: undefined }, "sources/trees-02.md": { created: "2027-01-01" } }).answer();
    expect([pageOf(answer, "sources/trees-01.md")!.day, pageOf(answer, "sources/trees-02.md")!.day]).toEqual(["2026-05-01", "2026-05-01"]);
  });

  test("the day of the last page that got a place", async () => {
    const map = gardenMap();
    map.pages[5]!.day = "2026-06-11";
    expect((await garden({}, [], map).answer()).lastPlaced).toBe("2026-06-11");
  });
});

test("an area's most linked subjects: concepts and entities that something links to, five at most", async () => {
  const map = gardenMap();
  const kinds = ["concepts", "entities", "concepts", "analyses", "concepts", "concepts", "concepts", "concepts"];
  map.pages.filter((l) => l.area === "trees").forEach((l, i) => i < kinds.length && (l.path = l.path.replace("sources", kinds[i]!)));
  const trees = map.pages.filter((l) => l.area === "trees").map((l) => l.path);
  map.pages.find((l) => l.area === "bread")!.path = "concepts/bread-01.md"; // a subject nothing links to
  const from = (to: string, n: number) => map.pages.filter((l) => l.area === "bread").slice(0, n).map((l): [string, string] => [l.path, to]);
  const links = [2, 9, 0, 12, 4, 3, 5, 1, 11].flatMap((n, i) => from(trees[i]!, n));
  const answer = await garden({}, links, map).answer();
  expect(area(answer, "trees")!.subjects).toEqual([1, 6, 4, 5, 0].map((i) => trees[i]!));
  expect(area(answer, "bread")!.subjects).toEqual([]);
  expect(trees.slice(0, 4).map((p) => pageOf(answer, p)!.kind)).toEqual(["concept", "entity", "concept", "analysis"]);
});

test("a name keeps its spot from the file, and moves only when that is off its own area's land", async () => {
  const map = gardenMap();
  map.areas[0]!.at = [0.07, 0.05];
  map.areas[1]!.at = [0.07, 0.05]; // bread's name on the land of the trees
  map.places[0]!.at = [0.02, 0.02];
  map.places[2]!.at = [5, 5];
  const answer = await garden({}, [], map).answer();
  const bread = area(answer, "bread")!;
  expect(area(answer, "trees")!.at).toEqual([0.07, 0.05]);
  expect(insideRings(bread.land[0], bread.at)).toBe(true);
  expect(answer.places[0]!.at).toEqual([0.02, 0.02]);
  // Bread's first place has the first six pages: the top row, and half of the next.
  expect(Math.hypot(answer.places[2]!.at[0] - 1.06, answer.places[2]!.at[1] - 0.02)).toBeLessThan(0.03);
  expect([bread.name, bread.hue, bread.by, answer.places[2]!.by, answer.places[2]!.ref]).toEqual(["All about bread", 41, "claude", "page", "sources/bread-01.md"]);
});

describe("does the index lack a page of the map", () => {
  test("yes for one without a mark, no for one with; a page that is no longer a map page is known", () => {
    const map = gardenMap();
    const { index } = garden({ "sources/trees-01.md": null, "sources/trees-02.md": { culled: true } }, [], map);
    expect(missesPages(map, index)).toBe(true);
    map.pages.find((l) => l.path === "sources/trees-01.md")!.gone = "2026-06-10";
    expect(missesPages(map, index)).toBe(false);
  });
});

describe("a card's first lines", () => {
  test("the first sentence, without the frontmatter and the heading", () => {
    expect(firstLines("---\ntitle: X\n---\n\n# Oaks\n\nAn [[oak|oak tree]] gives shade to the whole of a small garden. More here.\n")).toBe("An oak tree gives shade to the whole of a small garden.");
    expect(firstLines("# Oaks\n")).toBe("");
  });

  test("a long one is cut at a whole word, without the comma before it", () => {
    expect(firstLines(`${"The gardener waters, ".repeat(30)}.`)).toBe(`${"The gardener waters, ".repeat(12)}The…`);
    expect(firstLines(`${"a".repeat(255)}, ${"b".repeat(300)}`)).toBe(`${"a".repeat(255)}…`);
    expect(firstLines("a".repeat(300))).toBe(`${"a".repeat(260)}…`);
  });
});
