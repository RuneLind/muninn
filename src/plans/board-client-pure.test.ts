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
  daysBetween,
  formatDay,
  inFlightNote,
  standsStill,
  stillCardCount,
  stillLine,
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
  type Standstill,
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
    lastMerged: null,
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

describe("standing still", () => {
  const known: Standstill = { known: true, reason: null, today: "2026-12-31" };
  const unknown: Standstill = { ...known, known: false, reason: "why" };
  const running = (over: Partial<BoardCard> = {}) => eff({ slug: "s", planStatus: "in-flight", column: "in-flight", ...over });
  const merged = (day: string | null) => ({ lastMerged: { day, number: 1, url: null } });

  test("21 calendar days since the last merged pull request is still, 20 is not; a day ahead is not", () => {
    expect(standsStill(running(merged("2026-12-10")), known)).toBe(true);
    expect(standsStill(running(merged("2026-12-11")), known)).toBe(false);
    expect(standsStill(running(merged("2027-01-01")), known)).toBe(false);
    // Over both changes of the clock: days, not spans of 24 hours.
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
    expect(daysBetween("2026-10-24", "2026-10-26")).toBe(2);
  });

  test("the merged day wins over the status date, in both directions", () => {
    expect(standsStill(running({ statusDate: "2026-12-30", ...merged("2026-11-14") }), known)).toBe(true);
    expect(standsStill(running({ statusDate: "2026-01-01", ...merged("2026-12-30") }), known)).toBe(false);
  });

  test("no merged pull request counts from the status date; neither is not known", () => {
    expect(standsStill(running({ statusDate: "2026-12-10" }), known)).toBe(true);
    expect(standsStill(running({ statusDate: "2026-12-11" }), known)).toBe(false);
    expect(standsStill(running(), known)).toBeNull();
    expect(standsStill(running({ statusDate: "2026-99-99" }), known)).toBeNull();
  });

  test("a merged pull request with no date is not known: the status date does not answer for it", () => {
    expect(standsStill(running({ statusDate: "2026-01-01", ...merged(null) }), known)).toBeNull();
  });

  test("only a running plan can stand still, and none does while the ledger cannot tell", () => {
    for (const planStatus of ["proposed", "ready", "blocked", "shipped", null] as const)
      expect(standsStill(running({ planStatus, ...merged("2026-01-01") }), known)).toBeNull();
    expect(standsStill(running(merged("2026-01-01")), unknown)).toBeNull();
    expect(stillLine(running(merged("2026-01-01")), unknown)).toBeNull();
    expect(stillCardCount([running(merged("2026-01-01"))], unknown)).toBe(0);
  });

  test("the line says the fact and the day, with the year only when it is another", () => {
    expect(stillLine(running(merged("2026-11-14")), known)).toBe("No pull request since 14 November · 47 days");
    expect(stillLine(running(merged("2025-12-01")), known)).toBe("No pull request since 1 December 2025 · 395 days");
    expect(stillLine(running({ statusDate: "2026-11-24" }), known)).toBe("No pull request found · status from 24 November");
    expect(stillLine(running(merged("2026-12-30")), known)).toBeNull();
    expect(formatDay("2026-01-05", "2027-01-20")).toBe("5 January 2026");
  });

  test("the note in the In flight box", () => {
    const still = running(merged("2026-11-14"));
    const moves = running(merged("2026-12-30"));
    const open = running();
    const other = eff({ slug: "p", ...merged("2026-01-01") });
    expect(inFlightNote([other], known)).toBe("nothing running");
    expect(inFlightNote([moves, moves, other], known)).toBe("none of them stand still");
    expect(inFlightNote([still, moves], known)).toBe("1 of them stands still");
    expect(inFlightNote([still, still, moves], known)).toBe("2 of them stand still");
    expect(inFlightNote([still, moves, open], known)).toBe("1 of them stands still · 1 not known");
    expect(inFlightNote([still, moves], unknown)).toBe("not known if any stand still");
    expect(inFlightNote([still], known)).toBe("it stands still");
    expect(inFlightNote([moves], known)).toBe("it does not stand still");
    expect(inFlightNote([still], unknown)).toBe("not known if it stands still");
  });

  test("the filter keeps the plans that stand still, joins the others and is in the address", () => {
    const cards = [running({ slug: "a", ...merged("2026-11-14") }), running({ slug: "b", movesYou: 1, ...merged("2026-11-14") }), running({ slug: "c", movesYou: 1, ...merged("2026-12-30") }), eff({ slug: "d" })];
    const slugs = (f: Partial<typeof EMPTY_FILTERS>) => filterCards(cards, { ...EMPTY_FILTERS, ...f }, known).map((c) => c.slug);
    expect(slugs({ still: true })).toEqual(["a", "b"]);
    expect(slugs({ still: true, waiting: true })).toEqual(["b"]);
    expect(stillCardCount(cards, known)).toBe(2);
    const view = { ...DEFAULT_VIEW, filters: { ...EMPTY_FILTERS, still: true } };
    expect(viewStateToQuery(view)).toBe("?still=1");
    expect(viewStateFromQuery("?still=1").filters.still).toBe(true);
    expect(viewStateFromQuery("").filters.still).toBe(false);
    // It is a column every scope shows, so the scope stays the reader's.
    expect(effectiveScope(view)).toBe("active");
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
