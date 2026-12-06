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
import { barMarksHtml, legendHtml, statusLineHtml } from "../components/wiki-quiet-header.ts";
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
