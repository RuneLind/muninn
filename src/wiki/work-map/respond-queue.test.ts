import { describe, expect, test } from "bun:test";
import { buildRespondQueue, defaultBatch, needItemKey, type QueueInput, type RespondCard, type RespondCheck, type RespondStatusRow } from "./respond-queue.ts";
import { needKey } from "../../dashboard/views/components/wiki-work-card.ts";

const NOW = Date.UTC(2026, 11, 10, 12);
const DAY = 86_400_000;

function card(over: Partial<RespondCard> = {}): RespondCard {
  return { relPath: "plans/a.mdx", id: "O1", title: "Plan A", question: "Pick one?", lane: "ask", recommendation: "A", viewerAnswered: false, added: null, laneSince: null, ...over };
}
function input(over: Partial<QueueInput> = {}): QueueInput {
  return { needs: [], efforts: [], done: new Set(), checks: [], cards: [], status: [], now: NOW, today: "2026-12-10", ...over };
}
const check = (title: string, pr: number, state: string | null, kind = "verify"): RespondCheck => ({ kind, title, pr, state, mergedAt: state === "MERGED" ? "2026-12-09T10:00:00Z" : null });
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

  test("rule 2: an unknown state takes the sweep's when exactly one swept PR of the item's pages has that number", () => {
    const needs = [{ kind: "verify", title: "t", pages: ["plans/a.mdx"] }];
    const merged = { id: "o/r#7", state: "MERGED", mergedDay: "2026-12-08" };
    const one = buildRespondQueue(input({ needs, checks: [check("t", 7, null)], status: [row("plans/a.mdx", [merged])] }));
    expect(one.overtaken[0]!.overtakenBy).toEqual(["the sweep: #7 merged 08.12"]);
    // Two repos with #7: no single PR, so nothing is known.
    const two = buildRespondQueue(input({ needs, checks: [check("t", 7, null)], status: [row("plans/a.mdx", [merged, { id: "o/other#7", state: "MERGED", mergedDay: null }])] }));
    expect(two.overtaken).toEqual([]);
    // A page the item does not name is not read.
    const elsewhere = buildRespondQueue(input({ needs, checks: [check("t", 7, null)], status: [row("plans/b.mdx", [merged])] }));
    expect(elsewhere.overtaken).toEqual([]);
    // A check with no answer yet: nothing overtaken.
    expect(buildRespondQueue(input({ needs, checks: null, status: [row("plans/a.mdx", [merged])] })).overtaken).toEqual([]);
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
