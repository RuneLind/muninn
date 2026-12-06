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
import { barMarksHtml, statusLineHtml } from "../components/wiki-quiet-header.ts";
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
  test("each source, in chip order; a bold D bullet outside a DecisionLog and a nested fold do not count", () => {
    const wrap = render(FULL, {}, CASES);
    expect(kinds(wrap)).toEqual(["you 2", "decisions 2", "open 1", "queries 1", "cases 2", "checklists 1", "folds 2"]);
  });

  test("the counted chips are the All chips row's own counts (readCounts)", () => {
    const wrap = render(FULL, {}, CASES);
    const c = readCounts(article(wrap));
    const marks = Object.fromEntries(readPageMarks(article(wrap)).map((m) => [m.kind, m.count]));
    for (const k of ["decisions", "open", "queries", "cases"] as const) expect(marks[k]).toBe(c[k].count);
  });

  test("a page with none of them: no chip", () => {
    expect(kinds(render("Just prose.\n"))).toEqual([]);
  });

  test("the decisions chip jumps where the All pill does; the others to their first item", () => {
    const wrap = render(FULL, {}, CASES);
    const marks = readPageMarks(article(wrap));
    expect(marks.find((m) => m.kind === "decisions")!.target().querySelector(".dl-id")?.textContent).toBe("D1");
    expect(marks.find((m) => m.kind === "folds")!.target().matches("details.fold")).toBe(true);
    expect(marks.find((m) => m.kind === "checklists")!.target().matches("section.run-checklist")).toBe(true);
  });
});

describe("the ✋ chip and the status line's «✋ N» never differ", () => {
  const ROLE_LANES = [
    "<NextMoves>",
    "",
    '<Lane kind="you" role="fag">',
    "",
    "- Velg farge.",
    "- Velg høyde.",
    "- Velg pære.",
    "",
    "</Lane>",
    "",
    '<Lane kind="you" role="utvikler">',
    "",
    "- [ ] Monter stolpen.",
    "- [ ] Koble strømmen.",
    "- [x] Grav grøften.",
    "",
    "</Lane>",
    "",
    "</NextMoves>",
    "",
  ].join("\n");

  for (const roles of [[], ["utvikler"], ["fag"], ["fag", "utvikler"]]) {
    test(`viewer roles [${roles.join(", ")}]`, () => {
      const wrap = render(ROLE_LANES);
      enhanceReportBlocks(wrap, { language: "en", roles: { viewer: roles, keys: ["fag", "utvikler"], preview: false } });
      const line = wrap.querySelector(".wiki-status-line .wiki-sl-waiting")?.textContent ?? "";
      const n = Number(/(\d+)/.exec(line)?.[1]);
      const chip = readPageMarks(article(wrap)).find((m) => m.kind === "you");
      expect(chip?.count).toBe(n);
      expect(waitingForYou(article(wrap)).count).toBe(n);
    });
  }

  test("as utvikler: the viewer's own open steps, not every you lane's", () => {
    const wrap = render(ROLE_LANES);
    applyLaneRoles(article(wrap), ["utvikler"]);
    expect(waitingForYou(article(wrap))).toMatchObject({ count: 2, mine: 2 });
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

  test("the status chip with its age, then the marks, each with its legend line as title", () => {
    const { bar } = mount(FULL, { plan_status: "blocked", status_date: "2026-09-16" });
    expect(chipText(bar)).toEqual([
      "Blocked 81 d",
      "✋ waiting for you 2",
      "decisions 2",
      "open questions 1",
      "queries 1",
      "cases 2",
      "☑ checklists 1",
      "▸ folds 2",
    ]);
    expect(bar.querySelector('[data-mark="folds"]')?.getAttribute("title")).toContain("Sections that open and close");
  });

  test("a click opens the folds around the target", () => {
    const { bar, wrap } = mount(FULL);
    const inner = wrap.querySelector<HTMLDetailsElement>("details.fold")!;
    inner.open = false;
    (wrap.querySelector(".wiki-article") as HTMLElement).scrollIntoView = () => {};
    HTMLElement.prototype.scrollIntoView = () => {};
    bar.querySelector<HTMLButtonElement>('[data-mark="folds"]')!.click();
    expect(inner.open).toBe(true);
  });

  test("a page with no status and no marks: the head and the ? link only", () => {
    const { bar } = mount("Just prose.\n");
    expect(chipText(bar)).toEqual([]);
    expect(bar.querySelector(".wiki-pm-help")).not.toBeNull();
  });
});

describe("the row's lifecycle (fix round 1 batch 1)", () => {
  function mountEn(md: string, meta: { plan_status?: string; status_date?: string }) {
    const wrap = render(md, meta);
    const bar = document.createElement("div");
    bar.id = "wikiBreadcrumb";
    bar.innerHTML = barMarksHtml("en");
    document.body.prepend(bar);
    mountPageMarks(bar, wrap);
    return { wrap, bar };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  test("a repaint keeps every chip node: a focused chip keeps focus (an English status title holds a ')", async () => {
    const { wrap, bar } = mountEn(FULL, { plan_status: "in-flight", status_date: "2026-11-01" });
    const before = bar.querySelector<HTMLButtonElement>('[data-mark="folds"]')!;
    article(wrap).classList.add("lens-overview");
    await settle();
    // Compared as booleans: a failing `toBe` on a node prints the whole happy-dom window.
    expect(bar.querySelector('[data-mark="folds"]') === before).toBe(true);
    expect(before.isConnected).toBe(true);
  });

  test("a failed load replaces the pane: the row empties and nothing reveals into the old article", async () => {
    const { wrap, bar } = mountEn(FULL, { plan_status: "in-flight", status_date: "2026-11-01" });
    expect(bar.querySelectorAll(".wiki-pm-chip").length).toBeGreaterThan(0);
    wrap.innerHTML = '<div class="wiki-error">Could not load the page.</div>';
    await settle();
    expect(bar.querySelectorAll(".wiki-pm-chip").length).toBe(0);
  });

  test("an explainer's pane (a head, no article): the status chip and the ? link work", () => {
    const wrap = document.createElement("div");
    wrap.id = "articleWrap";
    wrap.innerHTML = `<div class="wiki-article-head"><h1>E</h1>${statusLineHtml({ plan_status: "shipped" }, "en")}</div><iframe></iframe>`;
    document.body.replaceChildren(wrap);
    const bar = document.createElement("div");
    bar.innerHTML = barMarksHtml("en");
    document.body.prepend(bar);
    mountPageMarks(bar, wrap);
    expect(bar.querySelector(".wiki-pm-status")?.textContent?.trim()).toBe("Shipped");
    expect(bar.querySelector<HTMLButtonElement>(".wiki-pm-help")!.onclick !== null).toBe(true);
  });
});
