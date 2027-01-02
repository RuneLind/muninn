import { expect, test } from "bun:test";
import { Hono } from "hono";
import { registerSummariesNewRoutes, type SummariesNewDeps } from "./summaries-new.ts";

const COUNTS = { counted: 17, had: 3, part: 11, comparedAt: 1 };
const OLDER = { collection: "x-articles", docId: "ai/Here now.md", savedAs: "ai/Then.md", text: "older", author: null, day: "2026-10-21" };
const POINT = { n: 0, heading: "", text: "a point", verdict: "had" as const, news: [], older: OLDER };

function get(path: string, deps: Partial<SummariesNewDeps> = {}) {
  const app = new Hono();
  registerSummariesNewRoutes(app, {
    isOn: () => true,
    list: async () => [{ collection: "youtube-summaries", docId: "a.md", ...COUNTS }, { collection: "not-shown-here", docId: "b.md", ...COUNTS }],
    doc: async () => ({ waiting: false, comparison: { ...COUNTS, points: [POINT] } }),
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
  const off = { isOn: () => false, list: never, doc: never };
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
      return { waiting: false, comparison: { ...COUNTS, points: [POINT, { ...POINT, older: gone }, { ...POINT, older: elsewhere }, { ...POINT, older: null }] } };
    },
  });
  const { comparison } = (await res.json()) as { comparison: { points: { older: unknown }[] } };
  expect(asked).toEqual([{ collection: "youtube-summaries", docId: "ai/A.md" }]);
  const shown = { source: "x-article", sourceName: "X", docId: "ai/Here now.md", title: "Here now", text: "older", author: null, day: "2026-10-21" };
  expect(comparison.points.map((p) => p.older)).toEqual([
    shown,
    { ...shown, docId: null, title: "Then" },
    { ...shown, source: null, sourceName: "not-shown-here", docId: null },
    null,
  ]);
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
