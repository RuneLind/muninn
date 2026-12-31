import { expect, test } from "bun:test";
import { fixtureTheme, fixtureThemeMap, THEME_RUN_AT } from "../../test/theme-map-fixture.ts";
import { joinWorkMap } from "./join.ts";
import type { ThemeMapTheme } from "./theme-schema.ts";
import { sourcesNewestFirst, themesInOrder } from "./theme-order.ts";

const orderOf = (...efforts: ThemeMapTheme[]) => {
  const { moving, fading, life, all } = themesInOrder(joinWorkMap(fixtureThemeMap({ efforts }), [], THEME_RUN_AT).efforts);
  expect(all).toEqual([...moving, ...fading, ...life]);
  return [moving, fading, life].map((part) => part.map((e) => e.id));
};
const theme = (id: string, recent: number, over: Partial<ThemeMapTheme> = {}) => fixtureTheme(id, { trend: { recent, earlier: 1 }, ...over });

test("new themes first, then the most sources in two weeks, then the map's order", () => {
  expect(orderOf(theme("b", 3), theme("a", 3), theme("many", 9, { state: "rising" }), theme("c", 3), theme("new-few", 1, { state: "new" }), theme("new-more", 2, { state: "new" }))[0]).toEqual(["new-more", "new-few", "many", "b", "a", "c"]);
});

test("neither the last week nor the newest source counts", () => {
  const pages = [{ relPath: "old.md", title: "T", created: "2026-10-17" }, { relPath: "fresh.md", title: "T", created: "2026-10-30" }];
  const efforts = [theme("old", 3, { pages: [{ id: "old.md", role: "source" }] }), theme("fresh", 3, { pages: [{ id: "fresh.md", role: "source" }] })];
  expect(themesInOrder(joinWorkMap(fixtureThemeMap({ efforts }), pages, THEME_RUN_AT).efforts).moving.map((e) => e.id)).toEqual(["old", "fresh"]);
});

test("fading themes and life have their own parts, however much comes in, each in the same order", () => {
  expect(
    orderOf(
      theme("life-low", 2, { domain: "life" }),
      theme("fade-low", 1, { state: "fading" }),
      theme("calm", 0),
      theme("fade-high", 8, { state: "fading" }),
      theme("life-fading", 9, { domain: "life", state: "fading" }),
    ),
  ).toEqual([["calm"], ["fade-high", "fade-low"], ["life-fading", "life-low"]]);
});

test("a theme whose pages all moved to another is not listed; one that lost its pages is, and one with a page left", () => {
  const map = fixtureThemeMap({ efforts: [fixtureTheme("some", { pages: [{ id: "b.md", role: "source" }, { id: "stays.md", role: "source" }] }), fixtureTheme("left", { pages: [{ id: "a.md", role: "source" }] }), fixtureTheme("gone", { pages: [{ id: "deleted.md", role: "source" }] }), fixtureTheme("home", { pages: [] })] });
  const joined = joinWorkMap(map, [...["a.md", "b.md"].map((relPath) => ({ relPath, effort: "home", created: "2026-10-01" })), { relPath: "stays.md" }], THEME_RUN_AT);
  expect(themesInOrder(joined.efforts).moving.map((e) => e.id)).toEqual(["some", "gone", "home"]);
});

test("sources newest first, the undated last", () => {
  const page = (id: string, created?: string) => ({ id, page: { created } });
  expect(sourcesNewestFirst([page("none"), page("old", "2026-01-01"), page("new", "2026-02-01")]).map((p) => p.id)).toEqual(["new", "old", "none"]);
});
