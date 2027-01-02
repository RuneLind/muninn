import { describe, expect, test } from "bun:test";
import type { LedgerRun, LedgerSpan } from "../db/agent-ledger.ts";
import { ledgerRows, runState, totalOf } from "./agents-ledger.ts";

const HOUR = 3_600_000;
const TIMEOUT = "Haiku timed out after 4170ms (budget 60000ms)";

const span = (over: Partial<LedgerSpan> = {}): LedgerSpan => ({
  id: "run", above: [], name: "watcher:email", status: "ok", error: null, sleptMs: null, sleptBeforeMs: null,
  inputTokens: null, outputTokens: null, costUsd: null, ...over,
});
let n = 0;
const run = (over: Partial<LedgerRun> = {}): LedgerRun => ({
  id: "run", traceId: `t${++n}`, name: "watcher:email", botName: "testbot", startedAt: n, durationMs: 1_000,
  attributes: {}, tickSleptBeforeMs: null, spans: [], ...over,
});
const failed = (error: string, over: Partial<LedgerSpan> = {}) => run({ spans: [span({ status: "error", error, ...over })] });

describe("a run's total", () => {
  const cost = (s: LedgerSpan) => s.costUsd as number | null;
  const total = (...spans: Partial<LedgerSpan>[]) => totalOf(spans.map((s) => span(s)), cost);

  test("a total and the calls it adds up count once", () => {
    expect(total({ costUsd: 3 }, { id: "a", above: ["run"], costUsd: 1 }, { id: "b", above: ["run"], costUsd: 2 })).toBe(3);
  });
  test("calls the run's own number leaves out are counted", () => {
    expect(total({ costUsd: 2 }, { id: "a", above: ["run"], costUsd: 2 }, { id: "b", above: ["run"], costUsd: 5 })).toBe(7);
  });
  test("a call inside a larger one does not replace it", () => {
    expect(total({ id: "a", above: ["run"], costUsd: 10 }, { id: "b", above: ["run", "a", "tool"], costUsd: 1 })).toBe(10);
  });
  test("a call counts toward the nearest span above it that has a number", () => {
    expect(total({ costUsd: 3 }, { id: "a", above: ["run"], costUsd: 2 }, { id: "b", above: ["run", "a"], costUsd: 2 })).toBe(3);
  });
  test("a level without a number is passed through", () => {
    expect(total({ costUsd: 1 }, { id: "b", above: ["run", "a"], costUsd: 4 })).toBe(4);
  });
  test("a reported zero is a price, and nothing reported is none", () => {
    expect(total({ costUsd: 0 })).toBe(0);
    expect(total({ inputTokens: 5 })).toBeNull();
  });
});

describe("what a watcher run did", () => {
  test.each([
    ["sent", run({ attributes: { alertsSent: 1, alertsHeld: 2 } })],
    ["held", run({ attributes: { alertsSent: 0, alertsHeld: 2 } })],
    ["nothing", run({ attributes: { alertsSent: 0, alertsFound: 3, modelCalls: 1, mailsFound: 4 } })],
    ["empty", run({ attributes: { alertsSent: 0, modelCalls: 1, mailsFound: 0 } })],
    ["empty", run({ name: "watcher:x", attributes: { alertsSent: 0, modelCalls: 0 } })],
    // It found posts and scored them too low to ask about.
    ["nothing", run({ name: "watcher:x", attributes: { alertsSent: 0, modelCalls: 0, alertsFound: 1, alertsSilent: 1 } })],
    // These two go on without an answer, and a second call in the run can have had one.
    ["step", run({ name: "watcher:x", attributes: { alertsSent: 0, alertsFound: 0, modelCalls: 1, modelErrors: 1 } })],
    ["step", run({ name: "watcher:anthropic", attributes: { alertsSent: 0, alertsFound: 0, modelCalls: 1, modelErrors: 1 } })],
    // It never asks a model, so the 0 says nothing about what it found.
    ["nothing", run({ name: "watcher:wiki-committer", attributes: { alertsSent: 0, modelCalls: 0 } })],
    ["step", run({ name: "watcher:x", attributes: { alertsSent: 0, modelCalls: 0, modelErrors: 1 } })],
    ["nothing", run({ attributes: { alertsSent: 0, modelCalls: 1, modelErrors: 1 } })], // the second try answered
    ["skipped", run({ attributes: { quietHoursSkipped: true } })],
    ["skipped", run({ attributes: { skippedInFlight: true } })],
    ["unfinished", run({ durationMs: null })],
    ["failed", failed("invented")],
    ["failed", failed(TIMEOUT)],
    ["slept", failed(TIMEOUT, { sleptMs: HOUR })],
    ["slept", { ...failed("Network request for 'sendMessage' failed!"), tickSleptBeforeMs: HOUR }],
    ["step", run({ spans: [span({ id: "a", above: ["run"], name: "claude", status: "error", error: "invented" })] })],
    ["sent", run({ attributes: { alertsSent: 1 }, spans: [span({ id: "a", above: ["run"], status: "error", error: "invented" })] })],
  ] as const)("%s", (state, r) => {
    expect(runState(r)).toBe(state);
  });
});

describe("a row", () => {
  test("adds up its runs, skipped ones apart", () => {
    const usage = (cost: number | null) => [span({ inputTokens: 90, outputTokens: 10, costUsd: cost })];
    const runs = [
      run({ durationMs: 100, attributes: { alertsSent: 2, alertsHeld: 1, modelCalls: 1 }, spans: usage(0.5) }),
      run({ durationMs: 300, attributes: { alertsSent: 0, modelCalls: 1 }, spans: usage(null) }),
      run({ durationMs: 900, attributes: { alertsSent: 0, modelCalls: 0 } }), // no call: no price to miss
      run({ durationMs: 1, attributes: { quietHoursSkipped: true } }),
      run({ durationMs: 1, attributes: { skippedInFlight: true } }),
      run({ durationMs: null }),
      { ...failed(TIMEOUT, { sleptMs: HOUR }), durationMs: 4_000 },
      { ...failed("invented"), durationMs: 5_000 },
    ];
    const { cells, ...row } = ledgerRows(runs)[0]!;
    expect(row).toEqual({
      name: "watcher:email", watcherName: null, bot: "testbot", runs: 8, quiet: 1, overlap: 1, unfinished: 1,
      failed: 1, slept: 1, failedStep: 0, medianMs: 900, maxMs: 5_000, tokens: 200, costUsd: 0.5,
      pricedRuns: 1, priceableRuns: 4, partlyPricedRuns: 0,
      output: [{ count: 2, unit: "sent" }, { count: 1, unit: "held" }],
    });
    expect(cells!.map((c) => c.state)).toEqual(["sent", "nothing", "nothing", "skipped", "skipped", "unfinished", "slept", "failed"]);
    expect(cells![0]).toEqual({ at: runs[0]!.startedAt, state: "sent", traceId: runs[0]!.traceId });
  });

  test("the typical time of an even number of runs is between the two in the middle", () => {
    expect(ledgerRows([10, 40, 20, 90].map((durationMs) => run({ durationMs })))[0]!.medianMs).toBe(30);
  });

  test("a failed step and a model that never answered are counted beside the failures", () => {
    const row = ledgerRows([
      run({ spans: [span({ id: "a", above: ["run"], status: "error", error: "invented" })] }),
      run({ attributes: { modelCalls: 0, modelErrors: 2 } }),
      failed("invented"),
    ])[0]!;
    expect([row.failed, row.failedStep, row.runs]).toEqual([1, 2, 3]);
  });
  test("a lost answer counts as a failed step, a mail check whose second try answered does not", () => {
    const steps = (name: string) => ledgerRows([run({ name, attributes: { modelCalls: 1, modelErrors: 1 } })])[0]!.failedStep;
    expect(["watcher:x", "watcher:anthropic", "watcher:email"].map(steps)).toEqual([1, 1, 0]);
  });
  test("a run that is not finished is not counted as one with a failed step", () => {
    const row = ledgerRows([run({ durationMs: null, spans: [span({ id: "s", above: ["run"], status: "error", error: "invented" })] })])[0]!;
    expect([row.unfinished, row.failedStep]).toEqual([1, 0]);
  });

  test("a priced run with a call that has no price says so", () => {
    const row = ledgerRows([run({ spans: [
      span({ inputTokens: 10, costUsd: 1 }),
      span({ id: "a", above: ["run"], inputTokens: 10, costUsd: 1 }),
      span({ id: "b", above: ["run"], inputTokens: 5 }),
    ] })])[0]!;
    expect([row.costUsd, row.tokens, row.pricedRuns, row.partlyPricedRuns]).toEqual([1, 15, 1, 1]);
    // Tokens on the run itself are a total of its calls, not a call.
    const chat = ledgerRows([run({ spans: [span({ inputTokens: 10 }), span({ id: "a", above: ["run"], inputTokens: 10, costUsd: 1 })] })])[0]!;
    expect(chat.partlyPricedRuns).toBe(0);
  });

  test("a priced run with a failed call says so too: that call may have reported nothing", () => {
    const row = ledgerRows([
      run({ attributes: { modelCalls: 1, modelErrors: 1 }, spans: [span({ inputTokens: 10, costUsd: 1 })] }),
      run({ attributes: { modelCalls: 1 }, spans: [span({ inputTokens: 10, costUsd: 1 })] }),
    ])[0]!;
    expect([row.pricedRuns, row.priceableRuns, row.partlyPricedRuns]).toEqual([2, 2, 1]);
  });
  test("a job whose spans say nothing about output has none, and only a watcher has cells", () => {
    const row = ledgerRows([run({ name: "work-map" })])[0]!;
    expect(row.output).toEqual([]);
    expect(row.cells).toBeUndefined();
    expect(ledgerRows([run({ name: "alert_digests", attributes: { digests: 1, notices: 0 } })])[0]!.output)
      .toEqual([{ count: 1, unit: "digests" }, { count: 0, unit: "notices" }]);
    expect(ledgerRows([{ digests: 0, notices: 0, photos: 1 }, { digests: 1, notices: 0 }].map((attributes) => run({ name: "alert_digests", attributes })))[0]!.output)
      .toEqual([{ count: 1, unit: "digests" }, { count: 0, unit: "notices" }, { count: 1, unit: "photos" }]);
    expect(ledgerRows([run({ name: "failure_alerts", attributes: { alertsSent: 1, failed: 0 } })])[0]!.output).toEqual([{ count: 1, unit: "sent" }]);
  });

  test("a strip keeps the newest 500 runs", () => {
    const row = ledgerRows(Array.from({ length: 502 }, (_, i) => run({ startedAt: i })))[0]!;
    expect([row.runs, row.cells!.length, row.cells![0]!.at]).toEqual([502, 500, 2]);
  });
});

test("one row per job, watcher and bot, the most real failures first", () => {
  const named = (watcherName: string, over: Partial<LedgerRun> = {}) => run({ name: "watcher:x", attributes: { watcherName }, ...over });
  const rows = ledgerRows([
    named("Tide"), named("Tide"), named("Tide"), named("Reef"), named("Reef", { botName: "other" }), run({ name: "watcher:x" }),
    failed(TIMEOUT, { sleptMs: HOUR }), failed("invented"),
  ]);
  expect(rows.map((r) => [r.name, r.watcherName, r.bot, r.runs])).toEqual([
    ["watcher:email", null, "testbot", 2],
    ["watcher:x", "Tide", "testbot", 3],
    ["watcher:x", "Reef", "testbot", 1],
    ["watcher:x", "Reef", "other", 1],
    ["watcher:x", null, "testbot", 1],
  ]);
});
