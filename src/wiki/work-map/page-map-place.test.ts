import { describe, expect, test } from "bun:test";
import path from "node:path";
import { coverageKey } from "../index-coverage.ts";
import { gardenMap, gardenVector, pagesOf, vectorOf } from "./page-map-fixture.ts";
import { parsePageMap, serializePageMap, type PageMap } from "./page-map.ts";
import { comeAndGone, GONE_A_DAY_MAX, isMapPage, mapWords, placePages, SPOT_GAP, type MapPage } from "./page-map-place.ts";

const vectorsOf = (...lists: { path: string }[][]) => new Map(lists.flat().map((p) => [coverageKey(p.path), gardenVector(p.path)]));
/** One night: what came and went, then the placing, unless it is held. */
function night(map: PageMap, pages: MapPage[], today: string) {
  const seen = comeAndGone(map, pages, today);
  if (seen.held) return { ...seen, placed: [] };
  return { ...seen, ...placePages(seen.map, seen.fresh, vectorsOf(pages), new Map()) };
}
/** All that must never change in a line, by path. */
const spots = (map: PageMap) => new Map(map.pages.map(({ path, at, area, place, day }) => [path, { at, area, place, day }]));
const names = (map: PageMap) => ({ areas: map.areas, places: map.places });
const NEW: MapPage = { path: "sources/trees-03b.md", title: "trees 03b", day: "2026-06-01" };
const page = (path: string, title = path, day = "2026-06-01"): MapPage => ({ path, title, day });

describe("nights in a row", () => {
  test("old spots and names stand, number by number; a page that was away one night is back where it stood", () => {
    const start = gardenMap();
    const all = pagesOf(start);
    const [away, ...rest] = all;
    const one = night(start, [...rest, page("sources/trees-03b.md")], "2026-06-01");
    expect(one.placed.map((p) => [p.path, p.area, p.place])).toEqual([["sources/trees-03b.md", "trees", "trees-1"]]);
    expect(one.map.pages.find((p) => p.path === away!.path)!.gone).toBe("2026-06-01");
    const two = night(one.map, [...all, page("sources/trees-03b.md"), page("sources/bread-09b.md")], "2026-06-02");
    expect(two.placed.map((p) => [p.path, p.area, p.place])).toEqual([["sources/bread-09b.md", "bread", "bread-2"]]);
    expect(two.map.pages.some((p) => p.gone)).toBe(false);
    for (const [path, spot] of spots(one.map)) expect(spots(two.map).get(path)).toEqual(spot);
    for (const [path, spot] of spots(start)) expect(spots(two.map).get(path)).toEqual(spot);
    expect(names(two.map)).toEqual(names(start));
  });

  test("no new page and none gone: the same text; a new title is taken over and nothing else", () => {
    const start = gardenMap();
    expect(serializePageMap(night(start, pagesOf(start), "2026-06-01").map)).toBe(serializePageMap(start));
    const renamed = pagesOf(start).map((p, i) => (i === 0 ? { ...p, title: "A better title" } : p));
    const { map } = night(start, renamed, "2026-06-01");
    expect(map.pages.map((p) => p.title)).toEqual(renamed.map((p) => p.title));
    expect(spots(map)).toEqual(spots(start));
  });

  test("a folder that is renamed takes its lines along, also when it is more pages than may go in a day", () => {
    const start = gardenMap();
    const moved = pagesOf(start).map((p) => ({ ...p, path: `life/${p.path}`, day: "2026-06-01" }));
    const out = night(start, moved, "2026-06-01");
    expect(moved.length).toBeGreaterThan(GONE_A_DAY_MAX);
    expect(out).toMatchObject({ held: false, goneToday: 0, placed: [] });
    expect(out.map.pages.map((p) => ({ ...p, path: p.path.slice("life/".length) }))).toEqual(start.pages);
  });

  test("a page that comes back at a new path after some days takes its line, and loses the mark", () => {
    const start = gardenMap();
    const [away, ...rest] = pagesOf(start);
    const gone = night(start, rest, "2026-06-01").map;
    const back = night(gone, [...rest, { ...away!, path: "concepts/elsewhere.md" }], "2026-06-05");
    expect(back.placed).toEqual([]);
    const line = back.map.pages.find((p) => p.path === "concepts/elsewhere.md")!;
    expect(line).toEqual({ ...start.pages[0]!, path: "concepts/elsewhere.md" });
  });

  test("two gone pages with one title: the file name decides which line a new path takes", () => {
    const start = gardenMap();
    const twin = { ...start, pages: start.pages.map((p, i) => (i < 2 ? { ...p, title: "Twin" } : p)) };
    const [a, b, ...rest] = pagesOf(twin);
    const out = night(twin, [...rest, page(`life/${b!.path}`, "Twin"), page("sources/zz-new-name.md", "Twin")], "2026-06-01");
    expect(out.map.pages.find((p) => p.path === `life/${b!.path}`)!.at).toEqual(twin.pages[1]!.at);
    expect(out.map.pages.find((p) => p.path === "sources/zz-new-name.md")!.at).toEqual(twin.pages[0]!.at);
    expect(a!.path).not.toBe(b!.path);
  });

  test("a page that moves tonight takes its own line, not that of a page that went long ago", () => {
    const start = gardenMap();
    // The older line comes first by path, and in the second round it has the file name too.
    for (const to of ["life/sources/new-name.md", `life/${start.pages[0]!.path}`]) {
      const twin = { ...start, pages: start.pages.map((p, i) => (i < 2 ? { ...p, title: "Twin", ...(i === 0 ? { gone: "2026-06-01" } : {}) } : p)) };
      const [, , ...rest] = pagesOf(twin);
      const { map } = night(twin, [...rest, page(to, "Twin")], "2026-06-20");
      expect(map.pages.find((p) => p.path === to)).toEqual({ ...twin.pages[1]!, path: to });
      expect(map.pages.find((p) => p.path === twin.pages[0]!.path)).toEqual(twin.pages[0]!);
    }
  });

  test("lines with one title and one file name: the longest common end of the path decides, then the order of the paths", () => {
    const start = gardenMap();
    const from = (...paths: string[]) => ({ ...start, pages: [...start.pages, ...paths.map((path, i) => ({ ...start.pages[0]!, path, title: "Twin", at: [5 + i, 5] as [number, number] }))] });
    const spotOf = (map: PageMap, path: string) => map.pages.find((p) => p.path === path)?.at;
    const one = night(from("concepts/x.md", "sources/x.md"), [...pagesOf(start), page("life/sources/x.md", "Twin")], "2026-06-01").map;
    expect(spotOf(one, "life/sources/x.md")).toEqual([6, 5]);
    // The file name goes before the end of the path, and another extension is the same name.
    const two = night(from("concepts/my-x.md", "entities/x.md"), [...pagesOf(start), page("life/concepts/x.mdx", "Twin")], "2026-06-01").map;
    expect(spotOf(two, "life/concepts/x.mdx")).toEqual([6, 5]);
    const three = night(from("concepts/a.md", "concepts/b.md"), [...pagesOf(start), page("sources/c.md", "Twin"), page("sources/d.md", "Twin")], "2026-06-01").map;
    expect([spotOf(three, "sources/c.md"), spotOf(three, "sources/d.md")]).toEqual([[5, 5], [6, 5]]);
  });

  test("a page that only changes its extension takes its line along, and the looking ends", () => {
    // In a process of its own: a loop that never ends could not be stopped here.
    const code = `
      const { comeAndGone } = await import(${JSON.stringify(path.join(import.meta.dir, "page-map-place.ts"))});
      const { gardenMap } = await import(${JSON.stringify(path.join(import.meta.dir, "page-map-fixture.ts"))});
      const map = gardenMap();
      map.pages[0].path = "sources/x.md";
      const pages = map.pages.map((p, i) => (i ? p : { ...p, path: "sources/x.mdx" }));
      const seen = comeAndGone(map, pages, "2026-06-01");
      console.log(JSON.stringify([seen.fresh.length, seen.goneToday, seen.map.pages.find((p) => p.path === "sources/x.mdx")?.at]));`;
    const r = Bun.spawnSync([process.execPath, "-e", code], { timeout: 4_000, stdout: "pipe", stderr: "pipe" });
    expect([r.signalCode ?? null, r.stdout.toString().trim()]).toEqual([null, JSON.stringify([0, 0, gardenMap().pages[0]!.at])]);
  });

  test("a move together with a change of capital letters takes the page's own line, not that of one with the same title", () => {
    const start = gardenMap();
    const twins = ["concepts/other rye.md", "sources/Rye.md"].map((path, i) => ({ ...start.pages[0]!, path, title: "Twin", at: [5 + i, 5] as [number, number] }));
    const { map } = night({ ...start, pages: [...start.pages, ...twins] }, [...pagesOf(start), page("life/SOURCES/rYe.md", "Twin")], "2026-06-01");
    expect(map.pages.find((p) => p.path === "life/SOURCES/rYe.md")?.at).toEqual([6, 5]);
    expect(map.pages.find((p) => p.path === "concepts/other rye.md")?.gone).toBe("2026-06-01");
  });

  test("a page that moves and changes only capital letters in its title takes its line, with the new title", () => {
    const start = gardenMap();
    const [first, ...rest] = pagesOf(start);
    const title = first!.title.toUpperCase();
    expect(title).not.toBe(first!.title);
    const { map, placed } = night(start, [...rest, page("concepts/elsewhere.md", title)], "2026-06-01");
    expect(placed).toEqual([]);
    expect(map.pages.find((p) => p.path === "concepts/elsewhere.md")).toEqual({ ...start.pages[0]!, path: "concepts/elsewhere.md", title });
  });

  test("more than 20 gone in one day: marked, nothing placed, the same on a second run that day, and on it goes the next day", () => {
    const start = gardenMap();
    const left = pagesOf(start).slice(0, 24 - GONE_A_DAY_MAX - 1);
    const pages = [...left, page("sources/trees-02b.md")];
    const one = night(start, pages, "2026-06-01");
    expect(one).toMatchObject({ held: true, goneToday: GONE_A_DAY_MAX + 1, placed: [] });
    expect(one.map.pages.filter((p) => p.gone === "2026-06-01")).toHaveLength(GONE_A_DAY_MAX + 1);
    const again = night(one.map, pages, "2026-06-01");
    expect(again.held).toBe(true);
    expect(serializePageMap(again.map)).toBe(serializePageMap(one.map));
    const next = night(one.map, pages, "2026-06-02");
    expect(next.placed.map((p) => p.path)).toEqual(["sources/trees-02b.md"]);
    for (const [path, spot] of spots(start)) expect(spots(next.map).get(path)).toEqual(spot);
    // Twenty is still an ordinary day.
    expect(night(start, pagesOf(start).slice(0, 4), "2026-06-01").held).toBe(false);
  });

  test("a mark keeps the spot for 60 days, and the line goes on the day after", () => {
    const start = gardenMap();
    const rest = pagesOf(start).slice(1);
    const marked = night(start, rest, "2026-06-01").map;
    expect(night(marked, rest, "2026-07-31").map.pages).toHaveLength(24);
    expect(night(marked, rest, "2026-08-01").map.pages).toHaveLength(23);
  });

  test("a rename that only changes capital letters gives the line today's path, and nothing else", () => {
    const start = gardenMap();
    const [first, ...rest] = pagesOf(start);
    const path = first!.path.replace("sources/b", "sources/B");
    expect(path).not.toBe(first!.path);
    const { map, placed } = night(start, [{ ...first!, path }, ...rest], "2026-06-01");
    expect(placed).toEqual([]);
    expect(map.pages).toEqual([{ ...start.pages[0]!, path }, ...start.pages.slice(1)]);
  });

  test("«å» is kept in one code point, whichever way a machine lists it, so two machines write the same line", () => {
    const start = gardenMap();
    const nfc = "sources/Åker å 01.md".normalize("NFC");
    const old = { ...start, pages: [...start.pages, { ...start.pages[0]!, path: "sources/åker å 01.md".normalize("NFD"), title: "Field", at: [2, 2] as [number, number] }] };
    const texts = (["NFC", "NFD"] as const).map((form) => serializePageMap(night(old, [...pagesOf(start), page(nfc.normalize(form), "Field")], "2026-06-01").map));
    expect(texts[0]).toBe(texts[1]!);
    expect(texts[0]).toContain(`"${nfc}"`);
    // A new page and one that moved, too.
    const seen = comeAndGone(old, [...pagesOf(start), page(`life/${nfc}`.normalize("NFD"), "Field"), page("sources/blå.md".normalize("NFD"))], "2026-06-01");
    expect(seen.map.pages.some((p) => p.path === `life/${nfc}`)).toBe(true);
    expect(seen.fresh.map((p) => p.path)).toEqual(["sources/blå.md".normalize("NFC")]);
  });

  test("a name with «å» in two spellings is one page, also twice in one listing", () => {
    const start = gardenMap();
    const nfc = "sources/åker 01.md".normalize("NFC");
    const map: PageMap = { ...start, pages: [...start.pages, { ...start.pages[0]!, path: nfc, title: "Field", at: [2, 2] }] };
    const nfd = { ...page(nfc.normalize("NFD"), "Field"), day: "2026-05-01" };
    expect(nfd.path).not.toBe(nfc);
    const out = night(map, [...pagesOf(start), nfd], "2026-06-01");
    expect(out).toMatchObject({ placed: [], goneToday: 0 });
    expect(out.map.pages.find((p) => p.title === "Field")!.path).toBe(nfc);
    const fresh = comeAndGone(start, [...pagesOf(start), nfd, page(nfc, "Field")], "2026-06-01").fresh;
    expect(fresh).toHaveLength(1);
    // Two lines for one page are no map.
    expect(parsePageMap(serializePageMap({ ...map, pages: [...map.pages, { ...map.pages[0]!, path: nfd.path }] }))).toBeNull();
  });
});

describe("the placing", () => {
  const start = gardenMap();
  const come = Array.from({ length: 9 }, (_, i) => page(`sources/${i % 2 ? "bread" : "trees"}-0${i + 1}-new.md`, `N${i}`, `2026-06-0${1 + (i % 3)}`));

  test("the same map whatever order the pages come in", () => {
    const pages = [...pagesOf(start), ...come];
    const a = night(start, pages, "2026-06-04");
    const b = night({ ...start, pages: [...start.pages].reverse() }, [...pages].reverse(), "2026-06-04");
    expect(a.placed).toHaveLength(9);
    expect(serializePageMap(a.map)).toBe(serializePageMap(b.map));
    // By day, and by path within a day.
    const order = [...come].sort((x, y) => (x.day + x.path < y.day + y.path ? -1 : 1));
    expect(a.placed.map((p) => p.path)).toEqual(order.map((p) => p.path));
  });

  test("a new spot stands clear of every line, one with a mark too", () => {
    const seen = comeAndGone(start, [...pagesOf(start).filter((p) => !p.path.includes("trees-0")), ...come], "2026-06-04");
    expect(seen.goneToday).toBe(9);
    const { map, placed } = placePages(seen.map, seen.fresh, vectorsOf(pagesOf(start), come), new Map());
    for (const p of placed) for (const q of map.pages) if (p.path !== q.path) expect(Math.hypot(p.at[0] - q.at[0], p.at[1] - q.at[1])).toBeGreaterThanOrEqual(SPOT_GAP);
    // A page that is away stands exactly where a new one would land.
    const one = [page("sources/trees-03-new.md")];
    const land = placePages(start, one, vectorsOf(pagesOf(start), one), new Map()).placed[0]!.at;
    const away = { ...start, pages: [...start.pages, { ...start.pages[0]!, path: "sources/away.md", at: land, gone: "2026-06-01" }] };
    const beside = placePages(away, one, vectorsOf(pagesOf(start), one), new Map()).placed[0]!.at;
    expect(Math.hypot(beside[0] - land[0], beside[1] - land[1])).toBeGreaterThanOrEqual(SPOT_GAP);
    expect(Math.hypot(beside[0] - land[0], beside[1] - land[1])).toBeLessThan(3 * SPOT_GAP);
  });

  test("a page placed earlier the same night counts for the next", () => {
    // Both are about something the map has nothing of; the first is pulled to bread by a link.
    const [first, second] = [page("sources/a.md", "a", "2026-06-01"), page("sources/b.md", "b", "2026-06-02")];
    const vectors = new Map(start.pages.map((p) => [coverageKey(p.path), [...vectorOf(p.area === "bread" ? 1 : 0), 0]]));
    vectors.set("sources/a.md", [0, 0.2, 0, 0, 1]).set("sources/b.md", [0.2, 0, 0, 0, 1]);
    const both = placePages(start, [second, first], vectors, new Map());
    expect(both.placed.map((p) => p.area)).toEqual(["bread", "bread"]);
    vectors.delete("sources/a.md");
    expect(placePages(start, [second], vectors, new Map()).placed[0]!.area).toBe("trees");
  });

  test("links pull a page whose words say nothing", () => {
    const fresh = [page("sources/new.md")];
    const flat = new Map(start.pages.map((p) => [coverageKey(p.path), p.area === "trees" ? [1, 0.01, 0] : [1, -0.01, 0]]));
    flat.set("sources/new.md", [1, 0.0001, 1]);
    const everybody = start.pages.map((p): [string, string[]] => [coverageKey(p.path), ["sources/trees-12.md", ...(p.area === "bread" ? ["sources/bread-01.md"] : [])]]);
    const linked = new Map([...everybody, ["sources/new.md", ["sources/trees-12.md", "sources/bread-01.md"]] as [string, string[]]]);
    expect(placePages(start, fresh, flat, new Map()).placed[0]!.area).toBe("trees");
    expect(placePages(start, fresh, flat, linked).placed[0]!.area).toBe("bread");
  });

  test("a link many pages have counts for less than one few have", () => {
    const flat = new Map(start.pages.map((p) => [coverageKey(p.path), [1, 0, 0]]));
    flat.set("sources/new.md", [1, 0, 1]);
    const common = ["sources/trees-11.md", "sources/trees-12.md"];
    const rare = "sources/bread-12.md";
    const links = new Map<string, string[]>([["sources/new.md", [...common, rare]]]);
    for (const p of start.pages) links.set(p.path, p.area === "trees" ? common : /-0[1-4]/.test(p.path) ? [rare] : []);
    expect(placePages(start, [page("sources/new.md")], flat, links).placed[0]!.area).toBe("bread");
  });

  test("what all the pages have in common is taken away before they are compared", () => {
    // Straight on, the new page is nearer to the trees; beside the mean it leans to the bread.
    const lean = new Map(start.pages.map((p) => [coverageKey(p.path), p.area === "trees" ? [1, 0.5] : [1, -0.1]]));
    lean.set("sources/new.md", [1, 0.19]);
    expect(placePages(start, [page("sources/new.md")], lean, new Map()).placed[0]!.area).toBe("bread");
  });

  test("no vector, no place: never by links alone", () => {
    const fresh = [page("sources/a.md"), page("sources/trees-01b.md")];
    const links = new Map([["sources/a.md", ["sources/bread-01.md"]]]);
    const some = vectorsOf(pagesOf(start), [fresh[1]!]);
    expect(placePages(start, fresh, some, links).placed.map((p) => p.path)).toEqual(["sources/trees-01b.md"]);
    expect(placePages(start, fresh, new Map(), links)).toEqual({ map: start, placed: [] });
    expect(placePages(start, fresh, vectorsOf(fresh), links)).toEqual({ map: start, placed: [] });
  });
});

describe("the words and the pages", () => {
  test("a spot that cannot be worked out, or that is never free, leaves the page out", () => {
    const start = gardenMap();
    const vectors = vectorsOf(start.pages, [NEW]);
    const place = (map: PageMap, v: Map<string, number[]>) => placePages(map, [NEW], v, new Map()).placed;
    expect(place(start, vectors)).toHaveLength(1);
    expect(place(start, new Map(vectors).set(coverageKey(NEW.path), [NaN, 0, 0, 0]))).toEqual([]);
    expect(place(start, new Map(vectors).set(coverageKey(start.pages[0]!.path), [Infinity, 0, 0, 0]))).toEqual([]);
    const never = { ...start, pages: start.pages.map((p) => (p.area === "bread" ? { ...p, at: [NaN, NaN] as [number, number] } : p)) };
    expect(place(never, vectors)).toEqual([]);
    // Rounding takes this one past the largest number, and the file would then hold null.
    const past = { ...start, pages: start.pages.map((p) => ({ ...p, at: [1e305, 1e305] as [number, number] })) };
    expect(place(past, vectors)).toEqual([]);
  });

  test("a spot is found outside a crowd with no gap in it", () => {
    const start = gardenMap();
    // The widest grid whose holes are all too small.
    const step = SPOT_GAP * 1.4;
    const crowd = Array.from({ length: 900 }, (_, i) => ({ ...start.pages[0]!, path: `sources/crowd-${i}.md`, at: [0.05 + ((i % 30) - 15) * step, 0.02 + (Math.floor(i / 30) - 15) * step] as [number, number] }));
    const map = { ...start, pages: [...start.pages, ...crowd] };
    const [line] = placePages(map, [NEW], vectorsOf(start.pages, [NEW]), new Map()).placed;
    for (const { at } of map.pages) expect(Math.hypot(at[0] - line!.at[0], at[1] - line!.at[1])).toBeGreaterThanOrEqual(SPOT_GAP);
  });

  test("title, tags, first sentence and six headings, cleaned, at most 1,100 letters", () => {
    const body = [
      "---\ntitle: Rye\n---\n# Rye",
      "> A quote that is long enough to have been taken for a sentence.",
      "Short.",
      "Source: [here](https://example.com/a) https://example.com/b **Rye** wants a [[Sourdough starter|starter]], _time_ and quite some `salt`. And more.",
      ...Array.from({ length: 8 }, (_, i) => `## Part [[${i + 1}]]\n\nText.`),
    ].join("\n\n");
    expect(mapWords({ title: "Rye", tags: ["slow-food", "bread"] }, body)).toBe("Rye. slow food, bread. Rye wants a starter, time and quite some salt. Part 1. Part 2. Part 3. Part 4. Part 5. Part 6");
    expect(mapWords({ title: "x".repeat(2000), tags: [] }, body)).toHaveLength(1100);
  });

  test("the first sentence ends at a stop after 40 to 420 letters, or else at 300; a paragraph under 40 letters is passed over", () => {
    const words = (body: string) => mapWords({ title: "T", tags: [] }, body).slice("T. . ".length, -1);
    const letters = (n: number) => "a".repeat(n);
    expect(words(`${letters(39)}. ${letters(20)}. More.`)).toBe(`${letters(39)}. ${letters(20)}.`);
    expect(words(`${letters(40)}. ${letters(20)}. More.`)).toBe(`${letters(40)}.`);
    expect(words(`${letters(420)}. More.`)).toBe(`${letters(420)}.`);
    expect(words(`${letters(421)}. More.`)).toBe(letters(300));
    expect(words(`${letters(39)}\n\n${letters(50)}`)).toBe(letters(50));
    expect(words(`${letters(40)}\n\n${letters(50)}`)).toBe(letters(40));
  });

  test("which pages have a place", () => {
    const is = (relPath: string, over = {}) => isMapPage({ relPath, type: "source", ...over } as never);
    for (const yes of ["sources/a.md", "concepts/a.mdx", "life/entities/a.md", "analyses/a.md"]) expect(is(yes)).toBe(true);
    for (const no of ["a.md", "plans/a.md", "analyses/a.html", "sources/index.md", "concepts/log.md", "sources/deep/a.md", "other/sources/a.md"]) expect(is(no)).toBe(false);
    expect(is("sources/a.md", { culled: true })).toBe(false);
    expect(is("analyses/a.md", { type: "plan" })).toBe(false);
    expect(is("analyses/a.md", { plan_status: "ready" })).toBe(false);
  });
});

test("the file: a line for each page, sorted; another version, an unknown key or a place nobody has is no map", () => {
  const map = gardenMap();
  const text = serializePageMap({ ...map, pages: [...map.pages].reverse() });
  expect(parsePageMap(text)).toEqual(map);
  const lines = text.split("\n");
  expect(lines.filter((l) => l.includes('"path"'))).toHaveLength(24);
  expect(lines).toHaveLength(2 + 24 + 2 + 4 + 6 + 2);
  for (const bad of [{ ...map, version: 2 }, { ...map, extra: 1 }, { ...map, pages: [{ ...map.pages[0]!, place: "nowhere" }] }, { ...map, pages: [{ ...map.pages[0]!, area: "trees" }] }]) {
    expect(parsePageMap(JSON.stringify(bad))).toBeNull();
  }
  expect(parsePageMap(text.slice(0, -20))).toBeNull();
  const dated = (over: object) => parsePageMap(JSON.stringify({ ...map, pages: [{ ...map.pages[0]!, ...over }] }));
  expect(dated({ day: "2028-02-29", gone: "2028-03-01" })).not.toBeNull();
  const read = ["2026-99-99", "2026-02-30", "2026-02-29", "2026-00-10"].flatMap((day) => [{ day }, { gone: day }]).filter((over) => dated(over));
  expect(read).toEqual([]);
});
