import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { KnowledgeApiError } from "../../ai/knowledge-api-client.ts";
import * as proposalsDb from "../../db/wiki-proposals.ts";
import { loggedOn } from "../../test/logged.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { createSourceFacts, sourceFactsDeps, type SourceFactsDeps } from "./theme-facts.ts";

const VIDEO = "aaaaaaaaaaa";
const SAID = "The harbour kites need a steady wind more than they need a tail.";
const TOLD = "Fly early in the day, when the wind along the coast holds steady.";
const OPENS = "The opening of this one is long enough to be read all alone.";
const saved = (takeaway: string) => ({ text: `# Title\n\nBody.\n\n> 💬 **Takeaway:** ${takeaway}\n` });

function put(root: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
}

const hung: (() => void)[] = [];
afterEach(() => hung.splice(0).forEach((end) => end()));

function setup(files: Record<string, string>, over: Partial<SourceFactsDeps> = {}) {
  const root = testTempDirSync(join(tmpdir(), "theme-facts-"));
  put(root, files);
  const asked: string[] = [];
  const facts = createSourceFacts({
    savedDocs: async () => new Map(Object.keys(files).map((rel) => [rel, { collection: "talks", docId: rel }])),
    document: async ({ docId }) => (asked.push(docId), saved(TOLD)),
    waitMs: 60,
    ...over,
  });
  const answer = (rels = Object.keys(files), source: "bot" | "extra" = "bot") => facts({ name: "garden", root, source }, rels.map((relPath) => ({ relPath })), null);
  const ask = async (...of: Parameters<typeof answer>) => (await answer(...of)).sources;
  return { root, asked, ask, answer, facts };
}
const PLAIN = `---\ntitle: P\n---\n\n${OPENS}\n`;
const WITH_VERDICT = `${PLAIN}\n<Verdict>\n${SAID}\n</Verdict>\n`;

describe("what each source found", () => {
  test("the page's verdict without asking huginn, else the saved takeaway", async () => {
    const { ask, asked } = setup({ "a.md": WITH_VERDICT, "b.md": PLAIN });
    expect(await ask()).toEqual([
      { relPath: "a.md", found: SAID, from: "verdict" },
      { relPath: "b.md", found: TOLD, from: "takeaway" },
    ]);
    expect(asked).toEqual(["b.md"]);
  });

  test("a page without a file has no words", async () => {
    const { ask } = setup({ "a.md": WITH_VERDICT });
    expect(await ask(["gone.md", "a.md"])).toEqual([{ relPath: "gone.md", found: null, from: null }, { relPath: "a.md", found: SAID, from: "verdict" }]);
  });

  test("kept until the page changes", async () => {
    const { ask, asked, root } = setup({ "b.md": PLAIN });
    await ask();
    await ask();
    expect(asked).toHaveLength(1);
    put(root, { "b.md": WITH_VERDICT });
    utimesSync(join(root, "b.md"), new Date(), new Date(Date.now() + 5_000));
    expect((await ask())[0]!.found).toBe(SAID);
  });

  test("a wiki that is no bot's own asks for no documents", async () => {
    const { ask, asked } = setup({ "b.md": PLAIN }, {});
    expect((await ask(undefined, "extra"))[0]).toMatchObject({ found: OPENS, from: "opening" });
    expect(asked).toEqual([]);
  });

  test("when huginn is down the openings stand in, and are not kept", async () => {
    let down = true;
    const { ask } = setup({ "b.md": PLAIN }, { document: async () => { if (down) throw new KnowledgeApiError("Knowledge API unreachable", 503); return saved(TOLD); } });
    expect((await ask())[0]).toMatchObject({ found: OPENS, from: "opening" });
    down = false;
    expect((await ask())[0]).toMatchObject({ found: TOLD, from: "takeaway" });
  });

  test("the same when the saved documents cannot be looked up", async () => {
    let down = true;
    const { ask } = setup({ "b.md": PLAIN }, { savedDocs: async () => { if (down) throw new Error("no database"); return new Map([["b.md", { collection: "talks", docId: "b.md" }]]); } });
    expect((await ask())[0]!.from).toBe("opening");
    down = false;
    expect((await ask())[0]!.from).toBe("takeaway");
  });

  test("a page whose saved document is not known yet is looked up again: its opening is not kept", async () => {
    const docs = new Map<string, { collection: string; docId: string }>();
    const { ask } = setup({ "b.md": PLAIN }, { savedDocs: async () => docs });
    expect((await ask())[0]!.from).toBe("opening");
    docs.set("b.md", { collection: "talks", docId: "b.md" });
    expect((await ask())[0]).toMatchObject({ found: TOLD, from: "takeaway" });
  });

  test("the same for a summary that has no takeaway yet", async () => {
    let summary = { text: "# Title\n\nBody.\n" };
    const { ask } = setup({ "b.md": PLAIN }, { document: async () => summary });
    expect((await ask())[0]).toMatchObject({ found: OPENS, from: "opening" });
    summary = saved(TOLD);
    expect((await ask())[0]!.from).toBe("takeaway");
  });

  test.each(["Collection 'talks' not found", "Document 'b.md' not found"])("after a 404 with «%s» huginn is asked again", async (detail) => {
    let gone = true;
    const { ask } = setup({ "b.md": PLAIN }, { document: async () => { if (gone) throw new KnowledgeApiError("API returned 404", 502, 404, detail); return saved(TOLD); } });
    expect((await ask())[0]!.from).toBe("opening");
    gone = false;
    expect((await ask())[0]!.from).toBe("takeaway");
  });

  test("the log tells of a collection that is not loaded, not of a document that is gone", async () => {
    const logged = (detail: string) => loggedOn("default", async () => void (await setup({ "b.md": PLAIN }, { document: async () => { throw new KnowledgeApiError("API returned 404", 502, 404, detail); } }).ask()));
    expect(await logged("Collection 'talks' not found")).toContain("1 saved summaries of garden did not come");
    expect(await logged("Document 'b.md' not found")).not.toContain("did not come");
  });

  test("the answer counts the openings that stand in for a summary that did not come, and no page that has none", async () => {
    const files = { "a.md": WITH_VERDICT, "b.md": PLAIN, "c.md": PLAIN, "gone.md": PLAIN, "none.md": PLAIN };
    const docs = new Map(["a.md", "b.md", "c.md", "gone.md"].map((docId) => [docId, { collection: "talks", docId }]));
    let down = true;
    const document: SourceFactsDeps["document"] = async ({ docId }) => {
      if (docId === "gone.md") throw new KnowledgeApiError("API returned 404", 502, 404, "Document 'gone.md' not found");
      if (down && docId === "b.md") throw new KnowledgeApiError("Knowledge API unreachable", 503);
      return docId === "c.md" ? { text: "# Title\n\nBody.\n" } : saved(TOLD);
    };
    const { answer } = setup(files, { savedDocs: async () => docs, document });
    const { standIns, sources } = await answer();
    expect([standIns, sources.map((s) => s.from)]).toEqual([1, ["verdict", "opening", "opening", "opening", "opening"]]);
    down = false;
    expect((await answer()).standIns).toBe(0);
  });

  describe("with a clock", () => {
    let clock = 0;
    const now = () => clock;

    test("a takeaway is kept for ten minutes, a verdict until its page changes", async () => {
      let takeaway = TOLD;
      const asked: string[] = [];
      const { ask, root } = setup({ "a.md": WITH_VERDICT, "b.md": PLAIN }, { now, document: async ({ docId }) => (asked.push(docId), saved(takeaway)) });
      await ask();
      takeaway = "The summary was corrected: fly late in the day, not early.";
      const { mtime } = statSync(join(root, "a.md"));
      put(root, { "a.md": PLAIN });
      utimesSync(join(root, "a.md"), mtime, mtime);
      clock += 10 * 60_000 - 1;
      expect((await ask()).map((f) => f.found)).toEqual([SAID, TOLD]);
      clock += 1;
      expect((await ask()).map((f) => f.found)).toEqual([SAID, takeaway]);
      expect(asked).toEqual(["b.md", "b.md"]);
    });

    test("when huginn hangs it is left alone for 30 seconds, and what is known still stands", async () => {
      let hangs = false;
      let asked = 0;
      let lookedUp = 0;
      const { ask, answer } = setup({ "a.md": PLAIN, "b.md": PLAIN }, { now, waitMs: 300, savedDocs: async () => (lookedUp++, new Map(["a.md", "b.md"].map((docId) => [docId, { collection: "talks", docId }]))), document: async () => (asked++, hangs ? new Promise((resolve) => hung.push(() => resolve({}))) : saved(TOLD)) });
      await ask(["a.md"]);
      hangs = true;
      const from = async () => (await ask()).map((f) => f.from);
      expect(await from()).toEqual(["takeaway", "opening"]);
      expect(asked).toBe(2);
      expect((await answer()).standIns).toBe(1); // also while it is left alone
      hangs = false;
      clock += 30_000 - 1;
      expect(await from()).toEqual(["takeaway", "opening"]);
      expect([asked, lookedUp]).toEqual([2, 2]);
      clock += 1;
      expect(await from()).toEqual(["takeaway", "takeaway"]);
    });

    const hang = () => new Promise<never>((_, reject) => hung.push(() => reject(new Error("the test is over"))));
    const TWENTY = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}.md`, PLAIN]));
    const docsAfter = (files: Record<string, string>, ms: number) => async () => (await Bun.sleep(ms), new Map(Object.keys(files).map((docId) => [docId, { collection: "talks", docId }])));
    /** `nth` counts what was asked: which page comes first hangs on how fast its file was read. */
    test.each<[string, number, (nth: number) => Promise<{ text: string }>]>([
      ["one of twenty documents is late", 0, async (nth) => (nth === 3 ? hang() : saved(TOLD))],
      ["the time ends with documents still in the queue", 0, async () => (await Bun.sleep(130), saved(TOLD))],
      ["one is refused at once and the others are late", 0, async (nth) => { if (nth === 3) throw new KnowledgeApiError("API returned 500", 502, 500); return hang(); }],
      ["the lookup of the saved documents took most of the time", 220, hang],
    ])("huginn is asked again at once when %s", async (_, lookup, document) => {
      const asked: string[] = [];
      const { ask, answer } = setup(TWENTY, { now, waitMs: 300, savedDocs: docsAfter(TWENTY, lookup), document: ({ docId }) => document(asked.push(docId)) });
      const log = await loggedOn("default", async () => expect((await answer()).standIns).toBeGreaterThan(0));
      expect(log).toContain("saved summaries of garden did not come");
      asked.length = 0;
      await ask();
      expect(asked).not.toEqual([]);
    });

    test("one line in the log tells that huginn is left alone, and no document is asked for after the time is out", async () => {
      let asked = 0;
      const { ask } = setup(TWENTY, { now, waitMs: 300, document: () => (asked++, hang()) });
      const log = await loggedOn("default", async () => { await ask(); await ask(); });
      expect(log.split("\n").filter((line) => line.includes("of garden"))).toEqual([expect.stringContaining("None of the 20 saved summaries of garden came in time, so huginn is not asked again for 30 seconds")]);
      expect(asked).toBe(6);
    });

    test("an error that comes at once is no reason to wait", async () => {
      let asked = 0;
      const { ask } = setup({ "b.md": PLAIN }, { now, document: async () => { asked++; throw new KnowledgeApiError("Knowledge API unreachable", 503); } });
      await ask();
      await ask();
      expect(asked).toBe(2);
    });
  });

  test("one limit for all of them, however many hang, and never more than six at once", async () => {
    const files = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}.md`, PLAIN]));
    let open = 0;
    let most = 0;
    const { ask } = setup(files, { document: () => (most = Math.max(most, ++open), new Promise((resolve) => hung.push(() => resolve({})))) });
    const began = performance.now();
    const got = await ask();
    expect(performance.now() - began).toBeLessThan(1_000);
    expect(got.map(({ from }) => from)).toEqual(Array(20).fill("opening"));
    expect(most).toBe(6);
  });
});

describe("the limit of time", () => {
  test("a lookup of the saved documents that never answers ends at it too", async () => {
    const { ask } = setup({ "b.md": PLAIN }, { savedDocs: () => new Promise((resolve) => hung.push(() => resolve(new Map()))) });
    const began = performance.now();
    expect((await ask())[0]).toMatchObject({ found: OPENS, from: "opening" });
    expect(performance.now() - began).toBeLessThan(1_000);
  });

  test("it is a second and a half when nobody says else", async () => {
    let given = 0;
    await setup({ "b.md": PLAIN }, { waitMs: undefined, document: async (_, timeoutMs) => ((given = timeoutMs), saved(TOLD)) }).ask();
    expect(given).toBeLessThanOrEqual(1_500);
    expect(given).toBeGreaterThan(1_200);
  });
});

describe("where the saved summaries come from", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => void (globalThis.fetch = realFetch));
  const deps = sourceFactsDeps("http://huginn.example");

  test("each page's newest row, and no row whose id is not safe or not there", async () => {
    const rows = [["a.md", "new"], ["b.md", "../b"], ["a.md", "old"], ["c.md", undefined]].map(([targetPath, docId]) => ({ targetPath, doc: { collection: "talks", docId }, addedAt: 0, status: "applied" }));
    const listed = spyOn(proposalsDb, "listSourcePagesAdded").mockResolvedValue(rows as never);
    try {
      const docs = await deps.savedDocs("garden");
      expect([...docs].map(([path, { docId }]) => [path, docId])).toEqual([["a.md", "new"]]);
      expect(listed.mock.calls[0]!.slice(0, 2)).toEqual(["garden", 0]);
    } finally {
      listed.mockRestore();
    }
  });

  test("the document's own address at huginn, and no longer than the time it was given", async () => {
    const asked: string[] = [];
    globalThis.fetch = ((url: string, { signal }: RequestInit) => {
      asked.push(url);
      return asked.length === 1 ? Promise.resolve(Response.json(saved(TOLD))) : new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)));
    }) as typeof fetch;
    const doc = { collection: "my talks", docId: "2026/a kite?.md" };
    expect(await deps.document(doc, 1_000)).toEqual(saved(TOLD));
    expect(asked).toEqual(["http://huginn.example/api/document/my%20talks/2026/a%20kite%3F.md"]);
    const began = performance.now();
    expect(await deps.document(doc, 30).catch((err) => err)).toMatchObject({ code: "late" });
    expect(performance.now() - began).toBeLessThan(1_000);
  });
});

describe("the slides beside it", () => {
  const url = `https://www.youtube.com/watch?v=${VIDEO}`;
  const line = (text: string, top: number, height: number) => [text, 50, top, 600, height];
  function frames(withText: boolean): string {
    const root = testTempDirSync(join(tmpdir(), "theme-frames-"));
    const dir = `youtube/${VIDEO}`;
    put(root, { [`${dir}/10.jpg`]: "ten", [`${dir}/40.jpg`]: "forty", [`${dir}/90.jpg`]: "ninety" });
    const entry = (bytes: number, lines: unknown[]) => ({ bytes, lines });
    const many = Array.from({ length: 8 }, (_, i) => line(`Harbour line ${i}`, 100 + i * 50, 40));
    if (withText) put(root, { [`${dir}/text.json`]: JSON.stringify({ v: 1, slides: { 10: entry(3, [line("One", 10, 20)]), 40: entry(5, many), 90: entry(6, []) } }) });
    return root;
  }
  const slidesOf = async (framesRoot: string | null, address = url) => {
    const { facts, root } = setup({ "a.md": WITH_VERDICT });
    return (await facts({ name: "garden", root, source: "bot" }, [{ relPath: "a.md", url: address }], framesRoot)).sources[0]!.slides;
  };

  test("every kept second, and the slide that says the most", async () => {
    expect(await slidesOf(frames(true))).toEqual({ src: "youtube", id: VIDEO, seconds: [10, 40, 90], best: 40 });
  });
  test("the first one when no text was read from them", async () => {
    expect((await slidesOf(frames(false)))?.best).toBe(10);
  });
  test("none for a viewer who may not see them, for another video and for a page about no video", async () => {
    expect(await slidesOf(null)).toBeUndefined();
    expect(await slidesOf(frames(true), "https://www.youtube.com/watch?v=bbbbbbbbbbb")).toBeUndefined();
    expect(await slidesOf(frames(true), "https://pages.example/a")).toBeUndefined();
  });
});
