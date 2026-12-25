import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LIBRARY_FOLDERS, LIBRARY_PAGES, LIBRARY_QUESTIONS } from "../test/start-wiki.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { __resetStartSearchForTest, startIndexFor, startSearch } from "./start-search-service.ts";
import { buildStartIndex, markWords, type StartIndex } from "./start-search.ts";
import { getWikiIndex, type WikiIndex } from "./store.ts";

const pageOf = (relPath: string, raw: string, names?: string[]) => {
  const title = relPath.split("/").pop()!.replace(/\.md$/, "");
  return { relPath, title, names: names ?? [title], read: async () => raw };
};
const libraryPages = () =>
  Object.entries(LIBRARY_PAGES)
    .filter(([rel]) => LIBRARY_FOLDERS.some((f) => rel.startsWith(`${f}/`)))
    .map(([rel, raw]) => pageOf(rel, raw, rel.includes("Loan period") ? ["Loan period", "Lånetid", "Due date"] : undefined));

describe("the search", () => {
  test("ten questions each find their page first", async () => {
    const ix = await buildStartIndex(libraryPages());
    expect(LIBRARY_QUESTIONS.map(([q]) => [q, ix.search(q)[0]?.relPath ?? "none"])).toEqual(LIBRARY_QUESTIONS);
  });

  test("a hit shows its heading and its lines, a page asked for by name its first lines", async () => {
    const ix = await buildStartIndex(libraryPages());
    expect(ix.search("how long does a reserved book wait")[0]).toMatchObject({ relPath: "concepts/Reservation.md", heading: "Pick-up shelf" });
    expect(ix.search("reservation")[0]).toMatchObject({ heading: "", html: expect.stringContaining("A borrower can") });
  });

  test("at most four pages, and none for words no page has or for small words", async () => {
    const ix = await buildStartIndex(libraryPages());
    expect(ix.search("book").length).toBe(4);
    for (const q of ["zeppelin", "how is the", "", "?!"]) expect(ix.search(q)).toEqual([]);
  });

  test("a chapter for developers is left out, and code blocks", async () => {
    const ix = await buildStartIndex([pageOf("concepts/A.md", "# A\n\nThe lead of it.\n\n## For developers\n\nThe zeppelin job runs here.\n\n## More\n\n```\nzeppelin code in a fence\n```\n")]);
    expect(ix.search("zeppelin")).toEqual([]);
  });

  test("a page's text is escaped before the words are marked in it", async () => {
    const ix = await buildStartIndex([pageOf("concepts/Trap.md", '# Trap\n\nA zeppelin & its "crew" < 3 people, 5 > 4 <img src=x onerror=alert(1)> on board.\n')]);
    const html = ix.search("zeppelin crew people")[0]!.html;
    expect(html).toBe("A <mark>zeppelin</mark> &amp; its &quot;<mark>crew</mark>&quot; &lt; 3 <mark>people</mark>, 5 &gt; 4 on board.");
    expect(markWords("<b>amp</b> & amp", ["amp"])).toBe("&lt;b&gt;<mark>amp</mark>&lt;/b&gt; &amp; <mark>amp</mark>");
  });

  test("the build pauses when it has worked for a while", async () => {
    let now = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => (now += 25));
    try {
      let pauses = 0;
      const ix = await buildStartIndex(libraryPages(), async () => void pauses++);
      expect(pauses).toBeGreaterThan(2);
      expect(ix.longestStepMs).toBeLessThan(200);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("one index per wiki", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await __resetStartSearchForTest();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const put = (root: string, rel: string, raw: string, mtime?: number) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), raw);
    if (mtime) utimesSync(join(root, rel), mtime, mtime);
  };
  const library = async () => {
    const root = testTempDirSync(join(tmpdir(), "start-search-"));
    dirs.push(root);
    for (const [rel, raw] of Object.entries(LIBRARY_PAGES)) put(root, rel, raw, 1_700_000_000);
    return { root, index: (await getWikiIndex({ root, refresh: true }))! };
  };
  const ready = async (index: WikiIndex): Promise<StartIndex> => {
    for (let i = 0; i < 400; i++) {
      const ix = startIndexFor(index, LIBRARY_FOLDERS);
      if (ix && ix !== "failed") return ix;
      await Bun.sleep(5);
    }
    throw new Error("never built");
  };

  test("the first search says building, and the pages come from the block's folders only", async () => {
    const { index } = await library();
    expect(startSearch(index, LIBRARY_FOLDERS, "late fee")).toEqual({ state: "building" });
    expect((await ready(index)).pages).toBe(8);
    const answer = startSearch(index, LIBRARY_FOLDERS, "late fee");
    expect(answer.state === "ready" && answer.pages.map((p) => p.relPath)).toContain("concepts/Late fee.md");
    expect(JSON.stringify(answer)).not.toContain("notes/");
  });

  test("built again only when a page changed, and the old one answers meanwhile", async () => {
    const { root, index } = await library();
    const first = await ready(index);
    const same = (await getWikiIndex({ root, refresh: true }))!;
    expect(same).not.toBe(index);
    expect(startIndexFor(same, LIBRARY_FOLDERS)).toBe(first);
    await Bun.sleep(30);
    expect(startIndexFor(same, LIBRARY_FOLDERS)).toBe(first);

    put(root, "concepts/Lost book.md", "# Lost book\n\nA zeppelin took the book away.\n", 1_700_000_500);
    const changed = (await getWikiIndex({ root, refresh: true }))!;
    expect(startIndexFor(changed, LIBRARY_FOLDERS)).toBe(first);
    let next: ReturnType<typeof startIndexFor> = first;
    for (let i = 0; i < 400 && next === first; i++) {
      await Bun.sleep(5);
      next = startIndexFor(changed, LIBRARY_FOLDERS);
    }
    expect((next as StartIndex).search("zeppelin").map((p) => p.relPath)).toEqual(["concepts/Lost book.md"]);
  });

  test("a page that cannot be read fails the build, and nothing tries again at once", async () => {
    const { root, index } = await library();
    rmSync(join(root, "concepts/Late fee.md"));
    mkdirSync(join(root, "concepts/Late fee.md"));
    let state = startSearch(index, LIBRARY_FOLDERS, "fee").state;
    for (let i = 0; i < 400 && state === "building"; i++) {
      await Bun.sleep(5);
      state = startSearch(index, LIBRARY_FOLDERS, "fee").state;
    }
    expect(state).toBe("failed");
  });
});
