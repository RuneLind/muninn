import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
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
