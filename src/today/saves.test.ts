import { describe, expect, test } from "bun:test";
import type { SlideLine } from "../summaries/slide-text.ts";
import { pickBestSave, savedVideo, savePoints, type Save } from "./saves.ts";

const slide: SlideLine[] = Array.from({ length: 4 }, () => ["the tide turns", 0, 0, 0, 30]);
const figures = (n: number) => Array.from({ length: n }, (_, i) => `${i + 10}`).join(" ");
let ids = 0;
const save = (over: Partial<Save> = {}): Save => ({
  video: savedVideo(`https://vimeo.com/${++ids}`)!, docId: "harbour/a.md", addedAt: 1, title: "Cranes", body: "", slides: new Map([[36, slide]]), ...over,
});

describe("points", () => {
  test("figures on the page, at most 1.5", () => {
    expect(savePoints(save({ body: figures(8) }))).toBeCloseTo(0.51);
    expect(savePoints(save({ body: figures(60) }))).toBeCloseTo(1.51);
  });
  test("the last slide's second, at most 1, also when that slide has no text", () => {
    expect(savePoints(save({ slides: new Map([[1800, []], [36, slide]]) }))).toBe(0.5);
    expect(savePoints(save({ slides: new Map([[7200, slide]]) }))).toBe(1);
  });
  test("three less for entertainment, by where the document lies", () => {
    expect(savePoints(save({ docId: "entertainment/a.md" }))).toBeCloseTo(-2.99);
    expect(savePoints(save({ docId: "harbour/entertainment/a.md" }))).toBeCloseTo(0.01);
  });
});

describe("the pick", () => {
  test("most points, then the newest", () => {
    const [low, old, newest, older] = [save(), save({ body: figures(16), addedAt: 2 }), save({ body: figures(16), addedAt: 3 }), save({ body: figures(16) })];
    expect(pickBestSave([low, old, newest, older])).toMatchObject({ save: newest, second: 36 });
  });
  test("entertainment only when there is nothing else", () => {
    const [fun, dull] = [save({ docId: "entertainment/a.md", body: figures(60) }), save()];
    expect(pickBestSave([fun, dull])!.save).toBe(dull);
    expect(pickBestSave([fun])!.save).toBe(fun);
  });
  test("never one without text on a slide", () => {
    expect(pickBestSave([save({ slides: new Map([[36, []]]), body: figures(60) })])).toBeNull();
    expect(pickBestSave([])).toBeNull();
  });
});

test.each([
  ["https://youtu.be/harbour_-01", "youtube", "https://www.youtube.com/watch?v=harbour_-01"],
  ["https://www.youtube.com/watch?v=harbour_-01&t=9s", "youtube", "https://www.youtube.com/watch?v=harbour_-01"],
  ["https://vimeo.com/123/abcdef12", "vimeo", "https://vimeo.com/123/abcdef12"],
  ["https://www.youtube.com/watch?v=short", null, null],
  ["https://example.com/123", null, null],
  ["", null, null],
])("the video of %p", (url, source, opens) => {
  const video = savedVideo(url);
  expect([video?.source.name ?? null, video?.url ?? null]).toEqual([source, opens]);
});
