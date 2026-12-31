import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  keepingText,
  switchingLens,
  keptByPlace,
  READING_PLACE_KEY,
  readingPlaceIn,
  restoreReadingPlace,
  snapshotReadingPlace,
  withReadingPlace,
  type ReadingPlace,
} from "./wiki-reading-place.ts";

/** The browser half (the history entry Back returns to) is driven in
 *  e2e/wiki-lens.spec.ts. */

function pane(openFolds: boolean[]): HTMLElement {
  const doc = new Window().document;
  const wrap = doc.createElement("div");
  const folds = openFolds.map((o, i) => `<details class="fold"${o ? " open" : ""}><summary>F${i}</summary><div class="fold-body">x</div></details>`);
  wrap.innerHTML = `<div class="wiki-article-head"></div><div class="wiki-article">${folds.join("")}<details><summary>not a fold</summary></details></div>`;
  return wrap as unknown as HTMLElement;
}

function openOf(wrap: HTMLElement): boolean[] {
  return Array.from(wrap.querySelectorAll<HTMLDetailsElement>(".wiki-article details.fold")).map((f) => f.open);
}

const PLACE: ReadingPlace = { relPath: "plans/a.mdx", hash: "h1", folds: [1, 3], scrollTop: 420 };

test("keepingText writes the pane's place only when something moved: a write ends a smooth scroll", () => {
  const wrap = pane([true]);
  wrap.ownerDocument.body.append(wrap);
  const written: number[] = [];
  Object.defineProperty(wrap, "scrollTop", { get: () => 300, set: (v: number) => written.push(v) });
  let top = -20;
  for (const n of [wrap, ...wrap.querySelectorAll("*")]) n.getBoundingClientRect = () => ({ top, bottom: top + 100 }) as DOMRect;
  keepingText(wrap, () => {});
  expect(written).toEqual([]);
  keepingText(wrap, () => { top += 30; });
  expect(written).toEqual([330]);
});

describe("keepingText holds the first part of the page that shows below the edge", () => {
  /** Two parts, the first one all above the edge, and where each stands. */
  function twoParts() {
    const wrap = pane([]);
    wrap.ownerDocument.body.append(wrap);
    const article = wrap.querySelector(".wiki-article")!;
    article.innerHTML = "<p></p><p></p>";
    const written: number[] = [];
    Object.defineProperty(wrap, "scrollTop", { get: () => 300, set: (v: number) => written.push(v) });
    const at = new Map<Element, [number, number]>([[wrap, [0, 500]], [article, [-300, 700]], [article.children[0]!, [-300, 0]], [article.children[1]!, [0, 700]]]);
    // As in the browser, what is taken away stands at 0.
    for (const n of at.keys()) n.getBoundingClientRect = () => { const [top, bottom] = n.isConnected ? at.get(n)! : [0, 0]; return { top, bottom } as DOMRect; };
    return { wrap, at, second: article.children[1]!, written };
  }

  test("not one above it, which grows and stands still", () => {
    const { wrap, at, second, written } = twoParts();
    keepingText(wrap, () => { at.set(second, [40, 740]); });
    expect(written).toEqual([340]);
  });

  test("and nothing when that part is taken away", () => {
    const { wrap, at, second, written } = twoParts();
    at.set(second, [-20, 700]);
    keepingText(wrap, () => second.remove());
    expect(written).toEqual([]);
  });
});

describe("keepingText over a switch of lens, where every part changes size", () => {
  /** An open fold that starts above the edge (100), with two parts of its own, and a part after it. */
  function open(edge = 100) {
    const wrap = pane([]);
    wrap.ownerDocument.body.append(wrap);
    const article = wrap.querySelector(".wiki-article")!;
    article.innerHTML = `<p id="a"></p><details open id="f"><p id="f1"></p><p id="f2"></p></details><p id="b"></p>`;
    const $ = (id: string) => article.querySelector(`#${id}`)!;
    const written: number[] = [];
    Object.defineProperty(wrap, "scrollTop", { get: () => 1000, set: (v: number) => written.push(v) });
    const at = new Map<Element, [number, number]>([[wrap, [edge, 900]], [article, [-900, 2000]], [$("a"), [-900, -500]], [$("f"), [-500, 700]], [$("f1"), [-500, 90]], [$("f2"), [90, 700]], [$("b"), [700, 2000]]]);
    for (const n of at.keys()) n.getBoundingClientRect = () => { const [top, bottom] = at.get(n)!; return { top, bottom } as DOMRect; };
    const put = (to: Record<string, [number, number]>) => { for (const [id, r] of Object.entries(to)) at.set(id === "article" ? article : $(id), r); };
    return { wrap, put, written };
  }

  test("the part inside a tall one stands still, not the tall one", () => {
    const { wrap, put, written } = open();
    keepingText(wrap, () => put({ f: [-600, 300], f1: [-600, -200], f2: [-200, 300], b: [300, 900] }));
    expect(written).toEqual([1000 - 290]);
  });

  test("a closed fold is one part: what it hides is no place", () => {
    const { wrap, put, written } = open();
    wrap.querySelector("details")!.open = false;
    keepingText(wrap, () => put({ f: [-450, 300], f1: [0, 0], f2: [0, 0] }));
    expect(written).toEqual([1050]);
  });

  test("the next part takes the edge when the new lens hides the one there", () => {
    const { wrap, put, written } = open();
    keepingText(wrap, () => put({ f: [0, 0], f1: [0, 0], f2: [0, 0], b: [-300, 1000] }));
    expect(written).toEqual([1000 - 400]);
  });

  test("and the place of the hidden one when that stood below the edge", () => {
    const { wrap, put, written } = open(60);
    put({ f1: [-500, 50] });
    keepingText(wrap, () => put({ f1: [-500, 100], f2: [0, 0], f: [-500, 100], b: [100, 1400] }));
    expect(written).toEqual([1010]);
  });

  test("the fold round a part that is taken away stands still", () => {
    const { wrap, put, written } = open();
    keepingText(wrap, () => { wrap.querySelector("#f2")!.remove(); put({ f2: [0, 0], f: [-470, 90] }); });
    expect(written).toEqual([1030]);
  });

  test("an article that is hidden, before or after, moves nothing", () => {
    const none = { article: [0, 0], a: [0, 0], f: [0, 0], f1: [0, 0], f2: [0, 0], b: [0, 0] } as Record<string, [number, number]>;
    const to = open();
    keepingText(to.wrap, () => to.put(none));
    expect(to.written).toEqual([]);
    const from = open();
    from.put(none);
    keepingText(from.wrap, () => from.put({ article: [-900, 2000], a: [-900, 2000] }));
    expect(from.written).toEqual([]);
  });
});

describe("switchingLens", () => {
  /** A pane at `top` whose lens hides the part being read: the switch leaves it at 400 and 3000 high, the way back at 900. */
  function pane2(top: number) {
    const wrap = pane([]);
    wrap.ownerDocument.body.append(wrap);
    const size = { top, height: 5000 };
    Object.defineProperty(wrap, "scrollTop", { get: () => size.top, set: (v: number) => (size.top = v), configurable: true });
    Object.defineProperty(wrap, "scrollHeight", { get: () => size.height });
    const to = (t: number, h: number) => switchingLens(wrap, () => { size.top = t; size.height = h; });
    return { wrap, size, to };
  }

  test("a switch and back, with no scroll between, ends where it began", () => {
    const { size, to } = pane2(1500);
    to(400, 3000);
    expect(size.top).toBe(400);
    to(900, 5000);
    expect(size.top).toBe(1500);
    to(900, 3000);
    expect(size.top).toBe(400);
  });

  test("a reader who scrolled, or a page that changed its height, is not taken back", () => {
    const scrolled = pane2(1500);
    scrolled.to(400, 3000);
    scrolled.size.top = 700;
    scrolled.to(900, 5000);
    expect(scrolled.size.top).toBe(900);
    const opened = pane2(1500);
    opened.to(400, 3000);
    opened.to(900, 5600);
    expect(opened.size.top).toBe(900);
    const before = pane2(1500);
    before.to(400, 3000);
    before.size.height = 3200;
    before.to(900, 5000);
    expect(before.size.top).toBe(900);
  });

  test("nor is one on another page", () => {
    const first = pane2(1500);
    first.to(400, 3000);
    const second = pane2(400);
    second.size.height = 3000;
    second.to(900, 5000);
    expect(second.size.top).toBe(900);
  });
});

describe("snapshotReadingPlace", () => {
  test("the open folds by index, counting only `details.fold`", () => {
    const wrap = pane([false, true, false, true]);
    expect(snapshotReadingPlace(wrap, "plans/a.mdx", "h1")).toEqual({ relPath: "plans/a.mdx", hash: "h1", folds: [1, 3], scrollTop: 0 });
  });

  test("a fold inside a peek card is not counted, so the article's indexes do not shift", () => {
    const wrap = pane([false, true]);
    const peek = wrap.ownerDocument.createElement("div");
    peek.className = "wiki-ref-peek";
    peek.innerHTML = `<details class="fold" open><summary>copy</summary><div class="fold-body">c</div></details>`;
    wrap.querySelector(".wiki-article")!.prepend(peek);
    expect(snapshotReadingPlace(wrap, "plans/a.mdx", "h1")!.folds).toEqual([1]);
    expect(restoreReadingPlace(wrap, { ...PLACE, folds: [0] }, "plans/a.mdx", "h1")).toBe(true);
    expect(openOf(wrap)).toEqual([true, true, false]); // the peek's copy (first) untouched, fold 0 opened, fold 1 closed
  });

  test("no article on screen (an Ask answer, an explainer) is no place", () => {
    const wrap = pane([true]);
    wrap.querySelector(".wiki-article")!.remove();
    expect(snapshotReadingPlace(wrap, "plans/a.mdx", "h1")).toBeNull();
  });
});

describe("restoreReadingPlace", () => {
  test("same page and text: each fold as it was, an authored-open one closed too", () => {
    const wrap = pane([true, false, false, false]);
    expect(restoreReadingPlace(wrap, PLACE, "plans/a.mdx", "h1")).toBe(true);
    expect(openOf(wrap)).toEqual([false, true, false, true]);
  });

  test("another page, or the page edited since, is left as authored", () => {
    for (const [relPath, hash] of [["plans/b.mdx", "h1"], ["plans/a.mdx", "h2"], ["plans/a.mdx", null]] as const) {
      const wrap = pane([true, false, false, false]);
      expect(restoreReadingPlace(wrap, PLACE, relPath, hash)).toBe(false);
      expect(openOf(wrap)).toEqual([true, false, false, false]);
    }
  });
});

describe("the history state", () => {
  test("a place round-trips and keeps the entry's other keys", () => {
    const state = withReadingPlace({ relPath: "plans/a.mdx" }, PLACE);
    expect(state.relPath).toBe("plans/a.mdx");
    expect(readingPlaceIn(state)).toEqual(PLACE);
    expect(readingPlaceIn(withReadingPlace(null, PLACE))).toEqual(PLACE);
  });

  test("no place, or a malformed one, reads as none", () => {
    expect(readingPlaceIn(null)).toBeNull();
    expect(readingPlaceIn({ relPath: "plans/a.mdx" })).toBeNull();
    for (const bad of [
      { ...PLACE, relPath: 3 },
      { ...PLACE, hash: 1 },
      { ...PLACE, folds: [1.5] },
      { ...PLACE, folds: [-1] },
      { ...PLACE, folds: "1,3" },
      { ...PLACE, scrollTop: Number.NaN },
    ]) {
      expect(readingPlaceIn({ [READING_PLACE_KEY]: bad })).toBeNull();
    }
  });
});

describe("lanes and status rows (reader calm PR 2 fix round 1 batch 5)", () => {
  /** A pane with one «Oppfølging» block of two lanes and two status blocks. */
  function reportPane(lanesOpen: [boolean, boolean], shown: [boolean, boolean]): HTMLElement {
    const doc = new Window().document;
    const wrap = doc.createElement("div");
    const lane = (o: boolean, i: number) =>
      `<details class="nm-lane" data-kind="you" data-role="r${i}" data-nm-order="${i}"${o ? " open" : ""}><summary class="nm-head">L${i}</summary></details>`;
    const sr = (o: boolean) => `<section class="status-rows${o ? " lens-show-all" : ""}"><div class="sr-grid"></div></section>`;
    wrap.innerHTML =
      `<div class="wiki-article"><section class="next-moves nm-compact"><div class="nm-lanes">${lanesOpen.map(lane).join("")}</div></section>` +
      `${shown.map(sr).join("")}</div>`;
    return wrap as unknown as HTMLElement;
  }

  test("the place keeps each lane's open state and each status block's state; a page with neither keeps no field", () => {
    const place = snapshotReadingPlace(reportPane([false, true], [true, false]), "plans/a.mdx", "h1")!;
    expect(place.lanes?.map(([, open]) => open)).toEqual([false, true]);
    expect(place.statusRows).toEqual([true, false]);
    expect(readingPlaceIn(withReadingPlace(null, place))).toEqual(place);
    expect(Object.keys(snapshotReadingPlace(pane([true]), "plans/a.mdx", "h1")!).sort()).toEqual(["folds", "hash", "relPath", "scrollTop"]);
  });

  test("the render takes them back only on the same page and text", () => {
    const place = snapshotReadingPlace(reportPane([false, true], [true, false]), "plans/a.mdx", "h1")!;
    const kept = keptByPlace(place, "plans/a.mdx", "h1")!;
    expect([...kept.lanes!.values()]).toEqual([false, true]);
    expect(kept.statusRows).toEqual([true, false]);
    expect(keptByPlace(place, "plans/b.mdx", "h1")).toBeNull();
    expect(keptByPlace(place, "plans/a.mdx", "h2")).toBeNull();
    expect(keptByPlace(null, "plans/a.mdx", "h1")).toBeNull();
  });

  test("a malformed lane or status field reads as no place", () => {
    for (const bad of [{ ...PLACE, lanes: [["k", "yes"]] }, { ...PLACE, lanes: "k" }, { ...PLACE, statusRows: [1] }]) {
      expect(readingPlaceIn({ [READING_PLACE_KEY]: bad })).toBeNull();
    }
  });
});
