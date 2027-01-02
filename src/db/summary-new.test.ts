import { describe, expect, test } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "./client.ts";
import { getSummaryNew, listSummaryNewCounts } from "./summary-new.ts";

setupTestDb();

const COLLECTION = "youtube-summaries";
const COMPARED = new Date("2026-12-30T10:00:00Z");

async function put(docId: string, state: string, more: { url?: string | null; nextTry?: string; savedAt?: string } = {}): Promise<void> {
  const done = state === "done";
  await getDb()`
    INSERT INTO summary_compares (collection, doc_id, url, saved_at, modified_time, points_hash, point_count, model, compare_next_at,
      compare_state, compared_at, points_counted, points_had, points_part)
    VALUES (${COLLECTION}, ${docId}, ${more.url === undefined ? `https://example.com/${docId}` : more.url}, ${more.savedAt ?? "2026-10-01"}, 'm', 'h', 1, 'a model',
      ${more.nextTry ?? null}, ${state}, ${done ? COMPARED : null}, ${done ? 3 : null}, ${done ? 1 : null}, ${done ? 1 : null})`;
}

async function point(docId: string, n: number, verdict: string | null, older?: { docId: string; url: string | null }): Promise<void> {
  const o = older ?? null;
  await getDb()`
    INSERT INTO summary_points (collection, doc_id, n, heading, text, embedding, verdict, news, older_collection, older_doc_id, older_url, older_heading, older_text, older_author, older_day)
    VALUES (${COLLECTION}, ${docId}, ${n}, 'Heading', ${`point ${n}`}, array_fill(0.1, ARRAY[768])::halfvec, ${verdict}, ${verdict === "part" ? ["two words"] : null},
      ${o && COLLECTION}, ${o && o.docId}, ${o && o.url}, ${o && "h"}, ${o && "the older text"}, ${o && "An author"}, ${o && "2026-10-21"})`;
}

const SINCE = "2026-12-18";
const of = (docId: string) => getSummaryNew({ collection: COLLECTION, docId }, SINCE);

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
    const { pointsHash, comparison } = (await of("new.md"))!;
    expect(pointsHash).toBe("h");
    expect(comparison).toMatchObject({ counted: 3, had: 1, part: 1, comparedAt: COMPARED.getTime() });
    expect(comparison!.points.map((p) => [p.n, p.verdict, p.news, p.older?.docId, p.older?.savedAs])).toEqual([
      [0, "had", [], "moved/old.md", "old.md"],
      [1, "part", ["two words"], "no-url.md", "no-url.md"],
      [2, "had", [], null, "gone.md"],
      [3, null, [], undefined, undefined],
    ]);
    expect(comparison!.points[0]!.older).toEqual({ collection: COLLECTION, docId: "moved/old.md", savedAs: "old.md", text: "the older text", author: "An author", day: "2026-10-21" });
  });

  test("without a finished one: whether the job is to compare it", async () => {
    await put("waits.md", "waiting", { savedAt: "2026-12-20" });
    await put("failed.md", "failed", { savedAt: "2026-12-20", nextTry: "2026-12-21" });
    await put("given up.md", "failed", { savedAt: "2026-12-20" });
    // 23:30 in Norway on the day before, and 00:30 on the day itself.
    await put("before.md", "waiting", { savedAt: "2026-12-17T22:30:00Z" });
    await put("first.md", "waiting", { savedAt: "2026-12-17T23:30:00Z" });
    const state = async (docId: string) => {
      const row = await of(docId);
      expect(row?.comparison ?? null).toBeNull();
      return row && [row.byJob, row.isDue];
    };
    expect(await state("never read.md")).toBeNull();
    expect(await state("waits.md")).toEqual([true, true]);
    expect(await state("failed.md")).toEqual([true, true]);
    expect(await state("given up.md")).toEqual([true, false]);
    expect(await state("before.md")).toEqual([false, true]);
    expect(await state("first.md")).toEqual([true, true]);
  });

  test("a summary that is read again while it is looked up is never given without its verdicts", async () => {
    await put("a.md", "done");
    await point("a.md", 0, "had");
    const sql = getDb();
    let asked!: ReturnType<typeof of>;
    await sql.begin(async (tx) => {
      await tx`LOCK TABLE summary_points IN ACCESS EXCLUSIVE MODE`;
      asked = of("a.md");
      const waits = async () => (await sql`SELECT 1 FROM pg_locks WHERE relation = 'summary_points'::regclass AND NOT granted`).length > 0;
      while (!(await waits())) await Bun.sleep(5);
      await tx`UPDATE summary_points SET verdict = NULL`;
      await tx`UPDATE summary_compares SET compare_state = 'waiting'`;
    });
    expect((await asked)!.comparison?.points.map((p) => p.verdict) ?? "none").toBe("none");
  });
});
