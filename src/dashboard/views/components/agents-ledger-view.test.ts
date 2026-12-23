import { describe, expect, test } from "bun:test";
import type { AgentsLedger, LedgerRow } from "../../agents-ledger.ts";
import { duration, FIRST_SORT, ledgerHtml, nextSort, sortRows, stripHtml, type SortKey } from "./agents-ledger-view.ts";

const row = (over: Partial<LedgerRow> = {}): LedgerRow => ({
  name: "work-map", watcherName: null, bot: "testbot", runs: 4, quiet: 0, overlap: 0, unfinished: 0, failed: 0, slept: 0, failedStep: 0,
  medianMs: 1_000, maxMs: 2_000, tokens: 100, costUsd: 1, pricedRuns: 4, priceableRuns: 4, partlyPricedRuns: 0, output: [], ...over,
});
const NOW = Date.UTC(2026, 0, 20, 12);
const DAY = 86_400_000;
const ledger = (over: Partial<AgentsLedger> = {}): AgentsLedger => ({
  days: 7, from: NOW - 7 * DAY, countedAt: NOW, sleepMeasured: true, sleepMeasuredFrom: NOW - 7 * DAY, failedRounds: 0, rows: [row()], ...over,
});
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const cellsOf = (over: Partial<LedgerRow>) => {
  const html = ledgerHtml(ledger({ rows: [row(over)] }), "", FIRST_SORT);
  return [...html.matchAll(/<td class="num">(.*?)<\/td>/g)].map((m) => text(m[1]!));
};

describe("sorting", () => {
  const rows = [row({ name: "a", costUsd: null, tokens: 5 }), row({ name: "b", costUsd: 0, tokens: 9 }), row({ name: "zeta", watcherName: "Aft", costUsd: 3, tokens: 7 })];
  const order = (key: SortKey, dir: "asc" | "desc") => sortRows(rows, { key, dir }).map((r) => r.name);
  test("a row without the number stands last both ways", () => {
    expect(order("cost", "desc")).toEqual(["zeta", "b", "a"]);
    expect(order("cost", "asc")).toEqual(["b", "zeta", "a"]);
  });
  test("a job goes by the name it shows", () => expect(order("job", "asc")).toEqual(["a", "zeta", "b"]));
  test("equal rows keep their order both ways", () => {
    expect(order("runs", "desc")).toEqual(["a", "b", "zeta"]);
    expect(order("runs", "asc")).toEqual(["a", "b", "zeta"]);
  });
  test("a second press turns it round, and another column starts from its own end", () => {
    expect(nextSort(FIRST_SORT, "failed")).toEqual({ key: "failed", dir: "asc" });
    expect(nextSort(FIRST_SORT, "cost")).toEqual({ key: "cost", dir: "desc" });
    expect(nextSort(FIRST_SORT, "job")).toEqual({ key: "job", dir: "asc" });
  });
});

describe("a row's cells", () => {
  test("runs, failed, slept, typical, longest, tokens, cost and output", () => {
    expect(cellsOf({ runs: 9, failed: 2, slept: 3, output: [{ count: 4, unit: "sent" }, { count: 0, unit: "held" }] }))
      .toEqual(["9", "2", "3", "1.0s", "2.0s", "100", "$1.00", "4 sent"]);
  });
  test("what is not known is a dash, and what is known to be nothing is a zero", () => {
    expect(cellsOf({ medianMs: null, maxMs: null, tokens: null, costUsd: null, priceableRuns: 0 }).slice(3)).toEqual(["—", "—", "—", "—", "—"]);
    expect(cellsOf({ costUsd: 0, output: [{ count: 0, unit: "sent" }, { count: 0, unit: "held" }] }).slice(6)).toEqual(["$0.00", "0 sent"]);
  });
  test("a price that does not cover every run or call says so", () => {
    expect(cellsOf({ pricedRuns: 13, priceableRuns: 14 })[6]).toBe("$1.00 13 of 14 runs");
    expect(cellsOf({ partlyPricedRuns: 1 })[6]).toBe("$1.00 some calls without a price");
    expect(cellsOf({ costUsd: null })[6]).toBe("— no price reported");
    // Its runs can have called a model: the dash is no «nothing».
    expect(cellsOf({ costUsd: null, tokens: null, priceableRuns: 1 })[6]).toBe("— no usage recorded");
  });
  test("the runs that did not work or not finish, and the failed steps", () => {
    expect(cellsOf({ quiet: 2, overlap: 1, unfinished: 1, failedStep: 2 }).slice(0, 2))
      .toEqual(["4 2 in quiet hours · 1 overlapped · 1 not finished", "0 2 with a failed step"]);
  });
  test("tokens in millions, and one of something", () => {
    expect(cellsOf({ tokens: 999_949 })[5]).toBe("999.9k");
    expect(cellsOf({ tokens: 999_950, output: [{ count: 1, unit: "digests" }] }).slice(5)).toEqual(["1.0M", "$1.00", "1 digest"]);
  });
  test("times over a minute", () => {
    expect([59_949, 59_950, 191_231, 3_599_600, 7_320_000].map(duration)).toEqual(["59.9s", "1m 0s", "3m 11s", "1h 0m", "2h 2m"]);
  });
});

test("names from the table are escaped", () => {
  const evil = '<img src=x onerror="1">';
  const html = ledgerHtml(ledger({ rows: [row({ name: evil, watcherName: evil, bot: evil, cells: [{ at: NOW, state: "sent", traceId: evil }] })] }), "", FIRST_SORT);
  expect(html).not.toContain("<img");
  expect(html).not.toContain('onerror="');
  expect(ledgerHtml(ledger(), evil, FIRST_SORT)).not.toContain("<img");
});

test("a strip has a cell per run, a count per state, and says what it leaves out", () => {
  const html = stripHtml(row({ runs: 5, cells: [
    { at: NOW, state: "empty", traceId: "t1" }, { at: NOW, state: "empty", traceId: "t2" }, { at: NOW, state: "sent", traceId: "t3" },
  ] }));
  expect([...html.matchAll(/<a class="lg-cell lg-(\w+)" href="\/traces#(\w+)" tabindex="(-?\d)"/g)].map((m) => m.slice(1)))
    .toEqual([["empty", "t1", "0"], ["empty", "t2", "-1"], ["sent", "t3", "-1"]]);
  expect(text(html)).toBe("1 sent 2 nothing came in 2 older runs not drawn");
});

describe("the lines above the table", () => {
  const lines = (over: Partial<AgentsLedger>) => text(ledgerHtml(ledger(over), "", FIRST_SORT).split("<div class=\"lg-scroll\">")[0]!);
  test("a full window says only its dates", () => expect(lines({})).toMatch(/^Runs from .+ to .+\d\.$/));
  test("fewer days than asked", () => expect(lines({ days: 14 })).toEndWith(": muninn holds 7.0 days of runs, not 14."));
  test("sleep that was not measured, or only from a day on", () => {
    expect(lines({ sleepMeasured: false, sleepMeasuredFrom: null })).toContain("Sleep is not measured in these runs yet");
    expect(lines({ sleepMeasured: null, sleepMeasuredFrom: null })).toContain("No watcher ran, so nothing here says whether sleep was measured");
    for (const sleepMeasured of [null, true]) expect(lines({ sleepMeasured, sleepMeasuredFrom: null })).not.toContain("Sleep is");
    expect(lines({ sleepMeasured: false, sleepMeasuredFrom: NOW - DAY })).toMatch(/Sleep is measured from .+ Before that/);
  });
  test("rounds that failed outside a job, which no bot filter narrows", () => {
    expect(lines({ failedRounds: 1 })).toContain("1 scheduler round failed outside a job");
    expect(lines({ failedRounds: 1 })).not.toContain("all bots");
    expect(text(ledgerHtml(ledger({ failedRounds: 2 }), "testbot", FIRST_SORT))).toContain("2 scheduler rounds of all bots failed outside a job");
  });
});

test("no runs at all, and none for the bot", () => {
  expect(ledgerHtml(ledger({ rows: [] }), "", FIRST_SORT)).toContain("No runs.");
  expect(ledgerHtml(ledger(), "other", FIRST_SORT)).toContain("No runs for other.");
  expect(ledgerHtml(ledger(), "testbot", FIRST_SORT)).toContain("work-map");
});
