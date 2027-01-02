import { describe, expect, test } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "./client.ts";
import { getSummaryNew, listSummaryNewCounts } from "./summary-new.ts";

setupTestDb();

const COLLECTION = "youtube-summaries";
const COMPARED = new Date("2026-12-30T10:00:00Z");

async function put(docId: string, state: string, more: { url?: string | null; readAt?: Date; savedAt?: string } = {}): Promise<void> {
  const done = state === "done";
  await getDb()`
    INSERT INTO summary_compares (collection, doc_id, url, saved_at, modified_time, points_hash, point_count, model, read_at,
      compare_state, compared_at, points_counted, points_had, points_part)
    VALUES (${COLLECTION}, ${docId}, ${more.url === undefined ? `https://example.com/${docId}` : more.url}, ${more.savedAt ?? "2026-10-01"}, 'm', 'h', 1, 'a model',
      ${more.readAt ?? new Date()}, ${state}, ${done ? COMPARED : null}, ${done ? 3 : null}, ${done ? 1 : null}, ${done ? 1 : null})`;
}

async function point(docId: string, n: number, verdict: string | null, older?: { docId: string; url: string | null }): Promise<void> {
  const o = older ?? null;
  await getDb()`
    INSERT INTO summary_points (collection, doc_id, n, heading, text, embedding, verdict, news, older_collection, older_doc_id, older_url, older_heading, older_text, older_author, older_day)
    VALUES (${COLLECTION}, ${docId}, ${n}, 'Heading', ${`point ${n}`}, array_fill(0.1, ARRAY[768])::halfvec, ${verdict}, ${verdict === "part" ? ["two words"] : null},
      ${o && COLLECTION}, ${o && o.docId}, ${o && o.url}, ${o && "h"}, ${o && "the older text"}, ${o && "An author"}, ${o && "2026-10-21"})`;
}

describe("what is new in a summary", () => {
  test("only finished comparisons are listed", async () => {
    await put("a.md", "done");
    await put("b.md", "waiting");
    await put("c.md", "failed");
    expect(await listSummaryNewCounts()).toEqual([{ collection: COLLECTION, docId: "a.md", counted: 3, had: 1, part: 1, comparedAt: COMPARED.getTime() }]);
  });

  test("the points in order, each older page found by its url where it is now", async () => {
    await put("new.md", "done");
    await put("moved/old.md", "waiting", { url: "https://example.com/old" });
    await put("old.md", "waiting", { url: "https://example.com/another-page" });
    await put("no-url.md", "waiting", { url: null });
    await point("new.md", 3, null);
    await point("new.md", 0, "had", { docId: "old.md", url: "https://example.com/old" });
    await point("new.md", 1, "part", { docId: "no-url.md", url: null });
    await point("new.md", 2, "had", { docId: "gone.md", url: "https://example.com/gone" });
    const { waiting, comparison } = await getSummaryNew({ collection: COLLECTION, docId: "new.md" });
    expect(waiting).toBe(false);
    expect(comparison).toMatchObject({ counted: 3, had: 1, part: 1, comparedAt: COMPARED.getTime() });
    expect(comparison!.points.map((p) => [p.n, p.verdict, p.news, p.older?.docId, p.older?.savedAs])).toEqual([
      [0, "had", [], "moved/old.md", "old.md"],
      [1, "part", ["two words"], "no-url.md", "no-url.md"],
      [2, "had", [], null, "gone.md"],
      [3, null, [], undefined, undefined],
    ]);
    expect(comparison!.points[0]!.older).toEqual({ collection: COLLECTION, docId: "moved/old.md", savedAs: "old.md", text: "the older text", author: "An author", day: "2026-10-21" });
  });

  test("without a finished one: on its way when the summary is not read yet, or was read in the last day", async () => {
    const of = (docId: string) => getSummaryNew({ collection: COLLECTION, docId });
    await put("fresh.md", "waiting");
    await put("long ago.md", "waiting", { readAt: new Date(Date.now() - 2 * 86_400_000) });
    expect(await of("never read.md")).toEqual({ waiting: true, comparison: null });
    expect(await of("fresh.md")).toEqual({ waiting: true, comparison: null });
    expect(await of("long ago.md")).toEqual({ waiting: false, comparison: null });
  });
});
