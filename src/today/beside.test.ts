/** What a theme map says beside a day, from made-up maps and pages. */
import { describe, expect, test } from "bun:test";
import { fixtureTheme, fixtureThemeMap } from "../test/theme-map-fixture.ts";
import type { WikiPageMeta } from "../wiki/store.ts";
import type { ThemeMap } from "../wiki/work-map/theme-schema.ts";
import { followedThemes, wikiNeeds, type WikiNeed } from "./beside.ts";

/** The map of the night to 28 June holds the pages from 1 June. */
const RUN_AT = Date.parse("2026-06-28T03:00:00Z");
const TODAY = "2026-06-28";

/** Themes by the days their pages were created on; a page without a day is gone from the wiki. */
function world(themes: Record<string, (string | null)[]>, over: Partial<ThemeMap> = {}) {
  const created = new Map<string, string>();
  const efforts = Object.entries(themes).map(([name, days]) =>
    fixtureTheme(name.toLowerCase(), {
      name,
      pages: days.map((day, i) => {
        const id = `sources/${name} ${i}.md`;
        if (day !== null) created.set(id, day);
        return { id, role: "source" as const };
      }),
    }));
  const map = fixtureThemeMap({ runAtMs: RUN_AT, efforts, ...over });
  const pages = { resolveRelPath: (id: string) => (created.has(id) ? ({ relPath: id, created: created.get(id) } as WikiPageMeta) : undefined) };
  return { map, pages };
}
const follows = (themes: Record<string, (string | null)[]>, day = TODAY, over: Partial<ThemeMap> = {}) => {
  const { map, pages } = world(themes, over);
  return followedThemes(map, pages, day);
};
const times = (day: string, n: number) => Array.from({ length: n }, () => day);

describe("what the owner follows", () => {
  const row = (week: number, normal: number, isNew = false) => ({ id: "tides", name: "Tides", week, normal, isNew });

  test("the week is seven days up to the last whole day the map knows, and the 21 days before make a normal week", () => {
    const edges = ["2026-06-27", "2026-06-21", "2026-06-20", "2026-06-01", "2026-05-31"];
    // Of the 21 days before the map holds 20.
    expect(follows({ Tides: edges })).toEqual({ upTo: "2026-06-27", themes: [row(2, (2 / 20) * 7)] });
    expect(follows({ Tides: ["2026-06-20"] })!.themes).toEqual([row(0, (1 / 20) * 7)]);
    expect(follows({ Tides: ["2026-06-27"] })!.themes).toEqual([row(1, 0, true)]);
    const wide = { coverage: { ...fixtureThemeMap().coverage, windowDays: 60 } };
    expect(follows({ Tides: ["2026-05-31", "2026-05-30"] }, TODAY, wide)!.themes).toEqual([row(0, (1 / 21) * 7)]);
  });
  test("a page from the day the map was made, or from later, is counted on no day", () => {
    for (const day of ["2026-06-28", "2026-06-29"]) {
      expect(follows({ Tides: ["2026-06-28", "2026-06-29", "2026-06-27"] }, day)).toEqual({ upTo: "2026-06-27", themes: [row(1, 0, true)] });
      expect(follows({ Tides: ["2026-06-28", "2026-06-29"] }, day)).toBeNull();
    }
  });
  test.each([
    ["made this night", "2026-06-28T03:00:00Z", "2026-06-27"],
    ["made by hand at noon", "2026-06-28T10:00:00Z", "2026-06-27"],
    ["made last night, for the hours before the next one", "2026-06-27T03:00:00Z", "2026-06-26"],
    ["made last night ten minutes to twelve, Oslo", "2026-06-27T21:50:00Z", "2026-06-26"],
    ["made ten minutes past twelve, Oslo", "2026-06-27T22:10:00Z", "2026-06-27"],
    ["made three nights ago", "2026-06-25T03:00:00Z", "2026-06-24"],
    ["made a week ago", "2026-06-21T03:00:00Z", "2026-06-20"],
    ["made eight nights ago", "2026-06-20T03:00:00Z", null],
    ["made nine nights ago", "2026-06-19T03:00:00Z", null],
  ])("today, with a map %s", (_, runAt, upTo) => {
    // One page a day all June, so any week in it has seven.
    const daily = Array.from({ length: 30 }, (_, i) => `2026-06-${String(i + 1).padStart(2, "0")}`);
    const got = follows({ Tides: daily }, TODAY, { runAtMs: Date.parse(runAt) });
    expect(got?.upTo ?? null).toBe(upTo);
    if (upTo) expect(got!.themes[0]!.week).toBe(7);
  });
  test("an older map gives the rows it gave on its own day", () => {
    const themes = { Tides: ["2026-06-27", "2026-06-10"], Lamps: ["2026-06-26"] };
    expect(follows(themes)!.themes).toEqual([row(1, (1 / 20) * 7), { id: "lamps", name: "Lamps", week: 1, normal: 0, isNew: true }]);
    expect(follows(themes, "2026-07-01")).toEqual(follows(themes)!);
    expect(follows(themes, "2026-07-05")).toEqual(follows(themes)!);
    expect(follows(themes, "2026-07-07")).toBeNull();
  });
  test("an older day's week ends with that day; a normal week counts only the days the map holds, and with fewer than 14 of them nothing is said", () => {
    // Of the 21 days before the week of the 21st the map holds 14: 1 to 14 June.
    expect(follows({ Tides: times("2026-06-01", 4) }, "2026-06-21")).toEqual({ upTo: "2026-06-21", themes: [row(0, 2)] });
    expect(follows({ Tides: times("2026-06-20", 4) }, "2026-06-20")).toBeNull();
    expect(follows({ Tides: times("2026-06-20", 4) }, "2026-06-20", { coverage: { ...fixtureThemeMap().coverage, windowDays: 29 } })!.themes).toHaveLength(1);
  });
  test("new is said only of the map's newest week: of an older one the map does not hold all days before", () => {
    const isNew = (day: string) => follows({ Tides: times("2026-06-21", 2) }, day)!.themes.map((t) => [t.week, t.normal, t.isNew]);
    expect(isNew("2026-06-28")).toEqual([[2, 0, true]]);
    expect(isNew("2026-06-27")).toEqual([[2, 0, true]]);
    expect(isNew("2026-06-26")).toEqual([[2, 0, false]]);
  });
  // The map of 28 June holds the pages from 1 June, 27 days before it; `weekly` knows of older ones. The counted week begins on the 21st.
  test.each<[string, [start: string, count: number, partial?: boolean][], boolean]>([
    ["a page on the 28th day before the map's", [["2026-05-25", 1]], false],
    ["a page nine weeks back", [["2026-04-20", 1], ["2026-04-27", 0], ["2026-05-25", 0]], false],
    ["a page in a week that was not counted whole", [["2026-05-25", 1, true]], false],
    ["a page in a week the map holds, which is gone from the wiki since", [["2026-06-08", 1]], false],
    ["no page in any week", [["2026-04-20", 0], ["2026-05-25", 0]], true],
    ["a week of which nothing is known", [["2026-05-25", 0, true]], true],
    ["no weeks at all", [], true],
    ["a week that begins before the counted one and ends in it: its page is the counted one", [["2026-06-15", 1], ["2026-06-22", 0]], true],
  ])("a theme with one page, in the counted week, and before it %s", (_, weeks, isNew) => {
    const { map, pages } = world({ Tides: ["2026-06-21"] });
    map.efforts[0]!.weekly = weeks.map(([start, count, partial]) => ({ week: start, start, count, partial }));
    expect(followedThemes(map, pages, TODAY)!.themes).toEqual([row(1, 0, isNew)]);
  });
  // A map made on Monday the 29th holds the pages from Tuesday 2 June, and its counted week begins on Monday the 22nd.
  test.each<[string, [start: string, count: number][]]>([
    ["the day before the map's first one, in a week the map holds the rest of", [["2026-05-25", 0], ["2026-06-01", 1]]],
    ["the week right before the counted one, and is gone from the wiki since", [["2026-06-08", 0], ["2026-06-15", 1]]],
  ])("nor is one new with a page in %s", (_, weeks) => {
    const { map, pages } = world({ Tides: ["2026-06-22"] }, { runAtMs: Date.parse("2026-06-29T03:00:00Z") });
    map.efforts[0]!.weekly = weeks.map(([start, count]) => ({ week: start, start, count }));
    expect(followedThemes(map, pages, "2026-06-29")!.themes).toEqual([row(1, 0)]);
  });
  test("the most new pages first, then the most before; at most six, and none without either", () => {
    const themes = {
      Quays: ["2026-06-02"], Tides: ["2026-06-27", "2026-06-02"], Lamps: ["2026-06-27", "2026-06-02", "2026-06-03"], Cranes: times("2026-06-26", 3),
      Empty: [], Gone: [null], Nets: ["2026-06-02"], Ropes: ["2026-06-02"], Sails: ["2026-06-02"],
    };
    expect(follows(themes)!.themes.map((t) => t.name)).toEqual(["Cranes", "Lamps", "Tides", "Quays", "Nets", "Ropes"]);
  });
  test("a theme's name is plain text", () => {
    const { map, pages } = world({ Tides: ["2026-06-27"] });
    map.efforts[0]!.name = "**Tides** and `lamps`";
    expect(followedThemes(map, pages, TODAY)!.themes[0]!.name).toBe("Tides and lamps");
  });
  test("a page that is gone or has no day is not counted", () => {
    expect(follows({ Tides: ["2026-06-27", null, ""] })!.themes).toMatchObject([{ week: 1, normal: 0 }]);
  });
  test("a page without a written day counts on the day of its first commit", () => {
    const { map } = world({ Tides: ["2026-06-27"] });
    const pages = { resolveRelPath: () => ({ gitCreatedMs: Date.parse("2026-06-26T10:00:00Z") }) as WikiPageMeta };
    expect(followedThemes(map, pages, TODAY)!.themes).toMatchObject([{ week: 1 }]);
    expect(followedThemes(map, pages, "2026-06-25")).toBeNull();
  });
});

describe("where the wiki needs the owner", () => {
  type Item = ThemeMap["needsYou"][number];
  const item = (kind: Item["kind"], title: string, over: Partial<Item> = {}): Item => ({ title, kind, why: "", action: "", pages: [`sources/${title}.md`], hubs: [`concepts/${title}.md`], count: 4, ...over });
  const all = { resolveRelPath: (relPath: string) => (relPath.includes("Gone") ? undefined : ({ relPath }) as WikiPageMeta) };
  const needs = (items: Item[], day = TODAY) => wikiNeeds(fixtureThemeMap({ runAtMs: RUN_AT, needsYou: items }), all, day);

  test("contradictions first, at most two, then three of the others; a shift is not one", () => {
    const items = [item("gap", "g1"), item("contradiction", "c1"), item("drift", "d1"), item("shift", "s1"), item("contradiction", "c2"), item("gap", "g2"), item("contradiction", "c3"), item("drift", "d2")];
    expect(needs(items).map((n) => n.title)).toEqual(["c1", "c2", "g1", "d1", "g2"]);
  });
  describe("where a line leads", () => {
    const theme = { theme: "tides" };
    const page = (relPath: string) => ({ relPath });
    const [hub, hub2, source] = ["concepts/One.md", "concepts/Two.md", "sources/One.md"];
    const [goneHub, gonePage] = ["concepts/Gone.md", "sources/Gone.md"];
    const map = (over: Partial<Item>) => fixtureThemeMap({
      runAtMs: RUN_AT, needsYou: [item("gap", "g", over)], efforts: [fixtureTheme("tides")], retired: [{ id: "ropes", name: "Ropes", lastActive: RUN_AT, weekly: [] }],
    });
    // A theme's page has the item under «Worth a look», with its sources. A retired theme's page has not.
    test.each<[string, Partial<Item>, WikiNeed["to"] | null]>([
      ["a theme, hubs and pages", { effort: "tides", hubs: [hub], pages: [source] }, theme],
      ["a theme and hubs only", { effort: "tides", hubs: [hub], pages: [] }, theme],
      ["a theme and pages only", { effort: "tides", hubs: [], pages: [source] }, theme],
      ["a theme and neither", { effort: "tides", hubs: [], pages: [] }, theme],
      ["a theme, and pages that are gone", { effort: "tides", hubs: [goneHub], pages: [gonePage] }, theme],
      ["a drift with a theme", { kind: "drift", effort: "tides", hubs: [hub], pages: [source] }, theme],
      ["a contradiction with a theme", { kind: "contradiction", effort: "tides", hubs: [hub], pages: [source] }, theme],
      ["no theme, hubs and pages: the first hub", { hubs: [hub, hub2], pages: [source] }, page(hub)],
      ["no theme, the first hub gone: the next one", { hubs: [goneHub, hub2], pages: [source] }, page(hub2)],
      ["no theme, every hub gone: the first page that is there", { hubs: [goneHub], pages: [gonePage, source] }, page(source)],
      ["no theme and pages only", { hubs: [], pages: [source] }, page(source)],
      ["no theme and neither: left out", { hubs: [], pages: [] }, null],
      ["no theme, and all of it gone: left out", { hubs: [goneHub], pages: [gonePage] }, null],
      ["a theme the map does not have", { effort: "nets", hubs: [hub], pages: [source] }, page(hub)],
      ["a theme the map does not have, and neither: left out", { effort: "nets", hubs: [], pages: [] }, null],
      ["a retired theme", { effort: "ropes", hubs: [], pages: [source] }, page(source)],
    ])("%s", (_, over, to) => expect(wikiNeeds(map(over), all, TODAY)).toEqual(to ? [{ title: "g", to, sources: 4 }] : []));
  });
  test("an item that leads nowhere takes no place from the next one", () => {
    const lost = { hubs: [], pages: [] };
    expect(needs([item("gap", "a", lost), item("gap", "b"), item("gap", "c"), item("gap", "d")]).map((n) => n.title)).toEqual(["b", "c", "d"]);
  });
  test("a title is plain text", () => {
    expect(needs([item("gap", "**No page** for `lamps`")])[0]!.title).toBe("No page for lamps");
  });
  test("nothing from a map that is days old", () => {
    expect(needs([item("gap", "g")], "2026-06-29")).toHaveLength(1);
    expect(needs([item("gap", "g")], "2026-06-30")).toEqual([]);
  });
});
