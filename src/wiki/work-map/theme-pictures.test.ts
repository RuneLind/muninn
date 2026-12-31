import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SlideLine } from "../../summaries/slide-text.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { fixtureTheme, fixtureThemeMap, THEME_RUN_AT } from "../../test/theme-map-fixture.ts";
import type { WikiPageMeta } from "../store.ts";
import { joinWorkMap } from "./join.ts";
import { createThemePictures } from "./theme-pictures.ts";

const video = (n: number) => `video${String(n).padStart(6, "0")}`;
const lines = (count: number): SlideLine[] => Array.from({ length: count }, (_, i) => [`Words on the slide ${"abcdefghij"[i % 10]}`, 10, 100 + i * 40, 500, 30]);
/** Both are text; from six lines on a slide counts for more. */
const WEAK = lines(5);
const GOOD = lines(8);

function keep(root: string, id: string, slides: Record<number, SlideLine[]>, dir = join(root, "youtube", id)) {
  mkdirSync(dir, { recursive: true });
  for (const second of Object.keys(slides)) writeFileSync(join(dir, `${second}.jpg`), "picture");
  writeFileSync(join(dir, "text.json"), JSON.stringify({ v: 1, slides: Object.fromEntries(Object.entries(slides).map(([second, on]) => [second, { bytes: 7, lines: on }])) }));
  return dir;
}

/** Themes by id: their sources as [video number or null], newest first, and which of them to read first. */
function wiki(themes: Record<string, { sources: (number | null)[]; first?: number[] }>) {
  const root = testTempDirSync(join(tmpdir(), "theme-pictures-"));
  const pages: WikiPageMeta[] = [];
  const efforts = Object.entries(themes).map(([id, { sources, first = [] }]) => {
    const ids = sources.map((n, i) => {
      const relPath = `sources/${id}-${i}.md`;
      pages.push({ relPath, title: "T", created: `2026-10-${28 - i}`, ...(n === null ? {} : { url: `https://www.youtube.com/watch?v=${video(n)}` }) } as WikiPageMeta);
      return relPath;
    });
    // The map's order is not the order of the days.
    return fixtureTheme(id, { pages: [...ids].reverse().map((rel) => ({ id: rel, role: "source" as const })), readFirst: first.map((i) => ids[i]!) });
  });
  const joined = joinWorkMap(fixtureThemeMap({ efforts }), pages, THEME_RUN_AT).efforts;
  const pick = createThemePictures();
  return { root, pick: () => pick(joined, root) };
}
const picture = (n: number, second: number) => ({ src: "youtube" as const, id: video(n), second });

test("the best slide of the three pages to read first, also when a newer source has a better one", async () => {
  const { root, pick } = wiki({ kites: { sources: [1, 2, 3, 4], first: [1, 2] } });
  keep(root, video(1), { 5: GOOD });
  keep(root, video(2), { 6: WEAK });
  keep(root, video(3), { 7: WEAK, 8: GOOD });
  expect(await pick()).toEqual({ kites: picture(3, 8) });
});

test("a fourth page to read first does not count", async () => {
  const { root, pick } = wiki({ kites: { sources: [1, 2, 3, 4], first: [0, 1, 2, 3] } });
  keep(root, video(1), { 5: WEAK });
  keep(root, video(4), { 5: GOOD });
  expect(await pick()).toEqual({ kites: picture(1, 5) });
});

test("else the newest source that has a slide, by its day and not by its place in the map", async () => {
  const { root, pick } = wiki({ kites: { sources: [null, 1, 2, 3], first: [0] } });
  keep(root, video(2), { 5: WEAK });
  keep(root, video(3), { 5: GOOD });
  expect(await pick()).toEqual({ kites: picture(2, 5) });
});

test("a video gives one theme its picture, the first in the order; the next takes its second best, or none", async () => {
  const { root, pick } = wiki({ kites: { sources: [1], first: [0] }, sails: { sources: [1, 2], first: [0, 1] }, winds: { sources: [1, 2] } });
  keep(root, video(1), { 5: GOOD });
  keep(root, video(2), { 6: WEAK });
  expect(await pick()).toEqual({ kites: picture(1, 5), sails: picture(2, 6), winds: null });
});

test("slides without text give none, nor does a folder that is a link", async () => {
  const { root, pick } = wiki({ kites: { sources: [1] }, sails: { sources: [2] } });
  keep(root, video(1), { 5: [] });
  symlinkSync(keep(root, video(2), { 5: GOOD }, join(root, "elsewhere")), join(root, "youtube", video(2)));
  expect(await pick()).toEqual({ kites: null, sails: null });
});

test("what was read is kept while the folder is as it was, and read again when it is not", async () => {
  const { root, pick } = wiki({ kites: { sources: [1] } });
  const dir = keep(root, video(1), { 5: GOOD });
  const at = new Date("2026-10-01T00:00:00Z");
  utimesSync(dir, at, at);
  expect(await pick()).toEqual({ kites: picture(1, 5) });
  keep(root, video(1), { 9: GOOD });
  utimesSync(dir, at, at);
  expect(await pick()).toEqual({ kites: picture(1, 5) });
  utimesSync(dir, at, new Date("2026-10-02T00:00:00Z"));
  expect(await pick()).toEqual({ kites: picture(1, 9) });
});

test("text that could not be read is not remembered as none", async () => {
  const { root, pick } = wiki({ kites: { sources: [1] } });
  const dir = keep(root, video(1), { 5: GOOD });
  const at = new Date("2026-10-01T00:00:00Z");
  const text = readFileSync(join(dir, "text.json"));
  // A folder where the file should be: a read of it fails, and it is not missing.
  rmSync(join(dir, "text.json"));
  mkdirSync(join(dir, "text.json"));
  utimesSync(dir, at, at);
  expect(await pick()).toEqual({ kites: null });
  rmSync(join(dir, "text.json"), { recursive: true });
  writeFileSync(join(dir, "text.json"), text);
  utimesSync(dir, at, at);
  expect(await pick()).toEqual({ kites: picture(1, 5) });
});
