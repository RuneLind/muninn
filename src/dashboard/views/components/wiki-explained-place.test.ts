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
import { anchorRange, appliedEditPlaced, holdPassage, keepAnchor, placeExplained, type DiscussPassage, type HeldPassage } from "./wiki-discuss-state.ts";
import { discussContext } from "./wiki-discuss-text.ts";
import * as explainedModel from "./wiki-explained-model.ts";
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

test("two copies the stored context matches equally on BOTH sides (≥ 16 characters each): no place, the tie alone refuses it", () => {
  const win = new Window();
  const wrap = win.document.createElement("div");
  const article = win.document.createElement("div");
  article.className = "wiki-article";
  article.innerHTML = `<p>Same lead words before ${W} same tail words after.</p><p>Same lead words before ${W} same tail words after.</p>`;
  wrap.appendChild(article);
  win.document.body.appendChild(wrap);
  // 19 characters match on each side at each copy: the edge rule passes, only «best alone» refuses.
  const passage = { selection: W, before: "Same lead words before ", after: " same tail words after.", atStart: false, atEnd: false, heading: "" };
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

// The write's context stops at a zone (a fence, a component tag,
// frontmatter). A turn applied before D15 stored no record of which side was
// cut, so a side cut short there is held to the same two-sided bar, and such
// an edit is the D10 row after a reload (right after the session's own Apply
// the card's call places it, the last row here).
describe("appliedEditPlaced: a side the write cut at a zone, stored before D15 (no cut flags)", () => {
  const build = (html: string) => {
    const win = new Window();
    const article = win.document.createElement("div");
    article.className = "wiki-article";
    article.innerHTML = html;
    win.document.body.appendChild(article);
    return article as unknown as Element;
  };
  const NEW = "The rule compares the frontmatter date";
  const fence = `<p>Intro words for the page here.</p><pre><code>const x = 1;</code></pre><p>${NEW} of the brief today.</p><p>More text follows after this paragraph for context.</p>`;
  const after = " of the brief today.\n\nMore text follows after this paragraph for context.\n";
  test("new text right after a fence (before-context cut to blank lines): no place after a reload", () => {
    expect(appliedEditPlaced(build(fence), { after: NEW, beforeCtx: "\n\n", afterCtx: after })).toBeNull();
  });
  test("new text first in a component's body, after its tag line (before-context cut to a few words): no place after a reload", () => {
    const html = `<details open><summary>More</summary><p>Folded text inside.</p></details><p>Note: ${NEW} of the brief today.</p><p>More text follows after this paragraph for context.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\nNote: ", afterCtx: after })).toBeNull();
  });
  test("new text right before a fence (after-context cut): no place after a reload", () => {
    const html = `<p>Intro words for the page here. To check it, run this command:</p><pre><code>bun run check</code></pre><p>Closing words.</p>`;
    expect(appliedEditPlaced(build(html), { after: "run this command:", beforeCtx: "Intro words for the page here. To check it, ", afterCtx: "\n\n" })).toBeNull();
  });
  test("guard: the cut side's few words differ at the only copy: no place", () => {
    const html = `<details open><summary>More</summary><p>Folded text inside.</p></details><p>Other: ${NEW} of the brief today.</p><p>More text follows after this paragraph for context.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\nNote: ", afterCtx: after })).toBeNull();
  });
  test("guard: the copy after the fence edited away, a twin elsewhere with other text after it: no place", () => {
    const html = `<pre><code>const x = 1;</code></pre><p>Zqxv edited words of the brief today.</p><p>More text follows after this paragraph for context.</p><p>Elsewhere ${NEW} is quoted with different words after it.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\n", afterCtx: after })).toBeNull();
  });
  test("guard: the copy after the fence edited away, a twin whose next words match 30 characters but not all the stored side: no place", () => {
    const tail = " of the brief today, as the plan says.";
    const html = `<pre><code>const x = 1;</code></pre><p>Zqxv edited words${tail}</p><p>More text follows after this paragraph for context.</p><p>Elsewhere ${NEW}${tail} Other words close it.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\n", afterCtx: `${tail}\n\nMore text follows after this paragraph for context.\n` })).toBeNull();
  });
  test("guard: both sides cut to a few words: no place after a reload, even for the only copy", () => {
    const html = `<pre><code>a</code></pre><p>Run: ${NEW} now</p><pre><code>b</code></pre>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\nRun: ", afterCtx: " now\n\n" })).toBeNull();
  });
  // D10: a one-side bar puts an edited-away copy on a twin. The stored place:
  // new text right after a fence, its after side cut at the next fence.
  const twinStored = { after: "Check the output first.", beforeCtx: "\n\n", afterCtx: " Then run the build:\n\n" };
  test("D10: own copy edited away, a twin in another section with the same next sentence before its own fence: no place", () => {
    const html = `<pre><code>x</code></pre><p>Check the logs instead. Then run the build:</p><pre><code>y</code></pre><h2>Deploy</h2><p>Open the dashboard. Check the output first. Then run the build:</p><pre><code>z</code></pre>`;
    expect(appliedEditPlaced(build(html), twinStored)).toBeNull();
  });
  test("D10: own copy edited away, a twin in a list after a heading: no place", () => {
    const html = `<pre><code>x</code></pre><p>Something else now.</p><h2>Other</h2><ul><li>Check the output first. Then run the build:</li></ul><pre><code>z</code></pre>`;
    expect(appliedEditPlaced(build(html), twinStored)).toBeNull();
  });
  test("D10: list marker after a component stored, own copy edited away, a twin in another list: no place", () => {
    const html = `<details><summary>S</summary><p>t</p></details><ul><li>Gone words. Then run the build:</li></ul><pre><code>y</code></pre><ul><li>Check the output first. Then run the build:</li></ul><pre><code>z</code></pre>`;
    expect(appliedEditPlaced(build(html), { ...twinStored, beforeCtx: "\n\n- " })).toBeNull();
  });
  test("right after the Apply (the session's preview, not a stored place): the card's own call places it, the mark with it", () => {
    const html = `<pre><code>a</code></pre><p>Run: ${NEW} now</p><pre><code>b</code></pre>`;
    const a = build(html);
    const applied = { after: NEW, beforeCtx: "\n\nRun: ", afterCtx: " now\n\n" };
    const gone = { selection: "the old words", before: "x", after: "y", atStart: false, atEnd: false, heading: "" };
    expect(placeExplained(a, a, { passage: gone, held: null, applied, appliedFresh: true } as Parameters<typeof placeExplained>[2])?.range.toString()).toBe(NEW);
    expect(placeExplained(a, a, { passage: gone, held: null, applied, appliedFresh: false } as Parameters<typeof placeExplained>[2])).toBeNull();
  });
});

// D15: the Apply stores which side it cut at a zone (`beforeCut`/`afterCut`).
// Such a side may be short where the copy on the page also stands at a zone's
// edge past it (a `pre`, a component's box, the article's edge), and the other
// side then matches ALL of its stored text. Every cell is the new text's own
// copy or none, never a twin.
describe("appliedEditPlaced: a side the write cut at a zone, with the cut flags (D15)", () => {
  const build = (html: string) => {
    const win = new Window();
    const article = win.document.createElement("div");
    article.className = "wiki-article";
    article.innerHTML = html;
    win.document.body.appendChild(article);
    return article as unknown as Element;
  };
  const NEW = "The rule compares the frontmatter date";
  const after = " of the brief today.\n\nMore text follows after this paragraph for context.\n";
  const blockOf = (f: ReturnType<typeof appliedEditPlaced>) => f?.range.startContainer.parentElement?.closest("p, li")?.textContent ?? null;

  test("right after a fence (before side cut to blank lines): placed at the new text", () => {
    const html = `<p>Intro words for the page here.</p><pre><code>const x = 1;</code></pre><p>${NEW} of the brief today.</p><p>More text follows after this paragraph for context.</p>`;
    const f = appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\n", afterCtx: after, beforeCut: true });
    expect(f?.range.toString()).toBe(NEW);
  });
  test("right after a fence inside the reader's code-block wrapper: placed", () => {
    const html = `<div class="code-block"><div class="fence-bar" data-reader-only>ts</div><pre><code>const x = 1;</code></pre></div><p>${NEW} of the brief today.</p><p>More text follows after this paragraph for context.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\n", afterCtx: after, beforeCut: true })?.range.toString()).toBe(NEW);
  });
  test("after a Fold's closing tag, a few words before it on the cut side: placed", () => {
    const html = `<details class="fold" open><summary>More</summary><div class="fold-body"><p>Folded text inside.</p></div></details><p>Note: ${NEW} of the brief today.</p><p>More text follows after this paragraph for context.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\nNote: ", afterCtx: after, beforeCut: true })?.range.toString()).toBe(NEW);
  });
  test("first in a Fold's body (before side cut at its opening tag, its summary next in the reading), the body going on past 120 characters: placed", () => {
    const rest = " of the brief today, and the rule then reads the Status line of the Brief before it reads anything in the frontmatter at all.";
    const html = `<p>Lead paragraph.</p><details class="fold" open><summary>More</summary><div class="fold-body"><p>${NEW}${rest}</p></div></details><p>More text follows after this paragraph for context.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\n", afterCtx: rest.slice(0, 120), beforeCut: true })?.range.toString()).toBe(NEW);
  });
  test("guard: first in a short Fold body (both sides cut, the after side 16 characters): no place, even for its own copy (F1's twin reads the same)", () => {
    const html = `<p>Lead paragraph.</p><details class="fold" open><summary>More</summary><div class="fold-body"><p>${NEW} of the brief today.</p></div></details><p>More text follows after this paragraph for context.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\n", afterCtx: " of the brief today.\n\n", beforeCut: true, afterCut: true })).toBeNull();
  });
  test("last in a Callout's body (after side cut at its closing tag): placed", () => {
    // First on the page, so its stored before side (shorter than the window, not cut) reached the page's start.
    const html = `<div class="callout callout-info"><div class="callout-body"><p>Intro words for the page here. To check it, run this command:</p></div></div><p>Closing words.</p>`;
    expect(appliedEditPlaced(build(html), { after: "run this command:", beforeCtx: "Intro words for the page here. To check it, ", afterCtx: "\n\n", afterCut: true })?.range.toString()).toBe("run this command:");
  });
  test("right before a fence (after side cut): placed", () => {
    const html = `<p>Intro words for the page here. To check it, run this command:</p><pre><code>bun run check</code></pre><p>Closing words.</p>`;
    expect(appliedEditPlaced(build(html), { after: "run this command:", beforeCtx: "Intro words for the page here. To check it, ", afterCtx: "\n\n", afterCut: true })?.range.toString()).toBe("run this command:");
  });
  test("the long side's far end opens a code span its 120 characters cut off: the stray mark does not cost the match", () => {
    const span = "this paragraph and its long code span, which runs on past the stored window's end";
    const html = `<pre><code>x</code></pre><p>${NEW} of the brief today.</p><p>More text follows after <code>${span}</code> for context.</p>`;
    const afterCtx = (" of the brief today.\n\nMore text follows after `" + span + "` for context.\n").slice(0, 120);
    expect(afterCtx.endsWith("`")).toBe(false);
    expect(afterCtx).toContain("`this");
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\n", afterCtx, beforeCut: true })?.range.toString()).toBe(NEW);
  });
  test("guard: the copy no longer stands at the zone's edge (words put in before it, same paragraph), the other side whole: no place", () => {
    const html = `<pre><code>const x = 1;</code></pre><p>Lead words come first. ${NEW} of the brief today.</p><p>More text follows after this paragraph for context.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\n", afterCtx: after, beforeCut: true })).toBeNull();
  });
  test("guard: a paragraph's start is not a zone's edge: no place", () => {
    const html = `<p>Another paragraph stands here.</p><p>${NEW} of the brief today.</p><p>More text follows after this paragraph for context.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\n", afterCtx: after, beforeCut: true })).toBeNull();
  });
  test("guard: the cut side's few words differ at the only copy: no place", () => {
    const html = `<details open><summary>More</summary><p>Folded text inside.</p></details><p>Other: ${NEW} of the brief today.</p><p>More text follows after this paragraph for context.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\nNote: ", afterCtx: after, beforeCut: true })).toBeNull();
  });
  test("guard: the copy after the fence edited away, a twin elsewhere with other text after it: no place", () => {
    const html = `<pre><code>const x = 1;</code></pre><p>Zqxv edited words of the brief today.</p><p>More text follows after this paragraph for context.</p><p>Elsewhere ${NEW} is quoted with different words after it.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\n", afterCtx: after, beforeCut: true })).toBeNull();
  });
  test("guard: the copy after the fence edited away, a twin after ANOTHER fence whose next words match 30 characters but not all the stored side: no place", () => {
    const tail = " of the brief today, as the plan says.";
    const html = `<pre><code>const x = 1;</code></pre><p>Zqxv edited words${tail}</p><p>More text follows after this paragraph for context.</p><pre><code>y</code></pre><p>${NEW}${tail} Other words close it.</p>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\n", afterCtx: `${tail}\n\nMore text follows after this paragraph for context.\n`, beforeCut: true })).toBeNull();
  });
  test("guard: both sides cut to a few words: no place, even for the only copy (a twin of an edited-away line between two fences reads the same)", () => {
    const html = `<pre><code>a</code></pre><p>Run: ${NEW} now</p><pre><code>b</code></pre>`;
    expect(appliedEditPlaced(build(html), { after: NEW, beforeCtx: "\n\nRun: ", afterCtx: " now\n\n", beforeCut: true, afterCut: true })).toBeNull();
  });
  // Fix round 1 (review of #921): a side passing by a zone's edge needs the other side
  // not cut, whole and ≥ 16 characters: a cut or edge-empty side is no evidence.
  test("guard (F1): both sides cut, the after side 16 characters: own copy edited away, a twin fence to fence in another section: no place", () => {
    const stored = { after: "Check the output first.", beforeCtx: "\n\n", afterCtx: " Then run the build:\n\n", beforeCut: true, afterCut: true };
    const html = `<section><h2>Staging</h2><pre>deploy staging</pre><p>Watch the dashboard. Then run the build:</p><pre>bun run build</pre></section><section><h2>Prod</h2><pre>deploy prod</pre><p>Check the output first. Then run the build:</p><pre>bun run build</pre></section>`;
    expect(appliedEditPlaced(build(html), stored)).toBeNull();
    const callout = `<pre>x</pre><p>Watch the dashboard. Then run the build:</p><pre>y</pre><div class="callout"><div class="callout-body"><p>Check the output first. Then run the build:</p></div></div>`;
    expect(appliedEditPlaced(build(callout), stored)).toBeNull();
  });
  test("guard (F2): one side cut, the other empty at the article's edge: another copy now at that edge after a zone: no place", () => {
    const last = `<p>Intro.</p><pre>a</pre><p>Check the output first.</p>`;
    expect(appliedEditPlaced(build(last), { after: "Check the output first.", beforeCtx: "\n\n", afterCtx: "\n", beforeCut: true })).toBeNull();
    const first = `<p>Check the output first.</p><pre>a</pre><p>Outro.</p>`;
    expect(appliedEditPlaced(build(first), { after: "Check the output first.", beforeCtx: "", afterCtx: "\n\n", afterCut: true })).toBeNull();
  });
  test("guard (F2): one side cut, the other a few words that reached the article's edge: another copy now there after a zone: no place", () => {
    const html = `<p>Intro.</p><pre>a</pre><p>Check the output first. The end.</p>`;
    expect(appliedEditPlaced(build(html), { after: "Check the output first.", beforeCtx: "\n\n", afterCtx: " The end.\n", beforeCut: true })).toBeNull();
  });
  test("guard (fix round 2): one side cut, the other 16+ characters that reached the page's end: a twin mid-page whose text goes on: no place; its own copy at the end: placed", () => {
    const stored = { after: "Check the output first.", beforeCtx: "\n\n", afterCtx: " Then run the build:\n", beforeCut: true };
    const twin = `<pre>a</pre><p>Check the output first. Then run the build: and then deploy.</p><p>More.</p><pre>b</pre><p>Watch the dashboard. Then run the build:</p>`;
    expect(appliedEditPlaced(build(twin), stored)).toBeNull();
    const own = `<p>Intro.</p><pre>a</pre><p>Check the output first. Then run the build:</p>`;
    expect(appliedEditPlaced(build(own), stored)?.range.toString()).toBe("Check the output first.");
  });
  test("decided loss (fix round 2): its own copy between two zones, both sides cut, one side long and whole: no place (a cut side is no evidence, however long)", () => {
    const html = `<p>Intro.</p><pre>x</pre><p>The rule compares the frontmatter date of the brief today, and this sentence runs on.</p><pre>y</pre>`;
    expect(appliedEditPlaced(build(html), { after: "The rule compares the frontmatter date", beforeCtx: "\n\n", afterCtx: " of the brief today, and this sentence runs on.\n\n", beforeCut: true, afterCut: true })).toBeNull();
  });
  test("guard (F3): both sides cut and empty (a line alone between two zones): a lone copy between two other zones: no place", () => {
    const html = `<pre>x</pre><p>Something rewritten.</p><pre>y</pre><h2>B</h2><pre>x2</pre><p>Check the output first.</p><pre>y2</pre>`;
    expect(appliedEditPlaced(build(html), { after: "Check the output first.", beforeCtx: "\n\n", afterCtx: "\n\n", beforeCut: true, afterCut: true })).toBeNull();
  });
  const twinStored = { after: "Check the output first.", beforeCtx: "\n\n", afterCtx: " Then run the build:\n\n", beforeCut: true, afterCut: true };
  test("guard: own copy edited away, a twin in another section with the same next sentence before its own fence: no place", () => {
    const html = `<pre><code>x</code></pre><p>Check the logs instead. Then run the build:</p><pre><code>y</code></pre><h2>Deploy</h2><p>Open the dashboard. Check the output first. Then run the build:</p><pre><code>z</code></pre>`;
    expect(appliedEditPlaced(build(html), twinStored)).toBeNull();
  });
  test("guard: own copy edited away, a twin in a later list item with words before it, its after side whole: no place", () => {
    const stored = { after: "Check the output first.", beforeCtx: "\n\n- ", afterCtx: " Then run the build, and read its log before the deploy starts.\n", beforeCut: true };
    const html = `<details><summary>S</summary><p>t</p></details><ul><li>Gone words. Then run the build, and read its log before the deploy starts.</li></ul><p>Middle.</p><ul><li>Lead. Check the output first. Then run the build, and read its log before the deploy starts.</li></ul>`;
    expect(appliedEditPlaced(build(html), stored)).toBeNull();
    // Its own copy, first in the list right after the component (the twin gone): placed.
    // Last on the page, as its stored after side (shorter than the window, not cut) says.
    const own = `<details><summary>S</summary><p>t</p></details><ul><li>Check the output first. Then run the build, and read its log before the deploy starts.</li></ul>`;
    expect(blockOf(appliedEditPlaced(build(own), stored))).toContain("Check the output first. Then");
  });
});

// Fix round 1 batch 4 (4b): a mark put in the middle of a text node splits it;
// a selection kept for the chip past the split still finds its own text.
describe("insertExplainedMark: a kept selection survives a mark put in before it", () => {
  const setup = () => {
    const win = new Window();
    const doc = win.document;
    const article = doc.createElement("div");
    article.className = "wiki-article";
    article.innerHTML = `<p>alpha beta gamma delta <a href="/x">link words</a> tail</p>`;
    doc.body.appendChild(article);
    const text = article.querySelector("p")!.firstChild as unknown as Text;
    const range = (from: string, to: string) => {
      const r = (doc as unknown as Document).createRange();
      r.setStart(text, text.data.indexOf(from));
      r.setEnd(text, text.data.indexOf(to) + to.length);
      return r;
    };
    const mark = () => {
      const tpl = doc.createElement("template");
      tpl.innerHTML = explainedMarkHtml("g", 1);
      return tpl.content.firstElementChild as unknown as Element;
    };
    return { article: article as unknown as Element, text, range, mark };
  };
  test("a mark after «beta», mid-node: the kept «gamma» (later in the same node) is still the reader's selection, the kept «alpha» too", () => {
    const { article, range, mark } = setup();
    const gamma = keepAnchor(range("gamma", "gamma"));
    const alpha = keepAnchor(range("alpha", "alpha"));
    explainedModel.insertExplainedMark(article, range("beta", "beta"), mark(), [gamma, alpha]);
    expect(article.querySelector(".wiki-explained-mark")?.previousSibling?.textContent).toBe("alpha beta");
    expect(anchorRange(gamma, article)?.toString()).toBe("gamma");
    expect(anchorRange(alpha, article)?.toString()).toBe("alpha");
  });
  test("a mark at a text node's end splits nothing; one ending in a link goes after the link", () => {
    const { article, text, range, mark } = setup();
    const r = range("alpha", "delta ");
    explainedModel.insertExplainedMark(article, r, mark(), []);
    expect(text.data).toBe("alpha beta gamma delta ");
    expect(article.querySelector("p")!.childNodes.length).toBe(4);
    const link = article.querySelector("a")!;
    const lr = (article.ownerDocument as Document).createRange();
    lr.setStart(link.firstChild!, 0);
    lr.setEnd(link.firstChild!, 4);
    explainedModel.insertExplainedMark(article, lr, mark(), []);
    expect(link.nextElementSibling?.classList.contains("wiki-explained-mark")).toBe(true);
  });
});
