/**
 * The four behaviours the design prototype settled, plus the overlay's
 * disk-wins rule and the meter maths the "Backlog, priced" tile is built on.
 */

import { describe, expect, test } from "bun:test";
import {
  ACTIVE_COLUMN_KEYS,
  ageInDays,
  applyOverlay,
  canNudge,
  cardMatches,
  cardsInScope,
  columnForStatus,
  computeMeters,
  DEFAULT_VIEW,
  dropIntoColumn,
  effectiveScope,
  EMPTY_FILTERS,
  EMPTY_OVERLAY,
  waitingCardCount,
  waitsOnYou,
  familyCounts,
  filterCards,
  formatAge,
  formatUsd,
  nudgeRanked,
  rankOf,
  sanitizeOverlay,
  showRankUi,
  sortCards,
  viewStateFromQuery,
  viewStateToQuery,
  visibleColumns,
  type BoardCard,
  type BoardColumnKey,
  type BoardOverlay,
  type EffectiveCard,
} from "./board-client-pure.ts";
import type { PlanPriority } from "./constants.ts";

function card(over: Partial<BoardCard> & { slug: string }): BoardCard {
  return {
    title: over.slug,
    description: null,
    statusNote: null,
    planStatus: "proposed",
    column: "proposed",
    statusDate: null,
    ageDays: null,
    mtimeMs: 0,
    priority: null,
    tags: [],
    relPath: `plans/${over.slug}.mdx`,
    hash: "h",
    followupsOpen: false,
    movesYou: 0,
    movesYouSteps: [],
    wikiUrl: `/wiki?wiki=mimir&page=${over.slug}`,
    family: "muninn",
    familySource: "slug",
    familyConfident: true,
    mixedRepos: false,
    estimate: null,
    ledger: null,
    ...over,
  };
}

function eff(over: Partial<BoardCard> & { slug: string }): EffectiveCard {
  const base = card(over);
  return { ...base, effectivePriority: base.priority, priorityIsDraft: false };
}

const est = (mid: number, low = mid / 2, high = mid * 2) => ({
  low,
  mid,
  high,
  prCount: 3,
  assumedCount: false,
  pool: "family" as const,
  poolKey: "muninn",
  sampleSize: 9,
  dollarsPerPR: { p25: low / 3, p50: mid / 3, p75: high / 3 },
});

describe("overlay: disk wins", () => {
  const cards = [
    card({ slug: "onDisk", priority: "p1" }),
    card({ slug: "noPriority" }),
    card({ slug: "ready1", column: "ready", planStatus: "ready" }),
  ];
  const overlay: BoardOverlay = {
    priority: { onDisk: "p3", noPriority: "p0" },
    order: { proposed: ["noPriority", "onDisk"], ready: ["ready1"] },
  };

  test("a disk priority is never overwritten by a draft", () => {
    const { cards: merged } = applyOverlay(cards, {}, overlay);
    const byS = Object.fromEntries(merged.map((c) => [c.slug, c]));
    expect(byS.onDisk!.effectivePriority).toBe("p1");
    expect(byS.onDisk!.priorityIsDraft).toBe(false);
    expect(byS.noPriority!.effectivePriority).toBe("p0");
    expect(byS.noPriority!.priorityIsDraft).toBe(true);
  });

  test("a column ranked on disk ignores the draft order entirely", () => {
    const disk = { proposed: ["onDisk", "noPriority"] };
    const { order, orderIsDraft } = applyOverlay(cards, disk, overlay);
    expect(order.proposed).toEqual(["onDisk", "noPriority"]);
    expect(orderIsDraft.proposed).toBe(false);
    // …while a column disk says nothing about still takes the draft.
    expect(order.ready).toEqual(["ready1"]);
    expect(orderIsDraft.ready).toBe(true);
  });

  test("the DISK order is filtered to the column's cards too — a promoted plan cannot offset the badges", () => {
    // queue.yaml ranks three, but `a` has since been promoted to ready. The
    // proposed badges must read #1,#2 over b and c, not #2,#3.
    const moved = [
      card({ slug: "a", column: "ready", planStatus: "ready" }),
      card({ slug: "b" }),
      card({ slug: "c" }),
    ];
    const { order, diskRanked } = applyOverlay(moved, { proposed: ["a", "b", "c"] });
    expect(order.proposed).toEqual(["b", "c"]);
    expect(rankOf(order, "proposed", "b")).toBe(0);
    expect(rankOf(order, "proposed", "c")).toBe(1);
    expect(diskRanked).toEqual(["proposed"]);
  });

  test("a disk-ranked column DROPS its draft order rather than keeping a dead one", () => {
    const draft: BoardOverlay = { priority: {}, order: { proposed: ["noPriority", "onDisk"] } };
    const { order, orderIsDraft, diskRanked, staleDraftColumns } = applyOverlay(
      cards,
      { proposed: ["onDisk"] },
      draft,
    );
    expect(order.proposed).toEqual(["onDisk"]);
    expect(orderIsDraft.proposed).toBe(false);
    expect(diskRanked).toEqual(["proposed"]);
    expect(staleDraftColumns).toEqual(["proposed"]);
  });
});

describe("a corrupt draft is dropped field by field, never trusted", () => {
  test("unknown priorities and non-string order entries do not survive the load", () => {
    const clean = sanitizeOverlay({
      priority: { good: "p1", bad: "p9", alsoBad: 3, nope: null },
      order: { proposed: ["a", 7, "b", null], nonsense: ["x"], ready: "not-a-list", blocked: [] },
    });
    expect(clean.priority).toEqual({ good: "p1" });
    expect(clean.order).toEqual({ proposed: ["a", "b"] });
  });
});

function facts(costUSD: number) {
  return {
    costUSD,
    landed: 2,
    merges: 2,
    activeHours: 3,
    findings: 4,
    maxRounds: 1,
    handovers: 0,
    sessions: 1,
    prs: [],
  };
}
