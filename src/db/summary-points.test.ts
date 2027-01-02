import { describe, expect, test } from "bun:test";
import type { Config } from "../config.ts";
import { replaceTestDbPool, setupTestDb } from "../test/setup-db.ts";
import { TEST_DATABASE_URL } from "../test/test-db-url.ts";
import { closeDb, getDb, initDb } from "./client.ts";
import {
  candidateSummarizedAt,
  capturePrompts,
  deleteSummaries,
  forgetSummary,
  getReadSummary,
  listReadSummaries,
  nearestOlderPoints,
  recordedSavedAt,
  storeSummaryPoints,
  touchSummary,
  type SummaryToStore,
} from "./summary-points.ts";

setupTestDb();

/** A vector of length 1 whose similarity with `vector(1)` is `similarity`. */
function vector(similarity: number): Float32Array {
  const v = new Float32Array(768);
  v[0] = similarity;
  v[1] = Math.sqrt(1 - similarity * similarity);
  return v;
}

const DAY = Date.UTC(2026, 9, 10);

function summary(docId: string, similarities: number[], over: Partial<SummaryToStore> = {}): SummaryToStore {
  return {
    collection: "youtube-summaries",
    docId,
    url: `https://example.com/${docId}`,
    copyKey: `https://example.com/${docId}`,
    author: "An author",
    day: "2026-10-10",
    savedAt: DAY,
    modifiedTime: "2026-10-10T10:00:00",
    pointsHash: `hash of ${docId}`,
    model: "a model",
    points: similarities.map((s, i) => ({ heading: `heading ${i}`, text: `${docId} point ${i}`, embedding: vector(s) })),
    ...over,
  };
}

const later = (over: Partial<SummaryToStore> = {}) => summary("new", [1], { savedAt: DAY + 1000, ...over });
const near = async (limit?: number) => (await nearestOlderPoints(later(), { limit })).get(0)?.map((p) => `${p.docId}:${p.n}`);

describe("nearestOlderPoints", () => {
  test("the nearest first, with what is said of each, and no more than the limit", async () => {
    await storeSummaryPoints(summary("a", [0.5, 0.9]));
    await storeSummaryPoints(summary("b", [0.7], { collection: "x-articles", author: null }));
    await storeSummaryPoints(later({ points: [...later().points, { heading: "", text: "other", embedding: vector(0.5) }] }));
    const found = await nearestOlderPoints(later());
    expect(found.get(0)!.map((p) => [p.docId, p.n, p.similarity.toFixed(2)])).toEqual([["a", 1, "0.90"], ["b", 0, "0.70"], ["a", 0, "0.50"]]);
    expect(found.get(0)![0]).toMatchObject({ collection: "youtube-summaries", url: "https://example.com/a", heading: "heading 1", text: "a point 1", author: "An author", savedAt: DAY });
    expect(found.get(1)![0]).toMatchObject({ docId: "a", n: 0 });
    expect(await near(2)).toEqual(["a:1", "b:0"]);
  });

  test("six when no limit is given", async () => {
    await storeSummaryPoints(summary("a", [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]));
    await storeSummaryPoints(later());
    expect(await near()).toHaveLength(6);
  });

  test("at the same distance: the newest saved, then collection, document and number, in whatever order they were stored", async () => {
    const order = ["z:0", "a:0", "a:1", "b:0", "long-ago:0"];
    const docs = [
      summary("long-ago", [0.5], { collection: "anthropic-summaries", savedAt: DAY - 1 }),
      summary("b", [0.5]),
      summary("a", [0.5, 0.5]),
      summary("z", [0.5], { collection: "x-articles" }),
    ];
    for (const d of docs) await storeSummaryPoints(d);
    await storeSummaryPoints(later());
    expect(await near()).toEqual(order);
    for (const limit of [1, 2, 3, 4]) expect(await near(limit)).toEqual(order.slice(0, limit));
    for (const d of docs.reverse()) await storeSummaryPoints(d);
    expect(await near()).toEqual(order);
    // More ties than the limit: the sort that keeps six of them is not stable.
    await storeSummaryPoints(summary("z", Array(40).fill(0.5), { collection: "x-articles" }));
    expect(await near()).toEqual([0, 1, 2, 3, 4, 5].map((n) => `z:${n}`));
  });

  test("which six of more equal ones stay does not hang on the order they are read in", async () => {
    await storeSummaryPoints(summary("a", Array(40).fill(0.5)));
    await storeSummaryPoints(later());
    await getDb()`UPDATE summary_points SET n = 100 + (n * 17) % 41 WHERE doc_id = 'a'`;
    // The index gives them in rising order; without it they come as they lie.
    try {
      await closeDb();
      initDb({ databaseUrl: `${TEST_DATABASE_URL}?enable_indexscan=off&enable_bitmapscan=off` } as Config);
      expect(await near()).toEqual([100, 101, 102, 103, 104, 105].map((n) => `a:${n}`));
    } finally {
      await replaceTestDbPool();
    }
  });

  test("only what was saved strictly earlier", async () => {
    await storeSummaryPoints(summary("before", [0.5], { savedAt: DAY + 999 }));
    await storeSummaryPoints(summary("same-time", [0.9], { savedAt: DAY + 1000 }));
    await storeSummaryPoints(summary("after", [0.9], { savedAt: DAY + 1001 }));
    await storeSummaryPoints(later());
    expect(await near()).toEqual(["before:0"]);
  });

  test("never a copy of the same video, and no url is a copy of nothing", async () => {
    await storeSummaryPoints(summary("copy", [0.9], { copyKey: "abcDEF12345" }));
    await storeSummaryPoints(summary("no-url", [0.5], { url: null, copyKey: null }));
    await storeSummaryPoints(later({ copyKey: "abcDEF12345" }));
    expect(await near()).toEqual(["no-url:0"]);
    await storeSummaryPoints(later({ url: null, copyKey: null }));
    expect(await near()).toEqual(["copy:0", "no-url:0"]);
  });

  test("never another model's vectors", async () => {
    await storeSummaryPoints(summary("old-model", [0.9], { model: "another" }));
    await storeSummaryPoints(later());
    expect(await near()).toBeUndefined();
  });
});

describe("what is stored", () => {
  test("a second store replaces the row and its points", async () => {
    await storeSummaryPoints(summary("a", [0.5, 0.6, 0.7]));
    await storeSummaryPoints(summary("a", [0.9], { savedAt: DAY + 5, pointsHash: "new", modifiedTime: "later" }));
    const [row] = await getDb()`SELECT saved_at, point_count, modified_time FROM summary_compares`;
    expect(row).toEqual({ saved_at: new Date(DAY + 5), point_count: 1, modified_time: "later" });
    expect((await getDb()`SELECT count(*)::int AS n FROM summary_points`)[0]!.n).toBe(1);
    expect(await getReadSummary({ collection: "youtube-summaries", docId: "a" })).toEqual({ url: "https://example.com/a", savedAt: DAY + 5, pointsHash: "new", model: "a model" });
  });

  test("a touch moves what huginn says and no point", async () => {
    await storeSummaryPoints(summary("a", [0.5]));
    const before = await getDb()`SELECT xmin::text, n FROM summary_points`;
    await touchSummary({ ...summary("a", []), modifiedTime: "later", author: "Another" });
    expect([...(await getDb()`SELECT xmin::text, n FROM summary_points`)]).toEqual([...before]);
    expect(await listReadSummaries()).toEqual([
      { collection: "youtube-summaries", docId: "a", modifiedTime: "later", model: "a model" },
    ]);
  });

  test("a delete takes the points too, and only the documents named", async () => {
    await storeSummaryPoints(summary("a", [0.5]));
    await storeSummaryPoints(summary("a", [0.5], { collection: "x-articles" }));
    await storeSummaryPoints(summary("b", [0.5]));
    expect(await deleteSummaries([])).toBe(0);
    expect(await deleteSummaries([{ collection: "youtube-summaries", docId: "a" }, { collection: "x-articles", docId: "b" }])).toBe(1);
    const left = await getDb()`SELECT collection, doc_id FROM summary_points ORDER BY doc_id`;
    expect(left.map((r) => `${r.collection}/${r.doc_id}`)).toEqual(["x-articles/a", "youtube-summaries/b"]);
  });
});

describe("when something was saved", () => {
  test("written down with the row: kept by a second store and a removal, gone with a delete, and not there when the store fails", async () => {
    const a = summary("a", [0.5]), b = summary("b", [0.5]);
    const others = [b, { ...a, docId: "article", collection: "x-articles" }, { ...a, docId: "later", day: "2026-10-20", savedAt: DAY + 9 }];
    await expect(storeSummaryPoints({ ...a, points: [{ heading: "", text: "", embedding: new Float32Array(3) }] })).rejects.toThrow();
    expect(await recordedSavedAt(a)).toBeNull();
    for (const s of [a, ...others, { ...a, savedAt: DAY + 5 }]) await storeSummaryPoints(s);
    await touchSummary({ ...a, savedAt: DAY + 5 });
    expect(await recordedSavedAt(a)).toBe(DAY);
    await storeSummaryPoints(a);
    await deleteSummaries([a]);
    expect(await recordedSavedAt(a)).toBe(DAY);
    await storeSummaryPoints(a);
    await forgetSummary(a);
    expect(await recordedSavedAt(a)).toBeNull();
    for (const s of others) expect(await recordedSavedAt(s)).toBe(s.savedAt);
    expect((await listReadSummaries()).map((r) => r.docId).sort()).toEqual(["article", "b", "later"]);
  });

  test("every capture prompt with a url, the earliest first, and no chat's", async () => {
    const add = (kind: string, url: string | null, at: number) =>
      getDb()`INSERT INTO prompt_snapshots (trace_id, system_prompt, user_prompt, kind, source_url, created_at)
              VALUES (${crypto.randomUUID()}, '', '', ${kind}, ${url}, ${new Date(at)})`;
    await add("capture", "https://example.com/a", DAY + 9);
    await add("capture", "https://example.com/a", DAY);
    await add("capture", null, DAY - 9);
    await add("chat", "https://example.com/a", DAY - 9);
    expect(await capturePrompts()).toEqual([DAY, DAY + 9].map((at) => ({ url: "https://example.com/a", at })));
  });

  test("the candidate that became the document, once it is summarized", async () => {
    const add = (url: string, status: string, docId: string | null) =>
      getDb()`INSERT INTO summary_candidates (source, url, title, score, status, doc_id, updated_at)
              VALUES ('anthropic', ${url}, 't', 1, ${status}, ${docId}, ${new Date(DAY)})`;
    await add("u1", "summarized", "ai/a.md");
    await add("u2", "error", "ai/b.md");
    expect(await candidateSummarizedAt("ai/a.md")).toBe(DAY);
    expect(await candidateSummarizedAt("ai/b.md")).toBeNull();
    expect(await candidateSummarizedAt("ai/c.md")).toBeNull();
  });
});
