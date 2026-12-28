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
import { questionRenderOptionsFor } from "../../../wiki/render.ts";
import { adoptPageMarkIssues, readPageMarks, mountPageMarks } from "../components/wiki-page-marks.ts";
import { enhanceCodeBlocks } from "../components/code-block-chrome.ts";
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

// D12 (mimir plans/muninn-wiki-effort-line-and-page-chain): «✓ no open
// questions» and «Jira K of N done» in «Mer»'s row.
describe("«On this page»: the ✓ and the Jira chip (D12)", () => {
  const LOG = (...items: string[]) => ["<DecisionLog>", "", "- **D7** — The letter goes out as A.", ...items, "", "</DecisionLog>", ""].join("\n");
  const card = (id: string) => [`<Question id="${id}" to="fag">`, "", "Which way?", "", "</Question>", ""].join("\n");
  function mount(md: string, lang: "no" | "en" = "en", relPath = "plans/p.mdx") {
    // As the page route renders it: with the cards' options, so a card carries its state.
    const wrap = render(md);
    article(wrap).innerHTML = formatWebHtml(md, { reader: true, question: questionRenderOptionsFor(md, null, true, null) });
    const bar = document.createElement("div");
    bar.id = "wikiBreadcrumb";
    bar.innerHTML = barMarksHtml(lang);
    document.body.prepend(bar);
    mountPageMarks(bar, wrap, relPath);
    return { wrap, bar };
  }
  const chips = (bar: HTMLElement) => Array.from(bar.querySelectorAll(".wiki-pm-chip")).map((c) => c.textContent?.replace(/\s+/g, " ").trim());

  test("the server stamps every question item, open or not, beside data-q-open", () => {
    const html = formatWebHtml(LOG("- **S1** — Closed 2026-09-30 (D7).", "- **S2** — open.", "- **R1** — A finding."), { reader: true });
    const li = (id: string) => html.match(new RegExp(`<li [^>]*id="${id.toLowerCase()}"[^>]*>`))?.[0] ?? "";
    expect(li("S1")).toContain("data-q-item");
    expect(li("S1")).not.toContain("data-q-open");
    expect(li("S2")).toContain("data-q-item");
    expect(li("S2")).toContain("data-q-open");
    expect(li("R1")).not.toContain("data-q-item");
    expect(li("D7")).not.toContain("data-q-item");
    const wrap = render(LOG("- **S1** — Closed 2026-09-30 (D7).", "- **S2** — open.", "- **R1** — A finding."));
    const c = readCounts(article(wrap));
    expect({ items: c.questionItems.count, open: c.open.count }).toEqual({ items: 2, open: 1 });
  });

  test("questions and none open: the ✓ where the open chip would be, in the wiki's language", () => {
    expect(chips(mount(LOG("- **S1** — Closed 2026-09-30 (D7).")).bar)).toEqual(["1 decision", "✓ no open questions"]);
    expect(chips(mount(LOG("- **S1** — Closed 2026-09-30 (D7)."), "no").bar)).toEqual(["1 beslutning", "✓ ingen åpne spørsmål"]);
    // A card whose id is in the log and closed: the ✓ stands.
    expect(chips(mount(card("S1") + LOG("- **S1** — Closed 2026-09-30 (D7).")).bar)).toContain("✓ no open questions");
  });

  test("an open question keeps today's chip; no question items, no ✓", () => {
    expect(chips(mount(LOG("- **S1** — Closed 2026-09-30 (D7).", "- **S2** — open.")).bar)).toEqual(["1 decision", "1 open"]);
    expect(chips(mount(LOG("- **R1** — A finding.")).bar)).toEqual(["1 decision"]);
  });

  test("a card not in the log that still waits for an answer holds the ✓ back; answered, it lets it show", async () => {
    const { bar, wrap } = mount(card("O9") + LOG("- **S1** — Closed 2026-09-30 (D7)."));
    expect(chips(bar)).toEqual(["1 decision"]);
    // The answer client renders the card answered: the row repaints.
    wrap.querySelector('section.question[data-question-id="O9"]')!.setAttribute("data-answer-state", "answered");
    await new Promise((r) => setTimeout(r, 0));
    expect(chips(bar)).toEqual(["1 decision", "✓ no open questions"]);
  });

  const row = (key: string, category: string | undefined, relations = ["stamped"]) =>
    ({ tracker: "jira", key, url: "", field: "jira", relations, pageCount: 1, planPages: [], ...(category ? { category } : {}) }) as never;

  test("the Jira chip appears when the rows land after the first paint, counting the panel's rows", () => {
    const { bar } = mount(LOG(), "no");
    expect(chips(bar)).toEqual(["1 beslutning"]);
    // The inline half (no category yet): no chip, never «0 av N».
    adoptPageMarkIssues("plans/p.mdx", [row("DEMO-1", undefined), row("DEMO-2", undefined)]);
    expect(chips(bar)).toEqual(["1 beslutning"]);
    // The provenance answer: one of two counted rows done; a mention-only row is not the panel's count.
    adoptPageMarkIssues("plans/p.mdx", [row("DEMO-1", "done"), row("DEMO-2", "active"), row("DEMO-3", "done", ["mention"])]);
    expect(chips(bar)).toEqual(["1 beslutning", "Jira 1 av 2 ferdig"]);
    expect(bar.querySelector(".wiki-pm-jira")!.getAttribute("title")).toBe("Teller radene i Jira-panelet: saker med status i kategorien ferdig");
  });

  test("rows for another page paint nothing; English words on an en wiki", () => {
    const { bar } = mount(LOG(), "en", "plans/q.mdx");
    adoptPageMarkIssues("plans/other.mdx", [row("DEMO-1", "done")]);
    expect(chips(bar)).toEqual(["1 decision"]);
    adoptPageMarkIssues("plans/q.mdx", [row("DEMO-1", "done")]);
    expect(chips(bar)).toEqual(["1 decision", "Jira 1 of 1 done"]);
    adoptPageMarkIssues("plans/q.mdx", null);
    expect(chips(bar)).toEqual(["1 decision"]);
  });
  // Fix round 1 (PR 964, F4): the held rows belong to one article render.
  const jiraChip = (bar: HTMLElement) => bar.querySelector(".wiki-pm-jira")?.textContent ?? null;

  test("rows adopted on one wiki never paint the same relPath on another", () => {
    const first = mount(LOG(), "no", "index.md");
    adoptPageMarkIssues("index.md", [row("DEMO-1", "done"), row("DEMO-2", "done")]);
    expect(jiraChip(first.bar)).toBe("Jira 2 av 2 ferdig");
    // Another wiki's index.md: its own render, and no provenance answer adopted.
    const second = mount(LOG(), "en", "index.md");
    expect(jiraChip(second.bar)).toBeNull();
  });

  test("a new render of the same page with no adopt shows no chip (its Jira keys were removed)", () => {
    mount(LOG(), "en", "plans/p.mdx");
    adoptPageMarkIssues("plans/p.mdx", [row("DEMO-1", "done")]);
    const again = mount(LOG(), "en", "plans/p.mdx");
    expect(jiraChip(again.bar)).toBeNull();
  });

  test("a failed provenance load after a visit elsewhere paints no stale chip", () => {
    mount(LOG(), "en", "plans/p.mdx");
    adoptPageMarkIssues("plans/p.mdx", [row("DEMO-1", "active")]);
    mount(LOG(), "en", "plans/other.mdx");
    // Back on the page; its provenance load fails, so nothing is adopted.
    const back = mount(LOG(), "en", "plans/p.mdx");
    expect(jiraChip(back.bar)).toBeNull();
    expect(chips(back.bar)).toEqual(["1 decision"]);
  });
});

// Here because it needs the DOM and no process of its own.
test("the button on a code block is in the language of the nearest `lang` above it; a block not on the page has the page's", () => {
  const name = (page: { html: string; body: string }, wrap: string | null) => {
    document.documentElement.lang = page.html;
    document.body.toggleAttribute("lang", !!page.body);
    if (page.body) document.body.lang = page.body;
    const at = document.createElement("div");
    if (wrap) at.lang = wrap;
    at.innerHTML = "<section><pre><code>zq</code></pre></section>";
    if (wrap !== null) document.body.replaceChildren(at);
    enhanceCodeBlocks(at);
    return at.querySelector(".fence-copy")!.getAttribute("aria-label");
  };
  const wiki = { html: "en", body: "nb" };
  const chat = { html: "nb", body: "" };
  try {
    expect([name(wiki, ""), name(wiki, "en"), name(chat, ""), name({ html: "en", body: "" }, "")]).toEqual(["Kopier koden", "Copy code block", "Kopier koden", "Copy code block"]);
    expect([name(wiki, null), name(chat, null)]).toEqual(["Kopier koden", "Kopier koden"]);
  } finally {
    document.documentElement.removeAttribute("lang");
    document.body.removeAttribute("lang");
  }
});
