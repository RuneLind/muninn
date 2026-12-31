import { describe, expect, test } from "bun:test";
import { openedSources, openedTurns, THEME_SOURCES_KEY, THEME_TURNS_KEY } from "./wiki-theme-seen.ts";

const store = (start: Record<string, string> = {}) => {
  const data = new Map(Object.entries(start));
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};
type Store = ReturnType<typeof store>;
let tabs = 0;
/** Opens the theme, and gives the sources that are new. */
const opened = (wiki: string, theme: string, sources: string[], disk: Pick<Store, "getItem" | "setItem"> | undefined, tab: Pick<Store, "getItem" | "setItem"> | undefined) => {
  const before = openedSources({ wiki, theme, sources }, disk, tab);
  return sources.filter((source) => !before.has(source));
};
/** Opens a theme; each test names its own wiki, since what storage cannot hold is kept in memory. */
const opens = (wiki: string, disk: Pick<Store, "getItem" | "setItem"> | undefined, tab: Pick<Store, "getItem" | "setItem"> | undefined = store()) =>
  (sources: string[], theme = "kites") => opened(wiki, theme, sources, disk, tab);
/** A wiki's name for a new tab: the memory of another tab is not there. */
const inNewTab = (disk: Store, sources: string[], theme = "kites") => {
  const name = `tab-${tabs++}`;
  const own = JSON.parse(disk.data.get(THEME_SOURCES_KEY) ?? "{}") as Record<string, unknown>;
  const seen = store({ [THEME_SOURCES_KEY]: JSON.stringify({ [name]: own.w }) });
  const found = opened(name, theme, sources, seen, store());
  disk.data.set(THEME_SOURCES_KEY, JSON.stringify({ ...own, w: (JSON.parse(seen.data.get(THEME_SOURCES_KEY)!) as Record<string, unknown>)[name] }));
  return found;
};

describe("sources that are new since the theme was last opened", () => {
  test("none the first time, then those that were not in the list", () => {
    const disk = store();
    expect(inNewTab(disk, ["a", "b"])).toEqual([]);
    expect(inNewTab(disk, ["c", "a", "b"])).toEqual(["c"]);
    expect(inNewTab(disk, ["c", "a", "b"])).toEqual([]);
  });

  test("each theme has its own list", () => {
    const disk = store();
    inNewTab(disk, ["a"]);
    expect(inNewTab(disk, ["a", "z"], "sails")).toEqual([]);
    expect(inNewTab(disk, ["a", "b"])).toEqual(["b"]);
  });

  test("two themes opened in one tab have a list each there too", () => {
    const open = opens("one-tab", store(), store());
    expect(open(["a", "b"])).toEqual([]);
    expect(open(["y", "z"], "sails")).toEqual([]);
  });

  test("a reload in the same tab keeps the marks", () => {
    const disk = store({ [THEME_SOURCES_KEY]: JSON.stringify({ reload: { kites: ["a"] } }) });
    const tab = store();
    const open = opens("reload", disk, tab);
    expect(open(["a", "b"])).toEqual(["b"]);
    expect(open(["a", "b"])).toEqual(["b"]);
    expect(JSON.parse(disk.data.get(THEME_SOURCES_KEY)!)).toEqual({ reload: { kites: ["a", "b"] } });
    expect([...tab.data.values()]).toEqual(['["a"]']);
  });

  test("a source that came after the first opening of the tab is marked", () => {
    const open = opens("open-long", store());
    expect(open(["a"])).toEqual([]);
    expect(open(["a", "b"])).toEqual(["b"]);
  });

  test("a tab on an older map takes nothing away: not a source it lacks, not another theme, not another wiki", () => {
    const disk = store({ [THEME_SOURCES_KEY]: JSON.stringify({ older: { kites: ["c", "a"], late: ["x"] }, other: { old: ["y"] } }) });
    expect(opens("older", disk)(["b", "a"])).toEqual(["b"]);
    expect(JSON.parse(disk.data.get(THEME_SOURCES_KEY)!)).toEqual({ older: { late: ["x"], kites: ["b", "a", "c"] }, other: { old: ["y"] } });
  });

  test("the hundred themes opened last are kept, and of each its sources with 200 more", () => {
    const names = Array.from({ length: 100 }, (_, i) => `t${i}`);
    const disk = store({ [THEME_SOURCES_KEY]: JSON.stringify({ many: Object.fromEntries(names.map((n) => [n, ["a"]])) }) });
    const open = opens("many", disk);
    const kept = () => (JSON.parse(disk.data.get(THEME_SOURCES_KEY)!) as { many: Record<string, string[]> }).many;
    open(["a"], "t0");
    open(["a"], "next");
    expect(Object.keys(kept())).toEqual([...names.slice(2), "t0", "next"]);
    const old = Array.from({ length: 250 }, (_, i) => `s${i}`);
    open(old, "next");
    open(["b", "c"], "next");
    expect(kept().next).toEqual(["b", "c", ...old.slice(0, 200)]);
  });

  test("storage that is missing, full, blocked or holds something else", () => {
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } };
    for (const [i, disk] of [undefined, blocked].entries()) {
      const open = opens(`bad-${i}`, disk, disk);
      expect(open(["a"])).toEqual([]);
      expect(open(["a", "b"])).toEqual(["b"]);
    }
    for (const [i, held] of ["{", "7", "[]", `{"odd-3":7}`, `{"odd-4":{"kites":"a"}}`, `{"odd-5":{"kites":[1]}}`].entries()) {
      const disk = store({ [THEME_SOURCES_KEY]: held });
      expect(opens(`odd-${i}`, disk)(["a"])).toEqual([]);
      expect((JSON.parse(disk.data.get(THEME_SOURCES_KEY)!) as Record<string, unknown>)[`odd-${i}`]).toEqual({ kites: ["a"] });
    }
  });
});

test("turns have a list of their own: the first time a theme has a story none is new, also when its sources were seen", () => {
  const disk = store();
  const open = (wiki: string, turns: string[]) => [...openedTurns({ wiki, theme: "kites", turns }, disk, store())];
  openedSources({ wiki: "turns", theme: "kites", sources: ["a"] }, disk, store());
  const sources = disk.data.get(THEME_SOURCES_KEY);
  expect(open("turns", ["t1"])).toEqual(["t1"]);
  expect(disk.data.get(THEME_SOURCES_KEY)).toBe(sources);
  expect(JSON.parse(disk.data.get(THEME_TURNS_KEY)!)).toEqual({ turns: { kites: ["t1"] } });
  // Another tab, later: what it knew is the first list.
  disk.data.set(THEME_TURNS_KEY, JSON.stringify({ later: { kites: ["t1"] } }));
  expect(open("later", ["t1", "t2"])).toEqual(["t1"]);
});
