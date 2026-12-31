/**
 * The board payload: column membership, the tile-vs-cards agreement, the
 * calibration sentence, and every way the money is allowed to disappear.
 */

import { describe, expect, test } from "bun:test";
import path from "node:path";
import {
  buildBoardPayload,
  calibrationSentence,
  lastMerged,
  moneyBlockedReason,
  planWikiUrl,
  LEDGER_REBUILD_MARKER,
} from "./board.ts";
import { fetchPlanLedger, type PlanLedgerResult } from "./ledger.ts";
import { buildPricing } from "./estimate.ts";
import type { PlanRecord, PlanSourceResult } from "./source.ts";
import type { LedgerPlan } from "./ledger.ts";
import {
  __setReadonlyWikiRootsForTest,
  __setWikiReadonlyForTest,
} from "../wiki/readonly.ts";

const LEDGER_ROWS: LedgerPlan[] = JSON.parse(
  await Bun.file(path.join(import.meta.dir, "fixtures", "ledger-plans.json")).text(),
).plans;

const NOW = Date.parse("2026-08-17T12:00:00Z");

function rec(over: Partial<PlanRecord> & { slug: string }): PlanRecord {
  return {
    title: over.slug,
    planStatus: "proposed",
    statusDate: undefined,
    statusNote: undefined,
    followupsOpen: false,
    movesYou: 0,
    movesYouSteps: [],
    priority: undefined,
    tags: [],
    relPath: `plans/${over.slug}.mdx`,
    mtimeMs: 1_700_000_000_000,
    hash: `hash-${over.slug}`,
    ...over,
  };
}

/** Plans named after real ledger rows, so the join has something to price. */
const shippedSlugs = LEDGER_ROWS.filter((r) => r.planStatus === "shipped").map((r) => r.slug);

const PLANS: PlanRecord[] = [
  rec({ slug: "board-a", priority: "p1", statusDate: "2026-07-01", tags: ["board"] }),
  rec({ slug: "board-b", planStatus: "ready" }),
  rec({ slug: "board-c", planStatus: "in-flight", statusDate: "2026-08-01" }),
  rec({ slug: "board-d", planStatus: "blocked", statusNote: "waiting on huginn" }),
  rec({ slug: shippedSlugs[0]!, planStatus: "shipped", followupsOpen: true }),
  rec({ slug: shippedSlugs[1]!, planStatus: "shipped" }),
  rec({ slug: shippedSlugs[2]!, planStatus: "superseded" }),
  // The ledger prices this one: it is a shipped row, so its estimate is real.
  rec({ slug: shippedSlugs[3]!, planStatus: "proposed" }),
];

function source(over: Partial<PlanSourceResult> = {}): PlanSourceResult {
  return {
    root: "/tmp/mimir",
    plans: PLANS,
    queue: { order: { proposed: ["board-a"] }, hash: "queue-hash" },
    warnings: [],
    ...over,
  };
}

function ledger(over: Partial<PlanLedgerResult> = {}): PlanLedgerResult {
  return {
    fetchedAt: NOW,
    baseUrl: "http://127.0.0.1:8787",
    urlConfigured: true,
    ledgerConfigured: true,
    reachable: true,
    generatedAt: "2026-08-17T11:00:00.000Z",
    refreshedAt: "2026-08-17T10:00:00.000Z",
    plans: LEDGER_ROWS,
    ...over,
  };
}

const build = (s = source(), l = ledger()) => buildBoardPayload({ source: s, ledger: l, now: NOW });

describe("the readonly flag", () => {

  test("mimir's ROOT in WIKI_READONLY_ROOTS disables the board on a write-owning host", () => {
    // Both write endpoints go through root-keyed seams (`writeWikiPage`'s no-log
    // mode, `writePlanQueue`), so a root-level read-only really does 403 them
    // here — and the board would otherwise render live ▲▼ and priority buttons
    // whose every click is a refusal. The instance flag stays OFF throughout,
    // which is what makes this the second, independent mechanism.
    __setWikiReadonlyForTest(false);
    __setReadonlyWikiRootsForTest(["/tmp/mimir"]);
    try {
      const p = buildBoardPayload({ source: source(), ledger: ledger(), now: NOW });
      expect(p.readonly).toBe(true);
    } finally {
      __setReadonlyWikiRootsForTest();
      __setWikiReadonlyForTest();
    }
  });

  test("an UNLISTED mimir root leaves the board writable", () => {
    __setWikiReadonlyForTest(false);
    __setReadonlyWikiRootsForTest(["/tmp/some-other-wiki"]);
    try {
      expect(buildBoardPayload({ source: source(), ledger: ledger(), now: NOW }).readonly).toBe(
        false,
      );
      // …and a source with no root at all (mimir not registered) must not throw.
      expect(
        buildBoardPayload({ source: source({ root: null }), ledger: ledger(), now: NOW }).readonly,
      ).toBe(false);
    } finally {
      __setReadonlyWikiRootsForTest();
      __setWikiReadonlyForTest();
    }
  });
});

describe("standing still", () => {
  const pr = (mergedAt: string | null, over: Record<string, unknown> = {}) => ({ prNumber: 7, url: "https://example.test/7", state: "merged", mergedAt, ...over });
  const row = (prs: unknown) => ({ slug: "board-c", prs }) as LedgerPlan;

  test("the last merged day is the newest one, in Oslo", () => {
    // 23:30 UTC on 14 November is 15 November in Oslo; the ledger's order is not trusted.
    const two = [pr("2026-11-14T23:30:00.000Z"), pr("2026-10-01T10:00:00.000Z", { prNumber: 3 })];
    for (const prs of [two, two.toReversed()])
      expect(lastMerged(row(prs))).toEqual({ day: "2026-11-15", number: 7, url: "https://example.test/7" });
    // Summer time: two hours.
    expect(lastMerged(row([pr("2026-07-01T22:30:00.000Z")]))?.day).toBe("2026-07-02");
  });

  test("an unconfirmed merge does not count; a merged one with no date makes the day not known", () => {
    expect(lastMerged(row([pr("2026-11-14T10:00:00Z", { state: "merge-unconfirmed" })]))).toBeNull();
    expect(lastMerged(row([pr("2026-11-14T10:00:00Z", { state: undefined })]))?.day).toBe("2026-11-14");
    for (const bad of [null, "", "soon"])
      expect(lastMerged(row([pr("2026-11-14T10:00:00Z"), pr(bad, { prNumber: 9, url: null })]))).toEqual({ day: null, number: 9, url: null });
    expect(lastMerged(row([]))).toBeNull();
    expect(lastMerged(null)).toBeNull();
  });

  test("a row whose list is missing or broken is not known, and the rest of the board stands", async () => {
    const good = pr("2026-08-01T10:00:00Z");
    const broken = [{ length: 2 }, {}, 3, "7", [null], [good, null], [good, "7"]];
    for (const prs of [undefined, null, ...broken]) {
      const read = await fetchPlanLedger({ baseUrl: "http://ledger.test", urlConfigured: true, fetchPlans: async () =>
        ({ configured: true, refreshedAt: "2026-08-17T10:00:00Z", plans: [...LEDGER_ROWS, row(prs)] }) }, NOW);
      const p = build(source(), read);
      expect(p.money.available).toBe(true);
      expect(p.cards).toHaveLength(PLANS.length);
      expect(p.cards.find((c) => c.slug === "board-c")!.lastMerged).toEqual({ day: null, number: null, url: null });
      // Every other row keeps its list.
      expect(read.plans.slice(0, -1)).toEqual(LEDGER_ROWS);
      expect(p.standstill.known).toBe(true);
      // An older ledger may leave the list out; a broken one is said.
      expect(read.errors ?? []).toEqual(prs == null ? [] : ["claude-usage plans: 1 row(s) had an unreadable list of pull requests — read as none given"]);
    }
  });

  test("the card has the day while the board shows no money", () => {
    const p = build(source(), ledger({ plans: [row([pr("2026-08-01T10:00:00Z")])] }));
    expect(p.money.available).toBe(false);
    const card = p.cards.find((c) => c.slug === "board-c")!;
    expect(card.ledger).toBeNull();
    expect(card.lastMerged?.day).toBe("2026-08-01");
    expect(p.standstill).toEqual({ known: true, reason: null, today: "2026-08-17" });
  });

  test("today is the Oslo day the board was read on", () => {
    expect(buildBoardPayload({ source: source(), ledger: ledger(), now: Date.parse("2026-08-17T22:30:00Z") }).standstill.today).toBe("2026-08-18");
  });

  test("the four cases where the ledger cannot tell, each with its reason; an empty ledger that was built can", async () => {
    const answer = async (body: unknown) =>
      fetchPlanLedger({ baseUrl: "http://ledger.test", urlConfigured: true, fetchPlans: async () => {
        if (body === null) throw new Error("refused");
        return body as never;
      } }, NOW);
    const built = { configured: true, refreshedAt: "2026-08-17T10:00:00Z", plans: [] };
    const cases: Array<[unknown, string | null]> = [
      [null, "did not answer"],
      [{ ...built, refreshError: "boom", plans: LEDGER_ROWS }, "last rebuild failed"],
      [{ ...built, configured: false }, "no plans directory"],
      [{ ...built, refreshedAt: null }, "has not built anything yet"],
      // Rows with no date of their own are still rows.
      [{ ...built, refreshedAt: null, plans: LEDGER_ROWS }, null],
      [built, null],
    ];
    for (const [body, want] of cases) {
      const s = build(source(), await answer(body)).standstill;
      expect(s.known).toBe(want === null);
      if (want === null) expect(s.reason).toBeNull();
      else expect(s.reason).toContain(want);
    }
  });
});

describe("degrade: the wiki side", () => {
  test("an unregistered mimir is a rendered state, not a throw", () => {
    const p = build(
      source({ root: null, plans: [], queue: { order: {}, hash: "" }, warnings: ["wiki \"mimir\" is not registered — set WIKI_EXTRA=mimir=<path>"] }),
      ledger(),
    );
    expect(p.wiki.registered).toBe(false);
    expect(p.wiki.root).toBeNull();
    expect(p.cards).toEqual([]);
    expect(p.meters.activeCount).toBe(0);
    expect(p.warnings[0]).toContain("WIKI_EXTRA");
    expect(p.columns).toHaveLength(6);
  });
});
