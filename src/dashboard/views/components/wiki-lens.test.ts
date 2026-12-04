import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { renderWikiHtml } from "../../../wiki/render.ts";
import { SR_FOLDED_CLASS } from "../../../format/reader-lens.ts";
import { revealElement, revealRange } from "./wiki-hash-target.ts";
import * as lensModule from "./wiki-lens.ts";
import {
  decorateStatusRows,
  enhanceLens,
  OVERVIEW_HIDDEN,
  OVERVIEW_HIDDEN_HEAD,
  SWITCH_TITLE,
  lensCss,
  lensKeyToggles,
  lensSwitchWanted,
  newestFirstOrder,
} from "./wiki-lens.ts";

/** The rules of `lensCss()` that carry `needle`, one per line. */
function rulesWith(needle: string): string[] {
  return lensCss()
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.includes(needle));
}

const LENSED = ".wiki-article:is(.lens-overview, .lens-all, .lens-agent)";

describe("newestFirstOrder", () => {
  test("reverses the decisions in their own slots and keeps every other item in place", () => {
    // d1 d2 d3 s0 d4 s1 → d4 d3 d2 s0 d1 s1
    expect(newestFirstOrder([true, true, true, false, true, false])).toEqual([4, 2, 1, 3, 0, 5]);
  });

  test("a list without decisions, or with one, keeps its order", () => {
    expect(newestFirstOrder([false, false])).toEqual([0, 1]);
    expect(newestFirstOrder([false, true, false])).toEqual([0, 1, 2]);
    expect(newestFirstOrder([])).toEqual([]);
  });
});

describe("lensCss: the compact lists are the same in every lens (D45)", () => {
  test("a collapsed DecisionLog item folds its rest away, never the selection menu's card (fix round 1 batch 2)", () => {
    const rest = rulesWith(".dl-text ~ :not(.dl-when)").filter((r) => r.endsWith("{ display: none; }"));
    expect(rest).toHaveLength(1);
    expect(rest[0]).toContain(":not(.wiki-sel-card)");
  });

  test("the five-cap, the date cell and the case line apply to an article in any lens", () => {
    expect(rulesWith(".dl-older").some((r) => r.startsWith(`${LENSED} .decision-log:not(.lens-show-all)`))).toBe(true);
    expect(rulesWith("> .dl-when {").some((r) => r.startsWith(`${LENSED} .dl-item.dl-decision`))).toBe(true);
    expect(rulesWith("> .cb-line").some((r) => r.startsWith(`${LENSED} .caseboard .cb-row > .cb-line`))).toBe(true);
    expect(rulesWith("> .cb-row.cb-folded").some((r) => r.startsWith(LENSED))).toBe(true);
  });

  test("a decision's rest folds behind «mer» in any lens", () => {
    expect(rulesWith(".dl-rest").some((r) => r.startsWith(`${LENSED} .dl-item:not(.dl-expanded)`))).toBe(true);
  });

  test("no rule hides the reader's toggles outside Overview", () => {
    // Any rule that names a toggle and hides something: Overview's alone may.
    const hides = lensCss()
      .split("}")
      .filter((r) => /display:\s*none/.test(r) && /dl-more|dl-all|cb-more|cb-okmore|cb-nonemore|dl-qstate/.test(r));
    expect(hides.filter((r) => !r.trim().startsWith(".wiki-article.lens-overview"))).toEqual([]);
  });

  test("the compact parts stay scoped to an article the lens set up", () => {
    const art = rulesWith(".dl-when").concat(rulesWith(".cb-line"));
    expect(art.filter((r) => r.startsWith(".wiki-article ") && /display: (block|inline)/.test(r))).toEqual([]);
  });

  test("Overview hides no case group: the none rows fold as in All (2026-12-01)", () => {
    expect(rulesWith('data-status="none"').filter((r) => r.startsWith(".wiki-article.lens-overview"))).toEqual([]);
    expect(lensCss()).not.toContain("cb-lens-note");
  });

  test("D47: one rule folds the ok and none rows the reader marked, in every lens", () => {
    expect(rulesWith("> .cb-row")
      .filter((r) => r.endsWith("{ display: none; }"))).toEqual([
      `${LENSED} .cb-group:not(.lens-show-all) > .cb-row.cb-folded:not(.wiki-ref-peek *) { display: none; }`,
    ]);
  });
});

describe("Overview in the article: technical clutter only (2026-12-01)", () => {
  test("the article list is the line-ref groups alone", () => {
    expect(OVERVIEW_HIDDEN).toEqual([".code-ref-group"]);
  });

  test("no section, fold, query part, fence or case group is hidden", () => {
    const css = rulesWith(".wiki-article.lens-overview :is(").join("\n");
    for (const kept of ["historic", "fold-for-dev", "fold-for-agent", "fold-agent-context", "section.query", "pre", ".fence", "cb-group", "cb-dots-group"]) {
      expect(css).not.toContain(kept);
    }
  });
});

describe("Overview in the article head: the series strip and the session cost", () => {
  const HEAD = ".wiki-article-head:has(~ .wiki-article.lens-overview) :is(";

  test("one rule hides the head list, reached from the article's sibling", () => {
    const rules = rulesWith(HEAD);
    expect(rules).toHaveLength(1);
    expect(rules[0]!.endsWith("{ display: none !important; }")).toBe(true);
    for (const sel of OVERVIEW_HIDDEN_HEAD) expect(rules[0]!).toContain(sel);
  });

  test("the series head, the cost line and its chain are listed; the Jira row is not", () => {
    expect(OVERVIEW_HIDDEN_HEAD).toContain(".wiki-series-head");
    expect(OVERVIEW_HIDDEN_HEAD).toContain(".wiki-prov-line");
    expect(OVERVIEW_HIDDEN_HEAD).toContain(".wiki-prov-chain");
    expect(OVERVIEW_HIDDEN_HEAD).not.toContain(".wiki-prov-jira-row");
    expect(OVERVIEW_HIDDEN_HEAD).not.toContain(".wiki-prov-strip");
    // A strip goes whole only when it holds no Jira row.
    expect(OVERVIEW_HIDDEN_HEAD.filter((s) => s.startsWith(".wiki-prov-strip"))).toEqual([
      ".wiki-prov-strip:has(> .wiki-prov-line):not(:has(> .wiki-prov-jira-row))",
    ]);
  });

  test("no rule outside Overview hides a head block", () => {
    const hides = lensCss()
      .split("}")
      .filter((r) => /display:\s*none/.test(r) && /wiki-series-head|wiki-prov-/.test(r));
    expect(hides.map((r) => r.trim().startsWith(HEAD))).toEqual([true]);
  });

  test("the switch's tooltip names the series and the session cost", () => {
    expect(SWITCH_TITLE.en).toContain("the series and its timeline, the sessions' cost");
    expect(SWITCH_TITLE.no).toContain("serien og tidslinjen, sesjonenes kostnad");
  });

  test("the switch's tooltip names «Om siden», «Mer» and the v key, and makes no 'everything else' claim", () => {
    expect(SWITCH_TITLE.no).toContain("«Om siden»");
    expect(SWITCH_TITLE.no).toContain("«Mer»");
    expect(SWITCH_TITLE.no).toMatch(/\btrykk v\b/);
    expect(SWITCH_TITLE.no).not.toContain("Alt annet");
    expect(SWITCH_TITLE.en).toContain("“About this page”");
    expect(SWITCH_TITLE.en).toContain("“More”");
    expect(SWITCH_TITLE.en).toMatch(/\bpress v\b/);
    expect(SWITCH_TITLE.en).not.toContain("Everything else");
  });
});

describe("lensSwitchWanted", () => {
  const none = { articleHides: false, headHides: false, agentAvailable: false, quietHead: false };

  test("the quiet header alone is enough: Overview closes «Om siden» and the tools on every article page", () => {
    expect(lensSwitchWanted({ ...none, quietHead: true })).toBe(true);
  });

  test("a head block Overview hides is enough on its own", () => {
    expect(lensSwitchWanted({ ...none, headHides: true })).toBe(true);
  });

  test("each other reason still shows it, and a page with none shows no switch", () => {
    expect(lensSwitchWanted({ ...none, articleHides: true })).toBe(true);
    expect(lensSwitchWanted({ ...none, agentAvailable: true })).toBe(true);
    expect(lensSwitchWanted(none)).toBe(false);
  });
});

describe("lensKeyToggles", () => {
  test("v and V toggle", () => {
    expect(lensKeyToggles({ key: "v" })).toBe(true);
    expect(lensKeyToggles({ key: "V" })).toBe(true);
    expect(lensKeyToggles({ key: "g" })).toBe(false);
  });

  test("refused while typing, with a modifier or Shift, on repeat and in a dialog", () => {
    expect(lensKeyToggles({ key: "v", targetTag: "input" })).toBe(false);
    expect(lensKeyToggles({ key: "v", targetTag: "TEXTAREA" })).toBe(false);
    expect(lensKeyToggles({ key: "v", targetEditable: true })).toBe(false);
    expect(lensKeyToggles({ key: "v", metaKey: true })).toBe(false);
    expect(lensKeyToggles({ key: "v", ctrlKey: true })).toBe(false);
    expect(lensKeyToggles({ key: "V", shiftKey: true })).toBe(false);
    expect(lensKeyToggles({ key: "v", repeat: true })).toBe(false);
    expect(lensKeyToggles({ key: "v", targetInDialog: true })).toBe(false);
  });
});

describe("decorateStatusRows", () => {
  test("«Vis alle N radene» names the rows it folds in aria-controls, as the sibling toggles do", () => {
    const doc = new Window().document;
    const g = globalThis as unknown as { document?: unknown };
    const had = "document" in g;
    const prev = g.document;
    g.document = doc;
    try {
      const md = "<StatusRows>\n" + ["A", "B", "C", "D", "E", "F"].map((k) => `- **${k}:** v`).join("\n") + "\n</StatusRows>";
      const page = (n: number) => {
        const a = doc.createElement("div");
        a.className = "wiki-article";
        a.innerHTML = renderWikiHtml(md, () => undefined, { views: true, readerShapes: true }).repeat(n);
        doc.body.append(a);
        return a as unknown as Element;
      };
      const a = page(2);
      decorateStatusRows(a, "no");
      decorateStatusRows(a, "no");
      const toggles = Array.from(a.querySelectorAll("section.status-rows > button.sr-all"));
      expect(toggles).toHaveLength(2);
      const named: string[] = [];
      for (const b of toggles) {
        const section = b.parentElement!;
        const folded = Array.from(section.querySelectorAll(`.${SR_FOLDED_CLASS}`));
        expect(folded).toHaveLength(3);
        const ids = (b.getAttribute("aria-controls") ?? "").split(/\s+/).filter(Boolean);
        expect(ids).toHaveLength(3);
        expect(ids).toEqual(folded.map((r) => r.id));
        named.push(...ids);
      }
      // Two blocks on one page name distinct rows, each id once in the document.
      expect(new Set(named).size).toBe(6);
      for (const id of named) expect(doc.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
    } finally {
      if (had) g.document = prev;
      else delete g.document;
    }
  });
});

/** `fn` with happy-dom's document and the DOM classes `enhanceLens` and
 *  `revealElement` read installed as globals, put back afterwards. */
function withDom(fn: (doc: Document) => void): void {
  const win = new Window();
  const g = globalThis as unknown as Record<string, unknown>;
  const names = ["document", "window", "Element", "HTMLElement", "HTMLDetailsElement", "CustomEvent"] as const;
  const saved = names.map((n) => [n, n in g, g[n]] as const);
  const w = win as unknown as Record<string, unknown>;
  g.document = win.document;
  g.window = win;
  for (const n of names.slice(2)) g[n] = w[n];
  try {
    fn(win.document as unknown as Document);
  } finally {
    for (const [n, had, v] of saved) {
      if (had) g[n] = v;
      else delete g[n];
    }
  }
}

/** A lensed article holding `md`, as the reader renders it. */
function lensed(doc: Document, md: string, extra: Record<string, unknown> = {}): HTMLElement {
  const wrap = doc.createElement("div");
  wrap.innerHTML = `<div class="wiki-article">${renderWikiHtml(md, () => undefined, { views: true, readerShapes: true })}</div>`;
  doc.body.append(wrap);
  enhanceLens(wrap, { language: "no", initial: "overview", agentAvailable: false, ...extra } as Parameters<typeof enhanceLens>[1]);
  return wrap.querySelector<HTMLElement>(".wiki-article")!;
}

const sixRows = "<StatusRows>\n" + ["A", "B", "C", "D", "E", "F"].map((k) => `- **${k}:** v${k}`).join("\n") + "\n</StatusRows>";

/** What the reader sees of a status block: expanded, the toggle's state and words. */
const shownState = (section: Element) => {
  const b = section.querySelector(":scope > button.sr-all")!;
  return { all: section.classList.contains("lens-show-all"), expanded: b.getAttribute("aria-expanded"), text: b.textContent };
};

describe("status rows: a reveal into a folded row (fix round 1 batch 4)", () => {
  test("a hash or applied-edit reveal of something in row 5 shows every row, the toggle saying so", () => {
    withDom((doc) => {
      const a = lensed(doc, sixRows);
      const section = a.querySelector("section.status-rows")!;
      expect(shownState(section)).toEqual({ all: false, expanded: "false", text: "Vis alle 6 radene" });
      const value = section.querySelectorAll(".sr-row")[4]!.querySelector(".sr-value")!;
      revealElement(a, value);
      expect(shownState(section)).toEqual({ all: true, expanded: "true", text: "Vis bare de 3 første" });
    });
  });

  test("a reveal of a shown row folds nothing open", () => {
    withDom((doc) => {
      const a = lensed(doc, sixRows);
      const section = a.querySelector("section.status-rows")!;
      revealElement(a, section.querySelectorAll(".sr-row")[1]!.querySelector(".sr-value")!);
      expect(shownState(section).all).toBe(false);
    });
  });
});

describe("status rows: an in-place reload keeps what the reader expanded (fix round 1 batch 4)", () => {
  const twoBlocks = `${sixRows}\n\nMellom.\n\n${sixRows}`;

  test("the kept state opens the block it names and only that one", () => {
    withDom((doc) => {
      const a = lensed(doc, twoBlocks, { keptStatusRows: [false, true] });
      const [first, second] = Array.from(a.querySelectorAll("section.status-rows"));
      expect(shownState(first!).all).toBe(false);
      expect(shownState(second!)).toEqual({ all: true, expanded: "true", text: "Vis bare de 3 første" });
    });
  });

  test("statusRowsShown reads back what the reader clicked, and a fresh render starts folded", () => {
    withDom((doc) => {
      const a = lensed(doc, twoBlocks);
      a.querySelectorAll<HTMLButtonElement>("section.status-rows > button.sr-all")[0]!.click();
      const kept = lensModule.statusRowsShown(a);
      expect(kept).toEqual([true, false]);
      const again = lensed(doc, twoBlocks, { keptStatusRows: kept });
      expect(Array.from(again.querySelectorAll("section.status-rows")).map((s) => shownState(s).all)).toEqual([true, false]);
      const fresh = lensed(doc, twoBlocks);
      expect(Array.from(fresh.querySelectorAll("section.status-rows")).map((s) => shownState(s).all)).toEqual([false, false]);
    });
  });
});

describe("status rows: a block of more than one list (fix round 1 batch 4)", () => {
  // 3 rows, a paragraph, 2 rows: the cut falls after row 3.
  const split = "<StatusRows>\n\n- **A:** a\n- **B:** b\n- **C:** c\n\nMellomtekst.\n\n- **D:** d\n- **E:** e\n\n</StatusRows>";

  test("a later list whose rows all fold is folded itself: no empty frame stays", () => {
    withDom((doc) => {
      const a = lensed(doc, split);
      const section = a.querySelector("section.status-rows")!;
      const grids = Array.from(section.querySelectorAll(":scope > .sr-grid"));
      expect(grids).toHaveLength(2);
      expect(grids[0]!.classList.contains(SR_FOLDED_CLASS)).toBe(false);
      expect(grids[1]!.classList.contains(SR_FOLDED_CLASS)).toBe(true);
      expect(shownState(section).text).toBe("Vis alle 5 radene");
    });
  });

  test("the paragraph after the third row folds with the rows, and a reveal into it shows the block", () => {
    withDom((doc) => {
      const a = lensed(doc, split);
      const section = a.querySelector("section.status-rows")!;
      // The renderer draws the paragraph as loose text, no `<p>`: the lens boxes it.
      const para = Array.from(section.children).find((k) => !k.classList.contains("sr-grid") && k.textContent?.includes("Mellomtekst"));
      expect(para?.textContent?.trim()).toBe("Mellomtekst.");
      expect(para!.classList.contains(SR_FOLDED_CLASS)).toBe(true);
      // The toggle names what it hides.
      const ids = (section.querySelector("button.sr-all")!.getAttribute("aria-controls") ?? "").split(/\s+/);
      expect(ids).toContain(para!.id);
      revealElement(a, para!);
      expect(shownState(section).all).toBe(true);
    });
  });

  test("the CSS hides a folded block or grid, not only a folded row", () => {
    const rule = rulesWith("section.status-rows:not(.lens-show-all) > .sr-folded");
    expect(rule.some((r) => r.endsWith("{ display: none; }"))).toBe(true);
  });

  test("a block with three rows and a heading after them folds nothing: no part hides with no toggle to show it", () => {
    withDom((doc) => {
      const a = lensed(doc, "<StatusRows>\n\n- **A:** a\n- **B:** b\n- **C:** c\n\n### Etterpå\n\n</StatusRows>");
      const section = a.querySelector("section.status-rows")!;
      expect(section.querySelectorAll(`.${SR_FOLDED_CLASS}`)).toHaveLength(0);
      expect(section.querySelector("button.sr-all")).toBeNull();
    });
  });
});

describe("status rows: a range reveal across the cut (fix round 2)", () => {
  // An applied Discuss edit is revealed as a range; its card sits at the range's END.
  const across = (doc: Document, a: Element, from: Node, to: Node): void => {
    const r = doc.createRange();
    r.setStart(from, 0);
    r.setEnd(to, (to.textContent ?? "").length);
    // The scroll step reads computed styles: lend it this window's.
    const g = globalThis as unknown as Record<string, unknown>;
    const had = "getComputedStyle" in g;
    const prev = g.getComputedStyle;
    const view = doc.defaultView!;
    g.getComputedStyle = view.getComputedStyle.bind(view);
    try {
      revealRange(a, r);
    } finally {
      if (had) g.getComputedStyle = prev;
      else delete g.getComputedStyle;
    }
  };

  test("a range from shown row 3 into folded row 4 shows the block", () => {
    withDom((doc) => {
      const a = lensed(doc, sixRows);
      const section = a.querySelector("section.status-rows")!;
      const values = section.querySelectorAll(".sr-row .sr-value");
      expect(values[3]!.closest(`.${SR_FOLDED_CLASS}`)).not.toBeNull();
      across(doc, a, values[2]!.firstChild!, values[3]!.firstChild!);
      expect(shownState(section)).toEqual({ all: true, expanded: "true", text: "Vis bare de 3 første" });
    });
  });

  test("a range from shown row 3 into the folded loose prose after the cut shows the block", () => {
    withDom((doc) => {
      const a = lensed(doc, "<StatusRows>\n\n- **A:** a\n- **B:** b\n- **C:** c\n\nMellomtekst.\n\n- **D:** d\n\n</StatusRows>");
      const section = a.querySelector("section.status-rows")!;
      const box = section.querySelector(".sr-text")!;
      expect(box.classList.contains(SR_FOLDED_CLASS)).toBe(true);
      across(doc, a, section.querySelectorAll(".sr-row .sr-value")[2]!.firstChild!, box.lastChild!);
      expect(shownState(section).all).toBe(true);
    });
  });

  test("a range inside the shown rows folds nothing open", () => {
    withDom((doc) => {
      const a = lensed(doc, sixRows);
      const section = a.querySelector("section.status-rows")!;
      const values = section.querySelectorAll(".sr-row .sr-value");
      across(doc, a, values[0]!.firstChild!, values[2]!.firstChild!);
      expect(shownState(section).all).toBe(false);
    });
  });
});
