import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { KnowledgeApiError } from "../../ai/knowledge-api-client.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { createSourceFacts, type SourceFactsDeps } from "./theme-facts.ts";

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
  const ask = (rels = Object.keys(files), source: "bot" | "extra" = "bot") => facts({ name: "garden", root, source }, rels.map((relPath) => ({ relPath })), null);
  return { root, asked, ask, facts };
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

  test("a document huginn no longer has is an answer: it is asked for once", async () => {
    let asked = 0;
    const { ask } = setup({ "b.md": PLAIN }, { document: async () => { asked++; throw new KnowledgeApiError("API returned 404", 502, 404); } });
    await ask();
    expect((await ask())[0]!.from).toBe("opening");
    expect(asked).toBe(1);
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
    return (await facts({ name: "garden", root, source: "bot" }, [{ relPath: "a.md", url: address }], framesRoot))[0]!.slides;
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
