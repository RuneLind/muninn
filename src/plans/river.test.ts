/** The river's payload: from the board, the ledger's rows, the days and the streams. */

import { describe, expect, test } from "bun:test";
import { buildBoardPayload } from "./board.ts";
import { stillLine } from "./board-client-pure.ts";
import type { LedgerPlan, LedgerPr, PlanLedgerResult } from "./ledger.ts";
import { buildRiverPayload, MERGE_WEIGHT, NOTE_MAX, shortNote } from "./river.ts";
import type { PlanDaysResult } from "./river-days.ts";
import { dayNumber } from "./river-types.ts";
import type { PlanRecord, PlanSourceResult } from "./source.ts";
import type { StreamFile } from "./streams.ts";

const NOW = Date.parse("2026-08-17T12:00:00Z");
const day = (iso: string) => dayNumber(iso)!;

function rec(slug: string, over: Partial<PlanRecord> = {}): PlanRecord {
  return {
    slug, title: `Title of ${slug}`, planStatus: "in-flight", statusDate: undefined, statusNote: undefined,
    followupsOpen: false, movesYou: 0, movesYouSteps: [], priority: undefined, tags: [],
    relPath: `plans/${slug}.mdx`, mtimeMs: 1, hash: "h", ...over,
  };
}

const pr = (n: number, mergedAt: string | null, over: Partial<LedgerPr> = {}): LedgerPr => ({
  repo: "/home/me/boats", prNumber: n, mergedAt, state: "merged", url: `https://github.com/me/boats/pull/${n}`, ...over,
});

interface Given {
  plans: PlanRecord[];
  rows?: LedgerPlan[];
  ledger?: Partial<PlanLedgerResult>;
  source?: Partial<PlanSourceResult>;
  history?: PlanDaysResult;
  streams?: StreamFile;
}

/** Pages as `{ slug: { first, days } }`, with days as in the wiki. */
function pages(of: Record<string, { first: string; lines?: Record<string, number> }>): PlanDaysResult {
  return {
    known: true,
    reason: null,
    days: new Map(Object.entries(of).map(([slug, p]) =>
      [slug, { first: day(p.first), lines: new Map(Object.entries(p.lines ?? {}).map(([d, n]) => [day(d), n])) }])),
  };
}

function river({ plans, rows = [], ledger, source, history = pages({}), streams = { rules: [], warnings: [] } }: Given) {
  const result: PlanLedgerResult = {
    fetchedAt: NOW, baseUrl: "http://ledger", urlConfigured: true, ledgerConfigured: true, reachable: true,
    generatedAt: null, refreshedAt: "2026-08-17T10:00:00Z", plans: rows, ...ledger,
  };
  const board = buildBoardPayload({
    source: { root: "/w", plans, queue: { order: {}, hash: "" }, warnings: [], ...source },
    ledger: result, now: NOW, readonly: false,
  });
  return { board, payload: buildRiverPayload({ board, ledger: result.plans, history, streams }) };
}
const only = (g: Given) => river(g).payload.plans[0]!;

describe("where the days of standing still are counted from", () => {
  test("a merged pull request with no number is one all the same, and the status date is not a pull request", () => {
    const bare = only({ plans: [rec("kite", { statusDate: "2026-03-01" })], rows: [{ slug: "kite", prs: [pr(6, "2026-07-01T10:00:00Z", { prNumber: null, url: null })] } as LedgerPlan] });
    expect(bare).toMatchObject({ state: "still", stillDays: 47, stillFrom: "merged", merged: [] });
    expect(only({ plans: [rec("kite", { statusDate: "2026-07-01" })] })).toMatchObject({ state: "still", stillDays: 47, stillFrom: "status" });
  });
});

describe("a plan's days", () => {
  test("a day has the lines of the page and the weight of each pull request, oldest first", () => {
    const got = only({
      plans: [rec("kite")],
      rows: [{ slug: "kite", prs: [pr(12, "2026-08-03T10:00:00Z"), pr(9, "2026-08-03T09:00:00Z"), pr(3, "2026-08-01T22:30:00Z")] }],
      history: pages({ kite: { first: "2026-07-20", lines: { "2026-08-03": 40, "2026-07-30": 6 } } }),
    });
    expect(got.work).toEqual([[day("2026-07-30"), 6], [day("2026-08-02"), MERGE_WEIGHT], [day("2026-08-03"), 40 + 2 * MERGE_WEIGHT]]);
    expect(got.merged).toEqual([[day("2026-08-02"), "boats#3"], [day("2026-08-03"), "boats#9"], [day("2026-08-03"), "boats#12"]]);
    expect(got.born).toBe(day("2026-07-20"));
  });

  test("only what the ledger calls merged, with a day and a number, and each once", () => {
    const got = only({
      plans: [rec("kite")],
      rows: [{ slug: "kite", prs: [
        pr(1, "2026-08-01T10:00:00Z", { state: "merge-unconfirmed" }),
        pr(2, null), pr(3, "soon"),
        pr(4, "2026-08-01T10:00:00Z", { state: null }),
        pr(5, "2026-08-02T10:00:00Z"), pr(5, "2026-08-05T10:00:00Z"),
        pr(6, "2026-08-01T10:00:00Z", { prNumber: null, url: null }),
      ] }],
    });
    expect(got.merged).toEqual([[day("2026-08-01"), "boats#4"], [day("2026-08-05"), "boats#5"]]);
    expect(got.work.map(([d]) => d)).toEqual([day("2026-08-01"), day("2026-08-05")]);
  });

  test("the name of a repo comes from the address, else from the folder", () => {
    const got = only({
      plans: [rec("kite")],
      rows: [{ slug: "kite", prs: [
        pr(1, "2026-08-01T10:00:00Z", { repo: "/tmp/kite-worktree" }),
        pr(2, "2026-08-01T10:00:00Z", { url: null, repo: "/home/me/boats/dinghy;" }),
        pr(3, "2026-08-01T10:00:00Z", { url: null, repo: "me/sails.git" }),
      ] }],
    });
    expect(got.merged.map(([, name]) => name)).toEqual(["boats#1", "dinghy#2", "sails#3"]);
  });

  test("they are there while the board shows no money, where a card has none", () => {
    const { board, payload } = river({ plans: [rec("kite")], rows: [{ slug: "kite", costUSD: 12, prs: [pr(1, "2026-08-01T10:00:00Z")] }] });
    expect(board.money.available).toBe(false);
    expect(board.cards[0]!.ledger).toBeNull();
    expect(payload.plans[0]!.merged).toHaveLength(1);
    expect(payload.plans[0]!.costUSD).toBeNull();
  });

  test("two rows of the ledger with one slug: the first, as on the board", () => {
    const got = river({ plans: [rec("kite")], rows: [{ slug: "kite", prs: [pr(1, "2026-08-01T10:00:00Z")] }, { slug: "kite", prs: [pr(2, "2026-08-02T10:00:00Z")] }] });
    expect(got.payload.plans[0]!.merged.map(([, n]) => n)).toEqual(["boats#1"]);
    expect(got.board.cards[0]!.lastMerged!.number).toBe(1);
  });

  test("nothing is later than today", () => {
    const got = only({
      plans: [rec("kite")],
      rows: [{ slug: "kite", prs: [pr(1, "2026-08-20T10:00:00Z")] }],
      history: pages({ kite: { first: "2026-08-19", lines: { "2026-08-19": 30, "2026-08-17": 7 } } }),
    });
    expect(got.work).toEqual([[day("2026-08-17"), 7]]);
    expect(got.merged).toEqual([]);
    expect(got.born).toBe(day("2026-08-17"));
  });
});

describe("born", () => {
  const rows = [{ slug: "kite", prs: [pr(2, "2026-08-09T10:00:00Z"), pr(1, "2026-08-05T10:00:00Z")] }];
  const dated = rec("kite", { statusDate: "2026-08-01" });

  test("the first commit, else the first pull request, else the status date, else today", () => {
    expect(only({ plans: [dated], history: pages({ kite: { first: "2026-08-02" } }), rows }).born).toBe(day("2026-08-02"));
    expect(only({ plans: [dated], rows }).born).toBe(day("2026-08-05"));
    expect(only({ plans: [dated] }).born).toBe(day("2026-08-01"));
    expect(only({ plans: [rec("kite", { statusDate: "2026-13-40" })] }).born).toBe(day("2026-08-17"));
  });

  test("never after the first day of work", () => {
    expect(only({ plans: [dated], history: pages({ kite: { first: "2026-08-07" } }), rows }).born).toBe(day("2026-08-05"));
  });
});

describe("state", () => {
  test("each status has its state, and a running plan has the board's answer and number", () => {
    const plans = [
      rec("a-moving"), rec("b-still"), rec("c-unknown"),
      rec("d-new", { planStatus: "proposed" }), rec("e-ready", { planStatus: "ready" }), rec("f-odd", { planStatus: undefined }),
      rec("g-blocked", { planStatus: "blocked" }), rec("h-done", { planStatus: "shipped" }),
      rec("i-over", { planStatus: "superseded" }), rec("j-left", { planStatus: "abandoned" }),
    ];
    const rows = [{ slug: "a-moving", prs: [pr(1, "2026-08-10T10:00:00Z")] }, { slug: "b-still", prs: [pr(2, "2026-07-01T10:00:00Z")] }];
    const { board, payload } = river({ plans, rows });
    expect(payload.plans.map((p) => p.state)).toEqual(
      ["moving", "still", "unknown", "waiting", "waiting", "waiting", "blocked", "shipped", "dropped", "dropped"]);
    expect(payload.plans.map((p) => p.stillDays)).toEqual([7, 47, null, null, null, null, null, null, null, null]);
    expect(payload.plans.map((p) => p.stillFrom).slice(0, 3)).toEqual(["merged", "merged", null]);
    expect(stillLine(board.cards[1]!, board.standstill)).toContain("47 days");
    expect(payload.standstill).toEqual({ known: true, reason: null });
  });

  test("without the ledger a running plan is unknown, with the board's reason", () => {
    const { payload } = river({ plans: [rec("kite", { statusDate: "2026-01-01" })], ledger: { reachable: false } });
    expect(payload.plans[0]).toMatchObject({ state: "unknown", stillDays: null });
    expect(payload.standstill.known).toBe(false);
    expect(payload.standstill.reason).toContain("did not answer");
  });
});

describe("the rest of a plan", () => {
  test("title, address, tags, steps and cost come from the card", () => {
    const priced: LedgerPlan[] = [1, 2, 3].map((i) => ({ slug: `old-${i}`, planStatus: "shipped", landed: 1, costUSD: 10 }));
    const { payload } = river({
      plans: [rec("kite", { tags: ["wood"], movesYou: 2, movesYouSteps: ["Buy a mast", "Paint"], statusNote: "Dry." }), rec("swan")],
      rows: [...priced, { slug: "kite", costUSD: 31.5 }, { slug: "swan", costUSD: 0 }],
    });
    expect(payload.plans[0]).toMatchObject({
      slug: "kite", title: "Title of kite", url: "/wiki?wiki=mimir&relPath=plans%2Fkite.mdx", tags: ["wood"],
      steps: 2, firstStep: "Buy a mast", note: "Dry.", costUSD: 31.5,
    });
    // 0 is what the ledger says when it has no session for a plan.
    expect(payload.plans[1]).toMatchObject({ steps: 0, firstStep: null, note: null, costUSD: null });
  });

  test("a step in a dropped plan waits for nobody, and one in a shipped plan does", () => {
    const step = { movesYou: 1, movesYouSteps: ["Look"] };
    const { plans } = river({ plans: [rec("a", { planStatus: "abandoned", ...step }), rec("b", { planStatus: "shipped", ...step })] }).payload;
    expect(plans.map((p) => [p.steps, p.firstStep])).toEqual([[0, null], [1, "Look"]]);
  });

  test("a long note is cut at a word", () => {
    const long = shortNote(`${"word ".repeat(47)}word, thisgoes`)!;
    expect(long).toBe(`${"word ".repeat(47)}word…`);
    expect(shortNote(`a ${"x".repeat(400)}`)).toBe(`a ${"x".repeat(NOTE_MAX - 2)}…`);
    expect(shortNote("y".repeat(NOTE_MAX))).toBe("y".repeat(NOTE_MAX));
    expect(shortNote("")).toBeNull();
  });
});

describe("streams, history and warnings", () => {
  test("each plan has a stream that is in the list, and the file's warnings go along", () => {
    const streams: StreamFile = { rules: [{ key: "sails", name: "Sails", color: "blue", plans: ["sail"] }, { key: "none", name: "None", color: "red", plans: ["zz"] }], warnings: ["Look here."] };
    const { payload } = river({ plans: [rec("anchor"), rec("sail-1")], streams });
    expect(payload.plans.map((p) => p.stream)).toEqual(["the-rest", "sails"]);
    expect(payload.streams.map((s) => s.key)).toEqual(["sails", "the-rest"]);
    expect(payload.warnings).toEqual(["Look here."]);
  });

  test("history that is not known leaves the pull requests, and says why", () => {
    const { payload } = river({
      plans: [rec("kite")], rows: [{ slug: "kite", prs: [pr(1, "2026-08-01T10:00:00Z")] }],
      history: { known: false, reason: "Too slow.", days: new Map() },
    });
    expect(payload.history).toEqual({ known: false, reason: "Too slow." });
    expect(payload.plans[0]!.work).toEqual([[day("2026-08-01"), MERGE_WEIGHT]]);
  });

  test("the board's warnings go along only when there is nothing to draw", () => {
    expect(river({ plans: [rec("kite")], source: { warnings: ["one odd file"] } }).payload.warnings).toEqual([]);
    expect(river({ plans: [], source: { root: null, warnings: ["not registered"] } }).payload).toMatchObject({ plans: [], streams: [], warnings: ["not registered"] });
  });
});
