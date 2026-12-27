import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { testTempDirSync } from "../test/temp-dir.ts";
import { YOUTUBE_FRAME_SOURCE, frameDirFor } from "./frames.ts";
import { createSlideIndex, hasSlides } from "./slide-index.ts";
import type { SlideIndex } from "./slide-search.ts";

const A = "aaaaaaaaaaa";
const B = "bbbbbbbbbbb";

function setup() {
  const root = testTempDirSync(join(tmpdir(), "slide-index-"));
  const dir = (id: string) => frameDirFor(YOUTUBE_FRAME_SOURCE, id, root);
  /** Keep slides of a video with this text, by second. */
  const keep = async (id: string, slides: Record<string, string>) => {
    await mkdir(dir(id), { recursive: true });
    for (const sec of Object.keys(slides)) await writeFile(join(dir(id), `${sec}.jpg`), "picture");
    const entries = Object.entries(slides).map(([sec, text]) => [sec, { bytes: 7, lines: [[text, 0, 0, 100, 40]] }]);
    await writeFile(join(dir(id), "text.json"), JSON.stringify({ v: 1, slides: Object.fromEntries(entries) }));
  };
  let clock = 1_000_000;
  let looks = 0;
  let looked = () => {};
  const index = createSlideIndex(root, { now: () => clock, looked: () => (looks++, looked()) });
  /** What a search gets after the look that is due 30 seconds later. */
  const later = async () => {
    clock += 30_000;
    const done = new Promise<void>((resolve) => (looked = resolve));
    await index();
    await done;
    return index();
  };
  return { root, dir, keep, index, later, looks: () => looks, pass: (ms: number) => (clock += ms) };
}

const texts = ({ slides }: SlideIndex) => slides.map(({ video, slide }) => `${video.id[0]}${slide.second} ${slide.lines[0]![0]}`);

/** The warnings of this folder only: another test file's timer can fire meanwhile. */
async function warnings(run: () => Promise<unknown>): Promise<LogRecord[]> {
  const records: LogRecord[] = [];
  await configure({ reset: true, sinks: { all: (r) => records.push(r) }, loggers: [{ category: ["muninn", "summaries"], sinks: ["all"], lowestLevel: "warning" }, { category: ["logtape", "meta"], sinks: [] }] });
  await run();
  return records;
}
afterEach(reset);

test("a search sees what was there at the first one, and 30 seconds later what has come, changed and gone", async () => {
  const { dir, keep, index, later, pass, looks } = setup();
  await keep(B, { 5: "quay" });
  await keep(A, { 10: "crane", 9: "ship" });
  // In the order of their key, whichever was read first.
  expect(texts(await index())).toEqual(["a9 ship", "a10 crane", "b5 quay"]);

  await keep(A, { 10: "winch", 20: "a longer line" });
  pass(29_999);
  expect(texts(await index())).toContain("a10 crane");
  await Bun.sleep(20);
  expect(looks()).toBe(1);
  expect(texts(await later())).toEqual(["a10 winch", "a20 a longer line", "b5 quay"]);

  await rm(join(dir(A), "10.jpg"));
  expect(texts(await later())).toEqual(["a20 a longer line", "b5 quay"]);
  await rm(dir(B), { recursive: true });
  const without = await later();
  expect(texts(without)).toEqual(["a20 a longer line"]);
  // It has seen that they are gone, and makes no new one.
  expect(await later()).toBe(without);

  await keep(B, { 7: "back" });
  expect(texts(await later())).toEqual(["a20 a longer line", "b7 back"]);
});

test("while a new index is made the old one answers", async () => {
  const { keep, index, pass, looks } = setup();
  await keep(A, { 1: "crane" });
  const first = await index();
  await keep(A, { 1: "a winch" });
  pass(30_000);
  expect(await index()).toBe(first);
  expect(looks()).toBe(1);
});

test("a clock that is set back changes nothing: it is not the one on the wall", async () => {
  const root = testTempDirSync(join(tmpdir(), "slide-index-"));
  const now = Date.now;
  try {
    let looks = 0;
    const index = createSlideIndex(root, { looked: () => looks++ });
    await index();
    Date.now = () => now() + 3_600_000;
    await index();
    await Bun.sleep(5);
    expect(looks).toBe(1);
  } finally {
    Date.now = now;
  }
});

test("only what has changed is read again", async () => {
  const { keep, index, later } = setup();
  await keep(A, { 1: "crane" });
  await keep(B, { 1: "ship" });
  const video = (from: SlideIndex, id: string) => from.videos.find((v) => v.id === id);
  const first = await index();
  expect(await later()).toBe(first);
  await keep(B, { 1: "a ship" });
  const second = await later();
  expect(video(second, A)).toBe(video(first, A)!);
  expect(video(second, B)).not.toBe(video(first, B)!);
});

test("two searches at once build one index", async () => {
  const { keep, index, looks } = setup();
  await keep(A, { 1: "crane" });
  const [first, second] = await Promise.all([index(), index()]);
  expect(first.slides).toHaveLength(1);
  expect(second).toBe(first);
  expect(looks()).toBe(1);
});

test("other work gets its turn while the index is made", async () => {
  const { keep, index } = setup();
  const text = Array.from({ length: 4_000 }, (_, i) => `word${i}`).join(" ");
  await keep(A, Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i, text])));
  let turns = 0;
  const other = setInterval(() => turns++, 0);
  await index();
  clearInterval(other);
  // Without pauses there is none between the reading of the file and the index.
  expect(turns).toBeGreaterThan(10);
});

test("a broken text.json, one of a newer version and a folder that is a link are left out", async () => {
  const { root, dir, keep, index, later } = setup();
  await keep(A, { 1: "crane" });
  const good = await readFile(join(dir(A), "text.json"), "utf8");
  await keep(B, { 1: "ship" });
  await writeFile(join(dir(B), "text.json"), good.slice(0, 20));
  await symlink(dir(A), join(root, "youtube", "ccccccccccc"));
  await mkdir(join(root, "youtube", "no video"));
  expect(await warnings(async () => expect(texts(await index())).toEqual(["a1 crane"]))).toEqual([]);
  await writeFile(join(dir(B), "text.json"), good.replace('"v":1', '"v":2'));
  expect(texts(await later())).toEqual(["a1 crane"]);
  await writeFile(join(dir(B), "text.json"), good);
  expect(texts(await later())).toEqual(["a1 crane", "b1 crane"]);
});

// The owner of the machine that runs the tests may be root, whom no mode stops.
const unlessRoot = test.skipIf(process.getuid?.() === 0);

unlessRoot("a text.json that could not be read is tried again, and until then the old text stays", async () => {
  const { dir, keep, index, later } = setup();
  await keep(A, { 1: "crane" });
  await keep(B, { 1: "ship" });
  await chmod(join(dir(B), "text.json"), 0);
  expect(texts(await index())).toEqual(["a1 crane"]);
  await chmod(join(dir(B), "text.json"), 0o600);
  expect(texts(await later())).toEqual(["a1 crane", "b1 ship"]);
  await keep(B, { 1: "a ship" });
  await chmod(join(dir(B), "text.json"), 0);
  expect(texts(await later())).toEqual(["a1 crane", "b1 ship"]);
  await chmod(join(dir(B), "text.json"), 0o600);
  expect(texts(await later())).toEqual(["a1 crane", "b1 a ship"]);
});

unlessRoot("a source folder that cannot be read keeps what was known, and is said once in the log", async () => {
  const { root, keep, index, later } = setup();
  await keep(A, { 1: "crane" });
  await index();
  const folder = join(root, "youtube");
  const profile = process.env.MUNINN_PROFILE;
  await chmod(folder, 0);
  try {
    // On the shared instance the log has no error's own text.
    process.env.MUNINN_PROFILE = "nais";
    const said = await warnings(async () => {
      expect(texts(await later())).toEqual(["a1 crane"]);
      expect(await hasSlides(root)).toBe(true);
      expect(await hasSlides(root)).toBe(true);
    });
    expect(said).toHaveLength(1);
    expect(said[0]!.properties.error).toMatch(/EACCES/);
    expect(said[0]!.properties.error).not.toContain(folder);
  } finally {
    if (profile === undefined) delete process.env.MUNINN_PROFILE;
    else process.env.MUNINN_PROFILE = profile;
    await chmod(folder, 0o700);
  }
  await rm(folder, { recursive: true });
  expect(texts(await later())).toEqual([]);
});

test("without a frames folder there is nothing, and that is no error", async () => {
  const { root, keep, index, later } = setup();
  expect(await warnings(async () => {
    expect(await hasSlides(join(root, "none"))).toBe(false);
    expect((await index()).slides).toEqual([]);
  })).toEqual([]);
  await mkdir(join(root, "youtube"));
  await writeFile(join(root, "youtube", ".DS_Store"), "x");
  expect(await hasSlides(root)).toBe(false);
  await keep(A, { 1: "crane" });
  expect(await hasSlides(root)).toBe(true);
  expect(texts(await later())).toEqual(["a1 crane"]);
});
