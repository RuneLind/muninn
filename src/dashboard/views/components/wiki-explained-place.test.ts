/**
 * Where an Explained group is placed (Discuss v3 P5, `placeExplained` in
 * `wiki-discuss-state.ts`), as a state space over a page where one word
 * stands on many lines: every copy selected × what the group stored (held
 * passage and context, context only, nothing) × what happened to the page
 * since (nothing, ✨ marks put in, one side of the copy changed, both sides
 * changed, the copy gone). Each cell is the selected copy or none (the D10
 * row), never another copy. Then the phrase that stands twice, and an
 * applied edit's new text placed under the same bar.
 */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { appliedEditPlaced, holdPassage, placeExplained, type DiscussPassage, type HeldPassage } from "./wiki-discuss-state.ts";
import { discussContext } from "./wiki-discuss-text.ts";
import { explainedMarkHtml } from "./wiki-explained-model.ts";

const W = "TWFA";
/** Each line's words around the word: distinct, long enough to tell apart. */
const LINES = [
  ["The felttap rule starts the gate for", "in the morning before the first ferry."],
  ["Nobody reads the second sentence about", "unless the harbour master asks them to."],
  ["A third remark mentions", "and then goes on about bollards and ropes."],
  ["In the fourth place the plan names", "beside the night route and its stops."],
  ["Lastly the fifth note repeats", "at the very end of the brief."],
];

type Change = "none" | "marks" | "after-side" | "both-sides" | "gone";

/** The page: a wrap around an article, each line in its own block shape. */
function page(change: Change, k: number): { win: Window; wrap: Element; article: Element } {
  const win = new Window();
  const doc = win.document;
  const wrap = doc.createElement("div");
  const article = doc.createElement("div");
  article.className = "wiki-article";
  const line = (i: number) => {
    const [b, a] = LINES[i]!;
    if (i !== k) return `${b} ${W} ${a}`;
    if (change === "after-side") return `${b} ${W} which was rewritten after the word entirely.`;
    if (change === "both-sides") return `Rewritten words now stand ${W} in place of the old line.`;
    if (change === "gone") return `${b} the word was removed ${a}`;
    return `${b} ${W} ${a}`;
  };
  article.innerHTML =
    `<h2>Brief</h2><p>${line(0)}</p>` +
    `<ul class="label-grid"><li><strong>Gate.</strong> ${line(1)}</li></ul>` +
    `<ol><li>Outer step<ul><li>${line(2)}</li></ul></li></ol>` +
    `<table><tbody><tr><td>Key</td><td>${line(3)}</td></tr></tbody></table>` +
    `<details open><summary>More</summary><p>${line(4)}</p></details>`;
  wrap.appendChild(article);
  doc.body.appendChild(wrap);
  if (change === "marks") {
    // A ✨ after every copy, as the Explained marks are put in.
    for (const r of copies(article as unknown as Element).reverse()) {
      const at = r.cloneRange();
      at.collapse(false);
      const tpl = doc.createElement("template");
      tpl.innerHTML = explainedMarkHtml("g", 2);
      at.insertNode(tpl.content.firstElementChild as unknown as Node);
    }
  }
  return { win, wrap: wrap as unknown as Element, article: article as unknown as Element };
}

/** Every copy of the word in the page's own text, in page order. */
function copies(article: Element): Range[] {
  const doc = article.ownerDocument;
  const out: Range[] = [];
  const walker = doc.createTreeWalker(article, 4);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (n.parentElement?.closest("button")) continue;
    for (let i = n.data.indexOf(W); i !== -1; i = n.data.indexOf(W, i + 1)) {
      const r = doc.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + W.length);
      out.push(r);
    }
  }
  return out;
}

/** Which copy a found range is (page order), -1 for none of them. */
function which(article: Element, r: Range | null): number {
  if (!r) return -1;
  return copies(article).findIndex((c) => c.compareBoundaryPoints(0, r) === 0 && c.compareBoundaryPoints(2, r) === 0);
}

/** What a card's first turn stores for copy `k` of the unchanged page. */
function stored(k: number): { passage: DiscussPassage; held: HeldPassage } {
  const { wrap, article } = page("none", k);
  const r = copies(article)[k]!;
  const ctx = discussContext(article, r)!;
  return { passage: { selection: W, before: ctx.before, after: ctx.after, atStart: ctx.atStart, atEnd: ctx.atEnd, heading: ctx.heading }, held: holdPassage(wrap, r)! };
}

type Stored = "held+context" | "context" | "nothing";

describe("placeExplained: copy × stored × change, the selected copy or none, never another", () => {
  const changes: Change[] = ["none", "marks", "after-side", "both-sides", "gone"];
  const kinds: Stored[] = ["held+context", "context", "nothing"];
  // Expected: the copy, or -1 (D10). With nothing stored, a word on five
  // lines has no place. The held passage and the context alike need both
  // sides, so one side changed is no place either.
  const want = (s: Stored, c: Change, k: number): number => {
    if (s === "nothing") return -1;
    if (c === "none" || c === "marks") return k;
    return -1;
  };
  for (let k = 0; k < LINES.length; k++) {
    for (const s of kinds) {
      for (const c of changes) {
        test(`copy ${k} · ${s} · ${c}`, () => {
          const st = stored(k);
          const { wrap, article } = page(c, k);
          const g = {
            passage: s === "nothing" ? { ...st.passage, before: "", after: "" } : st.passage,
            held: s === "held+context" ? st.held : null,
            applied: null,
          };
          const f = placeExplained(wrap, article, g);
          // The index among the page's copies now (a changed or gone copy shifts no earlier one).
          const got = which(article, f?.range ?? null);
          const expected = want(s, c, k);
          expect(got).toBe(c === "gone" && expected !== -1 ? -1 : expected);
          // Never another copy: anything found is the selected one.
          if (f) expect(got).toBe(k);
        });
      }
    }
  }
  test("a word standing once is placed with nothing stored (a turn from before P2)", () => {
    const { wrap, article } = page("none", 0);
    const f = placeExplained(wrap, article, { passage: { selection: "bollards", before: "", after: "", atStart: false, atEnd: false, heading: "" }, held: null, applied: null });
    expect(f?.range.toString()).toBe("bollards");
  });
});

test("two copies the stored context matches equally (≥ 16 characters on one side each): no place, never the first by tie-break", () => {
  const win = new Window();
  const wrap = win.document.createElement("div");
  const article = win.document.createElement("div");
  article.className = "wiki-article";
  article.innerHTML = `<p>Same lead words before ${W} one.</p><p>Same lead words before ${W} two.</p>`;
  wrap.appendChild(article);
  win.document.body.appendChild(wrap);
  const passage = { selection: W, before: "Same lead words before ", after: "", atStart: false, atEnd: false, heading: "" };
  expect(placeExplained(wrap as unknown as Element, article as unknown as Element, { passage, held: null, applied: null })).toBeNull();
});

test("the selected copy edited away while its words still stand once elsewhere: no place (that copy is another passage); with no context stored, the lone copy is placed", () => {
  const win = new Window();
  const wrap = win.document.createElement("div");
  const article = win.document.createElement("div");
  article.className = "wiki-article";
  article.innerHTML = `<p>The north pier opens at six for the morning boats.</p><p>Much later the south ramp is closed for the night.</p>`;
  wrap.appendChild(article);
  win.document.body.appendChild(wrap);
  // Stored off the south copy, before the edit.
  const passage = { selection: "pier opens at six", before: "for the morning boats. Much later the south ", after: " as well.", atStart: false, atEnd: true, heading: "" };
  const w = wrap as unknown as Element;
  const a = article as unknown as Element;
  expect(placeExplained(w, a, { passage, held: null, applied: null })).toBeNull();
  expect(placeExplained(w, a, { passage: { ...passage, before: "", after: "" }, held: null, applied: null })?.range.toString()).toBe("pier opens at six");
});

describe("a phrase that stands twice", () => {
  const html = `<p>The north pier opens at six for the morning boats.</p><p>Much later the south pier opens at six as well.</p>`;
  const build = () => {
    const win = new Window();
    const wrap = win.document.createElement("div");
    const article = win.document.createElement("div");
    article.className = "wiki-article";
    article.innerHTML = html;
    wrap.appendChild(article);
    win.document.body.appendChild(wrap);
    return { wrap: wrap as unknown as Element, article: article as unknown as Element };
  };
  const copyRange = (article: Element, i: number) => {
    const p = article.querySelectorAll("p")[i]!.firstChild as Text;
    const at = p.data.indexOf("pier opens at six");
    const r = article.ownerDocument.createRange();
    r.setStart(p, at);
    r.setEnd(p, at + "pier opens at six".length);
    return r;
  };
  for (const i of [0, 1]) {
    test(`the copy selected (${i}) is the one placed, by context alone and by the held passage`, () => {
      const { wrap, article } = build();
      const r = copyRange(article, i);
      const ctx = discussContext(article, r)!;
      const passage = { selection: "pier opens at six", before: ctx.before, after: ctx.after, atStart: ctx.atStart, atEnd: ctx.atEnd, heading: "" };
      for (const held of [holdPassage(wrap, r), null]) {
        const f = placeExplained(wrap, article, { passage, held, applied: null });
        expect(f?.range.startContainer).toBe(r.startContainer);
        expect(f?.range.startOffset).toBe(r.startOffset);
      }
    });
  }
});

describe("appliedEditPlaced: an applied edit's new text, under the bar", () => {
  const build = (html: string) => {
    const win = new Window();
    const article = win.document.createElement("div");
    article.className = "wiki-article";
    article.innerHTML = html;
    win.document.body.appendChild(article);
    return article as unknown as Element;
  };
  const html = `<ul><li><strong>R2, behind.</strong> The check compares the frontmatter <code>status_date</code> with the Status line, not the frontmatter.</li><li><strong>R4.</strong> The rule compares with the Status line, not the frontmatter.</li></ul>`;
  test("new text standing twice: the copy its stored surroundings tell apart", () => {
    const f = appliedEditPlaced(build(html), { after: "with the Status line, not the frontmatter.", beforeCtx: "- **R2, behind.** The check compares the frontmatter `status_date` ", afterCtx: "\n- **R4.** The rule compares " });
    expect(f?.range.startContainer.parentElement?.closest("li")?.textContent).toContain("R2, behind.");
  });
  test("surroundings that tell the copies apart by fewer than 16 characters on each side: no place", () => {
    expect(appliedEditPlaced(build(html), { after: "with the Status line, not the frontmatter.", beforeCtx: "s ", afterCtx: "" })).toBeNull();
  });
  test("new text standing once: placed whatever the context", () => {
    expect(appliedEditPlaced(build(html), { after: "The rule compares", beforeCtx: "", afterCtx: "" })?.range.toString()).toBe("The rule compares");
  });
});
