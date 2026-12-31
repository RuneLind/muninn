import { expect, test } from "bun:test";
import { fixtureTheme, fixtureThemeMap, THEME_RUN_AT } from "../../test/theme-map-fixture.ts";
import { joinWorkMap } from "./join.ts";
import type { ThemeMapTheme } from "./theme-schema.ts";
import { sourcesNewestFirst, themesInOrder } from "./theme-order.ts";

/** Themes whose sources were made on these days of October 2026; the run is on the 30th. */
const theme = (id: string, recent: number, days: number[], over: Partial<ThemeMapTheme> = {}) => ({ days, theme: fixtureTheme(id, { trend: { recent, earlier: 1 }, pages: days.map((_, i) => ({ id: `${id}-${i}.md`, role: "source" as const })), ...over }) });
const orderOf = (...themes: ReturnType<typeof theme>[]) => {
  const pages = themes.flatMap(({ theme, days }) => days.map((day, i) => ({ relPath: `${theme.id}-${i}.md`, title: "T", created: `2026-10-${String(day).padStart(2, "0")}` })));
  const { moving, fading, life } = themesInOrder(joinWorkMap(fixtureThemeMap({ efforts: themes.map((t) => t.theme) }), pages, THEME_RUN_AT).efforts, THEME_RUN_AT);
  return [moving, fading, life].map((part) => part.map((e) => e.id));
};

test("a new theme first, then two weeks' sources, the last week's, the newest source and the map's order", () => {
  expect(
    orderOf(
      theme("same-a", 3, [25, 10]),
      theme("same-b", 3, [25, 10]),
      theme("later", 3, [26, 10]),
      theme("week", 3, [25, 24]),
      theme("many", 9, [20], { state: "rising" }),
      theme("new", 1, [20], { state: "new" }),
    ),
  ).toEqual([["new", "many", "week", "later", "same-a", "same-b"], [], []]);
});

test("the week up to the run is seven days with the run's own", () => {
  expect(orderOf(theme("eighth", 3, [23, 23, 30]), theme("seventh", 3, [24, 30]))[0]).toEqual(["seventh", "eighth"]);
});

test("fading themes and life have their own parts, however much comes in, each in the same order", () => {
  expect(
    orderOf(
      theme("life-low", 2, [29], { domain: "life" }),
      theme("fade-low", 1, [29], { state: "fading" }),
      theme("calm", 0, [1]),
      theme("fade-high", 8, [29], { state: "fading" }),
      theme("life-fading", 9, [29], { domain: "life", state: "fading" }),
    ),
  ).toEqual([["calm"], ["fade-high", "fade-low"], ["life-fading", "life-low"]]);
});

test("a theme whose pages all moved to another is not listed; one that lost its pages is", () => {
  const map = fixtureThemeMap({ efforts: [fixtureTheme("left", { pages: [{ id: "a.md", role: "source" }] }), fixtureTheme("gone", { pages: [{ id: "deleted.md", role: "source" }] }), fixtureTheme("home", { pages: [] })] });
  const joined = joinWorkMap(map, [{ relPath: "a.md", effort: "home", created: "2026-10-01" }], THEME_RUN_AT);
  expect(themesInOrder(joined.efforts, THEME_RUN_AT).moving.map((e) => e.id)).toEqual(["home", "gone"]);
});

test("sources newest first, the undated last", () => {
  const page = (id: string, created?: string) => ({ id, page: { created } });
  expect(sourcesNewestFirst([page("none"), page("old", "2026-01-01"), page("new", "2026-02-01")]).map((p) => p.id)).toEqual(["new", "old", "none"]);
});
