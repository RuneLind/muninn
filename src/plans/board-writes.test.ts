/**
 * The write rules: the three modes, the draft-retirement decision, both gates,
 * the two request builders and the response/failure folding.
 */

import { describe, expect, test } from "bun:test";
import {
  admitPriorityEdit,
  applyPriorityResult,
  applyStatusResult,
  archiveControlState,
  ARCHIVE_READONLY_TITLE,
  classifyWriteFailure,
  foldRefusedPriority,
  isRankableColumn,
  NUDGE_OFF_SORT,
  NUDGE_RELOADING,
  NUDGE_RELOAD_FIRST,
  NUDGE_TERMINAL_COLUMN,
  ORDER_STALE_MESSAGE,
  orderDraftReason,
  orderRequest,
  parseBoardRefresh,
  parseOrderResult,
  parsePriorityResult,
  parseStatusResult,
  PLAN_READONLY_ENV,
  PRIORITY_STALE_MESSAGE,
  priorityControlState,
  priorityDraftReason,
  priorityRequest,
  prunedRankSlugs,
  prunedRankWarning,
  nudgeBlockedReason,
  queuedMovesDroppedNote,
  QUEUE_UNREADABLE_REASON,
  retainDraft,
  statusRequest,
  transportFailure,
  unknownColumnWarning,
  writeCapability,
  writeModeSentence,
  type WriteCapability,
} from "./board-writes.ts";
import { ACTIVE_COLUMN_KEYS, type BoardColumnKey } from "./board-client-pure.ts";
import { QUEUE_COLUMNS } from "./queue.ts";
import { WIKI_READONLY_ENV } from "../wiki/readonly.ts";
import type { PlanPriority, PlanStatus } from "./constants.ts";

const WRITE = writeCapability({ readonly: false, queueHash: "abc" });
const DRAFT = writeCapability({ readonly: true, queueHash: "abc" });
const OFF = writeCapability({ readonly: false, queueHash: null });
const RO_OFF = writeCapability({ readonly: true, queueHash: null });

function gate(over: Partial<Parameters<typeof nudgeBlockedReason>[0]> = {}) {
  return nudgeBlockedReason({
    rankUi: true,
    column: "ready",
    capability: WRITE,
    diskRanked: false,
    reloadPending: false,
    reloading: false,
    slug: "alpha",
    ...over,
  });
}

describe("writeCapability", () => {
  test("a writable instance owns both axes and retires the draft", () => {
    expect(WRITE).toMatchObject({
      orderMode: "write",
      priorityMode: "write",
      retirePriorityDraft: true,
      retireOrderDraft: true,
      readonly: false,
    });
  });

  test("a readonly instance keeps the draft — the overlay is all a reader has there", () => {
    expect(DRAFT).toMatchObject({
      orderMode: "draft",
      priorityMode: "draft",
      retirePriorityDraft: false,
      retireOrderDraft: false,
    });
  });

  test('an ABSENT queue.yaml ("") is writable — it is the bootstrap base, not a failure', () => {
    expect(writeCapability({ readonly: false, queueHash: "" }).orderMode).toBe("write");
  });

  test("an UNREADABLE queue.yaml turns ranking off and keeps priority writable", () => {
    expect(OFF.orderMode).toBe("off");
    expect(OFF.priorityMode).toBe("write");
    expect(OFF.orderOffReason).toBe(QUEUE_UNREADABLE_REASON);
    // The ORDER draft is the only ranking left, so it must not be retired —
    // but the priority axis is server-owned here, so that half must be.
    expect(OFF.retireOrderDraft).toBe(false);
    expect(OFF.retirePriorityDraft).toBe(true);
  });

  test("a READONLY instance with an unreadable queue turns ranking off too", () => {
    // The readonly branch used to short-circuit before it looked at the hash,
    // so this instance drafted an order over a column mimir really ranks and
    // never showed the banner saying why nothing could be saved.
    expect(RO_OFF.orderMode).toBe("off");
    expect(RO_OFF.orderOffReason).toBe(QUEUE_UNREADABLE_REASON);
    expect(RO_OFF.priorityMode).toBe("draft");
    expect(RO_OFF.retirePriorityDraft).toBe(false);
  });
});

describe("retainDraft", () => {
  const overlay = { priority: { alpha: "p0" as const }, order: { ready: ["alpha"] } };

  test("an unreadable queue keeps only the ORDER half", () => {
    // The bug this is the fix for: keeping the whole overlay left a stale draft
    // PRIORITY shadowing the server-owned priority axis — the chip rendered p0
    // off a draft with nothing on disk, and clicking p0 (the toggle-off
    // gesture) wrote p0 to the file with no visible change.
    expect(retainDraft(overlay, OFF)).toEqual({ priority: {}, order: { ready: ["alpha"] } });
  });
});

describe("foldRefusedPriority", () => {

  test("a plan whose priority is ON DISK folds into a note, never a draft entry", () => {
    // `applyOverlay` gives the frontmatter the win unconditionally, so a draft
    // entry for such a card is dead in EVERY direction — it can neither clear
    // the disk value (which is what clicking the level already set means) nor
    // replace it. Storing one would render a "1 priority draft" the reader
    // cannot see the effect of.
    const fold = foldRefusedPriority("p1");
    expect(fold.kind).toBe("note");
    expect(fold.kind === "note" && fold.message).toContain("p1");
    expect(fold.kind === "note" && fold.message).toContain(PLAN_READONLY_ENV);
  });
});

describe("priorityRequest", () => {
  const card = { slug: "alpha", priority: "p1" as const, hash: "h1" };

  test("clicking the one already on disk clears it, in the endpoint's one wire form", () => {
    expect(priorityRequest(card, "p1").priority).toBe("clear");
  });
});

describe("orderRequest", () => {
  test("posts exactly the one column that changed", () => {
    expect(orderRequest("ready", ["a", "b"], "q1")).toEqual({
      order: { ready: ["a", "b"] },
      baseHash: "q1",
    });
  });

  test("an empty list is a legal post — it un-ranks the column", () => {
    expect(orderRequest("ready", [], "q1")).toEqual({ order: { ready: [] }, baseHash: "q1" });
  });

  test('the bootstrap base ("") is sent as-is', () => {
    expect(orderRequest("ready", ["a"], "")?.baseHash).toBe("");
  });

  test("no base hash, or a terminal column, produces no request at all", () => {
    expect(orderRequest("ready", ["a"], null)).toBeNull();
    expect(orderRequest("shipped", ["a"], "q1")).toBeNull();
  });
});

describe("parsePriorityResult", () => {

  test("refuses a shape whose hash could not be a CAS base", () => {
    expect(parsePriorityResult({ slug: "a", priority: "p2", hash: "" })).toBeNull();
    expect(parsePriorityResult({ slug: "", priority: "p2", hash: "h" })).toBeNull();
    expect(parsePriorityResult({ slug: "a", priority: "urgent", hash: "h" })).toBeNull();
    expect(parsePriorityResult(null)).toBeNull();
    expect(parsePriorityResult([{ slug: "a" }])).toBeNull();
  });
});

describe("parseOrderResult", () => {
  test("adopts the merged order and drops empty columns", () => {
    expect(
      parseOrderResult({
        order: { ready: ["a"], blocked: [] },
        hash: "q2",
        written: true,
        deleted: false,
        warnings: ["dropped x"],
      }),
    ).toEqual({
      order: { ready: ["a"] },
      hash: "q2",
      written: true,
      deleted: false,
      warnings: ["dropped x"],
      unknownColumns: [],
    });
  });

  test("an unknown column in a SUCCESSFUL write is skipped, not fatal", () => {
    // It used to reject the whole 200 — a write that had already landed on
    // disk raised "a body this board does not understand — reload", and the
    // reader reloaded into the same key on the next write.
    const res = parseOrderResult({
      order: { ready: ["a"], shipped: ["b"] },
      hash: "q2",
      written: true,
      warnings: [],
    });
    expect(res?.order).toEqual({ ready: ["a"] });
    expect(res?.unknownColumns).toEqual(["shipped"]);
    expect(unknownColumnWarning("shipped")).toContain("shipped");
  });

  test('a delete answers hash "" — the bootstrap base, not a broken response', () => {
    const res = parseOrderResult({ order: {}, hash: "", written: false, deleted: true, warnings: [] });
    expect(res).toMatchObject({ hash: "", deleted: true });
    expect(res?.order).toEqual({});
  });

  test("refuses an off-contract body", () => {
    // A mistyped list under a KNOWN key still refuses: that one arms the badges.
    expect(parseOrderResult({ order: { ready: [1] }, hash: "q" })).toBeNull();
    expect(parseOrderResult({ order: {} })).toBeNull();
    expect(parseOrderResult("nope")).toBeNull();
  });
});

describe("applyPriorityResult", () => {
  const cards: Array<{ slug: string; priority: PlanPriority | null; hash: string }> = [
    { slug: "a", priority: null, hash: "h1" },
    { slug: "b", priority: "p3", hash: "h2" },
  ];

  test("replaces the card's priority AND its hash, leaving the rest identical", () => {
    const next = applyPriorityResult(cards, { slug: "a", priority: "p0", hash: "h9", written: true });
    expect(next[0]).toEqual({ slug: "a", priority: "p0", hash: "h9" });
    expect(next[1]).toBe(cards[1]!);
  });
});

describe("classifyWriteFailure", () => {

  test("a LOCKED 409 is a retry, not a reload — the board is not stale", () => {
    // Two conditions answer 409 and they need opposite recoveries. Branching on
    // the status alone told a reader whose only problem was a two-second wiki
    // write lock that their plan had changed on disk, and disabled the card
    // until they reloaded a board that was never stale.
    for (const surface of ["priority", "order", "status"] as const) {
      expect(
        classifyWriteFailure(409, { error: "another process holds the lock", locked: true }, surface),
      ).toEqual({ kind: "locked", message: "another process holds the lock", reload: false });
    }
  });

  test("400 and 404 offer Reload — both spell a board describing a corpus that moved", () => {
    // `no plan named "x"` is mimir's everyday lifecycle (a retired or renamed
    // plan): a 404 on the priority route, a 400 on the order route. Neither is
    // recoverable by clicking again, and both are fixed by a refetch.
    expect(classifyWriteFailure(404, { error: 'no plan named "gone"' }, "priority")).toEqual({
      kind: "stale",
      message: 'no plan named "gone"',
      reload: true,
    });
    expect(classifyWriteFailure(400, { error: 'no plan named "gone"' }, "order").reload).toBe(true);
    // 422 stays reload-free: a human has to go and fix a file by hand.
    expect(classifyWriteFailure(422, { error: "queue.yaml: unparseable YAML" }, "order").reload).toBe(false);
    // …and so does a transport failure, which says nothing about disk.
    expect(transportFailure("network").reload).toBe(false);
    expect(classifyWriteFailure(500, null, "order").reload).toBe(false);
  });
});

// The client rejects a nudge on any column outside `ACTIVE_COLUMN_KEYS`, and
// the server rejects any key outside `QUEUE_COLUMNS`. They were linked by a
// comment in each file; a column added to one and not the other would make the
// board draw a ▲▼ every press of which could only 400 (or, the other way, hide
// ranking on a column the file happily stores).
describe("the rankable column set", () => {
  test("is the same list the queue writer accepts", () => {
    expect([...ACTIVE_COLUMN_KEYS]).toEqual([...QUEUE_COLUMNS]);
  });
});

describe("parseBoardRefresh", () => {
  const card = {
    slug: "alpha",
    title: "Alpha",
    description: null,
    statusNote: null,
    planStatus: "ready",
    column: "ready",
    statusDate: "2026-08-01",
    ageDays: 3,
    mtimeMs: 1,
    priority: "p1",
    tags: ["x"],
    relPath: "plans/alpha.mdx",
    hash: "h1",
    followupsOpen: false,
    wikiUrl: "/wiki?wiki=mimir&relPath=plans/alpha.mdx",
    family: "muninn",
    familySource: "slug",
    familyConfident: false,
    mixedRepos: false,
    estimate: null,
    ledger: null,
  };
  const payload = {
    readonly: false,
    cards: [card],
    queue: { order: { ready: ["alpha"], shipped: ["alpha"] }, hash: "q1" },
    columns: [{ key: "ready", label: "Ready", scope: "active", hint: "h", tone: "--pb-ready" }],
    money: { available: false, reason: "the ledger is not answering" },
  };

  test("an absent queue.yaml and an unreadable one both survive the parse", () => {
    expect(parseBoardRefresh({ ...payload, queue: { order: {}, hash: "" } })?.queue.hash).toBe("");
    expect(parseBoardRefresh({ ...payload, queue: { order: {}, hash: null } })?.queue.hash).toBeNull();
  });

  test("what a Reload brings of who stands still: whole, or not known", () => {
    const standstill = { known: true, reason: null, today: "2026-12-31" };
    const last = { day: "2026-11-14", number: 7, url: "https://example.test/7" };
    const parse = (s: unknown, l: unknown) => {
      const b = parseBoardRefresh({ ...payload, standstill: s, cards: [{ ...card, lastMerged: l }] })!;
      return [b.standstill, b.cards[0]!.lastMerged] as const;
    };
    expect(parse(standstill, last)).toEqual([standstill, last]);
    expect(parse({ ...standstill, known: false, reason: "why" }, null)).toEqual([{ ...standstill, known: false, reason: "why" }, null]);
    for (const bad of [undefined, null, {}, { ...standstill, known: "yes" }, { ...standstill, today: undefined }, { ...standstill, today: "soon" }])
      expect(parse(bad, null)[0].known).toBe(false);
    // Null is «no pull request found», a sentence on the card, so a field that
    // is missing or broken must not become it.
    for (const bad of [undefined, 7, {}, { day: "soon" }, { day: 5 }]) expect(parse(standstill, bad)[1]?.day).toBeNull();
    expect(parse(standstill, undefined)[1]).not.toBeNull();
  });

  // ALL of it or NONE of it: the caller commits the parsed board wholesale, so
  // a body that goes wrong halfway must leave the previous board standing
  // rather than a half-adopted one whose cards and CAS bases disagree.
  test("refuses a body that would half-adopt", () => {
    expect(parseBoardRefresh({ ...payload, cards: [{ ...card, hash: 7 }] })).toBeNull();
    expect(parseBoardRefresh({ ...payload, cards: [{ ...card, priority: "urgent" }] })).toBeNull();
    expect(parseBoardRefresh({ ...payload, cards: [{ ...card, column: "nowhere" }] })).toBeNull();
    expect(parseBoardRefresh({ ...payload, cards: [{ ...card, tags: [1] }] })).toBeNull();
    expect(parseBoardRefresh({ ...payload, queue: { order: { ready: [1] }, hash: "q" } })).toBeNull();
    expect(parseBoardRefresh({ ...payload, queue: { order: {} } })).toBeNull();
    expect(parseBoardRefresh({ ...payload, money: { available: "yes", reason: null } })).toBeNull();
    expect(parseBoardRefresh({ ...payload, readonly: undefined })).toBeNull();
    expect(parseBoardRefresh({ ...payload, columns: [{ key: "ready" }] })).toBeNull();
    expect(parseBoardRefresh(null)).toBeNull();
    expect(parseBoardRefresh([payload])).toBeNull();
  });
});

describe("status writes (archive/restore)", () => {
  const statusCard: {
    slug: string;
    planStatus: PlanStatus | null;
    statusDate: string | null;
    ageDays: number | null;
    column: BoardColumnKey;
    followupsOpen: boolean;
    hash: string;
  } = {
    slug: "alpha",
    planStatus: "in-flight",
    statusDate: "2026-08-01",
    ageDays: 28,
    column: "in-flight",
    followupsOpen: false,
    hash: "h1",
  };

  test("statusRequest carries the card's CAS base", () => {
    expect(statusRequest({ slug: "alpha", hash: "h1" }, "abandoned")).toEqual({
      slug: "alpha",
      status: "abandoned",
      baseHash: "h1",
    });
  });

  test("parseStatusResult: contract in, junk out", () => {
    expect(
      parseStatusResult({ slug: "alpha", status: "abandoned", statusDate: "2026-08-29", hash: "h2", written: true }),
    ).toEqual({ slug: "alpha", status: "abandoned", statusDate: "2026-08-29", hash: "h2", written: true });
    // Nulls are legal — a noop can echo a plan whose status is outside the enum.
    expect(parseStatusResult({ slug: "alpha", status: null, statusDate: null, hash: "h2" })).toEqual({
      slug: "alpha",
      status: null,
      statusDate: null,
      hash: "h2",
      written: false,
    });
    expect(parseStatusResult({ slug: "alpha", status: "deleted", statusDate: null, hash: "h2" })).toBeNull();
    expect(parseStatusResult({ slug: "alpha", status: "abandoned", statusDate: 5, hash: "h2" })).toBeNull();
    expect(parseStatusResult({ slug: "alpha", status: "abandoned", statusDate: null, hash: "" })).toBeNull();
    expect(parseStatusResult(null)).toBeNull();
  });
});
