import { test, expect, describe } from "bun:test";
import { findRefs, headingSlug, isRefId, linkRefs, nounRuns, PEEK_PAGE_CHAIN_CHROME, peekParts, REF_SKIP, refTargets } from "./wiki-ref-links.ts";
import { paintPageChains } from "./wiki-page-chain.ts";
import { PAGE_CHAIN_CHROME_CLASSES } from "../../../format/page-chain.ts";
import { foldSizeLabel, formatChars, readingMinutes } from "./wiki-lens.ts";
import { Window } from "happy-dom";
import { renderWikiHtml } from "../../../wiki/render.ts";

/** The browser half (wrapping, the peek, the jump and Back) is driven in
 *  e2e/wiki-ref-links.spec.ts. */

const keys = (text: string, ids: string[], titles: string[] = []) =>
  findRefs(text, new Set(ids), new Set(titles)).map((m) => `${m.kind}:${text.slice(m.start, m.end)}`);

describe("headingSlug", () => {
  test("matches GitHub's slugs on the links kode-wiki pages already carry", () => {
    expect(headingSlug("Runde 3 — 2026-08-18 kveld")).toBe("runde-3--2026-08-18-kveld");
    expect(headingSlug("Kontinuitetsresultat (kjørt i prod 2026-07-02)")).toBe(
      "kontinuitetsresultat-kjørt-i-prod-2026-07-02",
    );
    expect(headingSlug("Q8 — dekningssjekk (paste og annoter)")).toBe("q8--dekningssjekk-paste-og-annoter");
    expect(headingSlug("Q2-oppskrift")).toBe("q2-oppskrift");
    expect(headingSlug("Executive Summary")).toBe("executive-summary");
  });
});

test("the unseen words beside a slide's picture never hold a reference", () => {
  const html = renderWikiHtml("![D7 at dusk](/api/frames/vimeo/77/5.jpg)", () => undefined, { slidePicture: () => '<img alt="">' });
  const { document } = new Window();
  document.body.innerHTML = html;
  expect(document.querySelector(".page-slide-words")!.textContent).toBe("!D7 at dusk");
  expect(document.querySelector(".page-slide-words")!.matches(REF_SKIP)).toBe(true);
});

describe("a peek of a painted <PageChain> (D5)", () => {
  test("PEEK_PAGE_CHAIN_CHROME is the painter's chrome", () => {
    expect([...PEEK_PAGE_CHAIN_CHROME]).toEqual([...PAGE_CHAIN_CHROME_CLASSES]);
  });

  test("shows the list as written: no path, no painted class, no «denne siden», the list's text once", () => {
    const md = ["## Kjeden", "", '<PageChain title="Turen">', "", "1. [[plans/a|Alfa, 22.09]]", "2. [[plans/b|Beta, 23.09]]", "", "</PageChain>", "", "Etter kjeden."].join("\n");
    const doc = new Window().document;
    const meta = (t: string) => ({ name: t.slice(6), relPath: `${t}.mdx`, title: t }) as never;
    doc.body.innerHTML = `<div class="wiki-article">${renderWikiHtml(md, meta, { wiki: "w" })}</div>`;
    const art = doc.querySelector(".wiki-article")!;
    paintPageChains(art as unknown as Element, { pages: [{ relPath: "plans/a.mdx", plan_status: "shipped" }], currentRelPath: "plans/a.mdx", lang: "no" });
    expect(art.querySelectorAll("section.page-chain.pc-painted .pc-path")).toHaveLength(1);
    const { body } = peekParts(art.querySelector("h3") as unknown as Element);
    const box = doc.createElement("div");
    box.append(...(body as never[]));
    const sec = box.querySelector("section.page-chain")!;
    expect(sec.querySelector(".pc-path")?.outerHTML ?? null).toBeNull();
    expect(sec.classList.contains("pc-painted")).toBe(false);
    expect(box.querySelector("[aria-current]")?.outerHTML ?? null).toBeNull();
    expect(Array.from(sec.querySelectorAll("ol.pc-list > li.pc-item"), (li) => li.textContent)).toEqual(["Alfa, 22.09", "Beta, 23.09"]);
    const text = (box.textContent ?? "").replace(/\s+/g, " ").trim();
    // Counted once: the hidden list is the only copy of the stops' text.
    expect(text.match(/Alfa/g)).toHaveLength(1);
    expect(text).not.toContain("siden er nr.");
    expect(text).not.toContain("denne siden");
  });
});

describe("findRefs: ids", () => {
  const ids = ["D4", "D5", "D6", "S1", "S4", "Q-1", "Q-14", "MEL-601780"];

  test("whole ids, in order, including both ends of a range", () => {
    expect(keys("fag sa nei (D5, D6), se Q-1–Q-14 og S1–S4.", ids)).toEqual([
      "id:D5",
      "id:D6",
      "id:Q-1",
      "id:Q-14",
      "id:S1",
      "id:S4",
    ]);
  });

  test("not inside a longer token", () => {
    expect(keys("Q-10 XD4 D4x D4-saken D45 MEL-6017801", ids)).toEqual([]);
  });
});

describe("ref ids that are not ids (arch-review 2026-10 #13)", () => {
  /** What `refTargets` links: the chip keys `isRefId` keeps. */
  const linked = (text: string, chips: string[]) => keys(text, chips.filter(isRefId));

  test("a digit-only or one-character key links nothing", () => {
    for (const k of ["A", "1", "10", "2026", "0123", "Q"]) expect(isRefId(k)).toBe(false);
    expect(linked("A decision on 07.10.2026 after 10 runs; step 1, version 1.10.", ["A", "1", "10", "2026"])).toEqual([]);
  });

  test("ranges still link both ends, and a sub-step `S1.2` links its step", () => {
    expect(linked("se Q-1–Q-14.", ["Q-1", "Q-14"])).toEqual(["id:Q-1", "id:Q-14"]);
    expect(linked("Steg S1.2 og D4.", ["S1", "D4"])).toEqual(["id:S1", "id:D4"]);
  });
});

describe("findRefs: quoted titles", () => {
  const titles = ["Q2-oppskrift", "Saker", "As run — decisions"];

  test("all three quote styles, quotes included in the match", () => {
    expect(keys('oppskriften i «Q2-oppskrift», se “Saker” og "As run — decisions".', [], titles)).toEqual([
      "title:«Q2-oppskrift»",
      "title:“Saker”",
      'title:"As run — decisions"',
    ]);
  });
});

/** Just enough DOM for `linkRefs`: class, tag and `[id]` selectors, one walker. */
class FakeNode {
  parentElement: FakeEl | null = null;
  replacedBy: unknown = null;
  constructor(public nodeValue: string | null = null) {}
  replaceWith(frag: unknown) {
    this.replacedBy = frag;
  }
}
class FakeEl extends FakeNode {
  children: FakeNode[] = [];
  dataset: Record<string, string> = {};
  constructor(
    public tagName: string,
    public classes: string[] = [],
    public id = "",
  ) {
    super();
  }
  get textContent() {
    return this.children.map((c) => (c instanceof FakeEl ? c.textContent : c.nodeValue)).join("");
  }
  set textContent(text: string) {
    this.children = [];
    this.add(new FakeNode(text));
  }
  add<T extends FakeNode>(child: T): T {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  matches(sel: string): boolean {
    return sel.split(",").some((part) => {
      const p = part.trim();
      if (p === "[id]") return !!this.id;
      if (p.startsWith(".")) return this.classes.includes(p.slice(1));
      return p === this.tagName;
    });
  }
  closest(sel: string): FakeEl | null {
    for (let e: FakeEl | null = this; e; e = e.parentElement) if (e.matches(sel)) return e;
    return null;
  }
  contains(n: FakeNode): boolean {
    for (let e: FakeNode | null = n; e; e = e.parentElement) if (e === this) return true;
    return false;
  }
  texts(): FakeNode[] {
    return this.children.flatMap((c) => (c instanceof FakeEl ? c.texts() : [c]));
  }
}
