/**
 * The Explained tab's pure half (Discuss v3 P5, `wiki-explained-model.ts`):
 * the thread's turns grouped into cards by origin, the rows in last-turn
 * order, the D10 row, a link's `&turn=` and the `sessionStorage` memo.
 */
import { describe, expect, test } from "bun:test";
import { newTurn, type DiscussTurnView, type DiscussionView } from "./wiki-discuss-state.ts";
import { EXPLAINED_UNPLACED, explainedGroups, explainedListHtml, firstWords, groupForLink, otherPageLinks, PAGE_GROUP, readOpenCardMemo, reopenDecision, type LoadKind, type OpenNow, type ReopenSource } from "./wiki-explained-model.ts";
import { EXPLAIN_QUESTION, FOLLOW_QUESTION } from "./wiki-selection-menu-model.ts";

const passage = (selection: string) => ({ selection, before: "before it ", after: " after it", atStart: false, atEnd: false, heading: "Brief" });

function turn(o: { id: string | null; seq: number | null; q?: string; sel?: string | null; origin?: string | null; state?: DiscussTurnView["state"]; at?: number }): DiscussTurnView {
  const t = newTurn(o.id ? `s:${o.id}` : `t${o.seq ?? "x"}`, o.q ?? EXPLAIN_QUESTION, o.sel ? passage(o.sel) : null);
  t.turnId = o.id;
  t.seq = o.seq;
  t.state = o.state ?? "done";
  t.originTurnId = o.origin ?? null;
  t.createdAt = o.at ?? null;
  return t;
}

const view = (turns: DiscussTurnView[]): DiscussionView => ({ wiki: "w", relPath: "p.md", discussionId: "th", turns });

describe("explainedGroups", () => {
  test("follow-ups join their origin; a passage turn without origin is its own group; turns with no passage (a /chat or tab turn) are the whole page", () => {
    const g = explainedGroups(
      view([
        turn({ id: "a", seq: 1, sel: "TWFA", at: 1000 }),
        turn({ id: "b", seq: 2, sel: "pier opens" }),
        turn({ id: "c", seq: 3, q: "And then?", sel: "TWFA", origin: "a", at: 3000 }),
        turn({ id: "d", seq: 4, q: "From /chat about TWFA", sel: null }),
        turn({ id: "e", seq: 5, q: "Ask here", sel: "the gate" }),
      ]),
    );
    expect(g.map((x) => [x.id, x.turns.map((t) => t.turnId)])).toEqual([
      ["e", ["e"]],
      [PAGE_GROUP, ["d"]],
      ["a", ["a", "c"]],
      ["b", ["b"]],
    ]);
    const a = g.find((x) => x.id === "a")!;
    expect(a.passage?.selection).toBe("TWFA");
    expect(a.lastAt).toBe(3000);
    expect(g.find((x) => x.id === "e")!.action).toBe("ask");
    expect(g.find((x) => x.id === PAGE_GROUP)!.action).toBe("page");
  });

  test("a follow-up on an older card makes that card first (current)", () => {
    const g = explainedGroups(view([turn({ id: "a", seq: 1, sel: "x" }), turn({ id: "b", seq: 2, sel: "y" }), turn({ id: "c", seq: 3, sel: "x", origin: "a" })]));
    expect(g.map((x) => x.id)).toEqual(["a", "b"]);
  });

  test("a first turn still being sent (no id, no seq) is its own group, newest; refused and unnumbered dropped turns are left out", () => {
    const g = explainedGroups(
      view([turn({ id: "a", seq: 1, sel: "x" }), turn({ id: null, seq: null, sel: "y", state: "sending" }), turn({ id: null, seq: null, sel: "z", state: "refused" }), turn({ id: null, seq: null, sel: "q", state: "dropped" })]),
    );
    expect(g.map((x) => x.id)).toEqual(["key:tx", "a"]);
  });

  test("a follow-up whose origin is outside the read is a group under the origin's id, with no held passage", () => {
    const f = turn({ id: "c", seq: 3, sel: "x", origin: "gone" });
    f.held = { passage: "x", before: "b", after: "a", at: 0 };
    const [g] = explainedGroups(view([f]));
    expect(g).toMatchObject({ id: "gone", held: null });
    expect(g!.passage?.selection).toBe("x");
  });

  test("the action follows the first turn's question; the newest applied edit's stored place is the group's", () => {
    const first = turn({ id: "a", seq: 1, q: FOLLOW_QUESTION, sel: "x" });
    const t2 = turn({ id: "b", seq: 2, q: "again", sel: "x", origin: "a" });
    first.edit = { state: "applied", preview: null, message: null, placed: { after: "old new", beforeCtx: "1", afterCtx: "2" } };
    t2.edit = { state: "applied", preview: null, message: null, placed: { after: "newest", beforeCtx: "3", afterCtx: "4" } };
    const [g] = explainedGroups(view([first, t2]));
    expect(g!.action).toBe("follow");
    expect(g!.applied).toEqual({ after: "newest", beforeCtx: "3", afterCtx: "4" });
  });
});

describe("explainedListHtml", () => {
  const groups = explainedGroups(view([turn({ id: "a", seq: 1, sel: "TWFA is the rule that reads the field" }), turn({ id: "b", seq: 2, sel: "pier" }), turn({ id: "c", seq: 3, sel: null, q: "chat" })]));
  test("one row per card, the first «current»; an unplaced one says so and links to chat, its open button disabled; the whole-page row", () => {
    const html = explainedListHtml(groups, { placed: new Set(["b"]), chatHref: "/chat?thread=th", others: null, now: 0 });
    const rows = html.split('<div class="wiki-explained-row"').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('data-explained-group="page" data-current');
    expect(rows[0]).toContain("The whole page");
    expect(rows[1]).toContain('data-explained-group="b"');
    expect(rows[1]).not.toContain("data-unplaced");
    expect(rows[2]).toContain('data-explained-group="a" data-unplaced');
    expect(rows[2]).toContain(EXPLAINED_UNPLACED);
    expect(rows[2]).toContain('href="/chat?thread=th"');
    expect(rows[2]).toMatch(/data-explained-open="a"[^>]* disabled/);
    expect(rows[2]).toContain("“TWFA is the rule that reads …”");
    expect(html).toContain("The whole discussion in chat ↗");
  });
  test("«On other pages» lists each link; none, and no chat link, leave no foot", () => {
    const html = explainedListHtml(groups, { placed: new Set(), chatHref: null, others: [{ title: "Other <plan>", href: "/wiki?wiki=w&relPath=o.md&turn=current" }], now: 0 });
    expect(html).toContain("On other pages");
    expect(html).toContain('href="/wiki?wiki=w&amp;relPath=o.md&amp;turn=current">Other &lt;plan&gt;</a>');
    expect(explainedListHtml([], { placed: new Set(), chatHref: null, others: [], now: 0 })).not.toContain("wiki-explained-foot");
  });
});

test("groupForLink: `current` is the newest group with a passage; an id is any turn of a group", () => {
  const groups = explainedGroups(view([turn({ id: "a", seq: 1, sel: "x" }), turn({ id: "c", seq: 2, sel: "x", origin: "a" }), turn({ id: "d", seq: 3, sel: null })]));
  expect(groupForLink(groups, "current")?.id).toBe("a");
  expect(groupForLink(groups, "c")?.id).toBe("a");
  expect(groupForLink(groups, "nope")).toBeNull();
});

test("readOpenCardMemo: a turn id and a flag, anything else is no memo", () => {
  expect(readOpenCardMemo('{"turn":"a","collapsed":true}')).toEqual({ turn: "a", collapsed: true });
  expect(readOpenCardMemo('{"turn":"a"}')).toEqual({ turn: "a", collapsed: false });
  for (const bad of [null, "", "{", '{"turn":""}', '{"collapsed":true}']) expect(readOpenCardMemo(bad)).toBeNull();
});

test("firstWords cuts after n words", () => {
  expect(firstWords("  one two\nthree  ", 6)).toBe("one two three");
  expect(firstWords("a b c d e f g", 3)).toBe("a b c …");
});

test("otherPageLinks: this wiki's open page threads other than the page, once each, titled, at their current card; no trace, closed, chat or other wiki's thread", () => {
  const links = otherPageLinks(
    [
      { kind: "wiki", wiki: "w", relPath: "a.md" },
      { kind: "wiki", wiki: "w", relPath: "p.md" },
      { kind: "wiki", wiki: "w", relPath: "a.md" },
      { kind: "wiki", wiki: "w", traceKey: "MEL-1" } as { kind: string },
      { kind: "wiki", wiki: "w", relPath: "c.md", closedAt: 5 },
      { kind: "wiki", wiki: "other", relPath: "b.md" },
      { kind: "chat", relPath: "d.md" },
      { kind: "wiki", wiki: "w", relPath: "e.md" },
    ],
    "w",
    "p.md",
    (rel) => (rel === "a.md" ? "Page A" : null),
  );
  expect(links).toEqual([
    { title: "Page A", href: "/wiki?wiki=w&relPath=a.md&turn=current" },
    { title: "e.md", href: "/wiki?wiki=w&relPath=e.md&turn=current" },
  ]);
});

/**
 * P5 fix round 1 batch 2: every cell of the one reopen policy for a link and
 * the memo, written out (source × what is open × the render's load kind, and
 * for a link whether a card was placed since load). `1 card` places a card;
 * `0 none` places nothing and moves nothing.
 */
const REOPEN_TABLE = `
link none reload 0 -> 1 card
link none load 0 -> 1 card
link none in-app 0 -> 0 none
link none reload 1 -> 0 none
link none load 1 -> 0 none
link none in-app 1 -> 0 none
link same-shown reload 0 -> 0 none
link same-shown load 0 -> 0 none
link same-shown in-app 0 -> 0 none
link same-hidden reload 0 -> 0 none
link same-graph reload 0 -> 0 none
link same-hidden load 0 -> 0 none
link same-graph load 0 -> 0 none
link same-hidden in-app 0 -> 0 none
link same-graph in-app 0 -> 0 none
link other-idle reload 0 -> 0 none
link other-idle load 0 -> 0 none
link other-idle in-app 0 -> 0 none
link other-draft reload 0 -> 0 none
link other-draft load 0 -> 0 none
link other-draft in-app 0 -> 0 none
link other-streaming reload 0 -> 0 none
link other-streaming load 0 -> 0 none
link other-streaming in-app 0 -> 0 none
link other-classic reload 0 -> 0 none
link other-classic load 0 -> 0 none
link other-classic in-app 0 -> 0 none
memo none reload 0 -> 1 card
memo none load 0 -> 0 none
memo none in-app 0 -> 0 none
memo same-shown reload 0 -> 0 none
memo same-shown load 0 -> 0 none
memo same-shown in-app 0 -> 0 none
memo same-hidden reload 0 -> 0 none
memo same-graph reload 0 -> 0 none
memo same-hidden load 0 -> 0 none
memo same-graph load 0 -> 0 none
memo same-hidden in-app 0 -> 0 none
memo same-graph in-app 0 -> 0 none
memo other-idle reload 0 -> 0 none
memo other-idle load 0 -> 0 none
memo other-idle in-app 0 -> 0 none
memo other-draft reload 0 -> 0 none
memo other-draft load 0 -> 0 none
memo other-draft in-app 0 -> 0 none
memo other-streaming reload 0 -> 0 none
memo other-streaming load 0 -> 0 none
memo other-streaming in-app 0 -> 0 none
memo other-classic reload 0 -> 0 none
memo other-classic load 0 -> 0 none
memo other-classic in-app 0 -> 0 none
`.trim().split("\n");

/**
 * The batch 2 correction: every cell for an Apply's end (what is open × the
 * load kind, which an Apply ignores × whether the Apply wrote, so the page
 * renders). `1 card` opens the Apply's card, replacing an idle card (D11);
 * `0 open-card` keeps the Apply's own card; `0 tab` sends the outcome to the
 * Discuss tab and leaves the open card as it is.
 */
const APPLY_TABLE = `
apply none reload 0 -> 1 card
apply none reload 1 -> 1 card
apply none load 0 -> 1 card
apply none load 1 -> 1 card
apply none in-app 0 -> 1 card
apply none in-app 1 -> 1 card
apply same-shown reload 0 -> 0 open-card
apply same-shown reload 1 -> 0 open-card
apply same-shown load 0 -> 0 open-card
apply same-shown load 1 -> 0 open-card
apply same-shown in-app 0 -> 0 open-card
apply same-shown in-app 1 -> 0 open-card
apply same-hidden reload 0 -> 0 tab
apply same-hidden reload 1 -> 0 open-card
apply same-hidden load 0 -> 0 tab
apply same-hidden load 1 -> 0 open-card
apply same-hidden in-app 0 -> 0 tab
apply same-hidden in-app 1 -> 0 open-card
apply same-graph reload 0 -> 0 tab
apply same-graph reload 1 -> 0 tab
apply same-graph load 0 -> 0 tab
apply same-graph load 1 -> 0 tab
apply same-graph in-app 0 -> 0 tab
apply same-graph in-app 1 -> 0 tab
apply other-idle reload 0 -> 1 card
apply other-idle reload 1 -> 1 card
apply other-idle load 0 -> 1 card
apply other-idle load 1 -> 1 card
apply other-idle in-app 0 -> 1 card
apply other-idle in-app 1 -> 1 card
apply other-draft reload 0 -> 0 tab
apply other-draft reload 1 -> 0 tab
apply other-draft load 0 -> 0 tab
apply other-draft load 1 -> 0 tab
apply other-draft in-app 0 -> 0 tab
apply other-draft in-app 1 -> 0 tab
apply other-streaming reload 0 -> 0 tab
apply other-streaming reload 1 -> 0 tab
apply other-streaming load 0 -> 0 tab
apply other-streaming load 1 -> 0 tab
apply other-streaming in-app 0 -> 0 tab
apply other-streaming in-app 1 -> 0 tab
apply other-classic reload 0 -> 1 card
apply other-classic reload 1 -> 1 card
apply other-classic load 0 -> 1 card
apply other-classic load 1 -> 1 card
apply other-classic in-app 0 -> 1 card
apply other-classic in-app 1 -> 1 card
`.trim().split("\n");

describe("reopenDecision: every cell", () => {
  test("the link/memo table covers 2 sources × 8 open states × 3 load kinds, plus a link's card-since-load rows", () => {
    expect(REOPEN_TABLE.length).toBe(2 * 8 * 3 + 3);
  });
  for (const row of REOPEN_TABLE) {
    test(row, () => {
      const [source, open, load, since, , place, outcome] = row.split(" ") as [ReopenSource, OpenNow, LoadKind, string, string, string, string];
      expect(reopenDecision({ source, open, load, openedSinceLoad: since === "1" })).toEqual({ place: place === "1", outcome: outcome as never });
    });
  }
  test("the Apply table covers 8 open states × 3 load kinds × render or not", () => {
    expect(APPLY_TABLE.length).toBe(8 * 3 * 2);
  });
  for (const row of APPLY_TABLE) {
    test(row, () => {
      const [, open, load, render, , place, outcome] = row.split(" ") as [string, OpenNow, LoadKind, string, string, string, string];
      expect(reopenDecision({ source: "apply", open, load, openedSinceLoad: false, render: render === "1" })).toEqual({ place: place === "1", outcome: outcome as never });
    });
  }
  test("a link's render flag changes nothing: only an Apply reads it", () => {
    expect(reopenDecision({ source: "link", open: "other-idle", load: "load", openedSinceLoad: false, render: true })).toEqual({ place: false, outcome: "none" });
  });
  test("a memo is a reload's only: the same memo with a card placed since load still reopens on a reload (the open state decides, not the history)", () => {
    expect(reopenDecision({ source: "memo", open: "none", load: "reload", openedSinceLoad: true })).toEqual({ place: true, outcome: "card" });
  });
});
