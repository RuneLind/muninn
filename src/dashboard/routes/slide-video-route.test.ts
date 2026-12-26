import { expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../config.ts";
import { buildSlideIndex } from "../../summaries/slide-search.ts";
import type { SlideVideoDeps } from "../../summaries/slide-video.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { registerSlideVideoRoute } from "./slide-video-route.ts";

const HOSTILE = `<img src=x onerror="alert(1)">`;
const huginn = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (asked.push(new URL(req.url).pathname), Response.json({ text: "", metadata: { author: HOSTILE, duration_sec: 90 } })) });
const asked: string[] = [];

function setup(docId: string | null, url = "https://vimeo.com/77/abcdef1234") {
  const framesRoot = testTempDirSync(join(tmpdir(), "slide-video-route-"));
  mkdirSync(join(framesRoot, "vimeo", "77"), { recursive: true });
  writeFileSync(join(framesRoot, "vimeo", "77", "5.jpg"), "picture");
  mkdirSync(join(framesRoot, "vimeo", "78"));
  const app = new Hono();
  const known = docId === null ? new Map() : new Map([["vimeo/77", { title: HOSTILE, author: null, date: null, category: null, url, docId }]]);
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

test("a video nobody knows more of is named by where it is from", async () => {
  expect(await (await setup(null)("vimeo/77")).json()).toMatchObject({ title: "Video from Vimeo", length: null, slides: [{ url: "https://vimeo.com/77#t=5s" }] });
  expect(asked).toEqual([]);
});

test("a document's id cannot lead anywhere else", async () => {
  expect((await setup("../../secret")("vimeo/77")).status).toBe(200);
  expect(asked).toEqual([]);
});

test("404 for a video without slides, an unknown one, another source and what is no id", async () => {
  const get = setup(null);
  for (const path of ["vimeo/78", "vimeo/79", "youtube/77", "tiktok/77", "vimeo/..%2F77", "vimeo/77x", "vimeo/"]) expect((await get(path)).status, path).toBe(404);
});
