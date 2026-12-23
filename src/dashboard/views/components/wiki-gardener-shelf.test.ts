import { describe, expect, test } from "bun:test";
import type { ShelfPage, ShelfState } from "../../../gardener/shelf.ts";
import { SHELF_CAP, shelfHtml, shelfOrder, undoneText, type ShelfView, type UndoStep } from "./wiki-gardener-shelf.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const page = (id: string, over: Partial<ShelfPage> = {}): ShelfPage => ({
  id, title: `Title ${id}`, relPath: `sources/${id}.mdx`, source: { collection: "article-summaries", url: "https://example.com/" + id },
  addedAt: NOW - 2 * DAY, state: "added", exists: true, undoBegun: false, linkedFrom: [], uncommitted: false, factcheck: null, ...over,
});
const html = (pages: ShelfPage[], over: Partial<ShelfView> = {}, steps: Record<string, UndoStep> = {}) =>
  shelfHtml({ on: true, pages, wiki: "jarvis", now: NOW, showAll: false, steps: new Map(Object.entries(steps)), factcheckUnavailable: false, ...over });
const buttons = (h: string) => [...h.matchAll(/data-shelf="([^"]+)"[^>]*>([^<]*)</g)].map((m) => `${m[1]}:${m[2]}`);
const notes = (h: string) => [...h.matchAll(/class="shelf-note warn"[^>]*>([^<]*)</g)].map((m) => m[1]);

describe("the shelf", () => {
  test("nothing when adding is off and no page is on it; one line when it is on", () => {
    expect(html([], { on: false })).toBe("");
    expect(html([])).toContain("There are none now.");
    expect(html([page("a")], { on: false })).toContain("Title a");
  });

  test("a row: the page, its age, what links to it, the source, Undo", () => {
    const h = html([page("a b", { linkedFrom: [{ title: "Host", relPath: "concepts/Host.md" }] })]);
    expect(h).toContain('href="/wiki?wiki=jarvis&amp;relPath=sources%2Fa%20b.mdx"');
    expect(h).toContain("added 2 days ago");
    expect(h).toContain("linked from Host");
    expect(h).toContain('href="https://example.com/a b"');
    expect(buttons(h)).toEqual(["undo:Undo"]);
    expect(notes(h)).toEqual([]);
    expect(html([page("a", { addedAt: NOW - DAY + 1 })])).toContain("added in the last 24 hours");
    expect(html([page("a", { addedAt: NOW - DAY })])).toContain("added 1 day ago");
    expect(html([page("a")])).toContain("no page links to it");
    expect(html([page("a", { linkedFrom: null })])).toContain('added 2 days ago · <a href="https');
    const many = ["A", "B", "C", "D"].map((title) => ({ title, relPath: title }));
    expect(html([page("a", { linkedFrom: many })])).toContain("linked from A, B and 2 more");
    expect(html([page("a", { linkedFrom: many.slice(0, 3) })])).toContain("linked from A, B and C");
  });

  test("text from outside is escaped, and a source that is no web address is no link", () => {
    const bad = "<img src=x>";
    const h = html(
      [page("a", { title: bad, relPath: bad, source: { collection: bad, url: "javascript:alert(1)" }, linkedFrom: [{ title: bad, relPath: '"' + bad }] }), page("b"), page("c")],
      {},
      { a: { step: "confirm", pages: [bad], index: false, waiting: [bad], begun: false, exists: true }, b: { step: "refused", text: bad }, c: { step: "undone", text: bad, warn: true } },
    );
    expect(h).not.toContain("<img");
    expect(h).not.toContain("javascript:");
  });

  const states: [ShelfState, string[], string | null][] = [
    ["added", ["undo:Undo"], null],
    ["changed", [], "removed by hand"],
    ["gone", [], "no longer here"],
    ["unreadable", [], "could not be read"],
    ["half-done", [], "The next capture finishes it"],
    ["undo-open", ["undo:Finish undo"], "not finished"],
  ];
  for (const [state, offered, note] of states) {
    test(`${state}: ${offered.length ? "undo" : "no undo"}, and why`, () => {
      const h = html([page("a", { state })]);
      expect(buttons(h)).toEqual(offered);
      if (note) expect(notes(h)).toEqual([expect.stringContaining(note)]);
      else expect(notes(h)).toEqual([]);
      expect(h).toContain('<a class="shelf-title"');
      // In any state, and in the middle of an undo.
      const absent = page("a", { state, exists: false });
      for (const s of [{}, { a: { step: "removing" } }] as Record<string, UndoStep>[]) expect(html([absent], {}, s)).not.toContain('<a class="shelf-title"');
    });
  }

  test("a page no undo can take out says that one had begun", () => {
    for (const state of ["changed", "gone", "unreadable"] as const) {
      expect(notes(html([page("a", { state, undoBegun: true })]))).toEqual([expect.stringMatching(/\. An undo had begun, so some links to it may be gone\.$/)]);
    }
    expect(notes(html([page("a", { state: "changed" })]))).toEqual(["Changed since it was added, so it can only be removed by hand."]);
    expect(notes(html([page("a", { state: "undo-open", undoBegun: true })]))).toEqual(["An undo of this page has begun and is not finished."]);
  });

  test("a page being added asks for nothing; a half-done one says when it is finished", () => {
    const h = html([page("a", { state: "adding" })]);
    expect(h).toContain("Being added now.");
    expect([buttons(h), notes(h)]).toEqual([[], []]);
    expect(html([page("a", { state: "half-done" })], { on: false })).toContain("turned on again");
  });

  test("a later fact-check, an uncommitted page and an unreadable git each get a line", () => {
    const h = html([page("a", { factcheck: { checkedAt: 1, bad: 2, warn: 1 }, uncommitted: true }), page("b", { factcheck: { checkedAt: 1, bad: 0, warn: 1 }, uncommitted: null })], { factcheckUnavailable: true });
    expect(notes(h)).toEqual([
      expect.stringContaining("not shown here"),
      "A fact-check after the page was drafted found 2 wrong claims and 1 doubtful claim.",
      expect.stringContaining("not committed"),
      "A fact-check after the page was drafted found 1 doubtful claim.",
      expect.stringContaining("Git did not say"),
    ]);
  });

  test("the rows that ask for a look come first, each part newest first", () => {
    const pages = [page("1"), page("2", { state: "adding" }), page("3", { state: "changed" }), page("4"), page("5", { uncommitted: true })];
    expect(shelfOrder(pages, true).map((p) => p.id)).toEqual(["3", "5", "1", "2", "4"]);
  });

  test("the count is of pages, not of a time: a half-done one can be older than the 7 days", () => {
    const h = html([page("a"), page("b", { state: "half-done", addedAt: NOW - 20 * DAY })]);
    expect(h).toContain('<span class="shelf-count">2 pages</span>');
    expect(html([page("a")])).toContain('<span class="shelf-count">1 page</span>');
    // «None were added» would be wrong after an undo.
    expect(html([])).not.toContain("added in");
  });

  test("8 rows, then a button; a row whose undo has begun is never behind it", () => {
    const pages = Array.from({ length: SHELF_CAP + 2 }, (_, i) => page(String(i)));
    const ids = (h: string) => [...h.matchAll(/data-id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids(html(pages))).toHaveLength(SHELF_CAP);
    expect(html(pages)).toContain(`>Show all ${SHELF_CAP + 2}<`);
    expect(ids(html(pages, {}, { "9": { step: "checking" } }))).toContain("9");
    expect(ids(html(pages, { showAll: true }))).toHaveLength(SHELF_CAP + 2);
    expect(html(pages.slice(2))).not.toContain("Show all");
  });
});

describe("the steps of an undo", () => {
  const step = (s: UndoStep, over: Partial<ShelfPage> = {}) => html([page("a", over)], {}, { a: s });

  test("while it works the button is locked", () => {
    expect(step({ step: "checking" })).toContain('aria-disabled="true">Checking…<');
    expect(step({ step: "removing" })).toContain('aria-disabled="true">Removing…<');
    // The list was read while this undo ran.
    const running = step({ step: "removing" }, { state: "undo-open", undoBegun: true });
    expect([buttons(running), notes(running)]).toEqual([["undo:Removing…"], []]);
    // Only that note goes: not one a person has to act on, nor the other notes.
    expect(notes(step({ step: "removing" }, { state: "changed" }))).toEqual([expect.stringContaining("Changed since")]);
    expect(notes(step({ step: "removing" }, { state: "undo-open", factcheck: { checkedAt: 1, bad: 1, warn: 0 } }))).toEqual([expect.stringContaining("fact-check")]);
  });

  test("the confirm step says where the links are", () => {
    const says = (pages: string[], index: boolean) => /<p>(.*?)<\/p>/.exec(step({ step: "confirm", pages, index, waiting: [], begun: false, exists: true }))![1];
    expect([says([], false), says([], true), says(["a.md"], false), says(["a.md", "b.md"], true)]).toEqual([
      "Remove the page from the wiki. No other page links to it.",
      "Remove the page from the wiki, and the links to it in the index.",
      "Remove the page from the wiki, and the links to it in 1 page:",
      "Remove the page from the wiki, and the links to it in 2 pages and the index:",
    ]);
  });

  test("the confirm step names the pages, and the drafts that have to be made again", () => {
    const h = step({ step: "confirm", pages: ["concepts/A.md", "concepts/B.md"], index: false, waiting: ["concepts/B.md"], begun: false, exists: true });
    expect(h).toContain("and the links to it in 2 pages:");
    expect(h).toContain("<li>concepts/A.md</li><li>concepts/B.md</li>");
    expect(h).toContain("have to be made again: concepts/B.md.");
    expect(buttons(h)).toEqual(["remove:Remove", "cancel:Keep the page"]);
    const alone = step({ step: "confirm", pages: [], index: false, waiting: [], begun: true, exists: true }, { state: "undo-open" });
    expect(alone).toContain("Finish the undo");
    expect(alone).toContain("No other page links to it.");
    expect(alone).not.toContain("made again");
    const gone = step({ step: "confirm", pages: [], index: false, waiting: [], begun: true, exists: false }, { state: "undo-open" });
    expect(gone).toContain("The page and the links to it are already gone.");
    expect(gone).not.toContain("removed");
    expect(buttons(gone)).toEqual(["remove:Finish undo", "cancel:Not now"]);
  });

  test("a refusal keeps the button; a finished undo leaves only its line", () => {
    const refused = step({ step: "refused", text: "Someone is editing it" });
    expect(notes(refused)).toEqual(["Someone is editing it"]);
    expect(buttons(refused)).toEqual(["undo:Undo"]);
    const done = step({ step: "undone", text: "Removed.", warn: false }, { factcheck: { checkedAt: 1, bad: 1, warn: 0 } });
    expect([buttons(done), notes(done)]).toEqual([[], []]);
    expect(done).toContain("Removed.");
    expect(done).not.toContain("<a ");
    expect(done).toContain(">0 pages<");
  });

  test("the line of a finished undo", () => {
    expect(undoneText({ outcome: "undone", pages: ["a"] })).toEqual({ text: "Removed from the wiki, with the links in 1 page. A new draft of the same source waits for a review.", warn: false });
    expect(undoneText({ outcome: "undone", pages: [] }).text).toStartWith("Removed from the wiki. ");
    expect(undoneText({ outcome: "already-undone" })).toEqual({ text: "Already undone.", warn: false });
    expect(undoneText({ outcome: "undone", pages: [], uncommitted: true })).toMatchObject({ warn: true, text: expect.stringContaining("commit it by hand") });
  });
});
