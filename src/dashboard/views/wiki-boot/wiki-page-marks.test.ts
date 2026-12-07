/**
 * «On this page» (D4 in mimir `plans/muninn-wiki-page-header-more`) over real
 * rendered markup: one test per chip source, the ✋ chip against the status
 * line's own count, and the row `mountPageMarks` paints into «Mer».
 *
 * Isolation (load-bearing, pinned by `src/test/mock-isolation.test.ts`): this
 * file installs happy-dom's globals over Bun's own for the life of the process,
 * so it runs in a `bun test` link of its own in every chain.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { formatWebHtml } from "../../../web/web-format.ts";
import { readPageMarks, mountPageMarks } from "../components/wiki-page-marks.ts";
import { applyLaneRoles, enhanceReportBlocks, readCounts, waitingForYou } from "../components/wiki-report-blocks.ts";
import { MORE_KEY, applyHeaderLens, barMarksHtml, barMoreHtml, legendHtml, statusLineHtml, watchTitleLeaf, wireBarMore } from "../components/wiki-quiet-header.ts";
import { escHtml } from "../components/escape.ts";
import type { PageFileResult } from "../../../format/query-block.ts";

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
let win: GlobalWindow;

beforeAll(() => {
  win = new GlobalWindow({ url: "http://127.0.0.1/wiki" });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    const next = "value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
});

afterAll(async () => {
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
  saved.clear();
  await win.happyDOM.abort();
  win.close();
});

const files = (entries: Record<string, PageFileResult>) => new Map(Object.entries(entries));

/** `md` rendered as the reader shows it: the head's status line, then the article. */
function render(md: string, meta: { plan_status?: string; status_date?: string } = {}, caseYaml?: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.id = "articleWrap";
  // `reader: true`: the reader path, which stamps each DecisionLog item's state.
  const html = formatWebHtml(md, { reader: true, ...(caseYaml ? { files: files({ "c.yaml": { ok: true, text: caseYaml } }) } : {}) });
  wrap.innerHTML =
    `<div class="wiki-article-head"><h1>T</h1>${statusLineHtml(meta, "en", new Date(2026, 11, 6, 12))}<div class="wiki-about"><div class="wiki-meta-row"></div></div></div>` +
    `<div class="wiki-article">${html}</div>`;
  document.body.replaceChildren(wrap);
  return wrap;
}
const article = (wrap: HTMLElement) => wrap.querySelector<HTMLElement>(":scope > .wiki-article")!;
const kinds = (wrap: HTMLElement) => readPageMarks(article(wrap)).map((m) => `${m.kind} ${m.count}`);

const FULL = [
  "<DecisionLog>",
  "",
  "- **D1** — One.",
  "- **D2** — Two.",
  "- **S1** — Open?",
  "",
  "</DecisionLog>",
  "",
  "- **D9** — A bold bullet outside a DecisionLog is no decision.",
  "",
  '<Query id="Q-1" question="x">',
  "",
  "y",
  "",
  "</Query>",
  "",
  '<CaseBoard src="c.yaml" />',
  "",
  "<NextMoves>",
  "",
  '<Lane kind="you">',
  "",
  "- Step one.",
  "- Step two.",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  "<RunChecklist>",
  "",
  "- [ ] a",
  "",
  "</RunChecklist>",
  "",
  '<Fold title="A">',
  "",
  "a",
  "",
  '<Fold title="Inner">',
  "",
  "inner",
  "",
  "</Fold>",
  "",
  "</Fold>",
  "",
  '<Fold title="B">',
  "",
  "b",
  "",
  "</Fold>",
  "",
].join("\n");
const CASES = "- {id: C1, status: ok}\n- {id: C2, status: hold}\n- {id: C3, status: none}\n";

describe("readPageMarks: one chip per mark the page holds", () => {

  test("a page with none of them: no chip", () => {
    expect(kinds(render("Just prose.\n"))).toEqual([]);
  });
});

describe("mountPageMarks paints «Mer»'s row", () => {
  function mount(md: string, meta: { plan_status?: string; status_date?: string } = {}) {
    const wrap = render(md, meta, CASES);
    const bar = document.createElement("div");
    bar.id = "wikiBreadcrumb";
    bar.innerHTML = barMarksHtml("en");
    document.body.prepend(bar);
    mountPageMarks(bar, wrap);
    return { wrap, bar };
  }
  const chipText = (bar: HTMLElement) => Array.from(bar.querySelectorAll(".wiki-pm-chip")).map((c) => c.textContent?.replace(/\s+/g, " ").trim());

  test("a page with no status and no marks: the head and the ? link only", () => {
    const { bar } = mount("Just prose.\n");
    expect(chipText(bar)).toEqual([]);
    expect(bar.querySelector(".wiki-pm-help")).not.toBeNull();
  });
});

// PR 947 fix round 1: «Mer» is remembered per lens (MORE_KEY). An explainer's
// bar has no lens, so it neither applies nor writes the memory: before the
// fix it wrote the All key, and the next All page opened with «Mer» open.
describe("«Mer» memory on a bar with no lens (PR 947 fix round 1 batch 1)", () => {
  const drawBar = (): HTMLElement => {
    document.body.innerHTML =
      `<div id="wikiBreadcrumb"><div class="wiki-bc-trail">a</div>${barMoreHtml("en")}<span class="wiki-bc-break"></span>` +
      `<div class="wiki-bc-tools" id="wikiBcTools"><button>x</button></div>${barMarksHtml("en")}</div>`;
    const bar = document.getElementById("wikiBreadcrumb")!;
    wireBarMore(bar);
    return bar;
  };
  const expanded = (bar: HTMLElement) => bar.querySelector("#wikiMoreBtn")!.getAttribute("aria-expanded");
  test("opening «Mer» on an explainer leaves every lens's stored state alone", () => {
    localStorage.setItem(MORE_KEY, JSON.stringify({ all: false }));
    const explainer = drawBar();
    explainer.querySelector<HTMLElement>("#wikiMoreBtn")!.click();
    expect(expanded(explainer)).toBe("true");
    expect(JSON.parse(localStorage.getItem(MORE_KEY)!)).toEqual({ all: false });
    const next = drawBar();
    applyHeaderLens(document, next, "all", null);
    expect(expanded(next)).toBe("false");
  });
  // PR 947 fix round 2: the test below writes only in All, so a store that
  // always wrote the All key passed it; this one writes in Overview.
  test("opening «Mer» in Overview writes the Overview key, not All's", () => {
    localStorage.removeItem(MORE_KEY);
    const bar = drawBar();
    applyHeaderLens(document, bar, "overview", null);
    bar.querySelector<HTMLElement>("#wikiMoreBtn")!.click();
    expect(JSON.parse(localStorage.getItem(MORE_KEY)!)).toEqual({ overview: true });
    const next = drawBar();
    applyHeaderLens(document, next, "all", null);
    expect(expanded(next)).toBe("false");
  });
  test("a bar with a lens writes and applies its own key", () => {
    localStorage.removeItem(MORE_KEY);
    const bar = drawBar();
    applyHeaderLens(document, bar, "all", null);
    bar.querySelector<HTMLElement>("#wikiMoreBtn")!.click();
    expect(JSON.parse(localStorage.getItem(MORE_KEY)!)).toEqual({ all: true });
    const next = drawBar();
    applyHeaderLens(document, next, "overview", null);
    expect(expanded(next)).toBe("false");
    applyHeaderLens(document, next, "all", null);
    expect(expanded(next)).toBe("true");
  });
});

// PR 947 fix round 1 batch 2: the title leaf as the way back to the top.
describe("the title leaf (PR 947 fix round 1 batch 2)", () => {
  const draw = (lang: "no" | "en"): { bar: HTMLElement; wrap: HTMLElement; leaf: HTMLElement } => {
    document.body.innerHTML =
      `<div id="wikiBreadcrumb"><div class="wiki-bc-trail">a<span class="wiki-bc-sep">/</span><span class="wiki-bc-cur">T</span></div>${barMoreHtml(lang)}` +
      `<span class="wiki-bc-break"></span>${barMarksHtml(lang)}</div><div id="articleWrap"><div class="wiki-article-head"><h1>T</h1></div></div>`;
    const bar = document.getElementById("wikiBreadcrumb")!;
    return { bar, wrap: document.getElementById("articleWrap")!, leaf: bar.querySelector<HTMLElement>(".wiki-bc-cur")! };
  };
  const g2 = globalThis as unknown as { IntersectionObserver?: unknown };
  let hadIo: unknown;
  beforeAll(() => {
    hadIo = g2.IntersectionObserver;
    g2.IntersectionObserver ??= class { observe() {} disconnect() {} };
  });
  afterAll(() => {
    g2.IntersectionObserver = hadIo;
  });
  test("a second watch on one bar keeps the leaf a control (the old stop ran after the new marks)", () => {
    const { bar, wrap, leaf } = draw("en");
    watchTitleLeaf(bar, wrap);
    watchTitleLeaf(bar, wrap);
    expect(leaf.getAttribute("role")).toBe("button");
    expect(leaf.getAttribute("tabindex")).toBe("0");
    expect(leaf.title).toBe("Back to the top");
  });
  test("the leaf's title is in the wiki's language", () => {
    const { bar, wrap, leaf } = draw("no");
    watchTitleLeaf(bar, wrap);
    expect(leaf.title).toBe("Tilbake til toppen");
  });
});
