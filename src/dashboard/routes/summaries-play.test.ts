import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { StoredPlay } from "../../db/summary-places.ts";
import type { PlayAnswer } from "../../summaries/compare/play-parts.ts";
import { pointsOf } from "../../summaries/compare/points.ts";
import { pointsHashOf } from "../../summaries/compare/read.ts";
import { registerSummariesPlayRoutes, type SummariesPlayDeps } from "./summaries-play.ts";

const TEXT = "- The harbour pump needs a new seal before the winter comes\n";
const file = (head: string, text = TEXT) => `---\n${head}\n---\n\n${text}\n## Transcript\n\n### [00:00:00]\n\nwords\n`;
const STORED: StoredPlay = {
  url: "https://youtu.be/abcdefghijk", pointsHash: pointsHashOf(pointsOf(TEXT)), isPlaced: true, isDue: false, byJob: true,
  points: [{ n: 0, verdict: "new", from: 80, to: 95 }, { n: 2, verdict: "had", from: 10, to: 20 }],
};
const PLAY = "/api/summaries/new/play?source=youtube&docId=ai%2FA.md";
const NOTHING = { waiting: false, play: null };
const never = () => { throw new Error("asked while it is off"); };

async function get(path: string, deps: Partial<SummariesPlayDeps> = {}, stored: Partial<StoredPlay> = {}) {
  const app = new Hono();
  registerSummariesPlayRoutes(app, "http://127.0.0.1:1", { isOn: () => true, stored: async () => ({ ...STORED, ...stored }), readFile: async () => file("duration_sec: 90"), ...deps });
  const res = await app.request(path);
  return { status: res.status, body: (await res.json()) as PlayAnswer };
}

test("the video, its length, the parts to play and each point's time", async () => {
  const asked: unknown[] = [];
  const r = await get(PLAY, { stored: async (...args) => (asked.push(args), STORED) });
  expect(asked).toEqual([[{ collection: "youtube-summaries", docId: "ai/A.md" }, "2026-12-18"]]);
  expect(r.body).toEqual({
    waiting: false,
    play: { videoId: "abcdefghijk", seconds: 90, kind: "new", parts: [{ from: 80, to: 90 }], partSeconds: 10, points: STORED.points },
  });
});

test("a document that does not say how long the video is: to the end of the last place", async () => {
  expect((await get(PLAY, { readFile: async () => file("author: A") })).body.play).toMatchObject({ seconds: 95, parts: [{ from: 80, to: 95 }] });
});

test("off, or not from YouTube: nothing, and nobody is asked", async () => {
  expect((await get(PLAY, { isOn: () => false, stored: never, readFile: never })).body).toEqual(NOTHING);
  expect((await get(PLAY.replace("youtube", "vimeo"), { stored: never, readFile: never })).body).toEqual(NOTHING);
});

test("not finished: it waits only where the job has it before it", async () => {
  const due = { isPlaced: false, isDue: true };
  expect((await get(PLAY, { readFile: never }, due)).body).toEqual({ waiting: true, play: null });
  expect((await get(PLAY, { readFile: never }, { ...due, byJob: false })).body).toEqual(NOTHING);
  expect((await get(PLAY, { stored: async () => null })).body).toEqual({ waiting: true, play: null });
  // Given up, or without a transcript.
  expect((await get(PLAY, {}, { isPlaced: false, points: [] })).body).toEqual(NOTHING);
});

test("another text stands there now: its places are not given", async () => {
  const readFile = async () => file("duration_sec: 90", "- Another point than the one that was compared with the older ones\n");
  expect((await get(PLAY, { readFile })).body).toEqual({ waiting: true, play: null });
  expect((await get(PLAY, { readFile }, { byJob: false })).body).toEqual(NOTHING);
  expect((await get(PLAY, { readFile }, { isPlaced: false, points: [] })).body).toEqual({ waiting: true, play: null });
});

test("no point has a place: nothing to play", async () => {
  expect((await get(PLAY, {}, { points: [] })).body).toEqual(NOTHING);
});

test("a failed lookup answers 200 with an error that holds none of its text", async () => {
  const error = "What to play could not be read.";
  for (const deps of [{ stored: async () => { throw new Error("secret of the database"); } }, { readFile: async () => null }]) {
    expect(await get(PLAY, deps)).toEqual({ status: 200, body: { ...NOTHING, error } });
  }
});

test("a request that names no summary is refused", async () => {
  for (const q of ["", "?source=youtube", "?source=nobody&docId=a.md", "?source=youtube&docId=..%2Fa.md"]) {
    expect((await get(`/api/summaries/new/play${q}`)).status).toBe(400);
  }
});
