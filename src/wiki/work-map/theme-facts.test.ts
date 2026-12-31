import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { KnowledgeApiError } from "../../ai/knowledge-api-client.ts";
import * as proposalsDb from "../../db/wiki-proposals.ts";
import { loggedOn } from "../../test/logged.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { createSourceFacts, sourceFactsDeps, turnSlides, type SourceFactsDeps } from "./theme-facts.ts";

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
  });

  test("a huginn that hung is asked again at the next opening, and what is known still stands", async () => {
    let hangs = false;
    const docs = new Map(["a.md", "b.md"].map((docId) => [docId, { collection: "talks", docId }]));
    const { ask, answer } = setup({ "a.md": PLAIN, "b.md": PLAIN }, { savedDocs: async () => docs, document: async () => (hangs ? new Promise((resolve) => hung.push(() => resolve({}))) : saved(TOLD)) });
    await ask(["a.md"]);
    hangs = true;
    const { standIns, sources } = await answer();
    expect([standIns, sources.map((s) => s.from)]).toEqual([1, ["takeaway", "opening"]]);
    hangs = false;
    expect((await ask()).map((s) => s.from)).toEqual(["takeaway", "takeaway"]);
  });

  test("one limit for all of them, however many hang, and never more than six at once", async () => {
    const files = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}.md`, PLAIN]));
    let asked = 0;
    const { answer } = setup(files, { document: () => (asked++, new Promise((resolve) => hung.push(() => resolve({})))) });
    const began = performance.now();
    const { standIns, sources } = await answer();
    expect(performance.now() - began).toBeLessThan(1_000);
    expect(sources.map(({ from }) => from)).toEqual(Array(20).fill("opening"));
    expect(standIns).toBe(20);
    expect(asked).toBe(6); // none of those that wait is asked for once the time is out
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

describe("the slide beside a turn", () => {
  const OTHER = "bbbbbbbbbbb";
  const pages = [
    { relPath: "sources/tails.md", url: `https://www.youtube.com/watch?v=${VIDEO}` },
    { relPath: "sources/wind.md", url: `https://www.youtube.com/watch?v=${OTHER}` },
    { relPath: "sources/words.md" },
  ];
  /** The slides of each video: their second, the words on them, and what was said of them. */
  function frames(videos: Record<string, Record<number, [said: string, note?: string]>>) {
    const root = testTempDirSync(join(tmpdir(), "turn-slides-"));
    for (const [id, slides] of Object.entries(videos)) {
      const dir = `youtube/${id}`;
      const all = Object.entries(slides);
      put(root, {
        ...Object.fromEntries(all.map(([second]) => [`${dir}/${second}.jpg`, "picture"])),
        [`${dir}/text.json`]: JSON.stringify({ v: 1, slides: Object.fromEntries(all.map(([second, [said]]) => [second, { bytes: 7, lines: said ? [[said, 10, 10, 600, 40]] : [] }])) }),
        [`${dir}/about.json`]: JSON.stringify({ v: 1, slides: Object.fromEntries(all.flatMap(([second, [, note]]) => (note ? [[second, { kind: "chart", about: note }]] : []))) }),
      });
    }
    return root;
  }
  const turn = (id: string, head: string, sources: string[], text = "") => ({ id, head, text, sources });
  const picked = async (root: string, ...turns: ReturnType<typeof turn>[]) =>
    Object.fromEntries(Object.entries(await turnSlides(turns, pages, root)).map(([id, s]) => [id, `${s.relPath} ${s.best}`]));

  const TWO = { [VIDEO]: { 10: ["The harbour in general"], 40: ["Long tails drag"], 90: ["A long pier"] }, [OTHER]: { 5: ["Wind over the bay"], 60: ["Tails and wind"] } } as const;

  test("the one whose words share most with the turn, of all its sources, in its heading or its text", async () => {
    const root = frames(TWO as never);
    expect(await picked(root, turn("a", "Tails drag", ["sources/tails.md", "sources/wind.md"]))).toEqual({ a: "sources/tails.md 40" });
    expect(await picked(root, turn("a", "It was measured", ["sources/tails.md", "sources/wind.md"], "Over the bay it held."))).toEqual({ a: "sources/wind.md 5" });
  });

  test("with the slides of its source, for the viewer", async () => {
    expect(await turnSlides([turn("a", "Tails drag", ["sources/tails.md"])], pages, frames(TWO as never))).toEqual({ a: { src: "youtube", id: VIDEO, seconds: [10, 40, 90], best: 40, relPath: "sources/tails.md" } });
  });

  test("what was said of a slide counts as its words", async () => {
    const root = frames({ [VIDEO]: { 10: ["Long and general heading on the slide"], 40: ["12", "A chart of accidents at the harbour"] } });
    expect(await picked(root, turn("a", "Accidents fell", ["sources/tails.md"]))).toEqual({ a: "sources/tails.md 40" });
  });

  test("words like «the» and «of» are not shared words, and a page of small text does not win by its length", async () => {
    const small = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
    expect(await picked(frames({ [VIDEO]: { 10: ["The pier at the end of the harbour"], 40: ["Drag"] } }), turn("a", "The rise of drag", ["sources/tails.md"], "It is of the and at."))).toEqual({ a: "sources/tails.md 40" });
    expect(await picked(frames({ [VIDEO]: { 10: [`${small} tails drag`], 40: ["Tails cost speed"], 90: ["Pier"] } }), turn("a", "Tails drag", ["sources/tails.md"]))).toEqual({ a: "sources/tails.md 40" });
  });

  test("with no word in common, the best slide of the first source that has any, though a later source has a fuller one", async () => {
    const root = frames(TWO as never);
    const full = Array.from({ length: 8 }, (_, i) => [`Harbour line ${i}`, 50, 100 + i * 50, 600, 40]);
    put(root, { [`youtube/${VIDEO}/text.json`]: JSON.stringify({ v: 1, slides: { 10: { bytes: 7, lines: full }, 40: { bytes: 7, lines: [] }, 90: { bytes: 7, lines: [] } } }) });
    put(root, { [`youtube/${OTHER}/text.json`]: JSON.stringify({ v: 1, slides: { 5: { bytes: 7, lines: [] }, 60: { bytes: 7, lines: full.slice(0, 4) } } }) });
    const facts = await createSourceFacts({ savedDocs: async () => new Map(), document: async () => ({}) })({ name: "g", root, source: "extra" }, pages, root);
    const best = facts.sources.find((s) => s.relPath === "sources/wind.md")!.slides!.best;
    expect(best).toBe(60); // not its first
    expect(await picked(root, turn("a", "Zebra", ["sources/words.md", "sources/wind.md", "sources/tails.md"]))).toEqual({ a: `sources/wind.md ${best}` });
  });

  test("two turns in a row show two slides when there is another, and the same when there is not", async () => {
    const tails = ["sources/tails.md"];
    const root = frames(TWO as never);
    const three = await picked(root, turn("a", "Tails drag", tails), turn("b", "Long tails drag", tails), turn("c", "Tails drag", tails));
    expect([three.a, three.c]).toEqual(["sources/tails.md 40", "sources/tails.md 40"]);
    expect(three.b).toBe("sources/tails.md 90");
    expect(await picked(frames({ [VIDEO]: { 10: ["Tails"] } }), turn("a", "Tails", tails), turn("b", "Tails", tails))).toEqual({ a: "sources/tails.md 10", b: "sources/tails.md 10" });
  });

  test("a turn whose sources have no slides, or are gone from the wiki, has none", async () => {
    expect(await picked(frames(TWO as never), turn("a", "Tails", ["sources/words.md", "sources/gone.md"]))).toEqual({});
  });
});
