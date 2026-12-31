/** The descriptions of kept slides, `about.json`. That a capture writes them is in `src/youtube/finish.test.ts`. */
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";
import { YOUTUBE_FRAME_SOURCE } from "./frames.ts";
import { loadSlideNotes, parseSlideNote, slideNotes, storeSlideNotes, type SlideNote } from "./slide-notes.ts";

const S = YOUTUBE_FRAME_SOURCE;
const ID = "harbour-001";
const chart = (about: string): SlideNote => ({ kind: "chart", about });

function video(secs: number[], about?: string): { root: string; dir: string } {
  const root = testTempDirSync(join(tmpdir(), "slide-notes-"));
  const dir = join(root, "youtube", ID);
  mkdirSync(dir, { recursive: true });
  for (const sec of secs) writeFileSync(join(dir, `${sec}.jpg`), "x");
  if (about !== undefined) writeFileSync(join(dir, "about.json"), about);
  return { root, dir };
}

const load = async (root: string) => Object.fromEntries(await loadSlideNotes(S, ID, root));
const fileOf = (dir: string) => JSON.parse(readFileSync(join(dir, "about.json"), "utf8"));

describe("parseSlideNote", () => {
  test.each([
    ["chart: cranes in each harbour", { kind: "chart", about: "cranes in each harbour" }],
    ["text-excerpt: rule 3: no ropes", { kind: "text-excerpt", about: "rule 3: no ropes" }],
    ["chart", null],
    ["chart: ", null],
    ["", null],
    ["Harbour: a crane", null],
  ])("%p", (note, said) => expect(parseSlideNote(note)).toEqual(said));

  test("a frame without a description is left out", () => {
    const frame = (tSeconds: number, note?: string) => ({ path: `/${tSeconds}.jpg`, tSeconds, note });
    expect([...slideNotes([frame(5, "chart: cranes"), frame(10), frame(15, ""), frame(20, "other")])]).toEqual([[5, chart("cranes")]]);
  });
});

describe("storeSlideNotes", () => {
  test("stores the notes of slides on disk, and they are read back", async () => {
    const { root, dir } = video([5, 410]);
    expect(await storeSlideNotes(S, ID, new Map([[5, chart("cranes")], [410, chart("ropes")], [999, chart("gone")]]), root)).toBe(2);
    expect(fileOf(dir)).toEqual({ v: 1, slides: { 5: chart("cranes"), 410: chart("ropes") } });
    expect(await load(root)).toEqual({ 5: chart("cranes"), 410: chart("ropes") });
    expect(readdirSync(dir).sort()).toEqual(["410.jpg", "5.jpg", "about.json"]);
  });

  test("a new note replaces the old one and the others stay; one whose slide is gone goes", async () => {
    const { root } = video([5, 10, 15], JSON.stringify({ v: 1, slides: { 5: chart("old"), 10: chart("stays"), 20: chart("gone") } }));
    expect(await storeSlideNotes(S, ID, new Map([[5, chart("new")], [15, chart("first")]]), root)).toBe(2);
    expect(await load(root)).toEqual({ 5: chart("new"), 10: chart("stays"), 15: chart("first") });
  });

  test("onlyMissing leaves an old note", async () => {
    const { root } = video([5, 10], JSON.stringify({ v: 1, slides: { 5: chart("old") } }));
    expect(await storeSlideNotes(S, ID, new Map([[5, chart("new")], [10, chart("first")]]), root, { onlyMissing: true })).toBe(1);
    expect(await load(root)).toEqual({ 5: chart("old"), 10: chart("first") });
  });

  test("with nothing to store the file is not touched, and none is made", async () => {
    const before = JSON.stringify({ v: 1, slides: { 5: chart("old"), 20: chart("gone") } });
    const { root, dir } = video([5], before);
    expect(await storeSlideNotes(S, ID, new Map(), root)).toBe(0);
    expect(readFileSync(join(dir, "about.json"), "utf8")).toBe(before);
    const none = video([5]);
    expect(await storeSlideNotes(S, ID, new Map([[6, chart("no slide")]]), none.root)).toBe(0);
    expect(existsSync(join(none.dir, "about.json"))).toBe(false);
  });

  test("with no notes nothing is looked at, not even whether the id is one", async () => {
    expect(await storeSlideNotes(S, "../x", new Map(), "/nowhere")).toBe(0);
  });

  test("a folder that is gone does not come back", async () => {
    const { root, dir } = video([5]);
    rmSync(dir, { recursive: true });
    expect(await storeSlideNotes(S, ID, new Map([[5, chart("cranes")]]), root)).toBe(0);
    expect(existsSync(dir)).toBe(false);
  });

  test.skipIf(process.getuid?.() === 0)("nothing is written over a file that cannot be read", async () => {
    const { root, dir } = video([5], JSON.stringify({ v: 1, slides: { 5: chart("old") } }));
    chmodSync(join(dir, "about.json"), 0);
    await expect(storeSlideNotes(S, ID, new Map([[5, chart("new")]]), root)).rejects.toThrow("EACCES");
    expect(await load(root)).toEqual({});
    chmodSync(join(dir, "about.json"), 0o600);
    expect(await load(root)).toEqual({ 5: chart("old") });
  });
});

describe("loadSlideNotes", () => {
  test.each([
    ["not JSON", "{"],
    ["another version", '{"v":2,"slides":{"5":{"kind":"chart","about":"cranes"}}}'],
    ["a list", '{"v":1,"slides":[]}'],
    ["a key that is no second", '{"v":1,"slides":{"05":{"kind":"chart","about":"cranes"}}}'],
    ["a note without a description", '{"v":1,"slides":{"5":{"kind":"chart","about":""}}}'],
    ["a note that is no object", '{"v":1,"slides":{"5":null}}'],
  ])("%s has no notes, and the next capture replaces it", async (_, text) => {
    const { root } = video([5], text);
    expect(await load(root)).toEqual({});
    expect(await storeSlideNotes(S, ID, new Map([[5, chart("new")]]), root)).toBe(1);
    expect(await load(root)).toEqual({ 5: chart("new") });
  });

  test("is empty without a file, without a folder and for an id that is none", async () => {
    const { root } = video([5]);
    expect(await load(root)).toEqual({});
    expect((await loadSlideNotes(S, "harbour-002", root)).size).toBe(0);
    expect((await loadSlideNotes(S, "../x", root)).size).toBe(0);
  });
});
