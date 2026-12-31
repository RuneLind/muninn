/** The backfill of `about.json`, with invented prompts. The database half is the query in the script. */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YOUTUBE_FRAME_SOURCE, framesPromptSection } from "../src/summaries/frames.ts";
import { testTempDirSync } from "../src/test/temp-dir.ts";
import { addFromCopy, addFromPrompt, fillSlideNotes, type Descriptions } from "./backfill-slide-notes.ts";

const ID = "harbour-001";
const plain = (known: Descriptions) => Object.fromEntries([...known].map(([id, slides]) => [id, Object.fromEntries(slides)]));

describe("what a prompt says of its slides", () => {
  test("is read from the lines the capture itself writes", () => {
    const frame = (sec: number, note?: string) => ({ path: `/tmp/a b/frames/${sec}.jpg`, tSeconds: sec, note });
    const prompt = framesPromptSection(YOUTUBE_FRAME_SOURCE, ID, [
      frame(5, "chart: cranes in each harbour"),
      frame(3725, "text-excerpt: rule 3 — no ropes"),
      frame(20, "other"),
      frame(30),
    ]);
    const known: Descriptions = new Map();
    addFromPrompt(known, ID, prompt);
    expect(plain(known)).toEqual({
      [ID]: { 5: { kind: "chart", about: "cranes in each harbour" }, 3725: { kind: "text-excerpt", about: "rule 3 — no ropes" } },
    });
  });

  test("a line whose time is not the file's is none, and the first note for a slide stands", () => {
    const known: Descriptions = new Map();
    addFromPrompt(known, ID, "t=00:00:05 /f/6.jpg — chart: wrong\nt=00:00:07 /f/7.jpg — chart: newest");
    addFromPrompt(known, ID, "t=00:00:07 /f/7.jpg — chart: older");
    addFromCopy(known, [{ id: ID, offered: [{ sec: 7, cat: "chart", reason: "copy" }, { sec: 8, cat: "code", reason: "a loop" }] }]);
    expect(plain(known)).toEqual({ [ID]: { 7: { kind: "chart", about: "newest" }, 8: { kind: "code", about: "a loop" } } });
  });

  test("a copy of another shape is an error", () => {
    expect(() => addFromCopy(new Map(), { id: ID })).toThrow("not a list");
    expect(() => addFromCopy(new Map(), [{ id: ID }])).toThrow("another shape");
    for (const item of [{ sec: 5, reason: "cranes" }, { sec: 5, cat: "chart" }, { cat: "chart", reason: "cranes" }, null]) {
      const known: Descriptions = new Map();
      expect(() => addFromCopy(known, [{ id: ID, offered: [item] }])).toThrow("another shape");
      expect(plain(known)).toEqual({});
    }
  });
});

describe("fillSlideNotes", () => {
  const known: Descriptions = new Map([[ID, new Map([[5, { kind: "chart", about: "cranes" }], [99, { kind: "chart", about: "not kept" }]])]]);

  function root(): string {
    const root = testTempDirSync(join(tmpdir(), "backfill-notes-"));
    for (const [id, secs] of [[ID, [5, 10]], ["harbour-002", [1]]] as const) {
      mkdirSync(join(root, "youtube", id), { recursive: true });
      for (const sec of secs) writeFileSync(join(root, "youtube", id, `${sec}.jpg`), "x");
    }
    writeFileSync(join(root, "youtube", ".DS_Store"), "x");
    return root;
  }

  async function run(dir: string, dryRun = false) {
    const lines: string[] = [];
    const code = await fillSlideNotes({ root: dir, dryRun }, known, { log: (l) => lines.push(l), error: (l) => lines.push(`! ${l}`) });
    return { code, lines };
  }

  test("a dry run gives the numbers of the real one and writes nothing; a second run has nothing to do", async () => {
    const dir = root();
    const file = join(dir, "youtube", ID, "about.json");
    const left = "0 had a description, 2 slides of 2 videos have none";
    expect(await run(dir, true)).toEqual({ code: 0, lines: ["Would describe 1 slides of 1 videos", left] });
    expect(existsSync(file)).toBe(false);
    expect(await run(dir)).toEqual({ code: 0, lines: ["Described 1 slides of 1 videos", left] });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 1, slides: { 5: { kind: "chart", about: "cranes" } } });
    expect(await run(dir)).toEqual({ code: 0, lines: ["Described 0 slides of 0 videos", "1 had a description, 2 slides of 2 videos have none"] });
  });

  test.each([[true, "Would describe"], [false, "Described"]])("a video whose file cannot be read costs only itself, dry run: %p", async (dryRun, did) => {
    const dir = root();
    mkdirSync(join(dir, "youtube", ID, "about.json"));
    const { code, lines } = await run(dir, dryRun);
    expect(code).toBe(1);
    expect(lines[0]).toStartWith(`! ${ID}: `);
    expect(lines.slice(1)).toEqual([`${did} 0 slides of 0 videos`, "0 had a description, 1 slides of 1 videos have none"]);
  });
});
