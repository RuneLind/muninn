import { describe, expect, test } from "bun:test";
import { HUB, LONE, NORWEGIAN, TWINS } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { readAddress, writeAddress, isWhole, type Looking } from "./map-address.ts";
import { openingCounts } from "./map-count.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { findPages, isSearch, newByDay } from "./map-find.ts";
import { areaCardHtml, areaListHtml, areaPagesHtml, dayText, hitsHtml, hitsText, madeText, newListHtml, pageCardHtml, waitingText, whereHtml } from "./map-lists.ts";
import { mapModel } from "./map-model.ts";
import { UNIT } from "./map-view.ts";

const answer = await harbourAnswer(), map = mapModel(answer);
const page = (path: string) => map.byPath.get(path)!;
const found = (text: string) => findPages(map, text).map((p) => p.path);
const attrs = (html: string, name: string) => [...html.matchAll(new RegExp(`<button[^>]* data-${name}="([^"]*)"`, "g"))].map((m) => m[1]!);

describe("the search", () => {
  test("finds the first letters of a word, and every word must be there", () => {
    expect(found("lone buo")).toEqual([LONE]);
    expect(found("long quay lighthouse")).toEqual([]);
    expect(found("lant").length).toBe(map.pages.filter((p) => /lantern/i.test(p.title)).length);
  });
  test("finds other names and tags", () => {
    expect(found("langbrygga")).toEqual([HUB]);
    expect(found("såing")).toEqual([NORWEGIAN]);
    expect(found("løkbedet såing")).toEqual([NORWEGIAN]);
  });
  test("å and ø are found with and without them, also in a name written as two signs", () => {
    for (const text of ["Kjøkkengården", "kjøkkengården", "kjokkengarden", "KJØKKENGÅRDEN".normalize("NFD"), "sjøen", "sjoen"]) expect([text, ...found(text)]).toEqual([text, NORWEGIAN]);
  });
  test("a word that starts none is looked for inside them", () => {
    expect(found("gården")).toEqual([NORWEGIAN]);
    // «one» starts words, so it is not looked for in «lone».
    expect(found("one")).toEqual([TWINS[0]]);
  });
  test("two letters are a whole word while there is one", () => {
    expect(found("på")).toEqual([NORWEGIAN]);
    expect(found("ba").length).toBeGreaterThan(0);
  });
  test("the page with the title comes first, then those with the most links", () => {
    expect(found("the long quay")[0]).toBe(HUB);
    expect(found("quay")[0]).toBe(HUB);
  });
  test("one letter is no search", () => expect([isSearch("a"), isSearch(" - - "), isSearch("  å "), isSearch("øl")]).toEqual([false, false, false, true]));
});

describe("the lists", () => {
  test("the new pages stand under their day, the newest first, each with a link to the page", () => {
    const html = newListHtml(map), days = newByDay(map);
    expect(days.map((d) => d.day)).toEqual(days.map((d) => d.day).toSorted().reverse());
    expect(attrs(html, "page")).toHaveLength(answer.newCount);
    expect(html).toContain(`<li class="pm-day">20 June</li>`);
    expect(html).toContain(`href="/wiki?wiki=harbour&amp;relPath=${encodeURIComponent(LONE)}"`);
    expect(newListHtml(mapModel({ ...answer, newSince: "2027-01-01" }))).toContain("No page is from the last 14 days");
  });
  test("the areas, the largest first, with how many pages each has", () => {
    const html = areaListHtml(map, map.areas[0]!);
    expect(attrs(html, "area")).toHaveLength(12);
    expect(html).toContain(`data-area="a0" aria-pressed="true"><span>Boats and ferries</span><b>71</b>`);
    expect([...html.matchAll(/<b>(\d+)<\/b>/g)].map((m) => Number(m[1]))).toEqual(map.areas.map((a) => a.count).toSorted((a, b) => b - a));
  });
  test("every page is in the list of its area", () => {
    expect(map.areas.flatMap((a) => attrs(areaPagesHtml(map, a), "page")).toSorted()).toEqual(map.pages.map((p) => p.path).toSorted());
  });
  test("thirty hits, and a button for the rest", () => {
    const hits = findPages(map, "the");
    expect(attrs(hitsHtml(hits, false), "page")).toHaveLength(30);
    expect(hitsHtml(hits, false)).toContain(`Show the other ${hits.length - 30}`);
    expect(attrs(hitsHtml(hits, true), "page")).toHaveLength(hits.length);
    expect([hitsText(hits.slice(0, 1)), hitsText([])]).toEqual(["1 page on the map", "No page has these words in its title, other names or tags."]);
  });
});

describe("the cards", () => {
  test("a page: its area for sure, the place only near, its first lines, picture and link, and the five nearest", () => {
    const html = pageCardHtml(map, page(LONE), { path: LONE, first: "A <b>buoy</b>.", picture: { src: "youtube", id: "a b", second: 7 } });
    expect(html).toContain(`>Birds of the far skerries</button>, near Terns`);
    expect(html).toContain("Subject · written 18 June · <span class=\"pm-isnew\">new</span>");
    expect(html).toContain("A &lt;b&gt;buoy&lt;/b&gt;.");
    expect(html).toContain(`src="/api/frames/youtube/a%20b/7.jpg"`);
    expect(html).toContain(`class="pm-go" href="/wiki?wiki=harbour&amp;relPath=${encodeURIComponent(LONE)}"`);
    expect(attrs(html, "page")).toHaveLength(5);
    const bare = pageCardHtml(map, page(HUB), null);
    expect([bare.includes("<img"), bare.includes("pm-isnew")]).toEqual([false, false]);
  });
  test("an area: how many pages, how many new, who named it, and its most linked subjects", () => {
    const html = areaCardHtml(map, map.areas[0]!);
    expect(html).toContain("71 pages, 1 new in 14 days. Claude gave it this name.");
    expect(attrs(html, "page")[0]).toBe(HUB);
    expect(attrs(html, "page")).toHaveLength(5);
    const named = mapModel({ ...answer, areas: answer.areas.map((a) => (a.id === "a0" ? { ...a, by: "page", ref: HUB } : a.id === "a1" ? { ...a, by: "theme" } : a)) });
    expect(areaCardHtml(named, named.areas[0]!)).toContain(`The name is from the page <button type="button" class="pm-link" data-page="${HUB}">The long quay</button>.`);
    expect(areaCardHtml(named, named.areas[1]!)).toContain("The name is from one of your themes.");
  });
  test("a place with its area's name is not said twice", () => {
    const [area] = map.areas;
    expect([whereHtml(area!, { name: "Engines" }, false), whereHtml(area!, { name: area!.name }, false), whereHtml(area!, null, false)]).toEqual(["Boats and ferries, near Engines", "Boats and ferries", "Boats and ferries"]);
  });
});

test("the lines about the map itself", () => {
  expect(madeText(map)).toBe("Pages about the same thing stand close together. Claude gave 12 of the 30 names. The last page was placed on 20 June.");
  expect([waitingText(0), waitingText(1), waitingText(3)]).toEqual(["", "1 page gets its place tonight.", "3 pages get their place tonight."]);
  expect([dayText("2026-06-01", "2026-06-07"), dayText("2025-12-30", "2026-06-07"), dayText("2025-06-01", "2026-06-07")]).toEqual(["1 June", "30 December", "1 June 2025"]);
});

describe("the address", () => {
  const nothing: Looking = { view: null, page: null, area: null, find: "", list: "new" };
  test("there and back", () => {
    for (const l of [
      nothing,
      { ...nothing, view: { x: 0.123, y: -1.5, k: 2.5 * UNIT }, page: NORWEGIAN },
      { ...nothing, area: "a3", list: "areas" },
      { ...nothing, find: "løk & såing #2 100%", page: "sources/a b+c&d=é.md" },
    ] as Looking[]) expect(readAddress(writeAddress(l))).toEqual(l);
    expect(writeAddress(nothing)).toBe("");
  });
  test("a broken one is the whole map", () => {
    for (const hash of ["#at=1,2", "#at=,,", "#at=1,2,0", "#at=a,b,c", "#at=1,2,-3", "#%E0%A4%A"]) expect(readAddress(hash).view).toBeNull();
    // A page wins over an area: there is one card.
    expect(readAddress("#page=x.md&area=a1")).toMatchObject({ page: "x.md", area: null });
  });
  test("the whole map is told from a view a little closer", () => {
    const whole = { x: 0, y: 0, k: 390 };
    expect([isWhole({ x: 0.005, y: 0, k: 392 }, whole), isWhole({ x: 0.05, y: 0, k: 390 }, whole), isWhole({ x: 0, y: 0, k: 430 }, whole)]).toEqual([true, false, false]);
  });
});

test("an opening counts, but not a driven browser's or a tester's, also when the tester comes back", () => {
  const kept = new Map<string, string>(), tab = () => ({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  expect(openingCounts({ driven: false, search: "?wiki=harbour", tab })).toBe(true);
  expect(openingCounts({ driven: true, search: "", tab })).toBe(false);
  expect(openingCounts({ driven: false, search: "?wiki=harbour&count=off", tab })).toBe(false);
  expect(openingCounts({ driven: false, search: "?wiki=harbour", tab })).toBe(false);
  const refused = () => { throw new Error("no storage"); };
  expect([openingCounts({ driven: false, search: "", tab: refused }), openingCounts({ driven: false, search: "?count=off", tab: refused })]).toEqual([true, false]);
});
