import { describe, expect, test } from "bun:test";
import { newSources, THEME_SOURCES_KEY } from "./wiki-theme-seen.ts";

const store = (start: Record<string, string> = {}) => {
  const data = new Map(Object.entries(start));
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};
type Store = ReturnType<typeof store>;
let tabs = 0;
/** Opens a theme; each test names its own wiki, since what storage cannot hold is kept in memory. */
const opens = (wiki: string, disk: Pick<Store, "getItem" | "setItem"> | undefined, tab: Pick<Store, "getItem" | "setItem"> | undefined = store()) =>
  (sources: string[], theme = "kites", themes = ["kites", "sails"]) => [...newSources({ wiki, theme, sources, themes: new Set(themes) }, disk, tab)];
/** A wiki's name for a new tab: the memory of another tab is not there. */
const inNewTab = (disk: Store, sources: string[], theme = "kites", themes = ["kites", "sails"]) => {
  const name = `tab-${tabs++}`;
  const own = JSON.parse(disk.data.get(THEME_SOURCES_KEY) ?? "{}") as Record<string, unknown>;
  const seen = store({ [THEME_SOURCES_KEY]: JSON.stringify({ [name]: own.w }) });
  const found = [...newSources({ wiki: name, theme, sources, themes: new Set(themes) }, seen, store())];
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

  test("a reload in the same tab keeps the marks", () => {
    const disk = store({ [THEME_SOURCES_KEY]: JSON.stringify({ reload: { kites: ["a"] } }) });
    const tab = store();
    const open = opens("reload", disk, tab);
    expect(open(["a", "b"])).toEqual(["b"]);
    expect(open(["a", "b"])).toEqual(["b"]);
    expect(JSON.parse(disk.data.get(THEME_SOURCES_KEY)!)).toEqual({ reload: { kites: ["a", "b"] } });
    expect([...tab.data.values()]).toEqual(['["a"]']);
  });

  test("a source that comes while the theme stands open the first time is marked", () => {
    const open = opens("open-long", store());
    expect(open(["a"])).toEqual([]);
    expect(open(["a", "b"])).toEqual(["b"]);
  });

  test("the lists of themes that left the map go, and other wikis keep theirs", () => {
    const disk = store({ [THEME_SOURCES_KEY]: JSON.stringify({ gone: { kites: ["a"], old: ["x"] }, other: { old: ["y"] } }) });
    opens("gone", disk)(["a"]);
    expect(JSON.parse(disk.data.get(THEME_SOURCES_KEY)!)).toEqual({ gone: { kites: ["a"] }, other: { old: ["y"] } });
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
