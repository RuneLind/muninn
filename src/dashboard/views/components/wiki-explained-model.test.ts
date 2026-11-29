/**
 * The Explained tab's pure half (Discuss v3 P5, `wiki-explained-model.ts`):
 * the thread's turns grouped into cards by origin, the rows in last-turn
 * order, the D10 row, a link's `&turn=` and the `sessionStorage` memo.
 */
import { describe, expect, test } from "bun:test";
import { newTurn, type DiscussTurnView, type DiscussionView } from "./wiki-discuss-state.ts";
import { currentGroup, EXPLAINED_LOADING, EXPLAINED_UNPLACED, explainedCrumbHtml, explainedGroups, explainedListHtml, explainedRead, firstWords, groupForLink, otherPageLinks, PAGE_GROUP, readOpenCardMemo, reopenDecision, type LoadKind, type OpenNow, type ReopenSource } from "./wiki-explained-model.ts";
import * as explainedModel from "./wiki-explained-model.ts";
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

  test("fix round 1 batch 4: an edit applied in this session (its preview, no stored place) is fresh; one read back from the thread is not", () => {
    const t = turn({ id: "a", seq: 1, sel: "x" });
    const preview = { before: "x", after: "new words", beforeCtx: "\n\n", afterCtx: " tail", fromLine: 1, toLine: 1, note: null, findings: [], pageChangedSinceTurn: false, logEntry: "", baseHash: "b", previewHash: "p", markText: "" };
    t.edit = { state: "applied", preview, message: null };
    expect(explainedGroups(view([t]))[0]!.appliedFresh).toBe(true);
    t.edit = { state: "applied", preview: null, message: null, placed: { after: "new words", beforeCtx: "\n\n", afterCtx: " tail" } };
    expect(explainedGroups(view([t]))[0]!.appliedFresh).toBe(false);
  });
});

describe("explainedListHtml", () => {
  const groups = explainedGroups(view([turn({ id: "a", seq: 1, sel: "TWFA is the rule that reads the field" }), turn({ id: "b", seq: 2, sel: "pier" }), turn({ id: "c", seq: 3, sel: null, q: "chat" })]));
  test("one row per card, the newest passage card «current»; an unplaced one says so and links to chat, its open button disabled; the whole-page row", () => {
    const html = explainedListHtml(groups, { placed: new Set(["b"]), chatHref: "/chat?thread=th", others: null, now: 0 });
    const rows = html.split('<div class="wiki-explained-row"').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('data-explained-group="page"');
    expect(rows[0]).toContain("The whole page");
    expect(rows[1]).toContain('data-explained-group="b" data-current');
    expect(rows[1]).not.toContain("data-unplaced");
    expect(rows[2]).toContain('data-explained-group="a" data-unplaced');
    expect(rows[2]).toContain(EXPLAINED_UNPLACED);
    expect(rows[2]).toContain('href="/chat?thread=th"');
    expect(rows[2]).toMatch(/data-explained-open="a"[^>]* disabled/);
    expect(rows[2]).toContain("“TWFA is the rule that reads …”");
    expect(html).toContain("The whole discussion in chat ↗");
  });
  test("the whole-page row is never the D10 row, with no group placed", () => {
    const html = explainedListHtml(groups, { placed: new Set(), chatHref: "/chat?thread=th", others: null, now: 0 });
    const page = html.split('<div class="wiki-explained-row"').slice(1).find((r) => r.includes(`data-explained-group="${PAGE_GROUP}"`))!;
    expect(page).toContain("The whole page");
    expect(page).not.toContain("data-unplaced");
    expect(page).not.toContain(EXPLAINED_UNPLACED);
    expect(page).not.toMatch(/data-explained-open="page"[^>]* disabled/);
  });
  test("P6: the whole-page row opens the page card (its title says so), never «current»", () => {
    const html = explainedListHtml(groups, { placed: new Set(["b"]), chatHref: null, others: null, now: 0 });
    const page = html.split('<div class="wiki-explained-row"').slice(1).find((r) => r.includes(`data-explained-group="${PAGE_GROUP}"`))!;
    expect(page).toContain('title="Open the page card under the title"');
    expect(page).not.toContain("Discuss tab");
    expect(page).not.toContain("data-current");
  });
  test("P6 (ruling 1): a row an Apply's outcome was routed to says it on one line, «Check again» only for a lost answer; other rows say nothing", () => {
    const out = (kind: "applied" | "refused" | "busy" | "check") => explainedListHtml(groups, { placed: new Set(["b"]), chatHref: null, others: null, now: 0, outcomes: new Map([["b", { kind, text: `outcome <${kind}>`, key: "s:b" }]]) });
    for (const kind of ["applied", "refused", "busy", "check"] as const) {
      const rows = out(kind).split('<div class="wiki-explained-row"').slice(1);
      const b = rows.find((r) => r.includes('data-explained-group="b"'))!;
      expect(b).toContain(`<div class="wiki-explained-outcome" data-outcome="${kind}" role="status"><span>outcome &lt;${kind}&gt;</span>`);
      expect(b.includes('data-discuss-repreview="s:b"')).toBe(kind === "check");
      for (const r of rows.filter((r) => r !== b)) expect(r).not.toContain("wiki-explained-outcome");
    }
    expect(explainedListHtml(groups, { placed: new Set(["b"]), chatHref: null, others: null, now: 0 })).not.toContain("wiki-explained-outcome");
  });
  test("«On other pages» lists each link; none, and no chat link, leave no foot", () => {
    const html = explainedListHtml(groups, { placed: new Set(), chatHref: null, others: [{ title: "Other <plan>", href: "/wiki?wiki=w&relPath=o.md&turn=current" }], now: 0 });
    expect(html).toContain("On other pages");
    expect(html).toContain('href="/wiki?wiki=w&amp;relPath=o.md&amp;turn=current">Other &lt;plan&gt;</a>');
    expect(explainedListHtml([], { placed: new Set(), chatHref: null, others: [], now: 0 })).not.toContain("wiki-explained-foot");
  });
});

describe("«current» is the newest passage group (P5 fix round 1 batch 3): the whole-page group is no card until P6", () => {
  // The newest turn is about the whole page: its row is first, but not «current».
  const groups = explainedGroups(view([turn({ id: "a", seq: 1, sel: "alpha words here" }), turn({ id: "b", seq: 2, sel: "beta words here" }), turn({ id: "p", seq: 3, sel: null, q: "page" })]));
  test("the order keeps the whole-page group first", () => {
    expect(groups.map((g) => g.id)).toEqual([PAGE_GROUP, "b", "a"]);
  });
  test("the row marker is on the newest passage group, never on the whole-page row", () => {
    const rows = explainedListHtml(groups, { placed: new Set(["a", "b"]), chatHref: null, others: null, now: 0 }).split('<div class="wiki-explained-row"').slice(1);
    expect(rows[0]).not.toContain("data-current");
    expect(rows[0]).not.toContain("wiki-explained-current");
    expect(rows[1]).toContain('data-explained-group="b" data-current');
    expect(rows[1]).toContain('<span class="wiki-explained-current">current</span>');
    expect(rows[2]).not.toContain("data-current");
  });
  test("currentGroup, `&turn=current` and the crumb's words name that same group", () => {
    expect(currentGroup(groups)?.id).toBe("b");
    expect(groupForLink(groups, "current")?.id).toBe("b");
    const g = currentGroup(groups)!;
    expect(explainedCrumbHtml("x", g.passage!.selection, 2)).toContain("«beta words here» · 2 explained");
  });
  test("a group with no passage (a follow-up whose origin is outside the read, sent with none) is not «current» either", () => {
    const g = explainedGroups(view([turn({ id: "a", seq: 1, sel: "alpha words here" }), turn({ id: "f", seq: 2, sel: null, q: "more", origin: "gone" })]));
    expect(g.map((x) => x.id)).toEqual(["gone", "a"]);
    expect(currentGroup(g)?.id).toBe("a");
    expect(groupForLink(g, "current")?.id).toBe("a");
  });
  test("only whole-page turns: no group is «current», and no row carries the marker", () => {
    const only = explainedGroups(view([turn({ id: "p", seq: 1, sel: null, q: "page" })]));
    expect(currentGroup(only)).toBeNull();
    expect(groupForLink(only, "current")).toBeNull();
    expect(explainedListHtml(only, { placed: new Set(), chatHref: null, others: null, now: 0 })).not.toContain("data-current");
  });
});

describe("explainedRead and the list while the turns are not known (P5 fix round 1 batch 3)", () => {
  const base = view([]);
  test("loading until a read names the turns: no view yet, nothing read, the light read in flight, the full read in flight after a refused light read", () => {
    expect(explainedRead(null)).toEqual({ state: "loading" });
    expect(explainedRead({ ...base })).toEqual({ state: "loading" });
    expect(explainedRead({ ...base, whoLoading: true })).toEqual({ state: "loading" });
    expect(explainedRead({ ...base, whoRefusal: "no user", load: "loading" })).toEqual({ state: "loading" });
  });
  test("known once the light read named the user or the full read is done", () => {
    expect(explainedRead({ ...base, whoKnown: true })).toEqual({ state: "known" });
    expect(explainedRead({ ...base, load: "done" })).toEqual({ state: "known" });
    expect(explainedRead({ ...base, whoKnown: true, load: "failed", loadError: "x" })).toEqual({ state: "known" });
  });
  // Fix round 2 batch 2 (F3): closed elsewhere drops the view's read turns
  // and reads the thread again (`closedElsewhere`); the light read's
  // `whoKnown` stays true meanwhile.
  test("loading while a read runs after the view's read turns were dropped (closed elsewhere), whatever an earlier read named; known or unread once it ends", () => {
    const sending = turn({ id: null, seq: null, state: "sending" });
    expect(explainedRead({ ...base, whoKnown: true, load: "loading" })).toEqual({ state: "loading" });
    expect(explainedRead({ ...base, whoKnown: true, load: "loading", turns: [sending] })).toEqual({ state: "loading" });
    expect(explainedRead({ ...base, whoKnown: true, load: "done" })).toEqual({ state: "known" });
    expect(explainedRead({ ...base, whoKnown: true, load: "failed", loadError: "x" })).toEqual({ state: "known" });
  });
  test("a read running while the view holds read turns: known (their rows show; only an empty list reads the state)", () => {
    const d = view([turn({ id: "a1", seq: 1, sel: "TWFA" })]);
    expect(explainedRead({ ...d, whoKnown: true, load: "loading" })).toEqual({ state: "known" });
  });
  test("unread when the light read was refused or failed with no full read running, or the full read failed: the reason", () => {
    expect(explainedRead({ ...base, whoRefusal: "No chat user is set up" })).toEqual({ state: "unread", text: "The page's discussion could not be read: No chat user is set up." });
    expect(explainedRead({ ...base, load: "failed", loadError: "The page's discussion could not be read (500).", whoRefusal: "x" })).toEqual({ state: "unread", text: "The page's discussion could not be read (500)." });
    expect(explainedRead({ ...base, load: "failed" })).toEqual({ state: "unread", text: "The page's discussion could not be read." });
    // A reason that ends a sentence is not given a second period.
    expect(explainedRead({ ...base, whoRefusal: "No bot is set up." })).toEqual({ state: "unread", text: "The page's discussion could not be read: No bot is set up." });
  });
  test("the list: the loading line, the reason, the empty text only when known; rows whatever the read", () => {
    const o = { placed: new Set<string>(), chatHref: null, others: null, now: 0 };
    const loading = explainedListHtml([], { ...o, read: { state: "loading" } });
    expect(loading).toContain(EXPLAINED_LOADING);
    expect(loading).not.toContain("Nothing is explained");
    const unread = explainedListHtml([], { ...o, read: { state: "unread", text: "The page's discussion could not be read (500)." } });
    expect(unread).toContain("could not be read (500).");
    expect(unread).not.toContain("Nothing is explained");
    expect(explainedListHtml([], { ...o, read: { state: "known" } })).toContain("Nothing is explained on this page yet");
    // No read given: the turns count as known.
    expect(explainedListHtml([], o)).toContain("Nothing is explained on this page yet");
    const one = explainedGroups(view([turn({ id: null, seq: null, sel: "y", state: "sending" })]));
    expect(explainedListHtml(one, { ...o, read: { state: "loading" } })).toContain('class="wiki-explained-row"');
    expect(explainedListHtml(one, { ...o, read: { state: "loading" } })).not.toContain(EXPLAINED_LOADING);
  });
});

test("groupForLink: `current` is currentGroup (the newest group with a passage); an id is any turn of a group", () => {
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
 * `0 open-card` keeps the Apply's own card; `0 row` sends the outcome to its
 * group's row in the Explained tab (P6; the Discuss tab until then) and leaves
 * the open card as it is.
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
apply same-hidden reload 0 -> 0 row
apply same-hidden reload 1 -> 0 open-card
apply same-hidden load 0 -> 0 row
apply same-hidden load 1 -> 0 open-card
apply same-hidden in-app 0 -> 0 row
apply same-hidden in-app 1 -> 0 open-card
apply same-graph reload 0 -> 0 row
apply same-graph reload 1 -> 0 row
apply same-graph load 0 -> 0 row
apply same-graph load 1 -> 0 row
apply same-graph in-app 0 -> 0 row
apply same-graph in-app 1 -> 0 row
apply other-idle reload 0 -> 1 card
apply other-idle reload 1 -> 1 card
apply other-idle load 0 -> 1 card
apply other-idle load 1 -> 1 card
apply other-idle in-app 0 -> 1 card
apply other-idle in-app 1 -> 1 card
apply other-draft reload 0 -> 0 row
apply other-draft reload 1 -> 0 row
apply other-draft load 0 -> 0 row
apply other-draft load 1 -> 0 row
apply other-draft in-app 0 -> 0 row
apply other-draft in-app 1 -> 0 row
apply other-streaming reload 0 -> 0 row
apply other-streaming reload 1 -> 0 row
apply other-streaming load 0 -> 0 row
apply other-streaming load 1 -> 0 row
apply other-streaming in-app 0 -> 0 row
apply other-streaming in-app 1 -> 0 row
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
  // Fix round 2 batch 2 (F1): a card the Apply would place under hidden text.
  test("an Apply placing a card where its passage is hidden: graph mode always the row; a lens the row with no render and the card with one; shown or not given, the card", () => {
    for (const open of ["none", "other-idle", "other-classic"] as OpenNow[]) {
      for (const render of [false, true]) {
        const ask = { source: "apply" as const, open, load: "in-app" as const, openedSinceLoad: false, render };
        expect(reopenDecision({ ...ask, passage: "graph" })).toEqual({ place: false, outcome: "row" });
        expect(reopenDecision({ ...ask, passage: "lens" })).toEqual(render ? { place: true, outcome: "card" } : { place: false, outcome: "row" });
        expect(reopenDecision({ ...ask, passage: "shown" })).toEqual({ place: true, outcome: "card" });
        expect(reopenDecision(ask)).toEqual({ place: true, outcome: "card" });
      }
    }
  });
  test("an Apply's passage changes nothing where no card would be placed (its own card, a draft, a running turn)", () => {
    for (const open of ["same-shown", "same-hidden", "same-graph", "other-draft", "other-streaming"] as OpenNow[]) {
      for (const render of [false, true]) {
        const ask = { source: "apply" as const, open, load: "in-app" as const, openedSinceLoad: false, render };
        for (const passage of ["shown", "lens", "graph"] as const) expect(reopenDecision({ ...ask, passage })).toEqual(reopenDecision(ask));
      }
    }
  });
  test("a memo is a reload's only: the same memo with a card placed since load still reopens on a reload (the open state decides, not the history)", () => {
    expect(reopenDecision({ source: "memo", open: "none", load: "reload", openedSinceLoad: true })).toEqual({ place: true, outcome: "card" });
  });
});

// Fix round 1 batch 4 (4c): the crumb is compared by its text, which the
// browser reads back as written whatever the escaping; its markup is not.
describe("explainedCrumbText", () => {
  test("the crumb button's text as a browser reads it back, for words with ' \" & and <", async () => {
    const { Window } = await import("happy-dom");
    const win = new Window();
    for (const words of [`the Brief's Status line`, `a "quoted" word`, `R&D <tag> here`]) {
      const box = win.document.createElement("div");
      box.innerHTML = explainedCrumbHtml("crumb", words, 3);
      expect(box.firstElementChild!.textContent).toBe(explainedModel.explainedCrumbText(words, 3));
      expect(explainedModel.explainedCrumbText(words, 3)).toContain(" · 3 explained");
    }
  });
});

describe("rowOutcomeOf (Discuss v3 P6, ruling 1): a turn's Apply outcome as a row line", () => {
  const preview = { before: "a", after: "b", beforeCtx: "", afterCtx: "", fromLine: 1, toLine: 1, baseHash: "x", previewHash: "y" } as never;
  const withEdit = (edit: DiscussTurnView["edit"]) => {
    const t = turn({ id: "e", seq: 1, sel: "x" });
    t.edit = edit;
    return t;
  };
  test("applied, refused with its reason, a lost answer to check, Apply running; nothing for an edit offered, loading, discarded or none", () => {
    expect(explainedModel.rowOutcomeOf(withEdit({ state: "applied", preview, message: "Applied to the page." }))).toEqual({ kind: "applied", text: "Applied to the page.", key: "s:e" });
    expect(explainedModel.rowOutcomeOf(withEdit({ state: "refused", preview, message: "The page changed." }))).toEqual({ kind: "refused", text: "The page changed.", key: "s:e" });
    expect(explainedModel.rowOutcomeOf(withEdit({ state: "failed", preview, message: "Apply's answer was lost.", retry: "lost" }))).toEqual({ kind: "check", text: "Apply's answer was lost.", key: "s:e" });
    expect(explainedModel.rowOutcomeOf(withEdit({ state: "refused", preview, message: null, retry: "lost" }))?.kind).toBe("check");
    expect(explainedModel.rowOutcomeOf(withEdit({ state: "applying", preview, message: null }))).toEqual({ kind: "busy", text: "Applying the edit…", key: "s:e" });
    for (const state of ["ready", "loading", "discarded"] as const) expect(explainedModel.rowOutcomeOf(withEdit({ state, preview, message: null }))).toBeNull();
    expect(explainedModel.rowOutcomeOf(withEdit(null))).toBeNull();
  });
});

