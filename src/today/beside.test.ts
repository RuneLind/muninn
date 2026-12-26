/** What a theme map says beside a day, from made-up maps and pages. */
import { describe, expect, test } from "bun:test";
import { fixtureTheme, fixtureThemeMap } from "../test/theme-map-fixture.ts";
import type { WikiPageMeta } from "../wiki/store.ts";
import type { ThemeMap } from "../wiki/work-map/theme-schema.ts";
import { followedThemes, wikiNeeds } from "./beside.ts";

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
  test("the week is seven days with the day itself, and the 21 days before it make a normal week", () => {
    expect(follows({ Tides: ["2026-06-28", "2026-06-22", "2026-06-21", "2026-06-01", "2026-05-31", "2026-06-29"] })).toEqual([{ id: "tides", name: "Tides", week: 2, normal: 2 / 3 }]);
    expect(follows({ Tides: ["2026-06-21"] })).toEqual([{ id: "tides", name: "Tides", week: 0, normal: 1 / 3 }]);
    expect(follows({ Tides: ["2026-06-28"] })).toEqual([{ id: "tides", name: "Tides", week: 1, normal: 0 }]);
  });
  test("a normal week counts only the days the map holds, and with fewer than 14 of them nothing is said", () => {
    // Of the 21 days before the week of the 21st the map holds 14: 1 to 14 June.
    expect(follows({ Tides: times("2026-06-01", 4) }, "2026-06-21")).toEqual([{ id: "tides", name: "Tides", week: 0, normal: 2 }]);
    expect(follows({ Tides: times("2026-06-20", 4) }, "2026-06-20")).toEqual([]);
    expect(follows({ Tides: times("2026-06-20", 4) }, "2026-06-20", { coverage: { ...fixtureThemeMap().coverage, windowDays: 29 } })).toHaveLength(1);
  });
  test("a map from the night before counts for the day, an older one misses days of the week", () => {
    const at = (day: string) => follows({ Tides: ["2026-06-28"] }, day);
    expect(at("2026-06-29")).toHaveLength(1);
    expect(at("2026-06-30")).toEqual([]);
  });
  test("the most new pages first, then the most before; at most six, and none without either", () => {
    const themes = {
      Quays: ["2026-06-02"], Tides: ["2026-06-28", "2026-06-02"], Lamps: ["2026-06-28", "2026-06-02", "2026-06-03"], Cranes: times("2026-06-27", 3),
      Empty: [], Gone: [null], Nets: ["2026-06-02"], Ropes: ["2026-06-02"], Sails: ["2026-06-02"],
    };
    expect(follows(themes).map((t) => t.name)).toEqual(["Cranes", "Lamps", "Tides", "Quays", "Nets", "Ropes"]);
  });
  test("a page that is gone or has no day is not counted", () => {
    expect(follows({ Tides: ["2026-06-28", null, ""] })).toMatchObject([{ week: 1, normal: 0 }]);
  });
  test("a page without a written day counts on the day of its first commit", () => {
    const { map } = world({ Tides: ["2026-06-28"] });
    const pages = { resolveRelPath: () => ({ gitCreatedMs: Date.parse("2026-06-26T10:00:00Z") }) as WikiPageMeta };
    expect(followedThemes(map, pages, TODAY)).toMatchObject([{ week: 1 }]);
    expect(followedThemes(map, pages, "2026-06-25")).toEqual([]);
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
  test("a link to the first hub, or else to the first page, that is still there; with neither the item is left out", () => {
    const got = needs([
      item("drift", "a", { hubs: ["concepts/One.md", "concepts/Two.md"] }), item("gap", "b", { hubs: [], pages: ["sources/One.md"], count: 1 }),
      item("contradiction", "c", { hubs: ["concepts/Gone.md"], pages: ["sources/Gone.md", "sources/Two.md"] }), item("gap", "d", { hubs: ["Gone"], pages: [] }), item("gap", "e"),
    ]);
    expect(got).toEqual([
      { title: "c", relPath: "sources/Two.md", sources: 4 }, { title: "a", relPath: "concepts/One.md", sources: 4 }, { title: "b", relPath: "sources/One.md", sources: 1 }, { title: "e", relPath: "concepts/e.md", sources: 4 },
    ]);
  });
  test("nothing from a map that is days old", () => {
    expect(needs([item("gap", "g")], "2026-06-29")).toHaveLength(1);
    expect(needs([item("gap", "g")], "2026-06-30")).toEqual([]);
  });
});
