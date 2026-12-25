/**
 * The page discussion's pure half (P3, `wiki-discuss-state.ts`): a turn moved
 * by the route's stream frames, the current turn by `seq` and not by finish,
 * the words for every refusal the route answers, a turn's body markup as the
 * cards draw it, «Before threads», and where a passage sits in a rendered
 * article (in a happy-dom Window of its own).
 */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  startsWithPrompt,
  applyDiscussFrame,
  currentTurn,
  discussRunsAs,
  discussionLive,
  discussPhaseWords,
  discussRefusalMessage,
  discussTurnBodyParts,
  findPassage,
  SAME_PASSAGE_CHARS,
  findSamePassage,
  holdPassage,
  newTurn,
  renderedPassageText,
  streamClosed,
  type DiscussionView,
} from "./wiki-discuss-state.ts";
import { WIKI_MODEL_ROOT_REASON, wikiNoEgressReason } from "../../../wiki/readonly.ts";
import * as discussState from "./wiki-discuss-state.ts";
import { discussCardStyles } from "./wiki-discuss-tab-view.ts";
import { breakablePaths, renderStreamingBody } from "./wiki-ask-render.ts";
import { formatWebHtml } from "../../../web/web-format.ts";
import { plainSnippet } from "../../../wiki/find-everywhere.ts";
import { DISCUSS_TEXT_SKIP, discussContext } from "./wiki-discuss-text.ts";
import { STORED_EDIT_MARKER, extractProposedEdit, stripProposedEdit } from "../../../wiki/discuss-agent.ts";
import { STORED_EDIT_MARKERS } from "../../../wiki/discuss-bounds.ts";
import { resolveDiscussEdit } from "../../../wiki/discuss-apply.ts";
import { renderWikiHtml } from "../../../wiki/render.ts";
import type { WikiPageMeta } from "../../../wiki/store.ts";

const passage = { selection: "The summer route adds a stop.", before: "", after: "", atStart: true, atEnd: true, heading: "Design" };
/** A turn's body as a card draws it (the retired tab's turn markup is gone, Discuss v3 P6). */
const discussTurnHtml = (t: ReturnType<typeof newTurn>, current = true): string => discussTurnBodyParts(t, current, true).join("");

describe("a turn's body markup (the cards')", () => {
  test("a streamed answer goes through the Ask tab's markdown function, its paths breakable", () => {
    const t = newTurn("t1", "Is <b>this</b> right?", { ...passage, selection: "a <script> passage" });
    applyDiscussFrame(t, "turn", { turnId: "id", seq: 1 });
    applyDiscussFrame(t, "delta", { text: "**Yes**, see `src/route.ts`." });
    const html = discussTurnHtml(t);
    expect(html).toContain(breakablePaths(renderStreamingBody("**Yes**, see `src/route.ts`.")));
    expect(html).toContain("<code>src/<wbr>route.ts</code>");
    // The question and passage are the card's (its head, its follow-up line), not the body's.
    expect(html).not.toContain("this</b>");
    expect(html).not.toContain("<script>");
  });
  test("a refused turn shows its refusal and no edit card", () => {
    const t = newTurn("t1", "q", passage);
    t.state = "refused";
    t.message = "x <y>";
    const html = discussTurnHtml(t);
    expect(html).toContain("x &lt;y&gt;");
    expect(html).not.toContain("wiki-discuss-edit");
  });
});

function article(html: string) {
  const win = new Window();
  const el = win.document.createElement("div");
  el.className = "wiki-article";
  el.innerHTML = html;
  win.document.body.appendChild(el);
  return el as unknown as Element;
}

// Class check (round 3) of the selection menu's re-attach: the held passage
// and its surroundings are read off the live range in DOM order by the walk
// the search uses (`holdPassage`), and a copy after a render is taken only
// when its own surroundings are still there (`findSamePassage`). Every
// selection shape × every change to the page, one cell each: S = back under
// the same passage, N = none (the card goes to the top with the note), U = no
// copy to hold at all (the card goes to the top with the «cannot be searched
// for» note). Never under another copy.
describe("holdPassage × findSamePassage: the re-attach state space", () => {
  const LEAD = "Opening words of the filler sentence that runs on before";
  const TAIL = "and then closing words that carry the filler sentence on.";
  // The last word changed: within SAME_PASSAGE_CHARS of the passage's start.
  const LEAD_NEAR = "Opening words of the filler sentence that runs on BEFORE";
  // The first word changed: far outside SAME_PASSAGE_CHARS.
  const LEAD_FAR = "OPENING words of the filler sentence that runs on before";
  const OTHER_LEAD = "A wholly different lead-in wording precedes";
  const OTHER_TAIL = "followed by an unrelated ending of its own.";
  type Text3 = "keep" | "edit" | "remove";
  interface Block {
    lead: string;
    tail: string;
    text: Text3;
    own: boolean;
  }
  interface Shape {
    name: string;
    block(b: Block): string;
    select(root: Element): Range;
    /** The page around the block: the article (default), or the whole pane for a head selection. */
    pane?: boolean;
  }
  const own = (b: Block) => (b.own ? " data-own" : "");
  const pick = (b: Block, keep: string, edit: string, remove: string) => (b.text === "keep" ? keep : b.text === "edit" ? edit : remove);
  const ownEl = (root: Element) => root.querySelector("[data-own]")!;
  const textIn = (el: Element, want: string): { t: Text; i: number } => {
    const w = el.ownerDocument.createTreeWalker(el, 4);
    for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
      const i = t.data.indexOf(want);
      if (i !== -1) return { t, i };
    }
    throw new Error(want);
  };
  const span = (root: Element, el: Element, from: string, to: string): Range => {
    const a = textIn(el, from);
    const r = root.ownerDocument.createRange();
    r.setStart(a.t, a.i);
    const scope = el.tagName === "LI" || el.tagName === "P" ? (el.parentElement ?? el) : el;
    const b = textIn(scope.contains(el) && !el.textContent!.includes(to) ? scope : el, to);
    r.setEnd(b.t, b.i + to.length);
    return r;
  };
  const shapes: Shape[] = [
    {
      name: "within one text node",
      block: (b) => `<p${own(b)}>${b.lead} ${pick(b, "the harbour timetable", "the harbour schedule", "nothing of the sort")} ${b.tail}</p>`,
      select: (root) => span(root, ownEl(root), "the harbour", "timetable"),
    },
    {
      name: "across inline elements",
      block: (b) => `<p${own(b)}>${b.lead} <strong>the night</strong> ${pick(b, "route of", "path of", "nothing")} <em>the ferry</em> ${b.tail}</p>`,
      select: (root) => span(root, ownEl(root), "the night", "the ferry"),
    },
    {
      name: "across blocks",
      block: (b) => `<p${own(b)}>${b.lead} first block ${pick(b, "ends here.", "stops here.", "is gone.")}</p><p>Second block starts ${b.tail}</p>`,
      select: (root) => span(root, ownEl(root), "first block", "Second block starts"),
    },
    {
      name: "triple-click: ends at (next block, 0)",
      block: (b) => `<p>${b.lead}</p><p${own(b)}>${pick(b, "Whole paragraph passage words.", "Whole paragraph passage changed.", "Something else entirely.")}</p><p>${b.tail}</p>`,
      select: (root) => {
        const p = ownEl(root);
        const r = root.ownerDocument.createRange();
        r.setStart(p.firstChild!, 0);
        r.setEnd(p.nextElementSibling!, 0);
        return r;
      },
    },
    {
      name: "triple-click: a bare run ending at (container, k)",
      block: (b) => `<div${own(b)}>${b.lead}<br><br>${pick(b, "Bare run passage words.", "Bare run passage changed.", "Something else entirely.")}<br><br>${b.tail}</div>`,
      select: (root) => {
        const d = ownEl(root);
        const r = root.ownerDocument.createRange();
        r.setStart(d.childNodes[3]!, 0);
        r.setEnd(d, 4);
        return r;
      },
    },
    {
      name: "across two DecisionLog items shown newest first",
      block: (b) =>
        `<p>${b.lead}</p><section class="decision-log"><ul class="dl-list">` +
        `<li data-dl-order="1"${own(b)}>D2 — Keep the ${pick(b, "night", "day", "bus")} route as it is.</li>` +
        `<li data-dl-order="0">D1 — Use the flat file for berths.</li></ul></section><p>${b.tail}</p>`,
      select: (root) => {
        const li = ownEl(root);
        const a = textIn(li, "Keep the");
        const z = textIn(li.nextElementSibling!, "Use the flat");
        const r = root.ownerDocument.createRange();
        r.setStart(a.t, a.i);
        r.setEnd(z.t, z.i + "Use the flat".length);
        return r;
      },
    },
    {
      name: "the head's title, which the body repeats (triple-click)",
      pane: true,
      block: (b) =>
        `<div class="wiki-article-head"><div class="crumbs">${b.lead}</div><h1${own(b)}>${pick(b, "Ferry timetable plan", "Ferry schedule plan", "Harbour notes")}</h1><div class="meta">${b.tail}</div></div>`,
      select: (root) => {
        const h = ownEl(root);
        const r = root.ownerDocument.createRange();
        r.setStart(h.firstChild!, 0);
        r.setEnd(h.nextElementSibling!, 0);
        return r;
      },
    },
    {
      name: "inside a table cell",
      block: (b) => `<p>${b.lead}</p><table><tbody><tr><td>Row label</td><td${own(b)}>${pick(b, "cell passage text", "cell passage changed", "other cell words")}</td></tr></tbody></table><p>${b.tail}</p>`,
      select: (root) => span(root, ownEl(root), "cell passage", "text"),
    },
    {
      name: "a mermaid label (an svg's text)",
      block: (b) => `<p>${b.lead}</p><svg><text${own(b)}>${pick(b, "Node label text", "Node label changed", "Other node")}</text></svg><p>${b.tail}</p>`,
      select: (root) => span(root, ownEl(root), "Node label", "text"),
    },
  ];
  type Change = "unchanged" | "white space only" | "passage edited" | "passage removed" | "a copy elsewhere, original intact" | "a copy elsewhere, original removed" | "an edit within 16 characters" | "an edit beyond 16 characters";
  const changes: Change[] = ["unchanged", "white space only", "passage edited", "passage removed", "a copy elsewhere, original intact", "a copy elsewhere, original removed", "an edit within 16 characters", "an edit beyond 16 characters"];
  const expected: Record<Change, "S" | "N"> = {
    unchanged: "S",
    "white space only": "S",
    "passage edited": "N",
    "passage removed": "N",
    "a copy elsewhere, original intact": "S",
    "a copy elsewhere, original removed": "N",
    "an edit within 16 characters": "N",
    "an edit beyond 16 characters": "S",
  };
  function page(shape: Shape, change: Change): Element {
    const text: Text3 = change === "passage edited" ? "edit" : change === "passage removed" || change === "a copy elsewhere, original removed" ? "remove" : "keep";
    const lead = change === "an edit within 16 characters" ? LEAD_NEAR : change === "an edit beyond 16 characters" ? LEAD_FAR : LEAD;
    const mine = shape.block({ lead, tail: TAIL, text, own: true });
    const copy = change.startsWith("a copy") ? shape.block({ lead: OTHER_LEAD, tail: OTHER_TAIL, text: "keep", own: false }) : "";
    // The head's title is always repeated in the body, with other words around it.
    const repeat = shape.pane ? `<p>The body says Ferry timetable plan once more, in passing.</p>` : "";
    const body = `<h2>Section</h2><p>Opening paragraph of the page.</p>${shape.pane ? "" : mine}<p>Separator paragraph between the blocks.</p>${repeat}${shape.pane ? copy.replace(/<\/?div[^>]*>/g, "") : copy}<p>Closing paragraph of the page.</p>`;
    const win = new Window();
    const root = win.document.createElement("div");
    root.id = "articleWrap";
    root.innerHTML = shape.pane ? `${mine}<div class="wiki-article">${body}</div>` : `<div class="wiki-article">${body}</div>`;
    win.document.body.appendChild(root);
    if (change === "white space only") {
      const w = win.document.createTreeWalker(root, 4);
      for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) t.data = `\n  ${t.data.replace(/ /g, " \n   ")}  \n`;
    }
    return root as unknown as Element;
  }
  function outcome(shape: Shape, change: Change): "S" | "N" | "U" | "OTHER" {
    const before = page(shape, "unchanged");
    const held = holdPassage(before, shape.select(before));
    if (!held) return "U";
    const after = page(shape, change);
    const f = findSamePassage(after, held);
    if (!f) return "N";
    return f.range.startContainer.parentElement?.closest("[data-own]") ? "S" : "OTHER";
  }
  for (const shape of shapes) {
    for (const change of changes) {
      const want = shape.name.startsWith("a mermaid") ? "U" : expected[change];
      test(`${shape.name} × ${change}: ${want}`, () => {
        expect(outcome(shape, change)).toBe(want);
      });
    }
  }

  const P = "the harbour timetable";
  const at = (root: Element, el: string, from = P) => {
    const t = textIn(root.querySelector(el)!, from);
    const r = root.ownerDocument.createRange();
    r.setStart(t.t, t.i);
    r.setEnd(t.t, t.i + from.length);
    return r;
  };
  const parent = (f: ReturnType<typeof findSamePassage>) => (f ? (f.range.startContainer.parentElement?.id ?? "") : null);
  const pane = (html: string) => article(html);
  test("SAME_PASSAGE_CHARS on each side, at its boundary: 16 matching characters keep the copy, 15 do not", () => {
    // Twenty compact characters on each side of the passage; one of them changed
    // at distance k (k = 1 is the character next to the passage).
    const B = "abcdefghijklmnopqrst";
    const A = "ABCDEFGHIJKLMNOPQRST";
    const at16 = (s: string, k: number, before: boolean) => {
      const i = before ? s.length - k : k - 1;
      return s.slice(0, i) + "#" + s.slice(i + 1);
    };
    const src = pane(`<p id="own">${B} ${P} ${A}</p>`);
    const h = holdPassage(src, at(src, "#own"))!;
    expect(h.before.endsWith(B)).toBe(true);
    expect(h.after.startsWith(A)).toBe(true);
    for (const [k, want] of [[16, null], [17, "own"]] as const) {
      expect(parent(findSamePassage(pane(`<p id="own">${at16(B, k, true)} ${P} ${A}</p>`), h))).toBe(want);
      expect(parent(findSamePassage(pane(`<p id="own">${B} ${P} ${at16(A, k, false)}</p>`), h))).toBe(want);
    }
    expect(SAME_PASSAGE_CHARS).toBe(16);
  });
  test("a side that reached the root's edge must match whole and still reach it", () => {
    const src = pane(`<p id="own">Intro ${P} and a long tail that goes on and on.</p>`);
    const h = holdPassage(src, at(src, "#own"))!;
    expect(h.before).toBe("Intro");
    expect(parent(findSamePassage(pane(`<p id="own">Intro ${P} and a long tail that goes on and on.</p>`), h))).toBe("own");
    // The same five characters before it, but no longer at the edge.
    expect(findSamePassage(pane(`<p>Earlier text.</p><p id="own">Intro ${P} and a long tail that goes on and on.</p>`), h)).toBeNull();
    expect(findSamePassage(pane(`<p id="own">Outro ${P} and a long tail that goes on and on.</p>`), h)).toBeNull();
  });
  test("two copies both qualifying: the one matching more held characters wins, even when it comes later or lies farther from the held place", () => {
    const shared = "the shared twenty-char";
    const near = `<p id="near">Unrelated ${shared} ${P} after twenty shared Unrelated.</p>`;
    const mine = `<p id="own">The original long lead ${shared} ${P} after twenty shared and its long tail.</p>`;
    const src = pane(near + mine);
    const h = holdPassage(src, at(src, "#own"))!;
    expect(parent(findSamePassage(pane(near + mine), h))).toBe("own");
    // The lesser copy alone still qualifies (16+ characters each side): it is a real competitor.
    expect(parent(findSamePassage(pane(near), h))).toBe("near");
    // Held with its copy first; after the render the lesser copy sits at that place
    // and the original far below: the original still wins on what it matches.
    const first = pane(mine);
    const h2 = holdPassage(first, at(first, "#own"))!;
    const filler = `<p>${"Many filler words push the original far down the page. ".repeat(20)}</p>`;
    expect(parent(findSamePassage(pane(near + filler + mine), h2))).toBe("own");
  });
  test("copies matching every held character: the one nearest where the held copy started", () => {
    const filler = "Same words around it ".repeat(12);
    const html = `<p id="a">${filler}${P} ${filler}</p><p id="b">${filler}${P} ${filler}</p><p id="c">${filler}${P} ${filler}</p>`;
    for (const id of ["a", "b", "c"]) {
      const src = pane(html);
      const h = holdPassage(src, at(src, `#${id}`))!;
      expect(parent(findSamePassage(pane(html), h))).toBe(id);
    }
  });
  test("copies matching every held character and equally near the held place: the first", () => {
    const R = "Same words around it ";
    const block = `${R.repeat(12)}${P} ${R.repeat(12)}`;
    const src = pane(`<p id="a">${block}</p><p id="b">${block}</p>`);
    const h = holdPassage(src, at(src, "#b"))!;
    const cp = (x: string) => x.replace(/\s+/g, "").length;
    // Copy one lies as far before the held place as copy two lies after it:
    // copy two starts cp(P) + 13 × cp(R) after copy one.
    const gap = cp(P) + 13 * cp(R);
    expect(gap % 2).toBe(0);
    const spacer = h.at - gap / 2 - cp(R.repeat(12));
    expect(spacer).toBeGreaterThan(0);
    const after = pane(`<p id="sp">${"x".repeat(spacer)}</p><p id="one">${R.repeat(12)}${P} ${R.repeat(13)}</p><p id="two">${P} ${R.repeat(12)}</p>`);
    expect(parent(findSamePassage(after, h))).toBe("one");
  });
  test("holdPassage: none for a diagram's text; a triple-click's element end is read as its text", () => {
    const svg = pane(`<p>Lead.</p><svg><text id="t">Node label</text></svg>`);
    const r = svg.ownerDocument.createRange();
    r.selectNodeContents(svg.querySelector("#t")!);
    expect(holdPassage(svg, r)).toBeNull();
    const tc = pane(`<p id="own">Whole paragraph.</p><p id="next">Next one.</p>`);
    const t = tc.ownerDocument.createRange();
    t.setStart(tc.querySelector("#own")!.firstChild!, 0);
    t.setEnd(tc.querySelector("#next")!, 0);
    expect(holdPassage(tc, t)).toMatchObject({ passage: "Whole paragraph.", after: "Nextone." });
  });
  test("the surroundings leave out what the client redraws: a mermaid fence drawn or not reads the same", () => {
    const drawn = pane(`<p id="own">Lead ${P} tail.</p><div class="mermaid"><svg><text>A</text></svg></div><p>After the diagram comes this.</p>`);
    const h = holdPassage(drawn, at(drawn, "#own"))!;
    const undrawn = pane(`<p id="own">Lead ${P} tail.</p><pre><code class="language-mermaid">graph LR; A --> B</code></pre><p>After the diagram comes this.</p>`);
    expect(parent(findSamePassage(undrawn, h))).toBe("own");
  });
});

describe("a kept selection after the article is rendered anew (fix round 2 batch 2)", () => {
  test("the anchor holds no node of the old article, and the passage is still found by its rendered text", () => {
    const html = '<h2>Brief</h2><p>Before.</p><p id="p">The pier opens at <strong>six</strong> on weekdays.</p><p>After.</p>';
    const a = article(html);
    const p = a.querySelector("#p")!;
    const r = a.ownerDocument.createRange();
    r.selectNodeContents(p);
    const anchor = discussState.keepAnchor(r);
    // Still the reader's selection: the live range itself.
    expect(discussState.anchorRange(anchor, a)?.toString()).toBe("The pier opens at six on weekdays.");
    // Nothing in the anchor holds a node or a range strongly: only weak refs, offsets and text.
    const strong = (v: unknown): boolean => {
      if (v instanceof WeakRef || v === null || typeof v !== "object") return false;
      if ("nodeType" in (v as object) || "commonAncestorContainer" in (v as object)) return true;
      return Object.values(v as object).some(strong);
    };
    expect(strong(anchor)).toBe(false);
    // The article is rendered anew: the old tree is detached.
    a.innerHTML = html;
    expect(discussState.anchorRange(anchor, a)).toBeNull();
    for (const v of Object.values(anchor)) if (v instanceof WeakRef) expect(v.deref()).toBeUndefined();
    const f = findPassage(a, anchor.rendered, null);
    expect(f?.block?.id).toBe("p");
  });
  test("an old article nothing else holds is collected though the anchor is kept", async () => {
    const win = new Window();
    const wrap = win.document.createElement("div");
    win.document.body.appendChild(wrap);
    const html = '<div class="wiki-article"><p id="p">The pier opens at six on weekdays.</p></div>';
    wrap.innerHTML = html;
    const anchor = (() => {
      const r = win.document.createRange();
      r.selectNodeContents(wrap.querySelector("#p")!);
      return discussState.keepAnchor(r as unknown as Range);
    })();
    wrap.innerHTML = html;
    for (let i = 0; i < 5; i++) {
      Bun.gc(true);
      await new Promise((r) => setTimeout(r, 0));
    }
    const refs = Object.values(anchor).filter((v): v is WeakRef<object> => v instanceof WeakRef);
    expect(refs.length).toBeGreaterThan(0);
    for (const v of refs) expect(v.deref()).toBeUndefined();
  });
});

describe("retrying the card after a refusal or a lost answer (fix round 1 batch 4)", () => {
  const preview = discussState.readEditPreview({
    ok: true,
    before: "old words.",
    after: "new words.",
    beforeCtx: "",
    afterCtx: "",
    fromLine: 3,
    toLine: 3,
    note: null,
    findings: [],
    pageChangedSinceTurn: false,
    logEntry: "",
    baseHash: "b1",
    previewHash: "p1",
    markText: "old words.",
  })!;
  const turnWith = (edit: discussState.DiscussEditView) => {
    const t = newTurn("t1", "q", null);
    applyDiscussFrame(t, "turn", { turnId: "id-t1", seq: 1 });
    applyDiscussFrame(t, "done", { answer: "a", proposedEdit: { edits: [{ old: "x", new: "y" }] } });
    t.edit = edit;
    return discussTurnHtml(t, true);
  };

  test("a transient Apply refusal keeps the previewed card and its Apply, with the reason", () => {
    const cases: [number, Record<string, unknown>][] = [
      [409, { locked: true, error: "A session is writing to this wiki: x. Try again in a moment." }],
      [409, { dirty: true, error: "The page has uncommitted changes. Commit or discard them, then try again." }],
      [409, { held: true, error: "A Gardener card holds this page." }],
      [503, { error: "The Gardener's cards could not be read, so the page's claim is unknown." }],
      [500, { error: "write failed" }],
    ];
    for (const [status, body] of cases) {
      const e = discussState.editAfterApplyRefusal(preview, status, body);
      expect(e.state).toBe("ready");
      expect(e.preview).toBe(preview);
      expect(e.message).toContain(body.error as string);
      expect(turnWith(e)).toContain('data-discuss-apply="t1"');
    }
  });

  test("stale or changed: the hashes are dropped, no Apply, and «Preview again» instead", () => {
    for (const body of [{ stale: true, error: "The page changed since the edit was shown. Preview it again." }, { changed: true, error: "What Apply writes changed since the preview. Preview again." }]) {
      const e = discussState.editAfterApplyRefusal(preview, 409, body);
      expect(e.state).toBe("refused");
      expect(e.preview).toBeNull();
      expect(e.retry).toBe("preview");
      const html = turnWith(e);
      expect(html).not.toContain("data-discuss-apply");
      expect(html).toContain('data-discuss-repreview="t1"');
      expect(html).toContain(">Preview again</button>");
      expect(html).not.toContain("Discard this card, or ask again");
    }
  });

  test("a permanent Apply refusal stays final: no Apply, no «Preview again»", () => {
    const cases: [number, Record<string, unknown>][] = [
      [409, { reason: "superseded", error: "x" }],
      [409, { reason: "applied", error: "x" }],
      [409, { reason: "not-done", error: "the turn ended error, not done" }],
      [409, { refused: true, code: "fact-wrapper", error: "the edit's range is inside a fact wrapper" }],
      [409, { refused: true, code: "no-change", error: "the edit changes nothing" }],
      [403, { readonly: true, error: "This wiki is read-only here." }],
    ];
    for (const [status, body] of cases) {
      const e = discussState.editAfterApplyRefusal(preview, status, body);
      expect(e.state).toBe("refused");
      expect(e.retry ?? null).toBeNull();
      const html = turnWith(e);
      expect(html).not.toContain("data-discuss-apply");
      expect(html).not.toContain("data-discuss-repreview");
    }
  });

  test("a lost Apply answer never claims nothing was written: the re-preview decides", () => {
    // The turn now reads as applied: the write landed; show it and render the page again.
    const applied = discussState.editAfterLostApply(preview, { ok: false, status: 409, body: { reason: "applied", error: "this edit is already applied" } });
    expect(applied.edit.state).toBe("applied");
    expect(applied.reload).toBe(true);
    // Still offered: the outcome is unknown, Apply is offered with the fresh hashes.
    const fresh = { ...preview, baseHash: "b2", previewHash: "p2" };
    const again = discussState.editAfterLostApply(preview, { ok: true, status: 200, body: { ...fresh, ok: true } });
    expect(again.edit.state).toBe("ready");
    expect(again.edit.preview?.baseHash).toBe("b2");
    expect(again.edit.message).toContain("unknown");
    // The server does not answer at all: unknown, and a way to find out.
    const down = discussState.editAfterLostApply(preview, { ok: false, status: 0, body: null });
    expect(down.edit.message).toContain("unknown");
    expect(down.edit.retry).toBe("lost");
    expect(down.edit.preview).toBeNull();
    for (const r of [applied, again, down]) expect(r.edit.message ?? "").not.toContain("nothing was written");
  });

  test("a lost Apply answer re-renders the page only when the edit reads as applied (fix round 2 batch 4)", () => {
    // Still offered: nothing reads as written, so the article and its scroll stay.
    const fresh = { ...preview, baseHash: "b2", previewHash: "p2" };
    expect(discussState.editAfterLostApply(preview, { ok: true, status: 200, body: { ...fresh, ok: true } }).reload).toBe(false);
    expect(discussState.editAfterLostApply(preview, { ok: false, status: 409, body: { reason: "applied", error: "x" } }).reload).toBe(true);
  });

  test("a re-preview refusal after a lost Apply answer leaves the article as it is (fix round 2 batch 4)", () => {
    // A refusal from the re-preview (the old text gone, another turn, a read-only wiki): nothing of this edit written either.
    for (const [status, body] of [
      [409, { refused: true, code: "not-found", error: "the old text is not in the page as it is now" }],
      [409, { reason: "superseded", error: "a newer turn exists" }],
      [403, { readonly: true, error: "This wiki is read-only here." }],
    ] as [number, Record<string, unknown>][]) {
      const out = discussState.editAfterLostApply(preview, { ok: false, status, body });
      expect(out.edit.state).toBe("refused");
      expect(out.reload).toBe(false);
    }
  });

  test("a 500 the route marks final (the turn stays claimed) offers no Apply (fix round 2 batch 3)", () => {
    const body = { error: "write failed; the turn is still marked applied, so it cannot be applied again", final: true };
    const e = discussState.editAfterApplyRefusal(preview, 500, body);
    expect(e.state).toBe("refused");
    expect(e.retry ?? null).toBeNull();
    expect(turnWith(e)).not.toContain("data-discuss-apply");
    expect(discussState.editAfterPreviewFailure(500, body).retry ?? null).toBeNull();
  });

  test("an answer that is not the route's is a lost answer; the route's own JSON 5xx is a refusal (fix round 2 batch 3)", () => {
    const lost: [boolean, number, Record<string, unknown> | null][] = [
      [false, 0, null],
      [true, 200, null], // a success whose body did not arrive
      [false, 502, null], // a proxy's HTML page
      [false, 504, null],
      [false, 503, null],
      [false, 502, { message: "Bad Gateway" }],
    ];
    for (const [ok, status, body] of lost) expect(discussState.applyAnswerLost({ ok, status, body })).toBe(true);
    const refused: [number, Record<string, unknown>][] = [
      [500, { error: "write failed" }],
      [503, { error: "The Gardener's cards could not be read, so the page's claim is unknown." }],
      [503, { error: "the rules file cannot be read", reason: "rules-unreadable" }],
      [409, { error: "x", stale: true }],
      [403, { error: "This wiki is read-only here.", readonly: true }],
    ];
    for (const [status, body] of refused) expect(discussState.applyAnswerLost({ ok: false, status, body })).toBe(false);
    // The re-preview after a lost answer gets a gateway page too: still unknown, nothing rendered again.
    const gw = discussState.editAfterLostApply(preview, { ok: false, status: 502, body: null });
    expect(gw.edit.state).toBe("failed");
    expect(gw.edit.retry).toBe("lost");
    expect(gw.reload).toBe(false);
  });
});

// ── Discuss v2 PR 4: the page's thread read back ─────────────────────────

const stored = (o: Partial<discussState.StoredDiscussTurn> & { id: string; seq: number }): discussState.StoredDiscussTurn => ({
  discussionId: "th-1",
  selection: null,
  question: `q${o.seq}`,
  answer: `a${o.seq}`,
  endState: "done",
  error: null,
  toolCalls: [],
  proposedEdit: null,
  editAppliedAt: null,
  createdAt: 1_700_000_000_000 + o.seq,
  ...o,
});
const pair = (t: discussState.StoredDiscussTurn): discussState.StoredThreadMessage[] => [
  { id: `u-${t.id}`, role: "user", content: t.question, createdAt: t.createdAt, turn: t },
  { id: `a-${t.id}`, role: "assistant", content: t.answer, createdAt: t.createdAt, turn: t },
];

describe("the page's thread read back (Discuss v2 PR 4)", () => {

  test("a stored timeout reads as its sentence alone", () => {
    const read = (error: string | null) => discussState.turnFromStored(stored({ id: "r1", seq: 1, endState: "timeout", error })).message;
    expect(read("Svaret tok for lang tid.")).toBe("Svaret tok for lang tid.");
    expect(read(null)).toBe("The turn ran past its time limit and was stopped.");
    // What a row from before the sentences holds.
    expect(read("the model call ran past 300000 ms")).toBe("The turn ran past its time limit and was stopped.");
  });

  test("merge adds the read's turns, keeps the tab's own copy of a turn, and never drops one", () => {
    const own = newTurn("t1", "q1", null);
    applyDiscussFrame(own, "turn", { turnId: "r1", seq: 1, discussionId: "th-1" });
    applyDiscussFrame(own, "done", { answer: "streamed" });
    const d: DiscussionView = { wiki: "w", relPath: "p.md", discussionId: null, turns: [own] };
    discussState.mergeThreadTurns(d, "th-1", discussState.turnsFromThread([...pair(stored({ id: "r1", seq: 1 })), ...pair(stored({ id: "r2", seq: 2 }))]));
    expect(d.discussionId).toBe("th-1");
    expect(d.turns.map((t) => t.key)).toEqual(["t1", "s:r2"]);
    expect(d.turns[0]!.text).toBe("streamed");
  });

  test("Before threads (Discuss v3 P6): collapsed, one-shot turns grouped by discussion in seq order, all escaped, no live-turn markup", () => {
    expect(discussState.beforeThreadsHtml(null)).toBe("");
    expect(discussState.beforeThreadsHtml([])).toBe("");
    const html = discussState.beforeThreadsHtml([
      stored({ id: "o2", seq: 2, discussionId: "d-old" }),
      stored({ id: "o1", seq: 1, discussionId: "d-old", question: "First <old>?" }),
      stored({ id: "o3", seq: 1, discussionId: "d-two", selection: "the <harbour>" }),
    ]);
    expect(html.startsWith('<details class="wiki-explained-before" data-explained-before>')).toBe(true);
    expect(html).not.toContain("<details class=\"wiki-explained-before\" data-explained-before open");
    expect(html).toContain("Before threads (3)");
    expect(html).toContain('data-before-thread="d-old"');
    expect(html).toContain('data-before-thread="d-two"');
    expect(html).toContain("First &lt;old&gt;?");
    expect(html).toContain("&gt; the &lt;harbour&gt;");
    expect(html.indexOf("First &lt;old&gt;?")).toBeLessThan(html.indexOf(">q2<"));
    expect(html).not.toContain("data-discuss-");
    expect(html).not.toContain("data-sel-");
  });
});

// PR 920 fix round 1 H3: the tab's styles were cut down to `discussCardStyles`
// and dropped `.wiki-discuss-model`'s rule while the turn body still drew it.
// Every `wiki-discuss-*` class the card's draw code writes has a rule there,
// except the hooks a parent rule styles (`.wiki-discuss-diff > div`, `ins`/`del`;
// `.wiki-discuss-tool`'s italic dim text), unstyled on main as well.
test("every wiki-discuss-* class the card draw code emits has a rule in discussCardStyles", async () => {
  const parentStyled = new Set(["wiki-discuss-diff-old", "wiki-discuss-diff-new", "wiki-discuss-tool-label"]);
  const files = ["wiki-discuss-state.ts", "wiki-selection-menu.ts", "wiki-selection-menu-model.ts"];
  const emitted = new Set<string>();
  for (const f of files) {
    const src = await Bun.file(`${import.meta.dir}/${f}`).text();
    for (const m of src.matchAll(/class="([^"]*)"/g)) for (const c of m[1]!.match(/wiki-discuss-[a-z0-9-]+/g) ?? []) emitted.add(c);
  }
  expect(emitted.has("wiki-discuss-model")).toBe(true);
  const css = discussCardStyles();
  const missing = [...emitted].filter((c) => !parentStyled.has(c) && !new RegExp(`\\.${c}(?![\\w-])`).test(css));
  expect(missing).toEqual([]);
});

test("startsWithPrompt: a box keeps the Edit mark of the prompt that put it only while it starts with that prompt (status loop fix round 1 batch 3)", () => {
  const q = "Can this plan close, or is it behind?";
  expect(startsWithPrompt(q, q)).toBe(true);
  expect(startsWithPrompt(`  ${q} Also TEST-11?`, q)).toBe(true);
  expect(startsWithPrompt("", q)).toBe(false);
  expect(startsWithPrompt("Is TEST-11 done?", q)).toBe(false);
  expect(startsWithPrompt("Can this plan close?", q)).toBe(false);
  // A prompt's trailing space may be edited away.
  expect(startsWithPrompt("Do this:", "Do this: ")).toBe(true);
});

test("a turn refused on a read-only wiki says what the server says of that wiki, and never that nothing goes to a model where the bot may send its pages", () => {
  const said = (error?: string) => discussRefusalMessage(403, { readonly: true, ...(error ? { error } : {}) });
  // The page's own flag can be older than the refusal, so it is not asked.
  expect(said(WIKI_MODEL_ROOT_REASON)).toBe(`The turn could not start: ${WIKI_MODEL_ROOT_REASON}.`);
  expect(said(wikiNoEgressReason("harbour", null))).toBe(`The turn could not start: ${wikiNoEgressReason("harbour", null)}.`);
  expect(said()).toBe("Your question was not sent: Discuss is off on this read-only wiki. No page of it goes to a model.");
});
