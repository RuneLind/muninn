/**
 * The retention deletes run in batches, each its own transaction, so a large
 * backlog converges across runs. The statements' own time bound is
 * `retention-statement-timeout.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { holdRowLock, within } from "../test/held-lock.ts";
import { getDb } from "./client.ts";
import { deleteInBatches } from "./batched-delete.ts";
import { cleanupOldTraces } from "./traces.ts";
import { cleanupOldSnapshots } from "./prompt-snapshots.ts";
import { cleanupThreadCitations } from "./research-citations.ts";
import { cleanupOldJiraDrafts, cleanupOldMessageActivity, cleanupOldMessages } from "./chat-text-retention.ts";

setupTestDb();

const OPT = { statementTimeoutMs: 300 };

// ── Batched deletes: a large backlog converges across runs ────────────────
// One unbatched DELETE over a backlog that outlives the statement timeout rolls
// back whole, and the next hourly run fails the same way. Each batch is its
// own statement and its own commit, so a timed-out batch keeps the earlier ones.

const OLD_DAYS = 30;
type BacklogTable = "traces" | "prompt_snapshots" | "research_citations" | "messages" | "activity_log" | "jira_drafts";

/** `n` rows older than every window, then one fresh row. Inserted oldest first, or
 *  with `youngestFirst` newest-old first, so heap order and age order differ.
 *  Returns the old ids in AGE order either way. */
async function seedBacklog(
  table: BacklogTable,
  n: number,
  { youngestFirst = false } = {},
): Promise<string[]> {
  const sql = getDb();
  const ids: string[] = [];
  for (let i = 0; i <= n; i++) {
    const fresh = i === n;
    // Old rows one minute apart.
    const mins = youngestFirst ? n - i : i;
    const age = fresh ? sql`NOW()` : sql`NOW() - make_interval(days => ${OLD_DAYS}) + make_interval(mins => ${mins})`;
    let row;
    if (table === "traces") {
      [row] = await sql`INSERT INTO traces (trace_id, name, created_at) VALUES (gen_random_uuid(), 'span', ${age}) RETURNING id`;
    } else if (table === "prompt_snapshots") {
      [row] = await sql`
        INSERT INTO prompt_snapshots (trace_id, system_prompt, user_prompt, created_at)
        VALUES (gen_random_uuid(), 's', 'u', ${age}) RETURNING id`;
    } else if (table === "messages") {
      [row] = await sql`INSERT INTO messages (user_id, role, content, created_at) VALUES ('u', 'user', 'm', ${age}) RETURNING id`;
    } else if (table === "activity_log") {
      [row] = await sql`INSERT INTO activity_log (type, text, created_at) VALUES ('message_in', 'm', ${age}) RETURNING id`;
    } else if (table === "jira_drafts") {
      [row] = await sql`
        INSERT INTO jira_drafts (bot_name, template, depth, notes, created_at)
        VALUES ('b', 'task', 'full', 'n', ${age}) RETURNING id`;
    } else {
      [row] = await sql`
        INSERT INTO research_citations (doc_id, collection, cited, thread_id, created_at)
        VALUES ('d', 'c', false, gen_random_uuid(), ${age}) RETURNING id`;
    }
    if (!fresh) ids.push(row!.id);
  }
  return youngestFirst ? ids.reverse() : ids;
}

async function remainingIds(table: string): Promise<string[]> {
  const rows = await getDb().unsafe(`SELECT id FROM ${table} ORDER BY created_at`);
  return rows.map((r) => r.id as string);
}

type BatchOpts = { statementTimeoutMs?: number; batchSize?: number; maxBatches?: number; shouldStop?: () => boolean };
const DELETES: Array<[string, BacklogTable, (o: BatchOpts) => Promise<number>]> = [
  ["cleanupOldTraces", "traces", (o) => cleanupOldTraces(7, o as never)],
  ["cleanupOldSnapshots", "prompt_snapshots", (o) => cleanupOldSnapshots({ chatDays: 3, captureDays: 3 }, o as never)],
  ["cleanupThreadCitations", "research_citations", (o) => cleanupThreadCitations(7, o as never)],
  ["cleanupOldMessages", "messages", (o) => cleanupOldMessages(7, o as never)],
  ["cleanupOldMessageActivity", "activity_log", (o) => cleanupOldMessageActivity(7, o as never)],
  ["cleanupOldJiraDrafts", "jira_drafts", (o) => cleanupOldJiraDrafts(7, o as never)],
];

describe("retention deletes run in batches", () => {
  for (const opts of [{}, OPT]) {
    test(`a batch's statements share one transaction (${JSON.stringify(opts)})`, async () => {
      const ids: string[] = [];
      await deleteInBatches(opts, async (sql) => {
        for (let i = 0; i < 2; i++) ids.push((await sql`SELECT pg_current_xact_id()::text AS id`)[0]!.id as string);
        return { count: 0 };
      });
      expect(ids[0]).toBe(ids[1]!);
    });
  }

  for (const [fn, table, del] of DELETES) {
    test(`${fn}: a backlog larger than one batch is deleted across batches, and the fresh row stays`, async () => {
      await seedBacklog(table, 5);
      const fresh = (await remainingIds(table)).at(-1);
      expect(await del({ ...OPT, batchSize: 2 })).toBe(5);
      expect(await remainingIds(table)).toEqual([fresh!]);
    });

    test(`${fn}: a batch that times out leaves the earlier batches committed`, async () => {
      const ids = await seedBacklog(table, 6);
      // Batches of 2, oldest first: the third batch reaches the locked fifth row.
      const lock = await holdRowLock(table, ids[4]!);
      let outcome: Awaited<ReturnType<typeof within>>;
      try {
        outcome = await within(del({ ...OPT, batchSize: 2 }), 3_000);
      } finally {
        await lock.release();
      }
      expect(outcome.state).toBe("rejected");
      expect(String((outcome.error as Error)?.message)).toContain("statement timeout");
      const left = await remainingIds(table);
      expect(left.slice(0, 2), "only the rows from the timed-out batch on are left").toEqual([ids[4]!, ids[5]!]);
      expect(left).toHaveLength(3);
      expect((outcome.error as { deleted?: number }).deleted, "rows the committed batches deleted").toBe(4);
    });

    test(`${fn}: the per-run batch cap stops the run, and the next run carries on`, async () => {
      await seedBacklog(table, 5);
      expect(await del({ ...OPT, batchSize: 2, maxBatches: 2 })).toBe(4);
      expect(await remainingIds(table)).toHaveLength(2);
      expect(await del({ ...OPT, batchSize: 2, maxBatches: 2 })).toBe(1);
      expect(await remainingIds(table)).toHaveLength(1);
    });

    test(`${fn}: batches go oldest first, whatever the insertion order`, async () => {
      const ids = await seedBacklog(table, 6, { youngestFirst: true });
      expect(await del({ ...OPT, batchSize: 2, maxBatches: 1 })).toBe(2);
      const left = new Set(await remainingIds(table));
      expect(left.has(ids[0]!) || left.has(ids[1]!), "the two oldest rows go first").toBe(false);
      expect(left.size).toBe(5);
    });

    test(`${fn}: the stop flag ends the run between batches`, async () => {
      await seedBacklog(table, 6);
      let checks = 0;
      expect(await del({ ...OPT, batchSize: 2, shouldStop: () => checks++ >= 1 })).toBe(2);
      expect(await remainingIds(table)).toHaveLength(5);
    });
  }
});

describe("deleteInBatches: the loop", () => {
  test("a short batch ends the run: no empty batches after it", async () => {
    for (const [counts, expected] of [
      [[2, 2, 1], 3],
      [[2, 2, 0], 3],
      [[1], 1],
    ] as const) {
      let calls = 0;
      const total = await deleteInBatches({ batchSize: 2 }, async () => ({ count: counts[calls++] ?? 0 }));
      expect(calls, `batches issued for ${counts.join(",")}`).toBe(expected);
      expect(total).toBe(counts.reduce((a: number, b: number) => a + b, 0));
    }
  });

  for (const maxBatches of [0, -1, Number.NaN, 1.5, Number.POSITIVE_INFINITY]) {
    test(`maxBatches ${maxBatches} is refused before any batch`, async () => {
      let calls = 0;
      await expect(deleteInBatches({ maxBatches }, async () => ({ count: calls++ }))).rejects.toThrow(/maxBatches/);
      expect(calls).toBe(0);
    });
  }
});
