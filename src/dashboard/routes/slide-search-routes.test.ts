import { expect, test } from "bun:test";
import { configure, reset } from "@logtape/logtape";
import { Hono } from "hono";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../config.ts";
import type { SlideVideosDeps } from "../../summaries/slide-videos.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import type { SlideSearchAnswer } from "../views/components/slide-search-answer.ts";
import type { DrawnPage } from "../views/components/wiki-find.ts";
import { registerSlideSearchRoutes } from "./slide-search-routes.ts";

const CONFIG = { knowledgeApiUrl: "http://127.0.0.1:9" } as Config;
const HOSTILE = `<img src=x onerror="alert(1)">`;

/** `videos` by `<source>/<id>`, each with the text of its slides by second. */
const setup = (videos: Record<string, Record<string, string>>, docs: object[] = [], more: Partial<SlideVideosDeps> = {}, pages: () => (key: string) => DrawnPage | undefined = () => () => undefined) =>
  setupLines(Object.fromEntries(Object.entries(videos).map(([key, slides]) => [key, Object.fromEntries(Object.entries(slides).map(([second, text]) => [second, [text]]))])), docs, more, pages);

/** The same with several lines on a slide. */
function setupLines(videos: Record<string, Record<string, string[]>>, docs: object[] = [], more: Partial<SlideVideosDeps> = {}, pages: () => (key: string) => DrawnPage | undefined = () => () => undefined) {
  const framesRoot = testTempDirSync(join(tmpdir(), "slide-search-route-"));
  for (const [key, slides] of Object.entries(videos)) {
    const dir = join(framesRoot, key);
    mkdirSync(dir, { recursive: true });
    for (const second of Object.keys(slides)) writeFileSync(join(dir, `${second}.jpg`), "picture");
    const entries = Object.entries(slides).map(([second, lines]) => [second, { bytes: 7, lines: lines.map((text, i) => [text, 100, 200 + 60 * i, 300, 40]) }]);
    writeFileSync(join(dir, "text.json"), JSON.stringify({ v: 1, slides: Object.fromEntries(entries) }));
  }
  const app = new Hono();
  const deps: SlideVideosDeps = {
    list: async () => ({ byCollection: { all: docs as never[] }, errors: [] }),
    pages: async () => [],
    docs: async () => [],
    ...more,
  };
  registerSlideSearchRoutes(app, CONFIG, { framesRoot, videos: deps, pages });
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
    cut: false,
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
  for (const kind of ["numbers", "text", "code", "screen"]) expect((await ask({ q: "crane", kind })).slides, kind).toBe(0);
  expect((await ask({ q: "crane", kind: "nothing" })).slides).toBe(2);
  expect((await ask({ q: "crane", kind: "little" })).slides).toBe(2);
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
  expect(await cards("0")).toBe(0);
  expect(await cards("-5")).toBe(0);
  expect(await cards("5000")).toBe(200);
});

test("the counts alone wait for no titles, unless a category is asked for", async () => {
  let asked = 0;
  const list = async () => (asked++, { byCollection: { all: [{ id: "ships/One.md", url: `https://youtu.be/${id(1)}` }] as never[] }, errors: [] });
  const ask = setup({ [`youtube/${id(1)}`]: { 1: "crane" }, [`youtube/${id(2)}`]: { 1: "crane" } }, [], { list });
  expect(await ask({ q: "crane", n: "0" })).toMatchObject({ slides: 2, videos: 2, hits: [] });
  expect(asked).toBe(0);
  expect(await ask({ q: "crane", n: "0", cat: "ships" })).toMatchObject({ slides: 1, hits: [] });
  expect(asked).toBe(1);
});

test("the wait for the titles begins when the search does, not when the index is there", async () => {
  // A minute has gone by when the titles are asked for, so nobody waits for them. Otherwise it would be a minute from there.
  const ask = setup({ [`youtube/${id(1)}`]: { 1: "crane" } }, [], { list: () => new Promise(() => {}), now: () => performance.now() + 60_000, waitMs: 60_000 });
  expect((await ask({ q: "crane" })).hits).toHaveLength(1);
});

test("a folder may have the name of something every object has", async () => {
  const ask = setup({ [`youtube/${id(1)}`]: { 1: "crane" } }, [{ id: "constructor/One.md", url: `https://youtu.be/${id(1)}` }]);
  expect((await ask({ q: "crane" })).categories).toEqual({ constructor: 1 });
  expect((await ask({ q: "crane", cat: "constructor" })).slides).toBe(1);
});

test("what is searched for never goes to the log, nor on the shared instance an error's own text", async () => {
  const records: { properties: { error?: string } }[] = [];
  const profile = process.env.MUNINN_PROFILE;
  await configure({ reset: true, sinks: { all: (r) => records.push(r as never) }, loggers: [{ category: [], sinks: ["all"], lowestLevel: "trace" }] });
  try {
    const broken = async () => {
      throw new Error("refused");
    };
    for (const [on, errors] of [["default", ["refused", "refused"]], ["nais", ["Error", "Error"]]] as const) {
      process.env.MUNINN_PROFILE = on;
      records.length = 0;
      await setup({ [`youtube/${id(1)}`]: { 1: "secretword stands here" } }, [], { list: broken, pages: broken })({ q: "secretword" });
      // Both failures are said, so the log was listened to.
      expect(records.map((r) => r.properties.error?.replace(/ src.*/, ""))).toEqual([...errors]);
      expect(JSON.stringify(records)).not.toContain("secretword");
    }
  } finally {
    if (profile === undefined) delete process.env.MUNINN_PROFILE;
    else process.env.MUNINN_PROFILE = profile;
    await reset();
  }
});

test("markup on a slide or in a title is passed on as it is, as JSON", async () => {
  const ask = setup({ [`youtube/${id(1)}`]: { 1: HOSTILE } }, [{ id: "a/x.md", title: HOSTILE, url: `https://youtu.be/${id(1)}` }]);
  const [hit] = (await ask({ q: "onerror" })).hits;
  expect([hit!.title, hit!.line]).toEqual([HOSTILE, HOSTILE]);
});

test("without slides the answer is empty", async () => {
  expect(await setup({})({ q: "crane" })).toMatchObject({ slides: 0, ofSlides: 0, ofVideos: 0, hits: [] });
});

test("the find box gets the page about the video and the words around the line, at once, and the wiki is not read for it", async () => {
  const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
  let wiki = 0;
  const page = { title: "Cranes of the north", type: "source", relPath: "sources/cranes.md", wiki: "box" };
  const ask = setup(
    { [`youtube/${id(1)}`]: { 65: `${long} crane ${long}` }, "vimeo/77": { 9: "A crane" } },
    [],
    { list: () => new Promise<never>(() => {}), pages: async () => (wiki++, []) },
    () => (key) => (key === `youtube/${id(1)}` ? page : undefined),
  );
  const started = performance.now();
  const { hits } = await ask({ q: "crane", for: "box" });
  // A search on the page for slides waits two seconds for the titles.
  expect(performance.now() - started).toBeLessThan(1000);
  expect(wiki).toBe(0);
  expect(hits.map((h) => [h.title, h.page])).toEqual([["Video from Vimeo", undefined], ["Cranes of the north", page]]);
  expect(hits[0]!.around).toBe("A crane");
  expect(hits[1]!.around!.length).toBeLessThanOrEqual(262);
  expect(hits[1]!.around).toContain("word59 crane word0 ");
});

test("a line that itself starts or ends with the sign for a cut is found as it stands", async () => {
  const ask = setupLines({ [`youtube/${id(1)}`]: { 5: ["b".repeat(300), "…crane and so on…", "after"] } });
  expect((await ask({ q: "crane", for: "box" })).hits[0]!.around).toBe(`…${"b".repeat(37)} · …crane and so on… · after`);
});

test("the words around the line start a little before it, and say where they are cut", async () => {
  const before = "b".repeat(90), after = "c".repeat(400);
  const ask = setupLines({ [`youtube/${id(1)}`]: { 5: [before, "The crane", after] } });
  const [hit] = (await ask({ q: "crane", for: "box" })).hits;
  expect(hit!.around).toBe(`…${"b".repeat(37)} · The crane · ${"c".repeat(208)}…`);
  const [plain] = (await ask({ q: "crane" })).hits;
  expect([plain!.around, plain!.page]).toEqual([undefined, undefined]);
});
