import { describe, expect, test } from "bun:test";
import type { PageMapAnswer, PageMapPage } from "../../../wiki/work-map/page-map-types.ts";
import { HUB, LONE, NORWEGIAN, TWINS } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { answerAreas, findOnMap, HITS_FIRST, isSearch, mostIn, newByDay } from "./map-find.ts";
import { areaCardHtml, areaListHtml, areaPagesHtml, dayText, hitsHtml, hitsText, lateHtml, lostText, madeText, newListHtml, numbersHtml, pageCardHtml, waitingText, whereHtml } from "./map-lists.ts";
import { mapModel, type MapArea, type MapPage } from "./map-model.ts";
import { readPages } from "./map-read.ts";

const answer = await harbourAnswer(), map = mapModel(answer), none: ReadonlySet<string> = new Set();
const page = (path: string) => map.byPath.get(path)!;
const found = (text: string) => findOnMap(map, text).pages.map((p) => p.path);
const attrs = (html: string, name: string) => [...html.matchAll(new RegExp(`<button[^>]* data-${name}="([^"]*)"`, "g"))].map((m) => m[1]!);
/** The same map with other pages in its first area. */
const withPages = (...some: (Partial<PageMapPage> & { path: string })[]): ReturnType<typeof mapModel> =>
  mapModel({ ...answer, pages: some.map((p) => ({ ...answer.pages[0]!, title: p.path, names: [], tags: [], kind: "source", links: 0, day: "2026-01-01", ...p })) } as PageMapAnswer);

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
  test("each rule of the order, one at a time: the same title, the words in the title, a subject, the links, the day", () => {
    const order = (text: string, ...some: Parameters<typeof withPages>) => findOnMap(withPages(...some), text).pages.map((p) => p.path);
    const person = { kind: "entity", links: 122 } as const;
    // A title that only starts with the word is no exact one, however much it is linked.
    expect(order("the crane", { path: "a", title: "The crane and its driver", ...person }, { path: "b", title: "The Crane" })).toEqual(["b", "a"]);
    expect(order("crane", { path: "a", title: "Old iron", tags: ["crane"], ...person }, { path: "b", title: "A crane at night" })).toEqual(["b", "a"]);
    expect(order("crane", { path: "a", title: "Crane in the rain", links: 40 }, { path: "b", title: "Mister Crane", kind: "entity", links: 2 })).toEqual(["b", "a"]);
    expect(order("crane", { path: "a", title: "Miss Crane", kind: "entity", links: 2, day: "2026-02-01" }, { path: "b", title: "Mister Crane", ...person })).toEqual(["b", "a"]);
    expect(order("crane", { path: "a", title: "Crane one", day: "2026-01-01" }, { path: "b", title: "Crane two", day: "2026-02-01" })).toEqual(["b", "a"]);
    // A person is found by another name as by the title; a page from one source is not.
    expect(order("crane", { path: "a", title: "Crane in the rain" }, { path: "b", title: "Ann Hook", names: ["Crane"], ...person }, { path: "c", title: "On hooks", names: ["Crane"], links: 90 })).toEqual(["b", "a", "c"]);
  });
  test("a much linked person comes before the many pages that have the same name in their title", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ path: `s${i}`, title: `Karlsen speaks about the tide ${i}`, links: i % 3 }));
    expect(findOnMap(withPages(...many, { path: "karlsen", title: "Berit Karlsen", kind: "entity", links: 122 }), "karlsen").pages[0]!.path).toBe("karlsen");
  });
  test("an area is found by its name and its short one, the largest first", () => {
    const areas = (text: string) => findOnMap(map, text).areas.map((a) => a.id);
    expect([areas("The old town hall and its archives"), areas("weather"), areas("birds skerries"), areas("birds bread"), areas("nets")]).toEqual([["a6"], ["a2"], ["a11"], [], []]);
    expect(areas("the")).toEqual(["a1", "a2", "a6", "a11"].sort((a, b) => map.areas.find((x) => x.id === b)!.count - map.areas.find((x) => x.id === a)!.count));
  });
  test("one letter is no search", () => expect([isSearch("a"), isSearch(" - - "), isSearch("  å "), isSearch("øl")]).toEqual([false, false, false, true]));
});

describe("the lists", () => {
  test("the new pages stand under their day, the newest first, each with a link to the page", () => {
    const html = newListHtml(map, none), days = newByDay(map);
    expect(days.map((d) => d.day)).toEqual(days.map((d) => d.day).toSorted().reverse());
    expect(attrs(html, "page")).toHaveLength(answer.newCount);
    expect(html).toContain(`<li class="pm-day">20 June</li>`);
    // The first of the days is among them.
    const [first] = map.pages.filter((p) => p.day < answer.newSince);
    expect(newListHtml(mapModel({ ...answer, newSince: first!.day }), none)).toContain(`data-page="${first!.path}"`);
    expect(html).toContain(`href="/wiki?wiki=harbour&amp;relPath=${encodeURIComponent(LONE)}"`);
    expect(newListHtml(mapModel({ ...answer, newSince: "2027-01-01" }), none)).toContain("No page is from the last 14 days");
  });
  test("a link leads to the page in the map's own wiki", () => {
    const other = mapModel({ ...answer, wiki: "a&b" });
    expect(newListHtml(other, none)).toContain(`href="/wiki?wiki=a%26b&amp;relPath=`);
    expect(pageCardHtml(other, page(LONE), none)).toContain(`href="/wiki?wiki=a%26b&amp;relPath=`);
  });
  test("the areas, the largest first, each with its number and how many pages it has", () => {
    const html = areaListHtml(map, map.areas[0]!);
    expect(attrs(html, "area")).toHaveLength(12);
    expect(html).toContain(`data-area="a0" data-key="areas:a0" aria-pressed="true"><b class="pm-no pm-area-0" aria-hidden="true">1</b><span>Boats and ferries</span><b>71</b>`);
    expect([...html.matchAll(/<\/span><b>(\d+)<\/b>/g)].map((m) => Number(m[1]))).toEqual(map.areas.map((a) => a.count).toSorted((a, b) => b - a));
  });
  test("an area's number is the same in every list, before its name", () => {
    const area = map.areas[11]!, mark = `<b class="pm-no pm-area-11" aria-hidden="true">12</b>`, lone = page(LONE), hits = { areas: [area], pages: [lone] };
    for (const html of [newListHtml(map, none), areaListHtml(map, null), hitsHtml({ areas: [], pages: [lone] }, false, none), hitsHtml(hits, false, none), numbersHtml([area], new Set()), pageCardHtml(map, lone, none), areaCardHtml(map, area, none, false), whereHtml(area, null, false)]) expect(html).toContain(mark);
    // In the list of numbers it is the short name, with the whole one as its title; one that is cut has it too.
    const boats = map.areas[0]!;
    expect(numbersHtml([area, boats], new Set())).toMatch(/>1<\/b><span>Boats and ferries<.* title="Birds of the far skerries">.*>12<\/b><span>Birds</);
    expect(numbersHtml([boats], new Set())).not.toContain("title=");
    expect(numbersHtml([boats], new Set([boats.name]))).toContain(`title="${boats.name}"`);
  });
  test("every page is in the list of its area, the newest first", () => {
    expect(map.areas.flatMap((a) => attrs(areaPagesHtml(map, a, none), "page")).toSorted()).toEqual(map.pages.map((p) => p.path).toSorted());
    const days = attrs(areaPagesHtml(map, map.areas[0]!, none), "page").map((p) => page(p).day);
    expect(days).toEqual(days.toSorted().reverse());
  });
  test("thirty hits, the areas among them first, and a button for the rest", () => {
    const hits = findOnMap(map, "the"), html = hitsHtml(hits, false, none);
    expect([attrs(html, "area").length, attrs(html, "page").length]).toEqual([hits.areas.length, HITS_FIRST - hits.areas.length]);
    expect(html.indexOf("data-area=")).toBeLessThan(html.indexOf("data-page="));
    expect(html).toContain(`An area with ${hits.areas[0]!.count} pages`);
    expect(html).toContain(`Show the other ${hits.pages.length + hits.areas.length - HITS_FIRST}`);
    expect(attrs(hitsHtml(hits, true, none), "page")).toHaveLength(hits.pages.length);
  });
  test("the line over the hits says how many there are, and where most are", () => {
    const [a, b, c] = [0, 1, 2].map((i) => map.pages.filter((p) => p.inArea.index === i)), of = (...pages: (typeof map.pages)[]) => ({ areas: [], pages: pages.flat() });
    expect([of(a!.slice(0, 1)), of(a!.slice(0, 3)), of(a!.slice(0, 2), b!.slice(0, 4)), of(a!.slice(0, 2), b!.slice(0, 1), c!.slice(0, 1), map.pages.filter((p) => p.inArea.index > 2 && p.links > 0).slice(0, 3)), { areas: [], pages: [] }].map(hitsText)).toEqual([
      "1 page found by title, other name or tag", "3 pages found by title, other name or tag, all in Boats and ferries", "6 pages found by title, other name or tag, 4 of them in Fish and the evening market", "7 pages found by title, other name or tag",
      "No area has these words in its name, and no page in its title, other names or tags.",
    ]);
    expect(hitsText({ areas: [map.areas[4]!], pages: [] })).toBe("1 area found by name, and no page by title, other name or tag");
    expect(hitsText({ areas: map.areas.slice(0, 2), pages: a!.slice(0, 1) })).toBe("2 areas and 1 page found by title, other name or tag");
    // A third counts, and less does not.
    expect([mostIn([...a!.slice(0, 2), b![0]!, c![0]!, map.areas[3]!.pages[0]!, map.areas[4]!.pages[0]!])?.count, mostIn([...a!.slice(0, 2), b![0]!, c![0]!, ...[3, 4, 5].map((i) => map.areas[i]!.pages[0]!)])]).toEqual([2, null]);
  });
  test("the areas the answer is about: where most of the pages are, and the only one that was found", () => {
    const [a, b, c] = map.areas as [MapArea, MapArea, MapArea], ids = (areas: MapArea[], pages: MapPage[]) => answerAreas({ areas, pages }).map((x) => x.id);
    expect([ids([], a.pages), ids([b], a.pages), ids([a], a.pages), ids([b, c], a.pages), ids([b], []), ids([b, c], []), ids([], [])]).toEqual([["a0"], ["a0", "a1"], ["a0"], ["a0"], ["a1"], [], []]);
  });
  test("a page one has read says so in each list", () => {
    const read = new Set([LONE]), lone = page(LONE), mark = `<i class="pm-read">read</i>`;
    for (const html of [newListHtml(map, read), hitsHtml({ areas: [], pages: [lone] }, false, read), areaPagesHtml(map, lone.inArea, read)]) expect(html.split(mark)).toHaveLength(2);
    expect(newListHtml(map, none)).not.toContain(mark);
  });
});

test("a page whose path has «å» as two signs is read in every list, and is kept once", () => {
  let text = "[]";
  const path = "sources/a\u030al.md", odd = withPages({ path, title: "Eel", day: answer.newSince }, { path: "b", title: "Cod" }), read = readPages("odd", () => ({ getItem: () => text, setItem: (_, t) => void (text = t) }));
  const lists = () => [newListHtml(odd, read.paths()), hitsHtml(findOnMap(odd, "eel"), false, read.paths()), areaPagesHtml(odd, odd.areas[0]!, read.paths()), pageCardHtml(odd, odd.byPath.get("b")!, read.paths())].map((h) => h.split(">read<").length - 1);
  expect(lists()).toEqual([0, 0, 0, 0]);
  read.add(path);
  expect(lists()).toEqual([1, 1, 1, 1]);
  // As it was remembered before.
  text = JSON.stringify([path]);
  read.add(path.normalize("NFC"));
  expect(JSON.parse(text)).toHaveLength(1);
});
test("what is read is remembered for the wiki, at most 300 pages, and a browser that refuses is no error", () => {
  const kept = new Map<string, string>(), store = () => ({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  const read = readPages("harbour", store);
  for (let i = 0; i < 305; i++) read.add(`p${i}.md`);
  read.add("p10.md");
  const again = readPages("harbour", store).paths();
  expect([again.size, again.has("p4.md"), again.has("p10.md"), again.has("p304.md"), readPages("bare", store).paths().size]).toEqual([300, false, true, true, 0]);
  kept.set("muninn.map.read.v1:harbour", "{broken");
  expect(readPages("harbour", store).paths().size).toBe(0);
  const full = readPages("harbour", () => ({ getItem: () => null, setItem: () => { throw new Error("full"); } })), closed = readPages("harbour", () => { throw new Error("closed"); });
  for (const r of [full, closed]) {
    r.add("a.md");
    r.add("b.md");
    expect([...r.paths()]).toContain("b.md");
  }
  expect([...closed.paths()]).toEqual(["a.md", "b.md"]);
});

test("whatever stands in the wiki comes out as text", () => {
  const bad = `<img src=x onerror=1>"'&`, ref = "concepts/bad\"><i>.md";
  const odd = mapModel({
    ...answer, wiki: `w"<b>' onx="`,
    areas: answer.areas.map((a, i) => ({ ...a, joined: [{ area: `a"<0>`, pairs: 3 }], ...(i ? {} : { name: bad, short: bad, by: "page", ref, id: `a"<0>`, subjects: [ref] }) })),
    places: answer.places.map((p) => (p.area === "a0" ? { ...p, id: `${p.id}"<`, name: `near ${bad}`, area: `a"<0>` } : p)),
    pages: [...answer.pages.map((p) => (p.area === "a0" ? { ...p, area: `a"<0>`, place: `${p.place}"<` } : p)), { ...answer.pages[0]!, area: `a"<0>`, place: `${answer.pages[0]!.place}"<`, path: ref, title: bad, day: answer.newSince }],
  });
  const p = odd.byPath.get(ref)!, area = p.inArea, read = new Set([ref]);
  const all = { new: newListHtml(odd, read), areas: areaListHtml(odd, area), hits: hitsHtml({ areas: [area], pages: [p] }, false, read), said: "", numbers: numbersHtml([area], new Set()) + numbersHtml([{ ...area, short: undefined }], new Set([area.name])), where: whereHtml(area, p.inPlace, true) + whereHtml(area, p.inPlace, false), page: pageCardHtml(odd, p, read), area: areaCardHtml(odd, area, read, true), other: areaCardHtml(odd, odd.areas[1]!, none, false), late: lateHtml({ path: ref, first: bad, picture: { src: `a"<`, id: `b"<`, second: `7"<` as unknown as number } }) };
  for (const [name, html] of Object.entries(all)) {
    // No element or attribute but those the page writes itself.
    expect({ name, bad: html.match(/<img src=x|onerror=1>[^&]|<i>|"<|'&(?!amp;|#|quot;)/g) }).toEqual({ name, bad: null });
    if (name !== "said") expect({ name, there: html.includes("&lt;") || html.includes("%3C") }).toEqual({ name, there: true });
  }
  expect(all.late).toContain(`src="/api/frames/a%22%3C/b%22%3C/NaN.jpg"`);
});

describe("the cards", () => {
  test("a page: its title, kind, area and link first, then room for what the server knows, then the five nearest", () => {
    const html = pageCardHtml(map, page(LONE), none);
    expect(html).toContain(`Birds of the far skerries</button>, near Terns`);
    expect(html).toContain(`Subject · written 18 June · <span class="pm-isnew">new</span>`);
    expect(html).toContain(`class="pm-go" href="/wiki?wiki=harbour&amp;relPath=${encodeURIComponent(LONE)}"`);
    expect(["<h2", "Subject ·", "pm-go", "<div data-late></div>", "Nearest on the map"].map((t) => html.indexOf(t))).toEqual(["<h2", "Subject ·", "pm-go", "<div data-late></div>", "Nearest on the map"].map((t) => html.indexOf(t)).toSorted((a, b) => a - b));
    expect(attrs(html, "page")).toHaveLength(5);
    expect(pageCardHtml(map, page(HUB), none)).not.toContain("pm-isnew");
    // The button to close it is outside what scrolls.
    expect(html.indexOf("data-close")).toBeLessThan(html.indexOf("pm-scroll"));
    expect(lateHtml({ path: LONE, first: "A <b>buoy</b>.", picture: { src: "youtube", id: "a b", second: 7 } })).toBe(`<p>A &lt;b&gt;buoy&lt;/b&gt;.</p><img src="/api/frames/youtube/a%20b/7.jpg" alt="A slide from the video">`);
    expect(lateHtml({ path: LONE, first: "" })).toBe("");
  });
  test("an area: how many pages, how many new, where its name is from, and its most linked subjects", () => {
    const html = areaCardHtml(map, map.areas[0]!, none, false);
    expect(html).toContain("71 pages, 1 new in 14 days.");
    expect(html).not.toContain("Claude");
    expect(attrs(html, "page")[0]).toBe(HUB);
    expect(attrs(html, "page")).toHaveLength(5);
    expect(attrs(areaCardHtml(map, map.areas[0]!, none, true), "page")).toHaveLength(5 + 71);
    const named = mapModel({ ...answer, areas: answer.areas.map((a) => (a.id === "a0" ? { ...a, by: "page", ref: HUB } : a.id === "a1" ? { ...a, by: "theme" } : a)) });
    expect(areaCardHtml(named, named.areas[0]!, none, false)).toMatch(new RegExp(`The name is from the page <button[^>]* data-page="${HUB}"[^>]*>The long quay</button>\\.`));
    expect(areaCardHtml(named, named.areas[1]!, none, false)).toContain("The name is from one of your themes.");
  });
  test("an area's places, the largest first, each with how many pages it has; not for an area with one place", () => {
    const html = areaCardHtml(map, map.areas[0]!, none, false), own = map.places.filter((p) => p.area === "a0").toSorted((a, b) => b.count - a.count);
    expect([attrs(html, "place"), own.length]).toEqual([own.map((p) => p.id), 3]);
    expect(html).toContain(`<h3>In it</h3><ul class="pm-list"><li><button type="button" data-place="${own[0]!.id}" data-key="card:place:${own[0]!.id}"><span>${own[0]!.name}</span><b>${own[0]!.count}</b></button></li>`);
    const bread = areaCardHtml(map, map.areas[4]!, none, false);
    expect([bread.includes("In it"), attrs(bread, "place")]).toEqual([false, []]);
  });
  test("the six areas it has most links with, the most first, and how many more there are", () => {
    const joined = (n: number, pairs = 2) => map.areas.slice(1, n + 1).map((a, i) => ({ area: a.id, pairs: i < 6 ? 2000 - i : pairs })), card = (n: number, pairs?: number) => {
      const own = mapModel({ ...answer, areas: answer.areas.map((a) => (a.id === "a0" ? { ...a, joined: joined(n, pairs) } : a)) });
      return areaCardHtml(own, own.areas[0]!, none, false);
    };
    const html = card(9);
    expect(attrs(html, "area")).toEqual(["a1", "a2", "a3", "a4", "a5", "a6"]);
    expect(html).toContain(`<li><button type="button" data-area="a1" data-key="card:a1"><b class="pm-no pm-area-1" aria-hidden="true">2</b><span>Fish and the evening market</span><b>2,000</b></button></li>`);
    expect(["How many pairs of pages link across. 6 more go to 3 other areas.", "link across. 1 more goes to 1 other area.", "link across.</p>"].map((t, i) => [card(9), card(7, 1), card(6)][i]!.includes(t))).toEqual([true, true, true]);
    expect([card(0).includes("Most links with"), card(0).includes("pairs of pages"), attrs(card(0), "area")]).toEqual([false, false, []]);
  });
  test("a place with its area's name is not said twice", () => {
    const [area] = map.areas;
    expect([whereHtml(area!, { name: "Engines" }, false), whereHtml(area!, { name: area!.name }, false), whereHtml(area!, null, false)].map((h) => h.replace(/^<b.*?<\/b>/, ""))).toEqual(["Boats and ferries, near Engines", "Boats and ferries", "Boats and ferries"]);
  });
});

test("the lines about the map itself", () => {
  expect(madeText(map)).toBe("Pages about the same thing stand close together. Claude gave 12 of the 30 names. The last page was placed on 20 June.");
  expect([waitingText(0), waitingText(1), waitingText(3)]).toEqual(["", "1 new page has no place on the map yet.", "3 new pages have no place on the map yet."]);
  expect([lostText("page"), lostText("area")]).toEqual(["The page in this link is no longer on the map.", "The area in this link is no longer on the map."]);
  expect([dayText("2026-06-01", "2026-06-07"), dayText("2025-12-30", "2026-06-07"), dayText("2025-06-01", "2026-06-07")]).toEqual(["1 June", "30 December", "1 June 2025"]);
});
