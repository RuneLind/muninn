import { expect, test } from "bun:test";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  let clock = 0;
  const index = createSlideIndex(root, () => clock);
  return { root, dir, keep, index, later: () => ((clock += 30_000), index()) };
}

const texts = ({ slides }: SlideIndex) => slides.map(({ video, slide }) => `${video.id[0]}${slide.second} ${slide.lines[0]![0]}`).sort();

test("a search sees what was there at the first one, and 30 seconds later what has come, changed and gone", async () => {
  const { dir, keep, index, later } = setup();
  await keep(A, { 10: "crane", 9: "ship" });
  await keep(B, { 5: "quay" });
  expect(texts(await index())).toEqual(["a10 crane", "a9 ship", "b5 quay"]);
  expect((await index()).slides.filter(({ video }) => video.id === A).map(({ slide }) => slide.second)).toEqual([9, 10]);

  await keep(A, { 10: "winch", 20: "a longer line" });
  expect(texts(await index())).toContain("a10 crane");
  expect(texts(await later())).toEqual(["a10 winch", "a20 a longer line", "b5 quay"]);

  await rm(join(dir(A), "10.jpg"));
  expect(texts(await later())).toEqual(["a20 a longer line", "b5 quay"]);
  await rm(dir(B), { recursive: true });
  expect(texts(await later())).toEqual(["a20 a longer line"]);

  await keep(B, { 7: "back" });
  expect(texts(await later())).toEqual(["a20 a longer line", "b7 back"]);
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
  expect(video(second, A)).toBe(video(first, A));
  expect(video(second, B)).not.toBe(video(first, B));
});

test("two searches at once build one index", async () => {
  const { keep, index } = setup();
  await keep(A, { 1: "crane" });
  const [first, second] = await Promise.all([index(), index()]);
  expect(first.slides).toHaveLength(1);
  expect(second).toBe(first);
});

test("a broken text.json, one of a newer version and a folder that is a link are left out", async () => {
  const { root, dir, keep, index, later } = setup();
  await keep(A, { 1: "crane" });
  const good = await readFile(join(dir(A), "text.json"), "utf8");
  await keep(B, { 1: "ship" });
  await writeFile(join(dir(B), "text.json"), good.slice(0, 20));
  await symlink(dir(A), join(root, "youtube", "ccccccccccc"));
  expect(texts(await index())).toEqual(["a1 crane"]);
  await writeFile(join(dir(B), "text.json"), good.replace('"v":1', '"v":2'));
  expect(texts(await later())).toEqual(["a1 crane"]);
  await writeFile(join(dir(B), "text.json"), good);
  expect(texts(await later())).toEqual(["a1 crane", "b1 crane"]);
});

test("without a frames folder there is nothing, and that is no error", async () => {
  const { root, keep, index, later } = setup();
  expect(await hasSlides(join(root, "none"))).toBe(false);
  expect(await hasSlides(root)).toBe(false);
  expect((await index()).slides).toEqual([]);
  await keep(A, { 1: "crane" });
  expect(await hasSlides(root)).toBe(true);
  expect(texts(await later())).toEqual(["a1 crane"]);
});
