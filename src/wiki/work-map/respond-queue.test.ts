import { describe, expect, test } from "bun:test";
import * as queueModule from "./respond-queue.ts";
import { buildRespondQueue, defaultBatch, needItemKey, type QueueInput, type RespondCard, type RespondCheck, type RespondStatusRow } from "./respond-queue.ts";
import { needKey, needMarksReader, type ChecksView } from "../../dashboard/views/components/wiki-work-card.ts";

const NOW = Date.UTC(2026, 11, 10, 12);
const DAY = 86_400_000;

function card(over: Partial<RespondCard> = {}): RespondCard {
  return { relPath: "plans/a.mdx", id: "O1", title: "Plan A", question: "Pick one?", lane: "ask", recommendation: "A", viewerAnswered: false, added: null, laneSince: null, ...over };
}
function input(over: Partial<QueueInput> = {}): QueueInput {
  return { needs: [], efforts: [], done: new Set(), checks: [], cards: [], status: [], now: NOW, today: "2026-12-10", ...over };
}
const check = (title: string, pr: number, state: string | null, kind = "verify", asksForIt = true, repo: string | null = "o/r"): RespondCheck =>
  ({ kind, title, pr, state, mergedAt: state === "MERGED" ? "2026-12-09T10:00:00Z" : null, asksForIt, repo }) as RespondCheck;
const row = (relPath: string, prs: RespondStatusRow["prs"] = [], verdicts: string[] = []): RespondStatusRow => ({ relPath, title: `T ${relPath}`, verdicts: verdicts.map((id) => ({ id })), prs });

describe("buildRespondQueue", () => {
  test("the item key is the card's done key", () => {
    expect(needItemKey({ kind: "verify", title: "x|y" })).toBe(needKey({ kind: "verify", title: "x|y" }));
  });

  test("rule 1: a done Needs you item and a kept close card are left out; a repeated item counts once", () => {
    const needs = [{ kind: "verify", title: "a", pages: [] }, { kind: "verify", title: "b", pages: [] }, { kind: "verify", title: "b", pages: [] }];
    const q = buildRespondQueue(input({ needs, done: new Set(["verify|a"]), cards: [card({ lane: "close" })], hiddenCard: (c) => c.lane === "close" }));
    expect(q.bands.later.map((i) => i.key)).toEqual(["need:verify|b"]);
  });

  test("rules 2–3: every PR merged by GitHub overtakes the item, with each merge as its fact", () => {
    const q = buildRespondQueue(input({ needs: [{ kind: "decision", title: "merge #4 and #5", pages: [] }], checks: [check("merge #4 and #5", 4, "MERGED", "decision"), check("merge #4 and #5", 5, "MERGED", "decision")] }));
    expect(q.overtaken).toHaveLength(1);
    expect(q.overtaken[0]!.overtakenBy).toEqual(["GitHub: #4 merged 09.12", "GitHub: #5 merged 09.12"]);
    expect(q.bands.now.length + q.bands.week.length + q.bands.later.length).toBe(0);
  });

  test("rule 3: one PR still open keeps it in the bands, and the merged one is «the facts moved» (rule 4)", () => {
    const q = buildRespondQueue(input({ needs: [{ kind: "verify", title: "t", pages: [] }], checks: [check("t", 4, "MERGED"), check("t", 5, "OPEN")] }));
    expect(q.overtaken).toEqual([]);
    expect(q.bands.later[0]!.score.parts).toEqual([{ points: 15, reason: "the facts moved: GitHub: #4 merged 09.12" }]);
  });

  test("rule 3: no PR entries, or entries of another item, overtake nothing", () => {
    const q = buildRespondQueue(input({ needs: [{ kind: "verify", title: "t", pages: [] }], checks: [check("other", 4, "MERGED")] }));
    expect(q.overtaken).toEqual([]);
    expect(q.bands.later[0]!.score.total).toBe(0);
  });

  test("rule 2: an unknown state takes the sweep's only for the repo the check named; an entry with no repo stays unknown", () => {
    const needs = [{ kind: "verify", title: "t", pages: ["plans/a.mdx"] }];
    const merged = { id: "o/r#7", state: "MERGED", mergedDay: "2026-12-08" };
    const movedOf = (q: ReturnType<typeof buildRespondQueue>) => q.bands.later[0]?.score.parts.map((p) => p.reason) ?? [];
    // Named repo, swept as merged: a moved fact, never an overtaking (rule 3 reads GitHub's state only).
    const one = buildRespondQueue(input({ needs, checks: [check("t", 7, null)], status: [row("plans/a.mdx", [merged])] }));
    expect(one.overtaken).toEqual([]);
    expect(movedOf(one)).toEqual(["the facts moved: the sweep: #7 merged 08.12"]);
    // No repo: the checker saw several candidates; the sweep holding one of them settles nothing.
    const ambiguous = buildRespondQueue(input({ needs, checks: [check("t", 7, null, "verify", true, null)], status: [row("plans/a.mdx", [merged])] }));
    expect(movedOf(ambiguous)).toEqual([]);
    // Another repo's #7 is another PR.
    const other = buildRespondQueue(input({ needs, checks: [check("t", 7, null)], status: [row("plans/a.mdx", [{ ...merged, id: "o/x#7" }])] }));
    expect(movedOf(other)).toEqual([]);
    // A page the item does not name is not read.
    const elsewhere = buildRespondQueue(input({ needs, checks: [check("t", 7, null)], status: [row("plans/b.mdx", [merged])] }));
    expect(movedOf(elsewhere)).toEqual([]);
  });

  test("rule 3: a merged PR the item does not ask for is a moved fact, not an overtaking", () => {
    const q = buildRespondQueue(input({ needs: [{ kind: "verify", title: "check after #4", pages: [] }], checks: [check("check after #4", 4, "MERGED", "verify", false)] }));
    expect(q.overtaken).toEqual([]);
    expect(q.bands.later[0]!.score.parts).toEqual([{ points: 15, reason: "the facts moved: GitHub: #4 merged 09.12" }]);
  });

  test("rule 3: overtaken is exactly the set Overview strikes, for every need", () => {
    const STATES = ["MERGED", "OPEN", "CLOSED", null] as const;
    const singles = STATES.flatMap((state) => [true, false].map((asks) => ({ state, asks })));
    const sets = [[], ...singles.map((s) => [s]), ...singles.flatMap((a) => singles.map((b) => [a, b]))];
    const needs = sets.map((_, i) => ({ kind: "verify", title: `n${i}`, pages: ["plans/a.mdx"] }));
    // asksForIt is per item in the checker: an item's entries share it (the first entry's).
    const checks = sets.flatMap((set, i) => set.map((e, j) => ({ kind: "verify", title: `n${i}`, pr: 4 + j, state: e.state, mergedAt: e.state === "MERGED" ? "2026-12-09T10:00:00Z" : null, asksForIt: set[0]!.asks, repo: "o/r" })));
    // A sweep that would merge every unknown entry: it must not change the strike.
    const status = [row("plans/a.mdx", [{ id: "o/r#4", state: "MERGED", mergedDay: "2026-12-08" }, { id: "o/r#5", state: "MERGED", mergedDay: "2026-12-08" }])];
    const q = buildRespondQueue(input({ needs, checks: checks as RespondCheck[], status }));
    const marks = needMarksReader(needs, { answerRunAt: 1, body: { needs: checks } } as unknown as ChecksView, 1);
    const struck = needs.filter((_, i) => marks(i).struck).map((n) => `need:${needItemKey(n)}`);
    expect(struck.length).toBeGreaterThan(0);
    expect(q.overtaken.map((it) => it.key).sort()).toEqual(struck.sort());
  });

  test("rule 8: waits is read as the join rewrote it: a marker to a page gone from the listing becomes its stem", () => {
    const raw = [{ kind: "followup", title: "a", pages: [], waits: "fag on ⟦plans/gone.mdx⟧" }, { kind: "followup", title: "b", pages: [] }];
    const joined = [{ waits: "fag on gone" }, {}];
    const fn = (queueModule as Record<string, unknown>).needsWithJoinedWaits as ((r: typeof raw, j: typeof joined) => { kind: string; title: string; waits?: string }[]) | undefined;
    expect(typeof fn).toBe("function");
    const out = fn!(raw, joined);
    expect(out.map((n) => [n.kind, n.title, n.waits])).toEqual([["followup", "a", "fag on gone"], ["followup", "b", undefined]]);
  });

  test("rule 4: the Status list's «Facts moved» on the item's page moves the facts, for a card too", () => {
    const q = buildRespondQueue(input({ needs: [{ kind: "stale", title: "t", pages: ["Plans/A.mdx"] }], cards: [card({ lane: "pass", recommendation: null })], status: [row("plans/a.mdx", [], ["facts-moved"])] }));
    const all = q.bands.later;
    expect(all.map((i) => i.score.parts.map((p) => p.points))).toEqual([[15], [15]]);
    expect(all[0]!.score.parts[0]!.reason).toBe("the facts moved: a merge or Jira change after the status date of T plans/a.mdx");
  });

  test("rule 5: the item's own effort first, else the first of its pages an effort holds; a card's page's effort", () => {
    const efforts = [
      { id: "e1", state: "active", pages: [{ id: "plans/b.mdx" }] },
      { id: "e2", state: "cooling", pages: [{ id: "plans/a.mdx" }] },
    ];
    const q = buildRespondQueue(input({
      efforts,
      needs: [{ kind: "verify", title: "own", pages: ["plans/a.mdx"], effort: "e1" }, { kind: "verify", title: "by page", pages: ["plans/x.mdx", "plans/a.mdx"] }],
      cards: [card({ lane: "pass", relPath: "plans/b.mdx" })],
    }));
    const pts = Object.fromEntries([...q.bands.now, ...q.bands.week, ...q.bands.later].map((i) => [i.title, i.score.total]));
    expect(pts).toEqual({ own: 15, "by page": 8, "Pick one?": 15 });
  });

  test("rule 6–7: a card's days waited and one click per lane; an answered card is no one click", () => {
    const added = new Date(NOW - 9 * DAY).toISOString();
    const q = buildRespondQueue(input({
      cards: [
        card({ id: "C", lane: "close", added }),
        card({ id: "A", lane: "ask", added }),
        card({ id: "D", lane: "ask", viewerAnswered: true, added }),
        card({ id: "N", lane: "ask", recommendation: null, added }),
        card({ id: "P", lane: "pass", added }),
      ],
    }));
    const by = Object.fromEntries(q.bands.later.map((i) => [i.card!.id, i.score.parts.map((p) => `${p.reason} +${p.points}`)]));
    expect(by).toEqual({
      C: ["waited 9 d +3", "one click: it is answered: close the card +10"],
      A: ["waited 9 d +3", "one click: the card recommends A +10"],
      D: ["waited 9 d +3"],
      N: ["waited 9 d +3"],
      P: ["waited 9 d +3"],
    });
  });

  test("rule 8: a Needs you item's waits scores and its due shows unscored", () => {
    const q = buildRespondQueue(input({ needs: [{ kind: "decision", title: "t", pages: [], due: "2026-12-11", waits: "fag" }] }));
    expect(q.bands.later[0]!.score.parts).toEqual([{ points: 0, reason: "due 11.12, in 1 d, not scored yet" }, { points: 15, reason: "waits: fag" }]);
    const on = buildRespondQueue(input({ dueScored: true, needs: [{ kind: "decision", title: "t", pages: [], due: "2026-12-11" }] }));
    expect(on.bands.now).toHaveLength(1);
  });

  test("rule 9: default-lane cards form their own group; the batch takes those with a recommendation not yet answered; groups sort by score", () => {
    const old = new Date(NOW - 30 * DAY).toISOString();
    const q = buildRespondQueue(input({
      cards: [
        card({ id: "D1", lane: "default" }),
        card({ id: "D2", lane: "default", added: old }),
        card({ id: "D3", lane: "default", recommendation: null }),
        card({ id: "D4", lane: "default", viewerAnswered: true }),
      ],
    }));
    expect(q.defaults.map((i) => i.card!.id)).toEqual(["D2", "D1", "D3", "D4"]);
    expect(defaultBatch(q).map((c) => c.id)).toEqual(["D2", "D1"]);
    expect(q.bands.later).toEqual([]);
  });

  // Fix round 1 batch 3 (I): a card whose page's facts moved stays in the batch, carrying the verdict's own reason.
  test("rule 9: a batch card whose page has «Facts moved» keeps its place and carries the verdict's reason", () => {
    const reason = "example/app#9 merged 2026-12-08, after status_date 2026-11-30";
    const q = buildRespondQueue(input({
      cards: [card({ id: "D1", lane: "default" }), card({ id: "D2", lane: "default", relPath: "plans/b.mdx" })],
      status: [{ relPath: "plans/a.mdx", title: "Plan A", verdicts: [{ id: "facts-moved", reason }], prs: [] }],
    }));
    const batch = defaultBatch(q);
    expect(batch.map((c) => c.id).sort()).toEqual(["D1", "D2"]);
    expect(batch.find((c) => c.id === "D1")!.moved).toBe(`Facts moved on Plan A: ${reason}`);
    expect(batch.find((c) => c.id === "D2")!.moved).toBeUndefined();
  });

  describe("rule 10: what the sweep adds to a Needs you item", () => {
    const need = { kind: "blocked", title: "t", pages: ["plans/a.mdx"] };
    const swept = (over: Partial<RespondStatusRow["prs"][number]> = {}) => ({ id: "o/r#4", state: "MERGED", mergedDay: "2026-12-09", inProd: true, release: "26.327.1", releaseDay: "2026-11-24", ...over });
    const factsOf = (over: Partial<QueueInput>) => {
      const q = buildRespondQueue(input({ needs: [need], checks: [check("t", 4, "MERGED", "blocked", false)], status: [row("plans/a.mdx", [swept()])], ...over }));
      return [...q.overtaken, ...q.bands.now, ...q.bands.week, ...q.bands.later].find((i) => i.needKey === "blocked|t")!.sweepFacts;
    };

    test("a merged PR in a published release: the first release and its day", () => {
      expect(factsOf({})).toEqual([{ tone: "done", text: "In prod: #4 since 24.11 (release 26.327.1)" }]);
    });

    test("the release or its day missing is left out of the line; a state the sweep lacks adds nothing", () => {
      const line = (over: Partial<RespondStatusRow["prs"][number]>) => factsOf({ status: [row("plans/a.mdx", [swept(over)])] })?.map((f) => f.text);
      expect(line({ releaseDay: null })).toEqual(["In prod: #4 (release 26.327.1)"]);
      expect(line({ release: null, releaseDay: null })).toEqual(["In prod: #4"]);
      expect(factsOf({ status: [row("plans/a.mdx", [swept({ inProd: false, release: null, releaseDay: null })])] })).toEqual([{ tone: "info", text: "Not in prod: #4 is in no published release yet" }]);
      expect(line({ inProd: null })).toBeUndefined();
      expect(line({ inProd: undefined })).toBeUndefined();
      // A repo the wiki lists as publishing no release: merged is finished there, and the sweep reads no release for it.
      const none = { inProd: null, release: null, releaseDay: null };
      expect(factsOf({ status: [row("plans/a.mdx", [swept({ ...none, noProd: true })])] })).toEqual([{ tone: "done", text: "Merged 09.12: #4, this repo has no release" }]);
      expect(line({ ...none, noProd: true, mergedDay: null })).toEqual(["Merged: #4, this repo has no release"]);
      expect(line({ ...none, noProd: false })).toBeUndefined();
      // A release the sweep did read wins over the flag.
      expect(line({ noProd: true })).toEqual(["In prod: #4 since 24.11 (release 26.327.1)"]);
      expect(line({ ...none, inProd: false, noProd: true })).toEqual(["Not in prod: #4 is in no published release yet"]);
      expect(factsOf({ status: [] })).toBeUndefined();
      expect(factsOf({ status: null })).toBeUndefined();
    });

    test("the PR is matched by repo and number in any case, on any Status row, and only where the sweep lists it merged", () => {
      expect(factsOf({ status: [row("plans/other.mdx", [swept({ id: "O/R#4" })])] })?.[0]!.text).toBe("In prod: #4 since 24.11 (release 26.327.1)");
      expect(factsOf({ checks: [check("t", 4, "MERGED", "blocked", false, "O/R")] })?.[0]!.text).toBe("In prod: #4 since 24.11 (release 26.327.1)");
      expect(factsOf({ status: [row("plans/a.mdx", [swept({ id: "o/other#4" })])] })).toBeUndefined();
      expect(factsOf({ status: [row("plans/a.mdx", [swept({ id: "o/r#40" })])] })).toBeUndefined();
      expect(factsOf({ status: [row("plans/a.mdx", [swept({ state: "OPEN" })])] })).toBeUndefined();
      // two rows list it merged: the first one's facts
      expect(factsOf({ status: [row("plans/x.mdx", [swept({ release: "first.1", releaseDay: "2026-11-20" })]), row("plans/a.mdx", [swept()])] })?.[0]!.text).toBe("In prod: #4 since 20.11 (release first.1)");
      // a row that lists it open does not hide a later row that lists it merged
      expect(factsOf({ status: [row("plans/x.mdx", [swept({ state: "OPEN", inProd: null })]), row("plans/a.mdx", [swept()])] })).toHaveLength(1);
    });

    test("a PR GitHub does not report merged gets no line; an entry with no repo neither", () => {
      expect(factsOf({ checks: [check("t", 4, "OPEN", "blocked", false)] })).toBeUndefined();
      expect(factsOf({ checks: [check("t", 4, "CLOSED", "blocked", false)] })).toBeUndefined();
      expect(factsOf({ checks: [check("t", 4, "MERGED", "blocked", false, null)] })).toBeUndefined();
      expect(factsOf({ checks: [] })).toBeUndefined();
      expect(factsOf({ checks: null })).toBeUndefined();
      // no repo on the entry: not even a swept PR whose id reads as the missing repo's
      expect(factsOf({ checks: [check("t", 4, "MERGED", "blocked", false, null)], status: [row("plans/a.mdx", [swept({ id: "null#4" })])] })).toBeUndefined();
      // GitHub did not answer: rule 2 takes the merge from the sweep on the item's page, and the release with it
      expect(factsOf({ checks: [check("t", 4, null, "blocked", false)] })).toEqual([{ tone: "done", text: "In prod: #4 since 24.11 (release 26.327.1)" }]);
      expect(factsOf({ checks: [check("t", 4, null, "blocked", false)], status: [row("plans/other.mdx", [swept()])] })).toBeUndefined();
    });

    test("each merged PR gets its own line, in the check's order; an overtaken item gets them too", () => {
      const status = [row("plans/a.mdx", [swept(), swept({ id: "o/r#5", inProd: false, release: null, releaseDay: null })])];
      const both = [check("t", 5, "MERGED", "blocked"), check("t", 4, "MERGED", "blocked")];
      const q = buildRespondQueue(input({ needs: [need], checks: both, status }));
      expect(q.overtaken[0]!.sweepFacts!.map((f) => f.text)).toEqual(["Not in prod: #5 is in no published release yet", "In prod: #4 since 24.11 (release 26.327.1)"]);
    });

    test("«Close the plan?» on the first of its pages that has it, after the PR lines; the page is named when the item has several", () => {
      const close = (relPath: string, reason?: string): RespondStatusRow => ({ relPath, title: `T ${relPath}`, verdicts: [{ id: "close-plan", ...(reason ? { reason } : {}) }], prs: relPath === "plans/a.mdx" ? [swept()] : [] });
      const reason = "TEST-1 «Ferdig» in Jira, and the plan is in-flight";
      expect(factsOf({ status: [close("plans/a.mdx", reason)] })).toEqual([
        { tone: "done", text: "In prod: #4 since 24.11 (release 26.327.1)" },
        { tone: "info", text: `Close the plan? ${reason}` },
      ]);
      expect(factsOf({ checks: [], status: [close("plans/a.mdx")] })).toEqual([{ tone: "info", text: "Close the plan?" }]);
      const two = { ...need, pages: ["plans/b.mdx", "plans/c.mdx", "plans/d.mdx"] };
      const q = buildRespondQueue(input({ needs: [two], status: [row("plans/b.mdx", [], ["facts-moved"]), close("plans/d.mdx", "later"), close("plans/c.mdx", reason)] }));
      expect(q.bands.later[0]!.sweepFacts).toEqual([{ tone: "info", text: `Close the plan? ${reason} (T plans/c.mdx)` }]);
      const pair = buildRespondQueue(input({ needs: [{ ...need, pages: ["plans/b.mdx", "plans/c.mdx"] }], status: [close("plans/c.mdx", reason)] }));
      expect(pair.bands.later[0]!.sweepFacts![0]!.text).toBe(`Close the plan? ${reason} (T plans/c.mdx)`);
      // Fix round 1 batch 1: a plan closed from the Status tab keeps its row and its verdicts until the next read
      const closed = (planStatus: string | null) => factsOf({ checks: [], status: [{ ...close("plans/a.mdx", reason), planStatus }] })?.map((f) => f.text);
      expect(["shipped", "superseded", "abandoned", "proposed", "anything else"].map(closed)).toEqual([undefined, undefined, undefined, undefined, undefined]);
      expect(["in-flight", "blocked", "ready"].map(closed)).toEqual([[`Close the plan? ${reason}`], [`Close the plan? ${reason}`], [`Close the plan? ${reason}`]]);
      // a status the row does not carry leaves the verdict standing
      expect(closed(null)).toEqual([`Close the plan? ${reason}`]);
      // a closed first page does not hide a later page's verdict
      const later = buildRespondQueue(input({ needs: [{ ...need, pages: ["plans/b.mdx", "plans/c.mdx"] }], status: [{ ...close("plans/b.mdx", "old"), planStatus: "shipped" }, close("plans/c.mdx", reason)] }));
      expect(later.bands.later[0]!.sweepFacts![0]!.text).toBe(`Close the plan? ${reason} (T plans/c.mdx)`);
      // another page's verdict is not the item's
      expect(factsOf({ checks: [], status: [close("plans/z.mdx", reason)] })).toBeUndefined();
    });

    test("the lines move no score and no group, and a card gets none", () => {
      const plain = buildRespondQueue(input({ needs: [need], checks: [check("t", 4, "MERGED", "blocked", false)], status: [] }));
      const withFacts = buildRespondQueue(input({ needs: [need], checks: [check("t", 4, "MERGED", "blocked", false)], status: [{ ...row("plans/a.mdx", [swept()]), verdicts: [{ id: "close-plan", reason: "r" }] }], cards: [card()] }));
      expect(withFacts.bands.later.find((i) => i.needKey)!.score).toEqual(plain.bands.later[0]!.score);
      expect(withFacts.overtaken).toEqual([]);
      expect([...withFacts.bands.now, ...withFacts.bands.week, ...withFacts.bands.later].find((i) => i.card)!.sweepFacts).toBeUndefined();
    });
  });

  test("bands follow the score: Now from 55, This week from 35", () => {
    const efforts = [{ id: "e", state: "active", pages: [{ id: "plans/a.mdx" }] }];
    const q = buildRespondQueue(input({
      efforts,
      checks: [check("hot", 1, "MERGED"), check("hot", 2, "OPEN")],
      status: [row("plans/a.mdx", [], ["facts-moved"])],
      needs: [
        { kind: "verify", title: "hot", pages: ["plans/a.mdx"], effort: "e", waits: "fag" }, // 15 + 15 + 15 = 45
        { kind: "verify", title: "warm", pages: ["plans/a.mdx"], effort: "e", waits: "fag" }, // 45 too: moved by the page
        { kind: "verify", title: "cold", pages: [] },
      ],
      cards: [card({ relPath: "plans/a.mdx", lane: "ask", added: new Date(NOW - 45 * DAY).toISOString() })], // 15 + 15 + 15 + 10 = 55
    }));
    expect(q.bands.now.map((i) => i.score.total)).toEqual([55]);
    expect(q.bands.week.map((i) => i.title)).toEqual(["hot", "warm"]);
    expect(q.bands.later.map((i) => i.title)).toEqual(["cold"]);
  });
});
