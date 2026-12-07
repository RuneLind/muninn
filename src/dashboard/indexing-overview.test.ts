import { test, expect } from "bun:test";
import {
  assembleIndexingOverview,
  assessRowHealth,
  classifyJob,
  computeNextRunMs,
  computeTiles,
  describeSchedule,
  formatAge,
  formatCountdown,
  formatDuration,
  formatRelative,
  normalizeStatus,
  scheduleIntervalMs,
  statusBadge,
  toRow,
  type IndexingJobsResponse,
  type RawJob,
  type RawRun,
  type RawSchedule,
} from "./indexing-overview.ts";

// Fixed clock for stable relative-time assertions.
const NOW = Date.parse("2026-07-20T12:00:00Z");

function run(over: Partial<RawRun> = {}): RawRun {
  return {
    runId: "r1",
    status: "succeeded",
    variant: "incremental",
    trigger: "scheduled",
    startedAt: "2026-07-20T10:00:00Z",
    finishedAt: "2026-07-20T10:00:19Z",
    durationSeconds: 19,
    phases: [],
    error: null,
    documentCount: 100,
    chunkCount: 500,
    ...over,
  };
}

function job(over: Partial<RawJob> = {}): RawJob {
  return {
    collection: "c",
    loaded: true,
    job: null,
    schedule: null,
    current: null,
    lastRun: null,
    history: [],
    medianDurationSeconds: {},
    ...over,
  };
}

function deps(jobs: RawJob[]): { fetchJobs: () => Promise<IndexingJobsResponse> } {
  return { fetchJobs: async () => ({ jobs }) };
}

// ---- Never-throws / error contract ----------------------------------------

test("huginn error ⇒ errors[] not a throw, classes still present", async () => {
  const failing = {
    fetchJobs: async () => {
      throw new Error("Knowledge API unreachable");
    },
  };
  const o = await assembleIndexingOverview(failing, NOW);
  expect(o.errors).toBeDefined();
  expect(o.errors![0]).toContain("indexing jobs:");
  expect(o.total).toBe(0);
  expect(o.classes.map((c) => c.key)).toEqual(["scheduled", "tracked", "never"]);
  expect(o.classes.every((c) => c.rows.length === 0)).toBe(true);
});

// ---- Staleness / aging / drift (row health) --------------------------------

const DAY = 24 * 60 * 60 * 1000;

function agedRun(daysAgo: number): RawRun {
  return run({ startedAt: new Date(NOW - daysAgo * DAY).toISOString() });
}
