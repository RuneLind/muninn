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
    // No lane control drawn here (no enhanceReportBlocks), so ✋ shows its count alone.
    expect(chipText(bar)).toEqual(["Blocked for 81 days", "✋ 2", "2 decisions", "1 open", "1 query", "2 cases", "☑ 1 checklist", "▸ 2 folds"]);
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

  test("a repaint keeps every chip node (an English status title holds a ')", async () => {
    const { wrap, bar } = mountEn(FULL, { plan_status: "in-flight", status_date: "2026-11-01" });
    const before = bar.querySelector<HTMLButtonElement>('[data-mark="folds"]')!;
    article(wrap).classList.add("lens-overview");
    await settle();
    // Compared as booleans: a failing `toBe` on a node prints the whole happy-dom window.
    expect(bar.querySelector('[data-mark="folds"]') === before).toBe(true);
    expect(before.isConnected).toBe(true);
  });

  test("a failed load replaces the pane: the row empties", async () => {
    const { wrap, bar } = mountEn(FULL, { plan_status: "in-flight", status_date: "2026-11-01" });
    expect(bar.querySelectorAll(".wiki-pm-chip").length).toBeGreaterThan(0);
    wrap.innerHTML = '<div class="wiki-error">Could not load the page.</div>';
    await settle();
    expect(bar.querySelectorAll(".wiki-pm-chip").length).toBe(0);
  });

  test("a pane with a head and no article: the status chip and the ? link work", () => {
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

describe("the chips' words (fix round 1 batch 2)", () => {
  const LANES_TWO_ROLES = [
    "<NextMoves>",
    "",
    '<Lane kind="you" role="fag">',
    "",
    "- Velg farge.",
    "- Velg høyde.",
    "",
    "</Lane>",
    "",
    "</NextMoves>",
    "",
  ].join("\n");
  function mountWith(md: string, lang: "no" | "en", idLabels?: Record<string, { one: string; other: string }>, roles: string[] = []) {
    const wrap = render(md, {}, CASES);
    enhanceReportBlocks(wrap, { language: lang, idLabels, roles: { viewer: roles, keys: ["fag", "utvikler"], preview: false } });
    const bar = document.createElement("div");
    bar.innerHTML = barMarksHtml(lang, idLabels);
    document.body.prepend(bar);
    mountPageMarks(bar, wrap);
    return { wrap, bar };
  }
  const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, " ").trim();

  test("the ✋ chip reads as the status line does: a lane that is not the viewer's never says «for you»", () => {
    const { wrap, bar } = mountWith(LANES_TWO_ROLES, "en", undefined, []);
    const line = text(wrap.querySelector(".wiki-status-line .wiki-sl-waiting"));
    expect(line).toBe("✋ Fag · 2");
    expect(text(bar.querySelector('[data-mark="you"]'))).toBe(line);
    expect(bar.querySelector('[data-mark="you"]')!.getAttribute("title")).not.toContain("for you");
  });

  test("the viewer's own lane: the chip reads «✋ 2 waiting for you», as the status line", () => {
    const { wrap, bar } = mountWith(LANES_TWO_ROLES, "en", undefined, ["fag"]);
    const line = text(wrap.querySelector(".wiki-status-line .wiki-sl-waiting"));
    expect(line).toBe("✋ 2 waiting for you");
    expect(text(bar.querySelector('[data-mark="you"]'))).toBe(line);
  });

  test("a counted chip reads exactly as the All row's pill: the wiki's nouns, one and many", () => {
    const LABELS = { D: { one: "Beslutning", other: "Beslutninger" }, Q: { one: "Spørring", other: "Spørringer" } };
    const { wrap, bar } = mountWith(FULL, "no", LABELS);
    for (const k of ["decisions", "open", "queries", "cases"]) {
      const pill = text(wrap.querySelector(`.wiki-meta-row .wiki-count-pill-${k}`));
      expect(`${k}: ${text(bar.querySelector(`[data-mark="${k}"]`))}`).toBe(`${k}: ${pill}`);
    }
  });

  test("every chip's title is a line of the ? sheet's legend", () => {
    const { bar } = mountWith(FULL, "en", undefined, ["utvikler"]);
    const sheet = legendHtml("en", undefined);
    const titles = Array.from(bar.querySelectorAll(".wiki-pm-chip")).map((c) => c.getAttribute("title") ?? "");
    expect(titles.length).toBeGreaterThan(4);
    for (const t of titles) expect(`${t} in legend: ${sheet.includes(escHtml(t))}`).toBe(`${t} in legend: true`);
  });
});

describe("the status chip's age (fix round 1 batch 3)", () => {
  test("a late status-date line lifted onto the status line hides the chip's age, as it hides the line's", async () => {
    const wrap = render("Prose.\n", { plan_status: "blocked", status_date: "2026-09-16" });
    const bar = document.createElement("div");
    bar.innerHTML = barMarksHtml("en");
    document.body.prepend(bar);
    mountPageMarks(bar, wrap);
    const chip = () => bar.querySelector(".wiki-pm-status")?.textContent?.replace(/\s+/g, " ").trim();
    expect(chip()).toBe("Blocked for 81 days");
    wrap.querySelector(".wiki-status-line > .wiki-sl-flags")!.innerHTML = '<span id="wikiStatusDate"><span data-status-date="late">⚠ late</span></span>';
    await new Promise((r) => setTimeout(r, 0));
    expect(chip()).toBe("Blocked");
  });
});

describe("a peek card's clone counts nowhere (fix round 1 batch 5)", () => {
  test("an open ref-link peek holding a checklist, lanes and a decision log changes no chip on a repaint", async () => {
    const wrap = render(FULL, {}, CASES);
    const bar = document.createElement("div");
    bar.innerHTML = barMarksHtml("en");
    document.body.prepend(bar);
    mountPageMarks(bar, wrap);
    const chips = () => Array.from(bar.querySelectorAll(".wiki-pm-chip")).map((c) => c.textContent?.replace(/\s+/g, " ").trim());
    const before = chips();
    const peek = document.createElement("div");
    peek.className = "wiki-ref-peek";
    for (const sel of ["section.run-checklist", ".next-moves", "section.decision-log", "section.query"]) {
      peek.append(article(wrap).querySelector(sel)!.cloneNode(true));
    }
    article(wrap).append(peek);
    article(wrap).classList.add("lens-all");
    await new Promise((r) => setTimeout(r, 0));
    expect(chips()).toEqual(before);
  });
});

describe("fix round 2", () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  function mountFull(md: string, lang: "no" | "en", opts: { idLabels?: Record<string, { one: string; other: string }>; roles?: string[]; meta?: { plan_status?: string; status_date?: string } } = {}) {
    const wrap = render(md, opts.meta ?? {}, CASES);
    enhanceReportBlocks(wrap, { language: lang, idLabels: opts.idLabels, roles: { viewer: opts.roles ?? [], keys: ["fag", "utvikler"], preview: false } });
    const bar = document.createElement("div");
    bar.innerHTML = barMarksHtml(lang, opts.idLabels);
    document.body.prepend(bar);
    mountPageMarks(bar, wrap);
    return { wrap, bar };
  }

  test("a ✋ lane naming nobody (no role, no who) is the reader's: its chip title is ✋'s own, never «for whoever the lane names»", () => {
    const { bar } = mountFull(FULL, "en");
    expect(bar.querySelector('[data-mark="you"]')!.getAttribute("title")).toBe("✋ Steps that wait for you");
  });

  test("the counted chips take the wiki's own nouns from idLabels", () => {
    const { bar } = mountFull(FULL, "no", { idLabels: { D: { one: "Vedtak", other: "Vedtakene" }, Q: { one: "Uttrekk", other: "Uttrekkene" } } });
    expect(bar.querySelector('[data-mark="decisions"]')?.textContent).toBe("2 vedtakene");
    expect(bar.querySelector('[data-mark="queries"]')?.textContent).toBe("1 uttrekk");
  });

  test("the status chip's age comes back when the late line goes quiet", async () => {
    const wrap = render("Prose.\n", { plan_status: "blocked", status_date: "2026-09-16" });
    const bar = document.createElement("div");
    bar.innerHTML = barMarksHtml("en");
    document.body.prepend(bar);
    mountPageMarks(bar, wrap);
    const chip = () => bar.querySelector(".wiki-pm-status")?.textContent?.replace(/\s+/g, " ").trim();
    const flags = wrap.querySelector(".wiki-status-line > .wiki-sl-flags")!;
    flags.innerHTML = '<span id="wikiStatusDate"><span data-status-date="late">⚠ late</span></span>';
    await settle();
    expect(chip()).toBe("Blocked");
    flags.replaceChildren();
    await settle();
    expect(chip()).toBe("Blocked for 81 days");
  });

  test("the ? sheet's legend holds every chip's line, the status's and ✋'s other line, each its own item", () => {
    const html = legendHtml("en", undefined);
    const items = [...html.matchAll(/<li>([^<]*)<\/li>/g)].map((m) => m[1]);
    const w = { status: "The plan&#39;s status, and how long it has had it", lane: "✋ Steps in the page&#39;s lanes, for whoever the lane names" };
    expect(items).toContain(w.status);
    expect(items).toContain(w.lane);
    expect(items).toContain("▸ Sections that open and close");
    expect(items.length).toBe(9);
  });
});

describe("the ✋ chip's title over every lane mix (class check, round 3)", () => {
  // One lane: [attrs, steps]. «own» = ✋'s own title; «lane» = «for whoever the lane names».
  type L = [string, number];
  const lane = ([attrs, n]: L) => [`<Lane kind="you"${attrs}>`, "", ...Array.from({ length: n }, (_, i) => `- Steg ${i + 1}.`), "", "</Lane>", ""];
  const page = (lanes: L[]) => ["<NextMoves>", "", ...lanes.flatMap(lane), "</NextMoves>", ""].join("\n");
  const BARE: L = ["", 2];
  const WHO: L = [' who="Kari"', 2];
  const FAG: L = [' role="fag"', 3];
  const FAG_WHO: L = [' role="fag" who="Fag-teamet"', 3];
  const UTV: L = [' role="utvikler"', 1];
  const cases: [string, L[], string[], "own" | "lane"][] = [
    ["a bare lane", [BARE], [], "own"],
    ["a who lane", [WHO], [], "lane"],
    ["a role lane, not the viewer's", [FAG], [], "lane"],
    ["a role lane, the viewer's", [FAG], ["fag"], "own"],
    ["a role+who lane, not the viewer's", [FAG_WHO], ["utvikler"], "lane"],
    ["a role+who lane, the viewer's", [FAG_WHO], ["fag"], "own"],
    ["bare, then a role lane not the viewer's", [BARE, FAG], [], "lane"],
    ["bare, then a role lane the viewer's (only the viewer's counted)", [BARE, FAG], ["fag"], "own"],
    ["a role lane not the viewer's, then bare", [FAG, BARE], [], "lane"],
    ["two bare lanes", [BARE, BARE], [], "own"],
    ["bare, then a who lane", [BARE, WHO], [], "lane"],
    ["the viewer's role lane, then another role's", [UTV, FAG], ["utvikler"], "own"],
    ["another role's lane, then the viewer's", [FAG, UTV], ["utvikler"], "own"],
  ];
  // Lanes the count leaves out never decide the title: one with every step done
  // (count 0), and a lane of another kind (a waiting lane with a role).
  for (const [name, extra] of [
    ["a bare lane and another role's lane with every step done", ['<Lane kind="you" role="fag">', "", "- [x] Ferdig.", "", "</Lane>", ""]],
    ["a bare lane and another role's waiting lane", ['<Lane kind="waiting" role="fag">', "", "- Svar.", "", "</Lane>", ""]],
  ] as const) {
    test(`${name}: ✋'s own title`, () => {
      const wrap = render(["<NextMoves>", "", ...lane(BARE), ...extra, "</NextMoves>", ""].join("\n"));
      enhanceReportBlocks(wrap, { language: "en", roles: { viewer: [], keys: ["fag", "utvikler"], preview: false } });
      const bar = document.createElement("div");
      bar.innerHTML = barMarksHtml("en");
      document.body.prepend(bar);
      mountPageMarks(bar, wrap);
      expect(`${name}: ${bar.querySelector('[data-mark="you"]')?.getAttribute("title")}`).toBe(`${name}: ✋ Steps that wait for you`);
    });
  }

  // Two NextMoves blocks: the viewer's lanes go first within a list, not across lists.
  test("a bare lane in one block, the viewer's lane in another: ✋'s own title", () => {
    const wrap = render(page([BARE]) + "\nProse.\n\n" + page([UTV]));
    enhanceReportBlocks(wrap, { language: "en", roles: { viewer: ["utvikler"], keys: ["fag", "utvikler"], preview: false } });
    const bar = document.createElement("div");
    bar.innerHTML = barMarksHtml("en");
    document.body.prepend(bar);
    mountPageMarks(bar, wrap);
    expect(bar.querySelector('[data-mark="you"]')?.getAttribute("title")).toBe("✋ Steps that wait for you");
  });

  for (const [name, lanes, roles, want] of cases) {
    test(`${name}: ${want === "own" ? "✋'s own title" : "«for whoever the lane names»"}`, () => {
      const wrap = render(page(lanes));
      enhanceReportBlocks(wrap, { language: "en", roles: { viewer: roles, keys: ["fag", "utvikler"], preview: false } });
      const bar = document.createElement("div");
      bar.innerHTML = barMarksHtml("en");
      document.body.prepend(bar);
      mountPageMarks(bar, wrap);
      const title = bar.querySelector('[data-mark="you"]')?.getAttribute("title");
      expect(`${name}: ${title}`).toBe(`${name}: ${want === "own" ? "✋ Steps that wait for you" : "✋ Steps in the page's lanes, for whoever the lane names"}`);
    });
  }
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
