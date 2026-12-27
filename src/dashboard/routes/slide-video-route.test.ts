import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../config.ts";
import { buildSlideIndex } from "../../summaries/slide-search.ts";
import type { SlideVideoDeps } from "../../summaries/slide-video.ts";
import type { SlideVideosDeps } from "../../summaries/slide-videos.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { __setReadonlyWikiRootsForTest } from "../../wiki/readonly.ts";
import { __resetWikiCacheForTest } from "../../wiki/store.ts";
import { registerSlideSearchRoutes } from "./slide-search-routes.ts";
import { registerSlideVideoRoute } from "./slide-video-route.ts";
import { registerWikiRoutes } from "./wiki-routes.ts";

const HOSTILE = `<img src=x onerror="alert(1)">`;
const huginn = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (asked.push(new URL(req.url).pathname), Response.json({ text: "", metadata: { author: HOSTILE, duration_sec: 90 } })) });
const asked: string[] = [];

function setup(docId: string | null, title = HOSTILE) {
  const framesRoot = testTempDirSync(join(tmpdir(), "slide-video-route-"));
  mkdirSync(join(framesRoot, "vimeo", "77"), { recursive: true });
  writeFileSync(join(framesRoot, "vimeo", "77", "5.jpg"), "picture");
  mkdirSync(join(framesRoot, "vimeo", "78"));
  const app = new Hono();
  const known = docId === null ? new Map() : new Map([["vimeo/77", { title, author: null, date: null, category: null, url: "https://vimeo.com/77/abcdef1234", docId }]]);
  const shared: Pick<SlideVideoDeps, "slideIndex" | "slideVideos"> = { slideIndex: async () => buildSlideIndex([]), slideVideos: async () => known };
  registerSlideVideoRoute(app, { knowledgeApiUrl: huginn.url.origin } as Config, shared, { framesRoot, pageOf: async () => null });
  asked.length = 0;
  return (path: string) => app.request(`/api/slides/video/${path}`);
}

test("the video at each second, and what huginn's document says, passed on as it is", async () => {
  const res = await setup("talks/A #1.md")("vimeo/77");
  expect(await res.json()).toEqual({
    title: HOSTILE,
    author: HOSTILE,
    date: null,
    length: 90,
    page: null,
    slides: [{ second: 5, name: "", said: null, section: null, url: "https://vimeo.com/77/abcdef1234#t=5s" }],
  });
  expect(asked).toEqual(["/api/document/vimeo-summaries/talks/A%20%231.md"]);
});

test("it says when it does not know the title, and an empty one is none", async () => {
  expect(await (await setup(null)("vimeo/77")).json()).toMatchObject({ title: null, length: null, slides: [{ url: "https://vimeo.com/77#t=5s" }] });
  expect(asked).toEqual([]);
  expect(await (await setup("talks/a.md", "  ")("vimeo/77")).json()).toMatchObject({ title: null });
});

test("a document's id cannot lead anywhere else", async () => {
  expect((await setup("../../secret")("vimeo/77")).status).toBe(200);
  expect(asked).toEqual([]);
});

test("404 for a video without slides, an unknown one, another source and what is no id", async () => {
  const get = setup(null);
  for (const path of ["vimeo/78", "vimeo/79", "youtube/77", "tiktok/77", "vimeo/..%2F77", "vimeo/77x", "vimeo/"]) expect((await get(path)).status, path).toBe(404);
});

describe("with the real titles: huginn lists video 77, and only the wiki has 78", () => {
  /** Both routes as the server has them. `text` says which of the two has text on its slides, and so is in the search. */
  function server(text: Record<string, boolean>) {
    const framesRoot = testTempDirSync(join(tmpdir(), "slide-video-titles-"));
    for (const id of ["77", "78"]) {
      const dir = join(framesRoot, "vimeo", id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "5.jpg"), "picture");
      if (text[id]) writeFileSync(join(dir, "text.json"), JSON.stringify({ v: 1, slides: { 5: { bytes: 7, lines: [["crane", 100, 200, 300, 40]] } } }));
    }
    const app = new Hono();
    const config = { knowledgeApiUrl: huginn.url.origin } as Config;
    const reads = { list: 0, wiki: 0 };
    const videos: SlideVideosDeps = {
      list: async () => (reads.list++, { byCollection: { vimeo: [{ id: "a.md", title: "In the list", url: "https://vimeo.com/77" }] }, errors: [] }) as never,
      pages: async () => (reads.wiki++, [{ title: "In the wiki", url: "https://vimeo.com/78" }]),
      docs: async () => [],
    };
    registerSlideVideoRoute(app, config, registerSlideSearchRoutes(app, config, { framesRoot, videos }), { framesRoot, pageOf: async () => null });
    return { reads, get: async (path: string) => (await app.request(`/api/slides/${path}`)).json() };
  }

  test("a video opened before the first search: that search still has both titles", async () => {
    const { get, reads } = server({ 77: true, 78: true });
    expect(await get("video/vimeo/77")).toMatchObject({ title: "In the list" });
    // huginn has the opened video, so the wiki is not read for the other one yet.
    expect(reads).toEqual({ list: 1, wiki: 0 });
    const { hits } = (await get("search?q=crane")) as { hits: { title: string }[] };
    expect(hits.map(({ title }) => title).sort()).toEqual(["In the list", "In the wiki"]);
    expect(reads).toEqual({ list: 1, wiki: 1 });
  });

  test("a video without text on its slides is not in the search, and has its title", async () => {
    expect(await server({ 77: true }).get("video/vimeo/78")).toMatchObject({ title: "In the wiki" });
  });
});

const wikiDir = process.env.WIKI_DIR;
afterEach(() => {
  if (wikiDir === undefined) delete process.env.WIKI_DIR;
  else process.env.WIKI_DIR = wikiDir;
  __setReadonlyWikiRootsForTest(undefined);
  __resetWikiCacheForTest();
});

test("a wiki page sends its video's slides only to one who may fetch the pictures", async () => {
  const root = testTempDirSync(join(tmpdir(), "slide-video-wiki-"));
  const frames = join(root, "frames");
  mkdirSync(join(frames, "youtube", "aaaaaaaaaaa"), { recursive: true });
  writeFileSync(join(frames, "youtube", "aaaaaaaaaaa", "65.jpg"), "picture");
  writeFileSync(join(root, "Video Page.mdx"), "---\ntitle: Video Page\nurl: https://youtu.be/aaaaaaaaaaa\n---\n\nBody.\n");
  process.env.WIKI_DIR = root;
  __resetWikiCacheForTest();
  const slides = async (role?: "admin" | "user", profile: "default" | "nais" = "default") => {
    const app = new Hono();
    if (role) app.use(async (c, next) => (c.set("role" as never, role as never), await next()));
    registerWikiRoutes(app, { profile } as Parameters<typeof registerWikiRoutes>[1], undefined, frames);
    const res = await app.request("/api/wiki/page?relPath=Video%20Page.mdx");
    expect(res.status).toBe(200);
    return ((await res.json()) as { slides?: object }).slides;
  };
  expect(await slides()).toEqual({ src: "youtube", id: "aaaaaaaaaaa", seconds: [65] });
  expect(await slides("admin")).toBeDefined();
  expect(await slides("user")).toBeUndefined();
  // The read slice serves only a read-only root.
  __setReadonlyWikiRootsForTest([root]);
  expect(await slides("admin")).toBeDefined();
  expect(await slides("admin", "nais")).toBeUndefined();
});
