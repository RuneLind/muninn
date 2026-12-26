/** The page from the shelf: which one, how long a page waits for it, and what is kept. Each test has a shelf of its own. */
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { loggedOn } from "../test/logged.ts";
import type { SimilarSearchHit } from "../wiki/similar.ts";
import type { WikiIndex, WikiPageMeta } from "../wiki/store.ts";
import { createShelf, wikiSearch, type OlderPage, type ShelfAsk } from "./shelf.ts";

type Meta = Partial<WikiPageMeta> & { links?: string[]; text?: string; slide?: boolean };
const OLD = "2026-01-10";
const DAY = "2026-06-10";

/** Pages by name, all in `sources/`. The search answers every query with `found`, or as `search` says. */
function world(pages: Record<string, Meta>, found: string[] = Object.keys(pages)) {
  const metas = new Map(Object.entries(pages).map(([name, over]) => {
    const relPath = over.relPath ?? `sources/${name}.md`;
    return [relPath.toLowerCase(), { name, title: name, type: "source", domain: "ai", tags: [], aliases: [], created: OLD, url: `https://example.com/${name}`, ...over, relPath } as WikiPageMeta & Meta];
  }));
  const index = {
    scannedAt: 0, resolve: () => undefined, resolveRelPath: (p: string) => metas.get(p.toLowerCase()),
    outgoing: new Map([...metas].map(([key, m]) => [key, (m.links ?? []).map((l) => `sources/${l}.md`.toLowerCase())])),
  } as unknown as WikiIndex;
  const hits = (names: string[]): SimilarSearchHit[] => names.map((n, i) => ({ id: pages[n]?.relPath ?? `sources/${n}.md`, title: n, relevance: 0.7 - i / 100 }));
  const w = {
    metas, hits, asked: [] as string[], read: [] as string[], builds: 0,
    last: index as WikiIndex | null, fresh: index as WikiIndex | null,
    search: async (_: string): Promise<SimilarSearchHit[]> => hits(found),
  };
  const shelf = createShelf({
    search: (query, collection) => (w.asked.push(`${collection}: ${query}`), w.search(query)),
    lastIndex: () => w.last,
    index: async () => (w.builds++, w.fresh),
    page: async (path) => `# A title\n\nWords of ${path}.\n`,
  });
  const read = async (relPath: string): Promise<OlderPage | null> => {
    w.read.push(relPath);
    const m = metas.get(relPath.toLowerCase());
    return m ? { text: m.text ?? "Some words.", slide: m.slide ? {} : null } : null;
  };
  const find = (over: Partial<ShelfAsk> = {}) => shelf({ botName: "harbourbot", wikiDir: "/wiki", collection: "quay", day: DAY, lead: "sources/Lead.md", headlines: [], ...over }, read);
  return Object.assign(w, { find, name: async (over?: Partial<ShelfAsk>) => (await find(over))?.relPath.replace(/^sources\/|\.md$/g, "") ?? null });
}
const lead: Meta = { created: DAY };
const settle = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };

describe("which page", () => {
  test("the first that fits: not the lead, saved 60 days before or earlier, with an address, of the type source", async () => {
    const w = world({ Lead: lead, Young: { created: "2026-04-12" }, Hub: { type: "concept" }, Bare: { url: undefined }, Odd: { url: "ftp://example.com/a" }, Undated: { created: undefined }, Tides: { created: "2026-04-11" }, Later: {} });
    expect(await w.find()).toEqual({ relPath: "sources/Tides.md", url: "https://example.com/Tides", saved: "2026-04-11", because: null, page: { text: "Some words.", slide: null } });
    expect(w.asked).toEqual(["quay: Lead — Words of /wiki/sources/Lead.md."]);
  });
  test("not one the lead links to, nor the same thing saved before, nor one from another part of the wiki", async () => {
    expect(await world({ Lead: { ...lead, links: ["Linked"], url: "https://example.com/same" }, Linked: {}, Same: { url: "https://example.com/same" }, Life: { domain: "life" }, Tides: {} }).name()).toBe("Tides");
  });
  test("not one without first sentences, or whose file is gone", async () => {
    const w = world({ Lead: lead, Empty: { text: "" }, Gone: {}, Tides: {} });
    const before = w.metas.get("sources/gone.md")!;
    w.last = { ...w.last!, resolveRelPath: (p: string) => w.metas.get(p.toLowerCase()) ?? (p.includes("Gone") ? before : undefined) };
    w.metas.delete("sources/gone.md");
    expect(await w.name()).toBe("Tides");
    expect(w.read).toContain("sources/Gone.md");
  });
  const young = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`Young ${i}`, { created: DAY }]));
  test("among the first eight, not counting the lead itself", async () => {
    expect(await world({ Lead: lead, ...young(7), Tides: {} }).name()).toBe("Tides");
    expect(await world({ Lead: lead, ...young(8), Tides: {} }).name()).toBeNull();
  });
  test("one with a slide goes first up to the third place, and the first of several", async () => {
    expect(await world({ Lead: lead, Tides: {}, Lamps: {}, Cranes: { slide: true } }).name()).toBe("Cranes");
    expect(await world({ Lead: lead, Tides: {}, Lamps: { slide: true }, Cranes: { slide: true } }).name()).toBe("Lamps");
    expect(await world({ Lead: lead, Tides: {}, Lamps: {}, Nets: {}, Cranes: { slide: true } }).name()).toBe("Tides");
    expect(await world({ Lead: lead, ...young(3), Tides: {}, Cranes: { slide: true } }).name()).toBe("Tides");
  });
  test("on a day without a lead: the first story that has one at the first or second place, and the headline it was found by", async () => {
    const w = world({ Tides: {}, Lamps: {}, Young: { created: DAY } });
    const answers: Record<string, string[]> = { one: ["Young", "Young 2", "Tides"], two: ["Young", "Lamps", "Tides"], three: ["Tides"] };
    w.metas.set("sources/young 2.md", { ...w.metas.get("sources/young.md")!, relPath: "sources/Young 2.md" });
    w.search = async (q) => w.hits(answers[q] ?? []);
    expect(await w.find({ lead: null, headlines: ["one", "two", "three"] })).toMatchObject({ relPath: "sources/Lamps.md", because: "two" });
    expect(w.asked).toEqual(["quay: one", "quay: two"]);
  });
  test("the first three stories are asked about, and none after them", async () => {
    const w = world({ Tides: {} }, []);
    expect(await w.name({ lead: null, headlines: ["one", "two", "three", "four"] })).toBeNull();
    expect(w.asked).toEqual(["quay: one", "quay: two", "quay: three"]);
  });
  test("the news is not asked about when there is a lead, and nothing is without either, or without a place to search", async () => {
    const w = world({ Lead: lead });
    await w.find({ headlines: ["one"] });
    expect(w.asked).toEqual(["quay: Lead — Words of /wiki/sources/Lead.md."]);
    for (const over of [{ lead: null }, { collection: null }, { collection: null, lead: null, headlines: ["one"] }]) expect(await w.find(over)).toBeNull();
    expect(w.asked).toHaveLength(1);
  });
});

describe("what is kept", () => {
  beforeEach(() => void jest.useFakeTimers());
  afterEach(() => void jest.useRealTimers());
  const MINUTE = 60_000;
  /** Whether `answer` has come without the clock moving. */
  const now = async <T>(answer: Promise<T>) => {
    let got: { value: T } | "waits" = "waits";
    void answer.then((value) => (got = { value }));
    await settle();
    return got as { value: T } | "waits";
  };

  test("an answer for an hour, also that nothing fits", async () => {
    for (const [pages, name] of [[{ Lead: lead, Tides: {} }, "Tides"], [{ Lead: lead }, null]] as const) {
      const w = world(pages);
      expect(await now(w.name())).toEqual({ value: name });
      jest.advanceTimersByTime(60 * MINUTE - 1);
      expect(await now(w.name())).toEqual({ value: name });
      expect(w.asked).toHaveLength(1);
      jest.advanceTimersByTime(1);
      expect(await now(w.name())).toEqual({ value: name });
      expect(w.asked).toHaveLength(2);
    }
  });
  test("for the day, its lead and its stories: another of them is asked anew", async () => {
    const w = world({ Lead: lead, Better: lead, Tides: {} }, ["Tides"]);
    for (const over of [{}, { lead: "sources/Better.md" }, { day: "2026-06-09" }, { wikiDir: "/other" }, { lead: null, headlines: ["one"] }, { lead: null, headlines: ["two"] }]) {
      for (let i = 0; i < 2; i++) expect(await now(w.name(over))).toEqual({ value: "Tides" });
    }
    expect(w.asked).toEqual(["quay: Lead — Words of /wiki/sources/Lead.md.", "quay: Better — Words of /wiki/sources/Better.md.", "quay: Lead — Words of /wiki/sources/Lead.md.", "quay: Lead — Words of /other/sources/Lead.md.", "quay: one", "quay: two"]);
  });
  test("a kept page is read again each time, and one that is gone is not shown", async () => {
    const w = world({ Lead: lead, Tides: { text: "Before." } });
    expect(await now(w.find())).toMatchObject({ value: { page: { text: "Before." } } });
    w.metas.get("sources/tides.md")!.text = "After.";
    expect(await now(w.find())).toMatchObject({ value: { page: { text: "After." } } });
    w.metas.get("sources/tides.md")!.text = "";
    expect(await now(w.find())).toEqual({ value: null });
    w.metas.delete("sources/tides.md");
    expect(await now(w.find())).toEqual({ value: null });
  });
  test.each([["a lead", {}, 1_000], ["a day without one", { lead: null, headlines: ["one", "two"] }, 2_000]])("a late answer for %s: the page goes on without it, no later one waits anew, and it is there for the next", async (_, over, limit) => {
    const w = world({ Lead: lead, Tides: {} });
    let answer = (_: SimilarSearchHit[]) => {};
    w.search = () => new Promise((resolve) => (answer = resolve));
    const first = w.name(over);
    jest.advanceTimersByTime(limit - 100);
    const second = w.name(over);
    expect([await now(first), await now(second)]).toEqual(["waits", "waits"]);
    jest.advanceTimersByTime(99);
    expect(await now(first)).toBe("waits");
    jest.advanceTimersByTime(1);
    expect([await now(first), await now(second)]).toEqual([{ value: null }, { value: null }]);
    const third = w.name(over);
    jest.advanceTimersByTime(0);
    expect(await now(third)).toEqual({ value: null });
    answer(w.hits(["Tides"]));
    await settle();
    expect(await now(w.name(over))).toEqual({ value: "Tides" });
    expect(w.asked).toHaveLength(1);
  });
  test("two pages at a time share one search, and two days wait for each other's", async () => {
    const w = world({ Lead: lead, Tides: {} });
    const answers: ((hits: SimilarSearchHit[]) => void)[] = [];
    w.search = () => new Promise((resolve) => answers.push(resolve));
    const all = [w.name(), w.name(), w.name({ day: "2026-06-09" })];
    await settle();
    expect(answers).toHaveLength(1);
    answers[0]!(w.hits(["Tides"]));
    expect([await now(all[0]!), await now(all[1]!), await now(all[2]!)]).toEqual([{ value: "Tides" }, { value: "Tides" }, "waits"]);
    expect(answers).toHaveLength(2);
    answers[1]!(w.hits([]));
    expect(await now(all[2]!)).toEqual({ value: null });
  });
  test("after an error nothing is searched for five minutes, whatever the day, but what is kept is shown; one line in the log, with its kind", async () => {
    const w = world({ Lead: lead, Tides: {} });
    const log = await loggedOn("default", async () => {
      expect(await now(w.name({ day: "2026-06-08" }))).toEqual({ value: "Tides" });
      w.search = async () => { throw Object.assign(new Error("the keeper's letter"), { code: "ECONNREFUSED" }); };
      const both = [w.name(), w.name({ day: "2026-06-09" })];
      expect([await now(both[0]!), await now(both[1]!)]).toEqual([{ value: null }, { value: null }]);
      expect(w.asked).toHaveLength(2);
      w.search = async () => w.hits(["Tides"]);
      jest.advanceTimersByTime(5 * MINUTE - 1);
      expect(await now(w.name())).toEqual({ value: null });
      expect(await now(w.name({ day: "2026-06-08" }))).toEqual({ value: "Tides" });
      expect(await now(w.name({ lead: "sources/New.md" }))).toEqual({ value: null });
      expect([w.asked.length, w.builds]).toEqual([2, 0]);
      jest.advanceTimersByTime(1);
      expect(await now(w.name())).toEqual({ value: "Tides" });
    });
    expect(log.match(/could not be looked for/g)).toHaveLength(1);
    expect(log).toContain("could not be looked for: Error ECONNREFUSED");
    expect(log).not.toMatch(/keeper|Lead|Tides|quay/);
  });
  test("the wiki is read anew only when it was not read since the lead came, and nothing is kept when it is not there yet", async () => {
    const w = world({ Lead: lead, Tides: {} });
    await now(w.name());
    expect(w.builds).toBe(0);
    for (const last of [null, { ...w.last!, resolveRelPath: () => undefined }]) {
      w.last = last;
      const fresh = w.fresh;
      w.fresh = last;
      expect(await now(w.name({ day: "2026-06-07" }))).toEqual({ value: null });
      w.fresh = fresh;
      expect(await now(w.name({ day: last ? "2026-06-07" : "2026-06-06" }))).toEqual({ value: "Tides" });
    }
    expect(w.asked).toHaveLength(3);
    expect(w.builds).toBe(4);
  });
});

describe("the search", () => {
  const answered = async (answer: () => Response) => {
    const asked: string[] = [];
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (asked.push(new URL(req.url).pathname + new URL(req.url).search), answer()) });
    try {
      const got = await wikiSearch(`http://127.0.0.1:${server.port}`)("Tides & lamps", "quay").catch((err) => `${err.name} ${err.code ?? ""}`.trim());
      return { asked, got };
    } finally {
      await server.stop(true);
    }
  };
  test("asks one collection for ten hits, without a second ranking", async () => {
    const { asked, got } = await answered(() => Response.json({ results: [{ id: "a.md" }] }));
    expect(asked).toEqual(["/api/search?q=Tides+%26+lamps&limit=10&collection=quay&rerank=false"]);
    expect(got).toEqual([{ id: "a.md" }]);
  });
  test("an error, and an answer that has no list, are errors, not «nothing fits»", async () => {
    expect((await answered(() => new Response("no", { status: 500 }))).got).toBe("KnowledgeApiError");
    for (const body of [{}, { results: "none" }, null]) expect((await answered(() => Response.json(body))).got).toBe("Error unreadable");
  });
});
