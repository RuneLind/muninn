/**
 * The placing rule (`placing.ts`): where a declared page and a series go, the
 * ids and names of the entries it makes, its link edges, and that it answers
 * the same from any night. Pure, except the last part, which writes through
 * `writeWorkMapFile` / `writeEarlierFile` on a real folder. Pages, series and
 * efforts are invented.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { normalizeRelPath } from "../rel-path.ts";
import type { WikiPageMeta } from "../store.ts";
import {
  addToEarlier, EARLIER_COPY_FILE, EARLIER_FILE, emptyEarlierList, nightlyChange, parseEarlierList, serializeEarlierList, type EarlierEntry, type EarlierList,
} from "./earlier.ts";
import { placeByScript, placeNightly, type PlacingIndex } from "./placing.ts";
import { WORK_MAP_VERSION, type WorkMap } from "./schema.ts";
import { WORK_MAP_FILE, writeEarlierFile, writeWorkMapFile } from "./write.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 20, 12);
/** The stored map's run: every page below is older unless it says so. */
const RUN = NOW - DAY / 2;

type Page = WikiPageMeta & { links?: string[] };
/** Created on day `created` before the run; no git date when undefined. */
const page = (relPath: string, over: Partial<WikiPageMeta> & { links?: string[] } = {}): Page =>
  ({ relPath, name: path.basename(relPath, ".md"), title: `T ${path.basename(relPath, ".md")}`, type: "plan", aliases: [], gitCreatedMs: RUN - 100 * DAY, gitTouchedMs: RUN - 90 * DAY, ...over }) as Page;
const indexOf = (...pages: Page[]): PlacingIndex => ({
  pages,
  outgoing: new Map(pages.map((p) => [normalizeRelPath(p.relPath), (p.links ?? []).map(normalizeRelPath)])),
});
/** Pages `names` of series `series`, created in that order. */
const series = (key: string, ...names: string[]) => names.map((n, i) => page(`plans/${n}.md`, { series: key, gitCreatedMs: RUN - (100 - i) * DAY }));

type PageSpec = string | [page: string, from: string];
const plans = (n: string) => `plans/${n}.md`;
const effort = (id: string, pages: PageSpec[], over: Partial<WorkMap["efforts"][number]> = {}): WorkMap["efforts"][number] => ({
  id, name: id.toUpperCase(), aliases: [], oneLine: `${id} stands here.`, state: "active", why: "", confidence: 1, next: "", related: [], daily: [],
  pages: pages.map((p) => (typeof p === "string" ? { id: plans(p), role: "plan" } : { id: plans(p[0]), role: "report", derivedFrom: plans(p[1]) })),
  ...over,
});
const map = (...efforts: WorkMap["efforts"]): WorkMap => ({
  version: WORK_MAP_VERSION, wiki: "garden", runAtMs: RUN, model: "m",
  coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
  summary: "", needsYou: [], themes: [], efforts, loose: [],
});
const entry = (id: string, pages: [string, EarlierEntry["pages"][number]["source"]][], over: Partial<EarlierEntry> = {}): EarlierEntry => ({
  id, name: `${id} name`, state: "shipped", oneLine: `${id} line`, pages: pages.map(([p, source]) => ({ id: plans(p), role: "plan", source })), ...over,
});
const listOf = (entries: EarlierEntry[], edges: Record<string, [string, string][]> = {}): EarlierList => ({
  version: 1, entries, edges: Object.entries(edges).map(([id, from]) => ({ id, from: from.map(([a, b]) => [plans(a), plans(b)]) })),
});
const MARK = "2026-10-01";
const marked = (list: EarlierList = emptyEarlierList()): EarlierList => ({ ...list, placed: MARK });

const script = (list: EarlierList, m: WorkMap, index: PlacingIndex, names?: Record<string, string>) => placeByScript(list, m, index, NOW, names);
/** A night on which the map moves from `before` to `tonight`. */
const night = (list: EarlierList, before: WorkMap | null, tonight: WorkMap, index: PlacingIndex) => placeNightly(list, before, tonight, index, NOW);
const stem = (id: string) => path.basename(id, ".md");
/** Entry id → its pages, `name:source`, sorted as stored. */
const where = (list: EarlierList) => Object.fromEntries(list.entries.map((e) => [e.id, e.pages.map((p) => `${stem(p.id)}:${p.source}`)]));
const edgesOf = (list: EarlierList, id: string) => (list.edges.find((e) => e.id === id)?.from ?? []).map(([a, b]) => `${stem(a)}<${stem(b)}`);
const bytes = serializeEarlierList;

describe("a series with no effort becomes one", () => {
  const S = series("Pond Dig", "a", "b", "c");

  test("id, name, state, one line, the folded key, and roles by folder", () => {
    const index = indexOf(...S, page("archive/d.md", { series: " pond dig ", status_note: "  Dug   and\nfilled. ", seriesLabel: "The pond", status_date: "2026-10-01" }));
    const out = script(emptyEarlierList(), map(), index);
    expect(out.list.placed).toBe("2026-10-20");
    expect(out.list.entries).toEqual([
      { id: "pond-dig", name: "The pond", state: "shipped", oneLine: "Dug and filled.", series: "pond dig", pages: [
        { id: "archive/d.md", role: "report", source: "series" }, { id: plans("a"), role: "plan", source: "series" }, { id: plans("b"), role: "plan", source: "series" }, { id: plans("c"), role: "plan", source: "series" },
      ] },
    ]);
    expect(out.series).toMatchObject([{ series: "pond dig", how: "new", members: 4, held: [], to: { id: "pond-dig", name: "The pond" } }]);
  });

  test("with no label the head page's title, with no title its file name; a plan in flight makes it quiet; the line is cut as the digest cuts it", () => {
    const one = (over: Partial<WikiPageMeta>) => script(emptyEarlierList(), map(), indexOf(page(plans("a"), { series: "s", ...over }))).list.entries[0]!;
    expect(one({}).name).toBe("T a");
    expect(one({ displayTitle: "plans/a" }).name).toBe("plans/a");
    expect(one({ title: "" }).name).toBe("a");
    expect(one({ plan_status: "in-flight", type: "plan" }).state).toBe("quiet");
    expect(one({ plan_status: "shipped" }).state).toBe("shipped");
    expect(one({ description: "d".repeat(300) }).oneLine).toBe("d".repeat(200));
    expect(one({ status_note: "n".repeat(300), description: "d" }).oneLine).toBe("n".repeat(180));
  });

  test("members are the series census's: a retired page under its successor counts, an attachment does not", () => {
    const index = indexOf(...S, page(plans("old"), { series: "pond dig", parent: plans("a"), pairedBy: "superseded" }), page(plans("figure"), { series: "pond dig", parent: plans("a"), pairedBy: "folder" as never }));
    expect(where(script(emptyEarlierList(), map(), index).list)).toEqual({ "pond-dig": ["a:series", "b:series", "c:series", "old:series"] });
  });

  test("an id a living effort, a retired one, an entry or a page's `effort:` has is taken, and so is `series-` before it", () => {
    const idOf = (m: WorkMap, list = emptyEarlierList(), ...more: Page[]) => script(list, m, indexOf(...S, ...more)).list.entries.find((e) => e.series)!.id;
    expect(idOf(map(effort("pond-dig", ["x"])))).toBe("series-pond-dig");
    expect(idOf({ ...map(), retired: [{ id: "pond-dig", name: "P", lastActive: 0 }] })).toBe("series-pond-dig");
    expect(idOf(map(), listOf([entry("pond-dig", [["x", "map"]])]))).toBe("series-pond-dig");
    expect(idOf(map(), emptyEarlierList(), page(plans("x"), { effort: "pond-dig" }))).toBe("series-pond-dig");
    const both = map(effort("pond-dig", ["x"]), effort("series-pond-dig", ["y"]));
    expect(idOf(both)).toBe("series-pond-dig-2");
    expect(idOf(map(...both.efforts, effort("series-pond-dig-2", ["z"])))).toBe("series-pond-dig-3");
  });

  test("a long key is cut to 64 characters, its prefix and number included; a key with no Latin letter starts at series-1", () => {
    const long = "k".repeat(70);
    const ids = (key: string, m = map()) => script(emptyEarlierList(), m, indexOf(page(plans("a"), { series: key }))).list.entries[0]!.id;
    const [one, two, three] = [ids(long), ids(long, map(effort("k".repeat(64), ["x"]))), ids(long, map(effort("k".repeat(64), ["x"]), effort(`series-${"k".repeat(57)}`, ["y"])))];
    expect([one, two, three]).toEqual(["k".repeat(64), `series-${"k".repeat(57)}`, `series-${"k".repeat(55)}-2`]);
    expect([one, two, three].map((id) => id.length)).toEqual([64, 64, 64]);
    expect(ids("庭")).toBe("series-1");
    const twins = script(emptyEarlierList(), map(), indexOf(page(plans("a"), { series: "庭" }), page(plans("b"), { series: "池" })));
    expect(twins.list.entries.map((e) => [e.id, e.series])).toEqual([["series-1", "庭"], ["series-2", "池"]]);
    expect(parseEarlierList(bytes(twins.list))).toEqual(twins.list);
  });

  test("two series whose keys give one slug get an id each, and keep them on the next run", () => {
    const index = indexOf(page(plans("a"), { series: "pond dig" }), page(plans("b"), { series: "pond-dig" }));
    const one = script(emptyEarlierList(), map(), index).list;
    expect(where(one)).toEqual({ "pond-dig": ["a:series"], "series-pond-dig": ["b:series"] });
    expect(bytes(night(one, map(), map(), index))).toBe(bytes(one));
  });
});

describe("a series joins the effort that holds most of it (D3, D16)", () => {
  const S = series("s", "a", "b", "c", "d", "e", "f");
  const winner = (m: WorkMap, list = emptyEarlierList(), pages = S) => script(list, m, indexOf(...pages)).series[0]!.to!.id;

  test("one held page is enough; the effort's new entry takes its fields from the map, and no held page moves", () => {
    const m = map(effort("shed", ["a"], { parent: "yard", state: "blocked" }), effort("yard", ["x"]));
    const out = script(emptyEarlierList(), m, indexOf(...S));
    expect(out.list.entries).toMatchObject([{ id: "shed", name: "SHED", parent: "yard", state: "blocked", oneLine: "shed stands here." }]);
    expect(out.list.entries[0]!.series).toBeUndefined();
    expect(where(out.list)).toEqual({ shed: ["b:series", "c:series", "d:series", "e:series", "f:series"] });
    expect(out.series).toMatchObject([{ how: "joined", living: true, held: [{ id: "shed", pages: 1 }], members: 6 }]);
  });

  test("pages an entry has as map, run or declared are held, and stay where they are", () => {
    const list = listOf([entry("one", [["a", "map"], ["b", "run"]]), entry("two", [["c", "run"]])]);
    const pages = S.map((p) => (stem(p.relPath) === "d" ? { ...p, effort: "one" } : p));
    expect(where(script(list, map(), indexOf(...pages)).list)).toEqual({
      one: ["a:map", "b:run", "d:declared", "e:series", "f:series"],
      two: ["c:run"],
    });
  });

  test("a sub-effort's count goes to its parent when both hold pages, and stays when the parent holds none", () => {
    const both = map(effort("yard", ["a"]), effort("shed", ["b", "c"], { parent: "yard" }), effort("pier", ["d", "e"]));
    expect(winner(both)).toBe("yard");
    const alone = map(effort("yard", ["x"]), effort("shed", ["b", "c"], { parent: "yard" }), effort("pier", ["d", "e", "f"]));
    expect(winner(alone)).toBe("pier");
  });

  test("a living effort's parent is the map's, an earlier one's its entry's", () => {
    // shed's entry says pier, the map says yard: 2 + 1 for yard beats pier's 2.
    const list = listOf([entry("shed", [["x", "map"]], { parent: "pier" }), entry("barn", [["f", "map"]], { parent: "pier" })]);
    const m = map(effort("yard", ["a"]), effort("shed", ["b", "c"], { parent: "yard" }), effort("pier", ["d", "y"]));
    const out = script(list, m, indexOf(...S, page(plans("x")), page(plans("y"))));
    expect(out.series[0]!.to!.id).toBe("yard");
    // With barn's parent read off its entry, pier has two of its own.
    expect(winner(map(effort("pier", ["d"]), effort("yard", ["a"])), list)).toBe("pier");
    // The map gives shed no parent any more: its entry's older one does not count.
    expect(winner(map(effort("pier", ["d"]), effort("shed", ["b", "c"])), listOf([entry("shed", [["x", "map"]], { parent: "pier" })]))).toBe("shed");
  });

  test("counts go up over more than two levels, whatever order the ids sort in", () => {
    for (const [top, mid, low] of [["a1", "b1", "c1"], ["c1", "b1", "a1"], ["b1", "c1", "a1"]] as const) {
      const m = map(effort(low, ["a", "b"], { parent: mid }), effort(mid, ["c"], { parent: top }), effort(top, ["d"]), effort("z1", ["e", "f", "x"]));
      expect(winner(m, emptyEarlierList(), [...S, page(plans("x"), { series: "s" })])).toBe(top);
    }
  });

  test("a parent cycle stops where it closes: the series still goes to one of them, the same one every time", () => {
    const m = map(effort("pier", ["a"], { parent: "quay" }), effort("quay", ["b"], { parent: "dock" }), effort("dock", ["c"], { parent: "pier" }), effort("zoo", ["d", "e"]));
    expect(winner(m)).toBe("quay");
    expect(winner({ ...m, efforts: [...m.efforts].reverse() })).toBe("quay");
    expect(winner(map(effort("pier", ["a"], { parent: "pier" })))).toBe("pier");
  });

  describe("a tie", () => {
    const two = map(effort("barn", ["a", "b"]), effort("shed", ["c", "d"]));
    const declaring = (id: string) => S.map((p) => (stem(p.relPath) === "e" ? { ...p, effort: id, gitDirty: true } : p));

    test("goes to the effort a page of the series declares", () => {
      // e is newer than the map, so it is left out; its key still breaks the tie.
      expect(winner(two, emptyEarlierList(), declaring("barn"))).toBe("barn");
      expect(winner(two, emptyEarlierList(), declaring("shed"))).toBe("shed");
    });

    test("a page that declares a sub-effort speaks for the effort its count went up to", () => {
      // kid's one page goes up to pa: 2 to 2, and oth has the newer pages.
      const m = map(effort("kid", ["a"], { parent: "pa" }), effort("pa", ["b"]), effort("oth", ["c", "d"]));
      const pages = S.map((p) => (stem(p.relPath) === "a" ? { ...p, effort: "kid" } : p));
      expect(winner(m, emptyEarlierList(), pages)).toBe("pa");
      expect(winner(m)).toBe("oth");
    });

    test("then to the one holding the series' newest page by created date, not by last work", () => {
      expect(winner(two)).toBe("shed");
      const worked = S.map((p) => (stem(p.relPath) === "a" ? { ...p, workedMs: RUN - DAY, gitTouchedMs: RUN - DAY } : p));
      expect(winner(two, emptyEarlierList(), worked)).toBe("shed");
      const newer = S.map((p) => (stem(p.relPath) === "a" ? { ...p, gitCreatedMs: RUN - DAY } : p));
      expect(winner(two, emptyEarlierList(), newer)).toBe("barn");
    });

    test("then by id", () => {
      const same = S.map((p) => ({ ...p, gitCreatedMs: RUN - 9 * DAY }));
      expect(winner(two, emptyEarlierList(), same)).toBe("barn");
      expect(winner(map(effort("shed", ["a", "b"]), effort("barn", ["c", "d"])), emptyEarlierList(), same)).toBe("barn");
    });
  });
});

describe("the declared table", () => {
  const P = (over: Partial<WikiPageMeta> = {}) => page(plans("p"), over);
  const place = (list: EarlierList, m: WorkMap, p: Page) => script(list, m, indexOf(p));

  test("a page in an effort of the map goes nowhere, whatever it declares", () => {
    expect(place(emptyEarlierList(), map(effort("shed", ["p"]), effort("yard", ["x"])), P({ effort: "yard" })).list.entries).toEqual([]);
  });

  test("a page in the entry it names, as map or run, stays with its source", () => {
    for (const source of ["map", "run"] as const) {
      const out = place(listOf([entry("shed", [["p", source]])]), map(), P({ effort: "shed" }));
      expect(where(out.list)).toEqual({ shed: [`p:${source}`] });
      expect(out.declared).toEqual([]);
    }
  });

  test("a living effort, or one with an entry: into its entry, out of any other, also a map or run page (D27)", () => {
    const out = place(listOf([entry("pier", [["p", "map"], ["q", "map"]])]), map(effort("shed", ["x"])), P({ effort: "shed" }));
    expect(where(out.list)).toEqual({ pier: ["q:map"], shed: ["p:declared"] });
    expect(out.list.entries.find((e) => e.id === "shed")).toMatchObject({ name: "SHED", state: "active" });
    expect(out.declared).toEqual([{ page: plans("p"), to: "shed", from: "pier" }]);
    const two = place(listOf([entry("pier", [["p", "run"]]), entry("quay", [["q", "map"]])]), map(), P({ effort: "quay" }));
    expect(where(two.list)).toEqual({ quay: ["q:map", "p:declared"] });
    expect(two.list.entries[0]).toMatchObject({ name: "quay name", oneLine: "quay line" });
  });

  test("an effort that left the map tonight is known by its entry after steps 1 and 2", () => {
    const index = indexOf(P({ effort: "shed" }));
    expect(where(night(marked(), map(effort("shed", ["x"])), map(), index))).toEqual({ shed: ["x:map", "p:declared"] });
  });

  test("an id only in the map's retired list: a new quiet entry with that name, kept once the list forgets the id", () => {
    const index = indexOf(P({ effort: "shed" }));
    const one = script(emptyEarlierList(), { ...map(), retired: [{ id: "shed", name: "The shed", lastActive: 1 }] }, index).list;
    expect(one.entries).toEqual([{ id: "shed", name: "The shed", state: "quiet", oneLine: "The shed", pages: [{ id: plans("p"), role: "plan", source: "declared" }] }]);
    expect(night(one, map(), map(), index).entries).toEqual(one.entries);
  });

  test("an id nothing knows, and a value that is no id: nowhere", () => {
    for (const effortKey of ["nobody", "Not An Id"]) expect(place(emptyEarlierList(), map(), P({ effort: effortKey })).list.entries).toEqual([]);
    // …and a page another entry holds stays there.
    expect(where(place(listOf([entry("pier", [["p", "map"]])]), map(), P({ effort: "nobody" })).list)).toEqual({ pier: ["p:map"] });
  });

  test("a declared page whose key is gone leaves, and its entry with it", () => {
    expect(night(marked(listOf([entry("shed", [["p", "declared"]])])), map(), map(), indexOf(P())).entries).toEqual([]);
  });
});

describe("afresh on every run (D31)", () => {
  const S = series("s", "a", "b", "c");
  const keyed = (over: Record<string, Partial<WikiPageMeta>>) => indexOf(...S.map((p) => ({ ...p, ...over[stem(p.relPath)] })));
  const own = () => script(emptyEarlierList(), map(), indexOf(...S)).list;

  test("a second run and a night after it change no byte, and a page written later joins", () => {
    const m = map(effort("shed", ["x", ["y", "x"]]), effort("yard", ["z"]));
    const more = [...S, ...series("t", "x", "t1", "t2"), page(plans("y")), page(plans("q"), { effort: "yard" })].map((p, i) => ({ ...p, links: i % 2 ? [plans("a"), plans("x")] : [] }));
    const one = script(listOf([entry("pier", [["w", "map"]])]), m, indexOf(...more)).list;
    expect(where(one)).toEqual({ pier: ["w:map"], s: ["a:series", "b:series", "c:series"], shed: ["t1:series", "t2:series"], yard: ["q:declared"] });
    expect(one.entries.map((e) => e.id)).toEqual(["pier", "s", "shed", "yard"]);
    expect(bytes(script(one, m, indexOf(...more)).list)).toBe(bytes(one));
    expect(bytes(night(one, m, m, indexOf(...[...more].reverse())))).toBe(bytes(one));
    const later = night(one, m, m, indexOf(...more, page(plans("a0"), { series: "S" }), page(plans("t3"), { series: "t" })));
    expect(where(later)).toMatchObject({ s: ["a:series", "a0:series", "b:series", "c:series"], shed: ["t1:series", "t2:series", "t3:series"] });
  });

  test("night after night: one page goes to a living effort and the rest follow; it moves on, and they follow again", () => {
    const index = indexOf(...S);
    const nights = [map(), map(effort("shed", ["a"])), map(effort("yard", ["a"])), map(effort("yard", ["x"])), map()];
    let list = own();
    const seen: unknown[] = [];
    nights.slice(1).forEach((m, i) => {
      list = night(list, nights[i]!, m, index);
      seen.push(where(list));
    });
    expect(seen).toEqual([
      { shed: ["b:series", "c:series"] },
      { yard: ["b:series", "c:series"] },
      { yard: ["a:map", "b:series", "c:series"] },
      { yard: ["a:map", "x:map", "b:series", "c:series"] },
    ]);
  });

  test("a page's `series:` changed or taken away moves or takes out that page alone", () => {
    expect(where(night(own(), map(), map(), keyed({ b: { series: "t" } })))).toEqual({ s: ["a:series", "c:series"], t: ["b:series"] });
    expect(where(night(own(), map(), map(), keyed({ b: { series: undefined } })))).toEqual({ s: ["a:series", "c:series"] });
  });

  test("`effort:` on one page of a series with its own entry: naming that entry keeps it, naming another takes the rest along", () => {
    const named = { ...own(), entries: own().entries.map((e) => ({ ...e, name: "Renamed" })) };
    const itself = night(named, map(), map(), keyed({ b: { effort: "s" } }));
    expect(itself.entries).toMatchObject([{ id: "s", name: "Renamed", series: "s" }]);
    expect(where(itself)).toEqual({ s: ["a:series", "b:declared", "c:series"] });
    // …and without the key again it is the same entry.
    expect(night(itself, map(), map(), indexOf(...S)).entries).toEqual(named.entries);
    const list = { ...named, entries: [...named.entries, entry("pier", [["w", "map"]])] };
    expect(where(night(list, map(), map(), keyed({ b: { effort: "pier" } })))).toEqual({ pier: ["w:map", "a:series", "b:declared", "c:series"] });
  });

  test("an effort new tonight has its id taken, and gives an entry tonight's fields, not last night's", () => {
    const more = indexOf(...S, ...series("shed", "t1"));
    const tonight = map(effort("s", ["x"]), effort("shed", ["a"], { name: "Shed now", state: "cooling" }));
    const out = night(marked(), map(effort("shed", ["a"])), tonight, more);
    expect(out.entries).toMatchObject([{ id: "series-shed", series: "shed" }, { id: "shed", name: "Shed now", state: "cooling" }]);
    expect(night(marked(), null, map(effort("shed", ["x"])), indexOf(...series("shed", "t1"))).entries[0]!.id).toBe("series-shed");
  });

  test("the organizer brings a series' own effort back: its entry keeps the series, and its name is the map's", () => {
    const m = map(effort("s", ["x"], { name: "Back" }));
    const index = indexOf(...S);
    const one = night(own(), map(), m, index);
    expect(where(one)).toEqual({ s: ["a:series", "b:series", "c:series"] });
    const two = script(one, m, index, { s: "Mine" });
    expect(two.list.entries).toMatchObject([{ id: "s", name: "Back", series: "s" }]);
    expect(two.unusedNames).toEqual(["s"]);
    // Also when the effort holds a page of it.
    expect(night(own(), map(), map(effort("s", ["a"])), index).entries).toMatchObject([{ id: "s", series: "s", pages: [{ id: plans("b") }, { id: plans("c") }] }]);
  });

  test("files that all moved: the entry is found by its key, the old paths stay in it", () => {
    const named = { ...own(), entries: own().entries.map((e) => ({ ...e, name: "Renamed" })) };
    const moved = night(named, map(), map(), indexOf(...S.map((p) => ({ ...p, relPath: p.relPath.replace("plans/", "archive/") }))));
    expect(moved.entries.map((e) => [e.id, e.name, e.pages.map((p) => p.id)])).toEqual([["s", "Renamed", ["archive/a.md", "archive/b.md", "archive/c.md", "plans/a.md", "plans/b.md", "plans/c.md"]]]);
  });

  test("a page missing from the index stays where it is, counts for nothing, and the next run puts things right", () => {
    const index = indexOf(...S, page(plans("p"), { effort: "pier" }));
    const list = script(listOf([entry("pier", [["a", "map"]])]), map(), index).list;
    expect(where(list)).toEqual({ pier: ["a:map", "b:series", "c:series", "p:declared"] });
    // b and p are gone from the index: both stay. a is gone: it holds nothing, so c has no effort.
    const broken = night(list, map(), map(), indexOf(S[2]!));
    expect(where(broken)).toEqual({ pier: ["a:map", "b:series", "p:declared"], s: ["c:series"] });
    expect(bytes(night(broken, map(), map(), index))).toBe(bytes(list));
  });

  test("a file a muninn without the rule wrote once is taken over, names and ids included", () => {
    const m = map(effort("shed", ["t1"]));
    const index = indexOf(...S, ...series("t", "t1", "t2"));
    const full = script(emptyEarlierList(), m, index, { s: "Better name" }).list;
    const renamed = { ...full, entries: full.entries.map((e) => (e.id === "s" ? { ...e, id: "series-s" } : e)), edges: full.edges.map((e) => (e.id === "s" ? { ...e, id: "series-s" } : e)) };
    const old = { ...renamed, entries: renamed.entries.map(({ series: _gone, ...e }) => e) };
    delete (old as { placed?: string }).placed;
    const back = nightlyChange(old, m, m);
    expect(back.placed).toBeUndefined();
    const again = script(back, m, index).list;
    // shed's entry has only `series` pages too, and is no series' own.
    expect(again.entries.map((e) => [e.id, e.name, e.series])).toEqual([["series-s", "Better name", "s"], ["shed", "SHED", undefined]]);
    expect(where(again)).toEqual(where(renamed));
  });

  test("a living effort's entry of `series` pages alone is never taken over by a series no effort holds", () => {
    // shed holds no page of s any more; its entry must not become s's.
    const m = map(effort("shed", ["x"]));
    const list = listOf([entry("shed", [["a", "series"], ["b", "series"]])]);
    for (const out of [script(list, m, indexOf(...S)).list, night(marked(list), m, map(), indexOf(...S))]) {
      expect(out.entries.find((e) => e.series)).toMatchObject({ id: "s" });
    }
  });

  test("the script applied on any night gives the placements and edges of the script applied on the last", () => {
    // A seeded generator: maps that gain, lose and swap pages over a fixed set
    // of keys. As in a real map, a declared page is in the effort it names when
    // it is in one, and a gone effort some page declares is in `retired`. Only efforts no page
    // declares have a parent: an entry made again from `retired` has none.
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const efforts = ["e0", "e1", "e2", "e3", "e4"];
    let made = 0;
    let drawnLinks = 0;
    for (let round = 0; round < 60; round++) {
      const pages = Array.from({ length: 20 }, (_, i) =>
        page(plans(`p${i}`), {
          gitCreatedMs: RUN - (40 + rnd(8)) * DAY,
          links: Array.from({ length: 2 }, () => plans(`p${rnd(20)}`)),
          ...(rnd(4) ? { series: `s${rnd(6)}` } : {}),
          ...(rnd(6) ? {} : { effort: efforts[3 + rnd(2)] }),
        }));
      const index = indexOf(...pages);
      const known = new Set<string>();
      const nights = Array.from({ length: 6 }, () => {
        const of = new Map<string, PageSpec[]>();
        for (const p of pages) {
          // Half the pages are never in a map.
          if (Number(stem(p.relPath).slice(1)) % 2 || rnd(5) < 3) continue;
          const id = p.effort ?? efforts[rnd(5)]!;
          const had = of.get(id) ?? [];
          const from = had.length && rnd(2) ? had[rnd(had.length)]! : undefined;
          of.set(id, [...had, from === undefined ? stem(p.relPath) : [stem(p.relPath), typeof from === "string" ? from : from[0]]]);
        }
        for (const id of of.keys()) known.add(id);
        const retired = [...known].filter((id) => !of.has(id) && pages.some((p) => p.effort === id)).map((id) => ({ id, name: id, lastActive: 0 }));
        return { ...map(...[...of].map(([id, ps]) => effort(id, ps, id === "e1" || id === "e2" ? { parent: "e0" } : {}))), retired };
      });
      const last = nights.at(-1)!;
      const from = (k: number) => {
        let list = emptyEarlierList();
        nights.forEach((m, i) => {
          const before = nights[i - 1] ?? null;
          list = i > k ? night(list, before, m, index) : nightlyChange(list, before, m);
          if (i === k) list = script(list, m, index).list;
        });
        return night(list, last, last, index);
      };
      // The edges a reader draws: both pages in the entry.
      const shape = (l: EarlierList) => {
        const entries = l.entries.map((e) => ({ ...e, pages: [...e.pages].sort((a, b) => (a.id < b.id ? -1 : 1)) }));
        const drawn = entries.flatMap((e) => (l.edges.find((x) => x.id === e.id)?.from ?? []).filter((edge) => edge.every((x) => e.pages.some((p) => p.id === x))).map((edge) => [e.id, ...edge]));
        return { where: where({ ...l, entries }), drawn };
      };
      const want = from(nights.length - 1);
      made += want.entries.filter((e) => e.series).length;
      drawnLinks += shape(want).drawn.length;
      for (let k = 0; k < nights.length - 1; k++) expect({ round, k, ...shape(from(k)) }).toEqual({ round, k, ...shape(want) });
    }
    expect(made).toBeGreaterThan(20);
    expect(drawnLinks).toBeGreaterThan(20);
  });
});

describe("the tree from links (D29)", () => {
  const S = (links: Record<string, string[]>, over: Record<string, Partial<WikiPageMeta>> = {}) =>
    indexOf(...series("s", "a", "b", "c").map((p) => ({ ...p, links: (links[stem(p.relPath)] ?? []).map(plans), ...over[stem(p.relPath)] })), page(plans("x"), { gitCreatedMs: RUN - 200 * DAY }));
  const tree = (index: PlacingIndex, list = emptyEarlierList(), m = map(), id = "s") => edgesOf(script(list, m, index).list, id);

  test("the first linked page of the series, in link order, created before it", () => {
    expect(tree(S({ c: ["x", "c", "b", "a"], b: ["c", "a"], a: ["b"] }))).toEqual(["b<a", "c<b"]);
  });

  test("a link to a newer page gives none; no git date counts as created now; a tie goes by path", () => {
    expect(tree(S({ a: ["c"] }))).toEqual([]);
    expect(tree(S({ a: ["b"] }, { a: { gitCreatedMs: undefined } }))).toEqual(["a<b"]);
    const same = { gitCreatedMs: RUN - 9 * DAY };
    expect(tree(S({ a: ["b"], b: ["a"] }, { a: same, b: same }))).toEqual(["b<a"]);
  });

  test("only to a page in the same entry, and only from a page the rule placed as series", () => {
    // a is in the living effort, so in no entry; b was in a map.
    expect(tree(S({ b: ["a"], c: ["a", "b"] }), listOf([entry("shed", [["b", "map"]])]), map(effort("shed", ["a"])), "shed")).toEqual(["c<b"]);
    // x is in the entry, and older, but in no series.
    expect(tree(S({ c: ["x", "b"] }), listOf([entry("shed", [["b", "map"], ["x", "map"]])]), map(), "shed")).toEqual(["c<b"]);
  });

  test("a changed link changes the edge, and a link that is gone takes it out", () => {
    const one = script(emptyEarlierList(), map(), S({ c: ["a"] })).list;
    expect(edgesOf(one, "s")).toEqual(["c<a"]);
    const two = night(one, map(), map(), S({ c: ["b"] }));
    expect(edgesOf(two, "s")).toEqual(["c<b"]);
    expect(edgesOf(night(two, map(), map(), S({})), "s")).toEqual([]);
  });

  test("a page a map held keeps the map's edge and takes no link, and a link never closes a cycle with a map's edge", () => {
    // c leaves the map with the edge c<a; its link says b.
    const left = night(marked(), map(effort("shed", ["a", "b", ["c", "a"]])), map(), S({ c: ["b"], b: ["a"] }));
    expect(where(left)).toEqual({ shed: ["a:map", "b:map", "c:map"] });
    expect(edgesOf(left, "shed")).toEqual(["c<a"]);
    // A map said a came from x and x from c, so the link c<a would close a ring.
    const ring = listOf([entry("shed", [["x", "map"], ["a", "map"]])], { shed: [["a", "x"], ["x", "c"]] });
    expect(tree(S({ c: ["a"], b: ["a"] }), ring, map(), "shed")).toEqual(["a<x", "b<a", "x<c"]);
  });

  test("a page that becomes `series` loses the map's edge remembered for it at once: a second run changes no byte", () => {
    // shed remembers c<a from the time a map held c there; c links to b.
    const list = listOf([entry("shed", [["x", "map"], ["a", "map"]])], { shed: [["c", "a"]] });
    const index = S({ c: ["b"] });
    const one = script(list, map(), index).list;
    expect(edgesOf(one, "shed")).toEqual(["c<b"]);
    expect(bytes(script(one, map(), index).list)).toBe(bytes(one));
    expect(bytes(night(one, map(), map(), index))).toBe(bytes(one));
  });

  test("a page with a link edge goes to a living effort whose map gives it none: the link edge is gone, and stays gone", () => {
    const index = S({ c: ["b"], b: ["a"] });
    const before = map(effort("shed", ["a"]));
    const list = script(emptyEarlierList(), before, index).list;
    expect(edgesOf(list, "shed")).toEqual(["c<b"]);
    const back = map(effort("shed", ["a", "b", "c"]));
    const one = night(list, before, back, index);
    expect(one.entries).toEqual([]);
    expect(one.edges).toEqual([]);
    // It leaves the map again: a `map` page now, with no edge a map ever gave.
    const two = night(one, back, map(), index);
    expect(where(two)).toEqual({ shed: ["a:map", "b:map", "c:map"] });
    expect(two.edges).toEqual([]);
  });
});

describe("the script", () => {
  const dirty = { gitDirty: true };

  test("a page newer than the map is left out when no entry holds it, by key and by series", () => {
    const index = indexOf(...series("s", "a", "b"), page(plans("c"), { series: "s", ...dirty }), page(plans("d"), { series: "t", gitTouchedMs: RUN + 1 }), page(plans("p"), { effort: "shed", ...dirty }));
    const m = map(effort("shed", ["x"]));
    const out = script(emptyEarlierList(), m, index);
    expect(where(out.list)).toEqual({ s: ["a:series", "b:series"] });
    expect(out.series.map((r) => [r.series, r.how, r.added.length, r.members])).toEqual([["s", "new", 2, 3], ["t", "left-out", 0, 1]]);
    // The night after places them.
    expect(where(night(out.list, m, m, index))).toEqual({ s: ["a:series", "b:series", "c:series"], shed: ["p:declared"], t: ["d:series"] });
  });

  test("run again with names while every page of the entry is newer than the map: the entry and its pages stay", () => {
    const S = series("s", "a", "b");
    const one = script(emptyEarlierList(), map(), indexOf(...S, page(plans("q"), { effort: "pier" })), {}).list;
    const list = { ...one, entries: [...one.entries, entry("pier", [["w", "map"], ["q", "declared"]])] };
    const index = indexOf(...S.map((p) => ({ ...p, ...dirty })), page(plans("q"), { effort: "pier", ...dirty }), page(plans("w")), page(plans("c"), { series: "s", ...dirty }));
    const two = script(list, map(), index, { s: "Fine name" }).list;
    expect(where(two)).toEqual({ pier: ["w:map", "q:declared"], s: ["a:series", "b:series"] });
    expect(two.entries[1]!.name).toBe("Fine name");
    // A night keeps the name.
    expect(night(two, map(), map(), index).entries.find((e) => e.id === "s")!.name).toBe("Fine name");
  });

  test("names rename a new or an old effort of a series, and nothing else", () => {
    const index = indexOf(...series("s", "a", "b"), ...series("t", "t1", "t2"));
    const list = listOf([entry("pier", [["w", "map"]])]);
    const m = map(effort("shed", ["t1"]));
    const out = script(list, m, index, { s: "Fine name", pier: "No", shed: "No", gone: "No" });
    expect(out.list.entries.map((e) => [e.id, e.name])).toEqual([["pier", "pier name"], ["s", "Fine name"], ["shed", "SHED"]]);
    expect(out.unusedNames).toEqual(["pier", "shed", "gone"]);
    expect(out.series.map((r) => r.to!.name)).toEqual(["Fine name", "SHED"]);
    expect(script(out.list, m, index, { s: "Another" }).list.entries[1]!.name).toBe("Another");
  });
});

describe("the mark", () => {
  const index = indexOf(...series("s", "a", "b"));

  test("it survives a night and a history script's change; only the script sets it, and keeps the first day", () => {
    const list = marked(listOf([entry("pier", [["w", "map"]])]));
    expect(night(list, map(), map(), index).placed).toBe(MARK);
    expect(nightlyChange(list, map(), map()).placed).toBe(MARK);
    expect(addToEarlier(list, map(), listOf([entry("barn", [["v", "map"]])]))).toMatchObject({ placed: MARK, entries: [{ id: "barn" }, { id: "pier" }] });
    expect(script(list, map(), index).list.placed).toBe(MARK);
    expect(nightlyChange(listOf([]), map(), map())).not.toHaveProperty("placed");
  });
});

// ── Through the write seam ────────────────────────────────────────────────

describe("in the map's write", () => {
  const index = indexOf(...series("s", "a", "b"), ...series("庭", "c"));
  const PREV = map(effort("shed", ["x"]));
  const LIST = marked(listOf([entry("zoo", [["w", "map"]]), entry("pier", [["v", "map"]])]));

  function garden(list: EarlierList | null, copy?: EarlierList) {
    const dir = testTempDirSync(path.join(tmpdir(), "placing-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, WORK_MAP_FILE), `${JSON.stringify(PREV, null, 1)}\n`);
    if (list) writeFileSync(path.join(dir, EARLIER_FILE), bytes(list));
    if (copy) writeFileSync(path.join(dir, EARLIER_COPY_FILE), bytes(copy));
    const opts = { wikiDir: dir, commitMessage: "m", commit: null, isReadonly: () => false, isReadonlyRoot: () => false };
    const read = (f: string) => readFileSync(path.join(dir, f), "utf8");
    const run = (placing?: PlacingIndex, tonight = map()) =>
      writeWorkMapFile({ ...opts, content: "tonight\n", tonight, ...(placing ? { placing: { index: placing, now: NOW } } : {}) });
    return { dir, opts, read, run, list: () => parseEarlierList(read(EARLIER_FILE))! };
  }

  test("a list with the mark is placed on the night, an empty slug included", async () => {
    const g = garden(LIST);
    expect(await g.run(index)).toEqual({ outcome: "written" });
    expect(where(g.list())).toEqual({ pier: ["v:map"], s: ["a:series", "b:series"], "series-1": ["c:series"], shed: ["x:map"], zoo: ["w:map"] });
    expect(g.read(EARLIER_COPY_FILE)).toBe(g.read(EARLIER_FILE));
  });

  test("a list read from its copy is placed too, its mark kept", async () => {
    const g = garden(null, LIST);
    expect(await g.run(index)).toEqual({ outcome: "written" });
    expect(g.list().placed).toBe(MARK);
    expect(Object.keys(where(g.list()))).toContain("s");
  });

  test("with no mark the night is the change without the rule, byte for byte", async () => {
    const { placed: _mark, ...plain } = LIST;
    const g = garden(plain);
    await g.run(index);
    // Written out: the order PR 2 stores, entries as they came.
    expect(g.read(EARLIER_FILE)).toBe(
      `${JSON.stringify({ version: 1, entries: [...plain.entries, { id: "shed", name: "SHED", state: "active", oneLine: "shed stands here.", pages: [{ id: plans("x"), role: "plan", source: "map" }] }], edges: [] }, null, 1)}\n`,
    );
  });

  test("a rule that throws, and one whose answer the schema refuses, cost the rule's night and not the map", async () => {
    const throwing = { pages: index.pages, outgoing: { get: () => { throw new Error("boom"); } } } as unknown as PlacingIndex;
    const refused = indexOf(page(plans("a"), { series: "s", seriesLabel: 7 as never }));
    for (const bad of [throwing, refused]) {
      const g = garden(LIST);
      expect(await g.run(bad)).toEqual({ outcome: "written" });
      expect(g.read(WORK_MAP_FILE)).toBe("tonight\n");
      expect(g.list().placed).toBe(MARK);
      expect(where(g.list())).toEqual({ pier: ["v:map"], shed: ["x:map"], zoo: ["w:map"] });
      // …and a later night places them.
      await g.run(index);
      expect(Object.keys(where(g.list()))).toContain("s");
    }
  });

  test("a night the rule fails: the link edge of a page that leaves its entry goes, that of one that stays does not blink", async () => {
    const failing = { get pages(): never { throw new Error("boom"); }, outgoing: new Map() } as unknown as PlacingIndex;
    const S = series("s", "a", "b", "c").map((p) => ({ ...p, links: stem(p.relPath) === "c" ? [plans("b")] : [] }));
    const before = map(effort("shed", ["a"]));
    const list = script(emptyEarlierList(), before, indexOf(...S)).list;
    expect(edgesOf(list, "shed")).toEqual(["c<b"]);
    const after = async (tonight: WorkMap) => {
      const g = garden(list);
      writeFileSync(path.join(g.dir, WORK_MAP_FILE), JSON.stringify(before));
      expect(await g.run(failing, tonight)).toEqual({ outcome: "written" });
      return g.list();
    };
    const taken = map(effort("shed", ["a", "b", "c"]));
    const moved = await after(taken);
    expect(moved.edges).toEqual([]);
    // shed leaves the map the night after: still no edge a map never gave.
    expect(night(moved, taken, map(), indexOf(...S)).edges).toEqual([]);
    const stayed = await after(before);
    expect(where(stayed)).toEqual({ shed: ["b:series", "c:series"] });
    expect(edgesOf(stayed, "shed")).toEqual(["c<b"]);
  });

  test("without the rule, a `map` page that leaves its entry keeps its remembered edge, and a list with no mark keeps every one", () => {
    const back = map(effort("shed", ["a", "b", "c"]));
    const held = (source: "map" | "series") => listOf([entry("shed", [["b", source], ["c", source]])], { shed: [["c", "b"]] });
    expect(edgesOf(nightlyChange(marked(held("map")), map(), back), "shed")).toEqual(["c<b"]);
    expect(edgesOf(nightlyChange(held("series"), map(), back), "shed")).toEqual(["c<b"]);
    expect(edgesOf(nightlyChange(marked(held("series")), map(), back), "shed")).toEqual([]);
  });

  // a links to b. A map said d<a and b<c, and tonight's says c<d: the link
  // a<b would close a ring, so it is the one that goes.
  const RING = listOf([entry("shed", [["b", "map"], ["a", "series"]])], { shed: [["a", "b"], ["b", "c"], ["d", "a"]] });
  const ringMap = (...c: PageSpec[]) => map(effort("shed", ["d", ...c]));

  test("a night the rule fails: the link of a page that stays never pushes out a map's edge", () => {
    const index = indexOf(page(plans("b"), { series: "s", gitCreatedMs: RUN - 200 * DAY }), page(plans("a"), { series: "s", links: [plans("b")] }), page(plans("c")), page(plans("d")));
    const tonight = ringMap(["c", "d"]);
    const good = night(marked(RING), ringMap("c"), tonight, index);
    expect(edgesOf(good, "shed")).toEqual(["b<c", "c<d", "d<a"]);
    const failed = nightlyChange(marked(RING), ringMap("c"), tonight);
    expect(edgesOf(failed, "shed")).toEqual(["b<c", "c<d", "d<a"]);
    expect(bytes(night(failed, tonight, tonight, index))).toBe(bytes(night(good, tonight, tonight, index)));
    // With no mark the change is PR 2's: what it remembers has one rank.
    expect(edgesOf(nightlyChange(RING, ringMap("c"), tonight), "shed")).toEqual(["a<b", "b<c", "c<d"]);
  });

  test("only the edge of a `series` page in this same entry is taken for a link: a map's edge stays in another effort, and on a declared page", () => {
    const index = indexOf(...series("s", "a", "b"), page(plans("q"), { effort: "shed" }), page(plans("x")));
    const list = marked(listOf([entry("pier", [["a", "map"], ["b", "series"]]), entry("shed", [["x", "map"], ["q", "declared"]])], { shed: [["b", "x"], ["q", "x"]] }));
    for (const out of [night(list, map(), map(), index), nightlyChange(list, map(), map())]) {
      expect(where(out)).toEqual(where(list));
      expect(edgesOf(out, "shed")).toEqual(["b<x", "q<x"]);
    }
  });

  test("a night the rule fails does not make an entry look like one a muninn without the rule wrote", () => {
    // shed holds a, which goes to a living effort, and b, which its series put there.
    const list = marked(listOf([entry("shed", [["a", "map"], ["b", "series"]])]));
    const index = indexOf(page(plans("a")), page(plans("b"), { series: "pond" }));
    const tonight = map(effort("live", ["a"]));
    const failed = nightlyChange(list, map(), tonight);
    expect(where(failed)).toEqual({ shed: ["b:series"] });
    const healed = night(failed, tonight, tonight, index);
    expect(healed.entries).toMatchObject([{ id: "pond", name: "T b", series: "pond" }]);
    expect(bytes(healed)).toBe(bytes(night(list, map(), tonight, index)));
    // With no mark it is one, and the script takes it over.
    const { placed: _mark, ...rolledBack } = failed;
    expect(script(rolledBack, tonight, index).list.entries).toMatchObject([{ id: "shed", name: "shed name", series: "pond" }]);
  });

  test("the script's change is decided on the map inside the lock: a page an effort took since the table is skipped", async () => {
    const g = garden(null);
    expect(script(emptyEarlierList(), map(), index).series[1]!.added).toEqual([plans("c")]);
    writeFileSync(path.join(g.dir, WORK_MAP_FILE), JSON.stringify(map(effort("shed", ["a", "c"]))));
    const out = await writeEarlierFile({ ...g.opts, change: (list, m) => script(list, m!, index).list });
    expect(out).toEqual({ outcome: "written" });
    expect(where(g.list())).toEqual({ shed: ["b:series"] });
    expect(await writeEarlierFile({ ...g.opts, change: (list, m) => script(list, m!, index).list })).toEqual({ outcome: "noop" });
  });
});
