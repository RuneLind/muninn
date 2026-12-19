/**
 * The retention cleanup's statements are bounded IN POSTGRES, not in JS: a
 * DELETE blocked on a table lock must give its pooled connection back. A JS
 * race only dropped the promise, the backend kept waiting, and five abandoned
 * runs starved the 5-connection pool (measured against a held ACCESS EXCLUSIVE
 * lock). Each test holds a real lock on a second connection.
 */
import { describe, expect, test } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { holdLock, within } from "../test/held-lock.ts";
import { TEST_DATABASE_URL } from "../test/test-db-url.ts";
import { openPostgres } from "../../db/postgres-connection.ts";
import { closeDb, getDb, initDb } from "./client.ts";
import { withStatementTimeout } from "./statement-timeout.ts";
import { cleanupOldTraces } from "./traces.ts";
import { cleanupOldSnapshots } from "./prompt-snapshots.ts";
import { cleanupThreadCitations } from "./research-citations.ts";
import { cleanupOldJiraDrafts, cleanupOldMessageActivity, cleanupOldMessages } from "./chat-text-retention.ts";
import { clearOldSearchQuestions, harvestSearchSignals } from "./search-signals.ts";
import { startRetentionCleanup, stopRetentionCleanup } from "../scheduler/retention-cleanup.ts";

setupTestDb();

async function lockWaiters(sql = getDb()): Promise<number> {
  const [row] = await sql`
    SELECT count(*)::int AS n FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  return row!.n;
}

async function selectOneMs(): Promise<number> {
  const t0 = performance.now();
  await getDb()`SELECT 1`;
  return performance.now() - t0;
}

// The CASES below wait it out: their lock is not released in time.
const OPT = { statementTimeoutMs: 100 };

const CASES: Array<[string, string, () => Promise<number>]> = [
  ["cleanupOldTraces", "traces", () => cleanupOldTraces(7, OPT)],
  ["cleanupOldSnapshots", "prompt_snapshots", () => cleanupOldSnapshots({ chatDays: 3, captureDays: 90 }, OPT)],
  ["cleanupThreadCitations", "research_citations", () => cleanupThreadCitations(7, OPT)],
  ["harvestSearchSignals", "search_signals", () => harvestSearchSignals(OPT)],
  ["clearOldSearchQuestions", "search_signals", () => clearOldSearchQuestions(90, OPT)],
  ["cleanupOldMessages", "messages", () => cleanupOldMessages(7, OPT)],
  ["cleanupOldMessageActivity", "activity_log", () => cleanupOldMessageActivity(7, OPT)],
  ["cleanupOldJiraDrafts", "jira_drafts", () => cleanupOldJiraDrafts(7, OPT)],
];

describe("retention statements against a held table lock", () => {
  for (const [fn, table, call] of CASES) {
    test(`${fn} rejects with a statement timeout and frees its backend (lock on ${table})`, async () => {
      const lock = await holdLock(table);
      let pending: Promise<number> | undefined;
      try {
        pending = call();
        const outcome = await within(pending, 2_000);
        expect(outcome.state, `${fn} must give up on the lock wait, not keep a backend waiting`).toBe("rejected");
        expect(String((outcome.error as Error)?.message)).toContain("statement timeout");
        expect(await lockWaiters()).toBe(0);
        expect(await selectOneMs()).toBeLessThan(1_000);
      } finally {
        await lock.release();
        await pending?.catch(() => {});
      }
    });
  }

  test("a successful bounded call does not leave statement_timeout set on the pooled connections", async () => {
    const roomy = { statementTimeoutMs: 300 };
    await cleanupOldTraces(7, roomy);
    await cleanupOldSnapshots({ chatDays: 3, captureDays: 90 }, roomy);
    await cleanupThreadCitations(7, roomy);
    await harvestSearchSignals(roomy);
    // Five concurrent sleeps occupy all five pooled connections.
    const rows = await Promise.all(
      Array.from({ length: 5 }, () =>
        getDb()`SELECT current_setting('statement_timeout') AS s, current_setting('client_connection_check_interval') AS c, pg_sleep(0.05)`,
      ),
    );
    expect(rows.map((r) => r[0]!.s)).toEqual(["0", "0", "0", "0", "0"]);
    expect(rows.map((r) => r[0]!.c)).toEqual(["0", "0", "0", "0", "0"]);
  });

  test("ticks against a held lock never exhaust the pool: at most one backend waits", async () => {
    const lock = await holdLock("traces");
    // Counted on a connection of its own: a starved pool would hang the count.
    const { sql: monitor } = openPostgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
    // `runTimeoutMs` was the JS run bound that abandoned runs with their backends
    // still waiting; it is ignored now, and kept here so the regression stays visible.
    const opts = { firstDelayMs: 0, intervalMs: 100, runTimeoutMs: 50 };
    try {
      startRetentionCleanup(
        { schedulerEnabled: true, tracingRetentionDays: 7, promptSnapshotsRetentionDays: 3, promptSnapshotsCaptureRetentionDays: 90, chatTextRetention: { days: null, refused: null } },
        opts,
      );
      await Bun.sleep(800); // 8 ticks
      const outcome = await within(getDb()`SELECT 1`, 1_000);
      const waiters = await lockWaiters(monitor);
      expect(outcome.state, "SELECT 1 must answer while the cleanup is blocked").toBe("resolved");
      expect(waiters, "backends waiting on the held lock").toBeLessThanOrEqual(1);
    } finally {
      await lock.release();
      await monitor.end({ timeout: 1 });
      await stopRetentionCleanup(5_000);
    }
  });
});

describe("withStatementTimeout: a timeout below 1 ms or above Postgres's maximum is refused", () => {
  for (const ms of [0, -5, Number.NaN, 0.5, Number.POSITIVE_INFINITY, 2_147_483_648]) {
    test(`statementTimeoutMs ${ms} throws and runs nothing`, async () => {
      let ran = false;
      await expect(
        withStatementTimeout({ statementTimeoutMs: ms }, async (sql) => {
          ran = true;
          return sql`SELECT 1`;
        }),
      ).rejects.toThrow(/statementTimeoutMs/);
      expect(ran).toBe(false);
    });
  }

  test("2147483647 ms, the largest statement_timeout Postgres takes, is accepted", async () => {
    const [row] = await withStatementTimeout({ statementTimeoutMs: 2_147_483_647 }, (sql) => sql`SELECT current_setting('statement_timeout') AS s`);
    expect(row!.s).not.toBe("0");
  });

  test("1 ms is a real bound: pg_sleep times out", async () => {
    await expect(withStatementTimeout({ statementTimeoutMs: 1 }, (sql) => sql`SELECT pg_sleep(0.2)`)).rejects.toThrow(
      /statement timeout/,
    );
  });
});

describe("closeDb with a timeout", () => {
  test("returns within its bound while a statement is blocked on a lock", async () => {
    const lock = await holdLock("traces");
    // No statement timeout: this DELETE would wait on the lock for as long as it is held.
    const blocked = getDb()`DELETE FROM traces`.then(
      () => "done",
      (e: Error) => e.message,
    );
    let closing: Promise<void> | undefined;
    try {
      await Bun.sleep(100);
      closing = closeDb({ timeoutSeconds: 1 } as never);
      const outcome = await within(closing, 3_000);
      expect(outcome.state, "closeDb must not wait for the blocked statement").toBe("resolved");
      expect(await within(blocked, 1_000)).toMatchObject({ state: "resolved" });
    } finally {
      await lock.release();
      await blocked;
      await closing;
      initDb({ databaseUrl: TEST_DATABASE_URL } as never);
      await getDb().unsafe("SET client_min_messages = WARNING");
    }
  });

  test("a bounded statement orphaned by the close stops waiting in Postgres too, not only in JS", async () => {
    const lock = await holdLock("traces");
    // Counted on a connection of its own: the pool under test is being closed.
    const { sql: monitor } = openPostgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
    const blocked = cleanupOldTraces(7, { statementTimeoutMs: 60_000 }).catch(() => 0);
    let closing: Promise<void> | undefined;
    try {
      await Bun.sleep(200);
      expect(await lockWaiters(monitor)).toBe(1);
      closing = closeDb({ timeoutSeconds: 1 });
      await closing;
      let waiters = 1;
      for (let i = 0; i < 30 && waiters > 0; i++) {
        await Bun.sleep(100);
        waiters = await lockWaiters(monitor);
      }
      expect(waiters, "the terminated client's backend must not keep waiting on the lock").toBe(0);
    } finally {
      await lock.release();
      await blocked;
      await closing;
      await monitor.end({ timeout: 1 });
      initDb({ databaseUrl: TEST_DATABASE_URL } as never);
      await getDb().unsafe("SET client_min_messages = WARNING");
    }
  });
});
