import { expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../config.ts";
import type { SlideVideosDeps } from "../../summaries/slide-videos.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import type { SlideSearchAnswer } from "../views/components/slide-search-answer.ts";
import { registerSlideSearchRoutes } from "./slide-search-routes.ts";

const CONFIG = { knowledgeApiUrl: "http://127.0.0.1:9" } as Config;
const HOSTILE = `<img src=x onerror="alert(1)">`;

/** `videos` by `<source>/<id>`, each with the text of its slides by second. */
function setup(videos: Record<string, Record<string, string>>, docs: object[] = []) {
  const framesRoot = testTempDirSync(join(tmpdir(), "slide-search-route-"));
  for (const [key, slides] of Object.entries(videos)) {
    const dir = join(framesRoot, key);
    mkdirSync(dir, { recursive: true });
    for (const second of Object.keys(slides)) writeFileSync(join(dir, `${second}.jpg`), "picture");
    const entries = Object.entries(slides).map(([second, text]) => [second, { bytes: 7, lines: [[text, 100, 200, 300, 40]] }]);
    writeFileSync(join(dir, "text.json"), JSON.stringify({ v: 1, slides: Object.fromEntries(entries) }));
  }
  const app = new Hono();
  const deps: SlideVideosDeps = {
    list: async () => ({ byCollection: { all: docs as never[] }, errors: [] }),
    pages: async () => [],
    docs: async () => [],
  };
  registerSlideSearchRoutes(app, CONFIG, { framesRoot, videos: deps });
  return async (params: Record<string, string> = {}): Promise<SlideSearchAnswer> => {
    const res = await app.request(`/api/slides/search?${new URLSearchParams(params)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    return res.json() as Promise<SlideSearchAnswer>;
  };
}

const id = (i: number) => `video${String(i).padStart(6, "0")}`;

test("a hit says whose slide it is, where, and what stands on it", async () => {
  const ask = setup(
    { [`youtube/${id(1)}`]: { 65: "The harbour crane", 70: "A crane" }, "vimeo/123456": { 5: "crane" }, "vimeo/77": { 9: "crane" } },
    [
      { id: "ships/Cranes.md", url: `https://youtu.be/${id(1)}`, date: "2026-02-03", author: "Someone" },
      { id: "ships/Unlisted.md", url: "https://vimeo.com/123456/abcdef1234", date: "2026-02-02" },
    ],
  );
  const { ms, ...answer } = await ask({ q: "harbour crane" });
  expect(ms).toBeGreaterThanOrEqual(0);
  expect(answer).toEqual({
    slides: 1,
    videos: 1,
    kinds: { little: 1 },
    categories: { ships: 1 },
    ofSlides: 4,
    ofVideos: 3,
    hits: [
      {
        src: "youtube",
        id: id(1),
        second: 65,
        title: "Cranes",
        author: "Someone",
        date: "2026-02-03",
        url: `https://www.youtube.com/watch?v=${id(1)}&t=65s`,
        line: "The harbour crane",
        marks: [[expect.any(Number), 200, expect.any(Number), 40]],
        more: 0,
      },
    ],
  });
  const all = await ask({ q: "crane" });
  expect(all.hits.map((h) => [h.title, h.url, h.more])).toEqual([
    ["Cranes", `https://www.youtube.com/watch?v=${id(1)}&t=65s`, 1],
    ["Unlisted", "https://vimeo.com/123456/abcdef1234#t=5s", 0],
    ["Video from Vimeo", "https://vimeo.com/77#t=9s", 0],
  ]);
});

test("the category and the kind narrow it; a kind there is none of narrows nothing", async () => {
  const ask = setup({ [`youtube/${id(1)}`]: { 1: "crane" }, [`youtube/${id(2)}`]: { 1: "crane" } }, [{ id: "ships/One.md", url: `https://youtu.be/${id(1)}` }]);
  expect((await ask({ q: "crane", cat: "ships" })).hits.map((h) => h.title)).toEqual(["One"]);
  expect((await ask({ q: "crane", kind: "code" })).slides).toBe(0);
  expect((await ask({ q: "crane", kind: "nothing" })).slides).toBe(2);
});

test("48 cards unless asked otherwise, and never more than 200", async () => {
  const ask = setup(Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`youtube/${id(i)}`, { 1: "crane" }])));
  const cards = async (n?: string) => {
    const answer = await ask({ q: "crane", ...(n === undefined ? {} : { n }) });
    expect(answer.videos).toBe(205);
    return answer.hits.length;
  };
  expect(await cards()).toBe(48);
  expect(await cards("many")).toBe(48);
  expect(await cards("3")).toBe(3);
  expect(await cards("0")).toBe(1);
  expect(await cards("-5")).toBe(1);
  expect(await cards("5000")).toBe(200);
});

test("a question is cut at 200 characters", async () => {
  const ask = setup({ [`youtube/${id(1)}`]: { 1: "crane" } });
  expect((await ask({ q: `${"crane ".repeat(33)}  nowhere` })).slides).toBe(1);
  expect((await ask({ q: `${"crane ".repeat(30)}  nowhere` })).slides).toBe(0);
});

test("markup on a slide or in a title is passed on as it is, as JSON", async () => {
  const ask = setup({ [`youtube/${id(1)}`]: { 1: HOSTILE } }, [{ id: "a/x.md", title: HOSTILE, url: `https://youtu.be/${id(1)}` }]);
  const [hit] = (await ask({ q: "onerror" })).hits;
  expect([hit!.title, hit!.line]).toEqual([HOSTILE, HOSTILE]);
});

test("without slides the answer is empty", async () => {
  expect(await setup({})({ q: "crane" })).toMatchObject({ slides: 0, ofSlides: 0, ofVideos: 0, hits: [] });
});
