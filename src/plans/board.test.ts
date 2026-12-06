/**
 * The board payload: column membership, the tile-vs-cards agreement, the
 * calibration sentence, and every way the money is allowed to disappear.
 */

import { describe, expect, test } from "bun:test";
import path from "node:path";
import {
  buildBoardPayload,
  calibrationSentence,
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
