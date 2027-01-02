import { expect, test } from "bun:test";
import { Hono } from "hono";
import { pointsOf } from "../../summaries/compare/points.ts";
import { pointsHashOf } from "../../summaries/compare/read.ts";
import { defaultDeps, registerSummariesNewRoutes, type SummariesNewDeps } from "./summaries-new.ts";

const COUNTS = { counted: 17, had: 3, part: 11, comparedAt: 1 };
const OLDER = { collection: "x-articles", docId: "ai/Here now.md", savedAs: "ai/Then.md", text: "older", author: null, day: "2026-10-21" };
const ROW = { pointsHash: "this text", byJob: true, isDue: false };
const POINT = { n: 0, heading: "", text: "a point", verdict: "had" as const, news: [], older: OLDER };

function get(path: string, deps: Partial<SummariesNewDeps> = {}) {
  const app = new Hono();
  registerSummariesNewRoutes(app, "http://127.0.0.1:1", {
    isOn: () => true,
    list: async () => [{ collection: "youtube-summaries", docId: "a.md", ...COUNTS }, { collection: "not-shown-here", docId: "b.md", ...COUNTS }],
    doc: async () => ({ ...ROW, comparison: { ...COUNTS, points: [POINT] } }),
    hashNow: async () => "this text",
    ...deps,
  });
  return app.request(path);
}
const DOC = "/api/summaries/new/doc?source=youtube&docId=ai%2FA.md";
const never = () => { throw new Error("asked while it is off"); };

test("the list names the source, and leaves out a collection the page does not show", async () => {
  expect(await (await get("/api/summaries/new")).json()).toEqual({ summaries: [{ source: "youtube", docId: "a.md", ...COUNTS }] });
});

test("off: both are empty, and the database is not asked", async () => {
  const off = { isOn: () => false, list: never, doc: never, hashNow: never };
  expect(await (await get("/api/summaries/new", off)).json()).toEqual({ summaries: [] });
  expect(await (await get(DOC, off)).json()).toEqual({ waiting: false, comparison: null });
});

test("one summary: each older point with its source, its title and where it is now", async () => {
  const asked: unknown[] = [];
  const res = await get(DOC, {
    doc: async (key) => {
      asked.push(key);
      const gone = { ...OLDER, docId: null };
      const elsewhere = { ...OLDER, collection: "not-shown-here" };
      return { ...ROW, comparison: { ...COUNTS, points: [POINT, { ...POINT, older: gone }, { ...POINT, older: elsewhere }, { ...POINT, older: null }] } };
    },
  });
  const { waiting, comparison } = (await res.json()) as { waiting: boolean; comparison: { points: { older: unknown }[] } };
  expect(waiting).toBe(false);
  expect(asked).toEqual([{ collection: "youtube-summaries", docId: "ai/A.md" }]);
  const shown = { source: "x-article", sourceName: "X", docId: "ai/Here now.md", title: "Here now", text: "older", author: null, day: "2026-10-21" };
  expect(comparison.points.map((p) => p.older)).toEqual([
    shown,
    { ...shown, docId: null, title: "Then" },
    { ...shown, source: null, sourceName: "not-shown-here", docId: null },
    null,
  ]);
});

test("a comparison of an earlier text is not given, and waits for the job only where the job compares", async () => {
  const comparison = { ...COUNTS, points: [POINT] };
  const waits = async (row: Partial<NonNullable<Awaited<ReturnType<SummariesNewDeps["doc"]>>>> | null, now = "this text") => {
    const res = await get(DOC, { doc: async () => row && { ...ROW, comparison: null, ...row }, hashNow: async () => now });
    const answer = (await res.json()) as { waiting: boolean; comparison: unknown };
    expect(answer.comparison).toBeNull();
    return answer.waiting;
  };
  expect(await waits({ comparison }, "another text")).toBe(true);
  expect(await waits({ comparison, byJob: false }, "another text")).toBe(false);
  expect(await waits({ isDue: true })).toBe(true);
  expect(await waits({ isDue: true, byJob: false })).toBe(false);
  // Given up, and then made again: the job starts afresh with the new text.
  expect(await waits({})).toBe(false);
  expect(await waits({}, "another text")).toBe(true);
  expect(await waits(null)).toBe(true);
});

test("the text is read from huginn as the job reads it; without an answer nothing is given", async () => {
  const text = "- The harbour pump needs a new seal before the winter comes\n- Short\n";
  let raw: string | null = `---\nauthor: A\n---\n\n${text}`;
  const huginn = Bun.serve({
    port: 0,
    fetch: (req) => {
      const { pathname, search } = new URL(req.url);
      if (raw === null || `${pathname}${search}` !== "/api/document/youtube-summaries/ai/A.md?raw=1") return new Response("", { status: 500 });
      return new Response(raw, { headers: { "content-type": "text/markdown" } });
    },
  });
  const ask = async () => {
    const app = new Hono();
    const url = `http://127.0.0.1:${huginn.port}`;
    registerSummariesNewRoutes(app, url, {
      ...defaultDeps(url),
      isOn: () => true,
      doc: async () => ({ ...ROW, pointsHash: pointsHashOf(pointsOf(text)), comparison: { ...COUNTS, points: [POINT] } }),
    });
    return (await (await app.request(DOC)).json()) as { waiting: boolean; comparison: unknown; error?: string };
  };
  try {
    expect((await ask()).comparison).toMatchObject(COUNTS);
    raw += "- And one line more, which nobody has compared with anything\n";
    expect(await ask()).toEqual({ waiting: true, comparison: null });
    raw = null;
    expect(await ask()).toEqual({ waiting: false, comparison: null, error: "What is new could not be read." });
  } finally {
    huginn.stop(true);
  }
});

test("a failed lookup answers 200 with an error that holds none of its text", async () => {
  const broken = async () => { throw new Error("secret of the database"); };
  for (const [path, empty] of [["/api/summaries/new", { summaries: [] }], [DOC, { waiting: false, comparison: null }]] as const) {
    const res = await get(path, { list: broken, doc: broken });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...empty, error: "What is new could not be read." });
  }
});

test("a request that names no summary is refused", async () => {
  for (const q of ["", "?source=youtube", "?source=nobody&docId=a.md", "?source=youtube&docId=..%2Fa.md"]) {
    expect((await get(`/api/summaries/new/doc${q}`)).status).toBe(400);
  }
});
