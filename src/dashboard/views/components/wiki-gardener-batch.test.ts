import { describe, expect, test } from "bun:test";
import { batchHeadHtml, batchProgressText, planBatch, type BatchCard } from "./wiki-gardener-batch.ts";

const card = (id: string, over: Partial<BatchCard> = {}): BatchCard => ({
  id,
  status: "draft",
  groupKey: null,
  targetPath: `sources/${id}.mdx`,
  category: null,
  ...over,
});

describe("planBatch", () => {

  test("approve leaves locked, drifted and same-page drafts for a human; reject takes them", () => {
    const cards = [
      card("ok"),
      card("locked", { factcheck: { needsRedraft: true } }),
      card("unknown", { factcheckUnknown: true }),
      card("drift", { drifted: "hash moved" }),
      card("twin1", { targetPath: "sources/Same.mdx" }),
      card("twin2", { targetPath: "sources/Same.mdx" }),
    ];
    const approve = planBatch(cards, "ai", "approve");
    expect(approve.ids).toEqual(["ok"]);
    expect(Object.fromEntries(approve.skipped)).toEqual({
      "fact-check lock": 2,
      "page changed since drafting": 1,
      "another draft writes the same page": 2,
    });
    expect(planBatch(cards, "ai", "reject").ids).toEqual(["ok", "locked", "unknown", "drift", "twin1", "twin2"]);
  });

  test("a same-page twin hidden by a filter still blocks the visible one", () => {
    const visible = [card("twin1", { targetPath: "p.mdx" })];
    const all = [...visible, card("twin2", { targetPath: "p.mdx", category: "entertainment" })];
    expect(planBatch(visible, "ai", "approve", new Set(), all).ids).toEqual([]);
  });

  test("a card with a Redraft in flight is skipped by both verbs", () => {
    const cards = [card("a"), card("b")];
    expect(planBatch(cards, "ai", "reject", new Set(["a"])).ids).toEqual(["b"]);
  });
});

// Fix round 1 batch 1 (review findings 1, 5).
import { answerCardNote, batchStopReason, UNCOMMITTED_NOTE, uncommittedNote } from "./wiki-gardener-batch.ts";

describe("planBatch — a page another row already wrote", () => {
  test("a create draft whose page an applied row wrote is left out", () => {
    const cards = [
      card("A", { status: "applied", targetPath: "sources/Fable.mdx", mode: "create" }),
      card("B", { targetPath: "sources/Fable.mdx", mode: "create" }),
    ];
    const plan = planBatch(cards, "ai", "approve");
    expect(plan.ids).toEqual([]);
    expect(Object.fromEntries(plan.skipped)).toEqual({ "page written since drafting": 1 });
  });

  test("an update draft of a page an applied row wrote is taken: that is the normal update", () => {
    const cards = [
      card("A", { status: "applied", targetPath: "sources/Fable.mdx", mode: "create" }),
      card("U", { targetPath: "sources/Fable.mdx", mode: "update" }),
    ];
    expect(planBatch(cards, "ai", "approve").ids).toEqual(["U"]);
  });
});

describe("batchStopReason", () => {
  test("a fault every card shares stops the batch", () => {
    expect(batchStopReason({ status: 500, outcome: "error", error: "bot has no wikiDir configured" })).toContain("bot has no wikiDir");
    expect(batchStopReason({ status: 403, outcome: "", error: "read-only" })).toContain("read-only");
    expect(batchStopReason({ status: 0, outcome: "", error: "Network error: x" })).toContain("Network error");
    // An `error` outcome has turned its row terminal, whatever the status says.
    expect(batchStopReason({ status: 200, outcome: "error", error: "" })).toBe("HTTP 200");
  });

  test("one card's own refusal does not", () => {
    expect(batchStopReason({ status: 409, outcome: "", error: "collision" })).toBeNull();
    expect(batchStopReason({ status: 200, outcome: "stale", error: "" })).toBeNull();
    expect(batchStopReason({ status: 200, outcome: "applied", error: "" })).toBeNull();
  });

  test("an applied card whose commit did not land stops the batch: every later card shares the fault", () => {
    expect(batchStopReason({ status: 200, outcome: "applied", error: "", uncommitted: true })).toContain("commit");
    // A commit that had nothing to do, or a wiki outside git, stops nothing.
    expect(batchStopReason({ status: 200, outcome: "applied", error: "", uncommitted: false })).toBeNull();
  });
});

// Fix round 1 batch 2 (review finding 4).
import { WIKI_READONLY_BLOCKED_SELECTOR } from "./wiki-readonly-client.ts";

// Fix round 2 batch 1 (batch-3 verify findings 1, 2).
import { narrowBatch } from "./wiki-gardener-batch.ts";

describe("narrowBatch", () => {
  test("never adds a draft that arrived after the plan", () => {
    const fresh = [card("a"), card("new")];
    expect(narrowBatch(["a"], [card("a")], fresh, "approve", new Set())).toEqual(["a"]);
  });

  test("drops a row settled or drifted on the fresh listing, or settled in this tab", () => {
    // c is an update draft, so only its local status (not the written-page check) drops it.
    const local = [card("a"), card("b"), card("c", { status: "applied", mode: "update" }), card("d")];
    const fresh = [card("a", { status: "rejected" }), card("b", { drifted: "moved" }), card("c", { mode: "update" }), card("d")];
    expect(narrowBatch(["a", "b", "c", "d"], local, fresh, "approve", new Set())).toEqual(["d"]);
  });

  test("drops a row a single click is working on, and one gone from the listing", () => {
    expect(narrowBatch(["a", "b"], [card("a"), card("b")], [card("a")], "approve", new Set(["a"]))).toEqual([]);
  });
});

// Fix round 2 batch 2 (batch-1 verify finding 3).
describe("planBatch — an applied twin blocks only a draft made before it", () => {
  test("a page applied long before the draft (since deleted or moved) does not block it", () => {
    const cards = [
      card("old", { status: "applied", targetPath: "p.mdx", mode: "create", resolvedAt: 1_000 }),
      card("new", { targetPath: "p.mdx", mode: "create", createdAt: 5_000 }),
    ];
    expect(planBatch(cards, "ai", "approve").ids).toEqual(["new"]);
  });

  test("a page applied after the draft was made blocks it, under its own reason", () => {
    const cards = [
      card("twin", { status: "applied", targetPath: "p.mdx", mode: "create", resolvedAt: 9_000 }),
      card("late", { targetPath: "p.mdx", mode: "create", createdAt: 5_000 }),
    ];
    const plan = planBatch(cards, "ai", "approve");
    expect(plan.ids).toEqual([]);
    expect(Object.fromEntries(plan.skipped)).toEqual({ "page written since drafting": 1 });
  });
});

// Three sections and their chips.
import { sectionCounts, sectionLabel, sectionOf } from "./wiki-gardener-batch.ts";

describe("sections", () => {

  test("Approve all on Life leaves the AI and entertainment drafts alone", () => {
    const cards = [card("a"), card("l", { targetPath: "life/sources/L.mdx" }), card("e", { targetPath: "life/sources/E.mdx", category: "entertainment" })];
    expect(planBatch(cards, "life", "approve").ids).toEqual(["l"]);
  });
});

// Fix round 1 batch 1 (review findings 3, 4): the life domain is read off every row, not live drafts.
import { hasLifeDomain } from "./wiki-gardener-batch.ts";

test("a commit refused while git waits for a person: the note says what it waits for", () => {
  const answer = { uncommitted: true, commitReason: "git-operation", commitDetail: "unmerged paths (index.md)" };
  expect(uncommittedNote(answer)).toBe("Written and logged, but not committed: unmerged paths (index.md).");
  expect(uncommittedNote({ ...answer, uncommitted: false })).toBeNull();
});
