import { beforeAll, afterAll, beforeEach } from "bun:test";
import { initDb, getDb, closeDb } from "../db/client.ts";
import { TEST_DATABASE_URL } from "./test-db-url.ts";



const ALL_TABLES = [
  "wiki_proposals",
  "wiki_proposal_group_leases",
  "research_citations",
  "search_signals",
  "traces",
  // Added with the capture-snapshot slice: rows here accumulated across every
  // run, which is invisible to id-scoped assertions and makes any
  // whole-table property depend on how often the suite has been run.
  "prompt_snapshots",
  "haiku_usage",
  "summary_candidates",
  "youtube_discover_hits",
  "youtube_discover_runs",
  "x_link_amplifiers",
  "done_alerts",
  "held_alerts",
  "answer_source_checks",
  "watchers",
  "scheduled_tasks",
  "goals",
  "memories",
  "activity_log",
  "messages",
  "chat_preferences",
  "interest_profiles",
  "threads",
  "connectors",
  "user_settings",
  // Before `users`: it carries an FK to it. TRUNCATE … CASCADE would reach it
  // anyway, but naming it keeps the list an honest inventory of what a test run
  // must not accumulate — an Entra identity row surviving between cases would
  // make "a second login provisions nothing" pass without provisioning ever
  // having worked.
  "user_identities",
  "users",
  "bot_default_user",
  "peer_thread_correlation",
  "peer_correlation_tokens",
  "dev_run_handoffs",
  "dev_runs",
  "source_draft_attempts",
  // Left out until 2026-08-23, so archive rows accumulated across every run
  // (225 by then) — invisible to the id-scoped assertions, but it makes any
  // whole-listing property (does a limit of N cut anything?) depend on how often
  // the suite has been run.
  "jira_drafts",
  "summary_factchecks",
  "summary_points",
  "summary_compares",
  "summary_saved_times",
  "summary_compare_tries",
  "wiki_answers",
  "wiki_quiz_verdicts",
  "wiki_stale_verdicts",
  "wiki_discuss_turns",
  // Cleared before each test, so no test starts with another file's override.
  // It does not stop a suite's last row outliving it: role-overrides.test.ts
  // clears its own rows in afterAll, and the e2e spec deletes HAIKU_BACKEND
  // before boot (A18: a leftover row routed the e2e server to the Claude CLI).
  "role_overrides",
];

let dbInitialized = false;

/**
 * Close the shared pool and open a new one. For a test that changes a shared
 * table's row type (drops and re-adds a column): every pooled connection that
 * prepared a `SELECT *` or `RETURNING *` on it holds a stale plan, and
 * postgres.js 3.4.9's retry of a stale plan serializes the parameters a second
 * time, so a `sql.json` value is stored as a jsonb string (measured). Later
 * files in the same `bun test` process then read it back wrong.
 */
export async function replaceTestDbPool(): Promise<void> {
  await closeDb();
  initDb({ databaseUrl: TEST_DATABASE_URL } as any);
  await getDb().unsafe("SET client_min_messages = WARNING");
}

export function setupTestDb() {
  beforeAll(async () => {
    if (!dbInitialized) {
      initDb({ databaseUrl: TEST_DATABASE_URL } as any);
      dbInitialized = true;
    }
    // Suppress NOTICE messages (e.g. from TRUNCATE CASCADE)
    await getDb().unsafe("SET client_min_messages = WARNING");
  });

  afterAll(async () => {
    // Don't close — other test files may still use the same connection
  });

  beforeEach(async () => {
    const sql = getDb();
    await sql.unsafe(`TRUNCATE TABLE ${ALL_TABLES.join(", ")} CASCADE`);
  });
}
