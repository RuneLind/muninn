/**
 * Every page fits a phone, and no detail goes: a row takes two lines instead.
 *
 * A check for width does not see a title squeezed to nothing, so names are
 * measured against the boxes that cut them, and each word a row says on a wide
 * screen is looked for on a phone, in a box one can see. What opens at a press
 * is in `phone-what-opens.spec.ts`. Whatever kind of text or control a wide screen
 * shows is asked for on a phone too; what one may leave out is a case's `elsewhere`.
 *
 * On the shared server, with made-up answers and long values (`phone-fixture.ts`).
 */
import { expect, test, type Page, type Request } from "@playwright/test";
import { backlogInspectorHtml } from "../src/dashboard/views/components/wiki-gardener-strip.ts";
import { faint } from "./contrast.ts";
import { ADDRESS, DAY, MESSAGE, NOW, TIGHT, TITLE, WORD, WORDS, cut, drawnPages, events, finished, id, kinds, missing, over, serve, shelf, size, step, told, trace, unseen, words } from "./phone-fixture.ts";

let drawn: Record<string, string>;
test.beforeAll(() => { drawn = drawnPages(); });
test.beforeEach(async ({ page }) => {
  await serve(page);
  const at = (u: URL) => drawn[u.pathname + u.search] ?? drawn[u.pathname];
  await page.route((u) => at(u) !== undefined, (r) => r.fulfill({ contentType: "text/html", body: at(new URL(r.request().url()))! }));
});

const banner = (page: Page) => page.locator(".error-banner").evaluate((e) => { e.style.display = "block"; e.textContent = "The harbour did not answer"; });
/** Opens MCP Debug's tools as one does it: a bot, its server, a tool. */
async function tools(page: Page): Promise<void> {
  await page.locator("#botSelect option", { hasText: "Harbour" }).waitFor({ state: "attached" });
  await page.locator("#botSelect").selectOption("harbour");
  await page.locator(".btn-connect").click();
  await page.locator(".tool-item").first().click();
}
/** The gardener's head says what runs and offers the wikis: of a length one has every day. */
const head = (page: Page) => page.locator(".gard-head > div").evaluate((e) => {
  e.innerHTML = `<span class="agent-presence running"><span class="ap-dot"></span><span class="ap-label">Drain: clustering 3/7</span></span><select class="wiki-sort"><option>harbour-knowledge-wiki</option></select><a href="#">← Wiki reader</a>`;
});

/** A tool's step opened in a run. */
async function opened(page: Page): Promise<void> {
  await page.locator(`tr[data-trace="${id(1)}"]`).click();
  await step(page, "read_source").locator(".waterfall-label").click();
}

/** What a page shows only while something runs or was asked: put in by the page's own functions, with a long title, a word and a short one. */
const answer = async (page: Page) => {
  await page.evaluate(`{
  document.getElementById("turnsWrap").innerHTML = sourcesHtml(${JSON.stringify([
    { n: 1, badge: "Docs", title: TITLE, relevance: 0.82 }, { n: 2, badge: "Summaries", title: TITLE, relevance: 0.7, sourceId: "anthropic", wikiName: "x", pageName: "y" },
    { n: 12, badge: "Release notes", title: WORD, relevance: 0.7, wikiName: "x", pageName: "y" }, { n: 13, badge: "Docs", title: "Ferry", relevance: 0.5 },
  ])}, [1, 2, 12]);
  document.getElementById("browseDetails").open = true;
  allDocuments = ${JSON.stringify([{ id: `a/${TITLE}.md`, url: "https://example.com/1" }, { id: `${WORD}.md` }])};
  renderDocuments();
}`);
  // The list of collections comes when «Browse» opens, and is as wide as its longest name.
  await page.locator("#collectionSelect option").nth(1).waitFor({ state: "attached" });
};
const capture = (title: string, category = "") => (page: Page) => page.evaluate(`{
  document.getElementById("jobCard").style.display = "";
  document.getElementById("jobTitle").textContent = ${JSON.stringify(title)};
  if (${JSON.stringify(category)}) showCategory(${JSON.stringify(category)});
  renderSimilar(${JSON.stringify([TITLE, WORD].map((title) => ({ title, url: "https://example.com/1", relevance: 0.8 })))});
}`);
/** The gardener's queue, opened, with a notice that names an address. */
const queue = (page: Page) => page.locator("#gardBacklog").evaluate((e, html) => { e.insertAdjacentHTML("afterend", `<div class="gard-backlog">${html}</div>`); }, backlogInspectorHtml({
  open: true, bucket: "all", collection: "", loading: false, error: null, notice: { kind: "warn", text: `${ADDRESS} is not there` }, limit: 9, removing: [], drafting: [],
  docs: [TITLE, WORD, "Crane"].map((label, i) => ({ collection: "harbour-papers", id: `${i}`, label, bucket: "fresh", date: "2026-12-20", url: "https://example.com/1" })),
}, [{ collection: "harbour-papers", label: "Papers", queued: 3 }], { pruneEnabled: true, draftEnabled: true, wikiName: "harbour" }));
const user = (page: Page) => page.locator("#usersMasterList .md-row").first().click();

interface Case {
  url: string;
  /** What one comes to the page for, not its frame or a word that there is nothing. */
  rows: string;
  /** At least so many kinds of text and control are seen on a wide screen, or the look at a phone says nothing. */
  kinds: number;
  /** Boxes a phone does not show there, and where it has them (`at`), or why it needs them not. */
  elsewhere?: { box: string; at?: string };
  /** What begins at the margin, and where that is over 700 px. */
  margin?: [number, ...string[]];
  then?: (page: Page) => Promise<unknown>;
}
/** The names of the columns, and «-». */
const TABLE = { box: "thead, td.none" };
const section = (name: string, kinds: number, rows: string, then?: Case["then"]): Case => ({ url: `/status#${name}`, kinds, rows: `[data-section="${name}"] ${rows}`, margin: [24, `[data-section="${name}"] > *`], then });
const CASES: Case[] = [
  { url: "/status#overview", kinds: 38, rows: ".event-timing", margin: [24, "#overviewTiles", ".home-card"], then: events },
  { url: "/status#slack", kinds: 12, rows: ".slack-user-item" },
  section("users", 27, ".md-row"), section("memories-goals", 18, ".md-row >> nth=1"), section("schedules-watchers", 18, ".md-row >> nth=1"),
  section("connectors", 15, ".connector-card"), section("memsearch", 27, ".ms-result-content", async (page) => { await page.locator("#msSearchInput").fill("crane"); await page.locator("#msSearchInput").press("Enter"); await page.locator(".ms-result-summary").click(); }),
  { url: "/agents", kinds: 38, rows: ".rf-row", margin: [28, ".pghdr", ".rf-card"] },
  { url: "/traces", kinds: 30, rows: "tr[data-trace]", margin: [24, ".pghdr", ".filters > *", ".trace-table"], elsewhere: TABLE },
  { url: "/traces (an opened run)", kinds: 54, rows: "#spanDetailsJson .tdr-chip", then: opened, elsewhere: TABLE },
  { url: "/logs", kinds: 20, rows: ".log-row", margin: [24, ".pghdr", ".filters > *", ".log-table"], elsewhere: TABLE },
  { url: "/logs (an opened line)", kinds: 22, rows: ".log-detail.visible pre", then: (page) => page.locator(".log-row", { hasText: "Short" }).click(), elsewhere: { box: `${TABLE.box}, .detail-message` } }, // The row above says it whole.
  { url: "/models", kinds: 61, rows: "#usageBody .lc-row", margin: [28, ".pghdr", ".section"] },
  { url: "/indexing", kinds: 20, rows: ".idx-row", margin: [28, ".pghdr"] },
  { url: "/search?q=tide", kinds: 24, rows: ".result-card", margin: [24, ".pghdr", ".search-switch-row > *", ".error-banner", ".search-input-row", ".filters > *", ".result-card"], then: banner },
  { url: "/search/slides", kinds: 12, rows: ".card", margin: [16, ".slides > *"] },
  // Over 700 px an address with no place to break pushes it still.
  { url: "/search/document/harbour/Breaks.md", kinds: 7, rows: ".doc-content table", margin: [24, ".doc-header > *", ".doc-content > *"] },
  { url: "/summaries", kinds: 29, rows: ".candidate-item", margin: [24, ".sum-page-head"] },
  { url: "/summaries (the shelf)", kinds: 26, rows: ".recent-item", margin: [24, "#shelfSection", ".recent-item"], then: shelf },
  { url: "/summaries/prompts", kinds: 14, rows: ".page-content td", margin: [24, ".page-content > *"] },
  { url: "/summaries/discover", kinds: 19, rows: ".dsc-title", margin: [16, ".dsc-page > *"] },
  { url: "/research", kinds: 17, rows: ".source-row", margin: [24, ".page-content > *"], then: answer },
  { url: "/plans", kinds: 35, rows: ".pb-card", margin: [24, ".pb h1"] },
  // A phone has no words in the picture: a line says what it is when one touches it, and the running plans are links under it.
  { url: "/plans/river", kinds: 18, rows: ".rv-name", margin: [24, ".rv-back", ".rv h1", ".rv-note", ".rv-tools", ".rv-lane"], elsewhere: { box: ".rv-label, .rv-fig text, .rv-days span" } },
  { url: "/plans/river?q=crane", kinds: 18, rows: ".rv-hits li", margin: [24, ".rv-hits"], elsewhere: { box: ".rv-label, .rv-fig text, .rv-days span" } },
  { url: "/answer-checks", kinds: 14, rows: ".ac-red", margin: [20, ".ac-page > *"] },
  { url: "/serena", kinds: 17, rows: ".instance-card", margin: [24, ".page-header"] },
  { url: "/wiki/gardener", kinds: 47, rows: ".gard-card", margin: [24, ".gard-head", ".gard-sub"], then: head },
  { url: "/wiki/issues", kinds: 24, rows: "#boardKeylessWrap td", margin: [24, ".board-wrap > *"] },
  // A phone has the title, the lists and what explains the map behind «Lists».
  { url: "/wiki/map", kinds: 2, rows: ".pm-ready #mapFind", elsewhere: { box: ".pm-side > :not(.pm-row), .pm-numbers, .pm-where", at: "#mapLists" } },
  { url: "/wiki/map?wiki=bare", kinds: 3, rows: ".pm-none a", margin: [54.5, ".pm-none > *"] },
  { url: "/jira", kinds: 10, rows: ".ja-row", margin: [24, ".ja h1"] },
  { url: "/jira?draft=d1", kinds: 20, rows: ".ja-preview table", margin: [24, ".ja > *"] },
  { url: "/benchmark", kinds: 15, rows: ".runs-table td", margin: [24, ".run-form", ".runs-scroll"] },
  { url: "/benchmark/retrieval", kinds: 6, rows: ".runs-table td", margin: [24, ".page-header", ".runs-scroll"] },
  { url: "/benchmark/runs/r1", kinds: 27, rows: ".rejudge-children td", margin: [24, ".bench-container > *"] },
  { url: "/benchmark/cells/live/t1", kinds: 11, rows: ".lw-row", margin: [24, ".bench-container > *"] },
  { url: "/mcp-debug", kinds: 18, rows: ".tool-detail h2", margin: [344, ".right-panel > *"], then: tools },
  { url: "/", kinds: 26, rows: ".day-follows li" }, { url: "/graph", kinds: 12, rows: ".cat-chip", then: (page) => page.locator("#graph-controls").evaluate((e: HTMLDetailsElement) => { e.open = true; }) },
  { url: "/chat", kinds: 10, rows: ".msg-bot table", elsewhere: { box: ".sim-sidebar, .sim-inspector", at: "#threadsBtn, #sideBtn" } },
  { url: "/chat?as=user", kinds: 11, rows: ".msg-bot table", elsewhere: { box: ".sim-sidebar, .sim-inspector", at: "#threadsBtn, #sideBtn" } },
  { url: "/usage", kinds: 15, rows: "#tools td", margin: [21, ".pghdr", ".us-scroll"] },
  { url: "/usage/conversation/c1", kinds: 14, rows: ".us-md table", margin: [21, ".us-back", ".pghdr", ".us-msg"] },
];
async function open(page: Page, { url, rows, then }: Pick<Case, "url" | "rows" | "then">): Promise<void> {
  await page.goto(url.split(" ")[0]!, { waitUntil: "domcontentloaded" });
  await then?.(page);
  await page.locator(rows).first().waitFor();
}

type Count = Record<string, number>;
for (const c of CASES) {
  test(`${c.url} fits, up to 700 px its content begins 16 px from the edge, nothing seen on a wide screen is gone, and every word can be read in every theme`, async ({ page }) => {
    const { box, at } = c.elsewhere ?? {}, faults: string[] = [], asked = new Set<Request>();
    let before: Count = {}, last: Count = {};
    page.on("request", (r) => { if (r.resourceType() === "fetch") asked.add(r); }).on("requestfinished", (r) => asked.delete(r)).on("requestfailed", (r) => asked.delete(r));
    const fresh = async (width: number) => {
      await size(page, width);
      await open(page, c);
      await page.addStyleTag({ content: "* { transition: none !important; }" }); // What fades out is seen while it fades.
    };
    /** Everything has come: no answer is waited for, and two looks see the same. */
    const still = async () => {
      const was = JSON.stringify(last), waits = asked.size;
      last = await kinds(page, box);
      return !waits && JSON.stringify(last) === was;
    };
    /** What of `before` one does not see. */
    const gone = (there: Count) => Object.entries(before).flatMap(([kind, all]) => (there[kind] ?? 0) < all ? [`${all - (there[kind] ?? 0)} of ${all} ${kind} are gone or cut`] : []);
    await fresh(1280);
    await expect.poll(async () => await still() ? Object.keys(last).length : 0, { intervals: [40], message: "kinds of text and control at 1280 px" }).toBeGreaterThanOrEqual(c.kinds);
    before = last;
    faults.push(...await faint(page, { least: c.kinds }));
    // What goes only between two of these widths is not seen.
    for (const width of [320, 390, 430, 540, 650, 700, 701, 900, 901, 1001, 1100, 1280]) {
      await size(page, width);
      const pushed = await over(page);
      if (pushed) faults.push(`${width} px: ${pushed} px too wide`);
      const [own, ...parts] = c.margin ?? [0];
      if (width <= 701) for (const part of parts) {
        const left = await page.locator(part).filter({ visible: true }).evaluateAll((els) => els[0]?.getBoundingClientRect().left ?? NaN);
        if (!(Math.abs(left - (width <= 700 ? 16 : own)) <= 0.1)) faults.push(`${width} px: ${part} begins at ${left}`);
      }
      if (width <= 900 || width === 1280) faults.push(...gone(await kinds(page, box)).map((f) => `${width} px: ${f}`));
      if (at && width === 390) await expect(page.locator(at).filter({ visible: true }), "the way to what a phone has elsewhere").toHaveCount(at.split(",").length);
    }
    expect(faults).toEqual([]);
    // Opened on a phone, not made narrow: what a script chooses at load. The same address with a «#» would load nothing.
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.goto("about:blank");
    await fresh(390);
    await expect.poll(async () => await still() ? gone(last) : ["not all has come"], { intervals: [40], message: "opened at 390 px" }).toEqual([]);
    expect(await over(page), "opened at 390 px: the page is too wide by").toBe(0);
  });
}

/** Where such a word may break. */
const WORD_IN: Record<string, string> = {
  "tr[data-trace]": ".badge, .backend-model, .long", ".log-row": ".badge, .msg-text", ".rf-row": ".rf-name, .rf-bot", ".un-row": ".un-name, .un-bot", ".candidate-item": ".candidate-title a, .candidate-why, .candidate-meta > *", ".recent-item": ".recent-item-title, .category-badge",
};
for (const [url, rows, then] of [["/traces", "tr[data-trace]"], ["/logs", ".log-row"], ["/agents", ".rf-row"], ["/agents", ".un-row"], ["/summaries", ".candidate-item", finished], ["/summaries", ".recent-item", shelf]] as [string, string, ((page: Page) => Promise<unknown>)?][]) {
  test(`a word of 70 letters in any part of ${rows} pushes no phone's page`, async ({ page }) => {
    await serve(page, WORDS);
    await open(page, { url, rows, then });
    for (const width of [320, 390]) {
      await size(page, width);
      expect(await over(page), `${width} px`).toBe(0);
      expect(await cut(page, `${rows} :is(${WORD_IN[rows]})`), `${width} px`).toEqual([]);
    }
  });
}

/** Names from the data, each given the word: on a phone it neither pushes the page nor leaves a box around it. */
for (const [url, names] of [
  ["/serena", ".meta-item"], ["/wiki/gardener", ".gard-title, .gard-path"], ["/status#memories-goals", ".mg-pill"], ["/agents", ".run-conn"],
  ["/jira", ".ja-meta-bit"], ["/jira?draft=d1", ".ja-meta-bit"], ["/summaries/discover", ".dsc-q"], ["/benchmark/runs/r1", ".claim-head > :last-child"],
] as const) {
  test(`${url}: a word of 70 letters in ${names} stays in its box on a phone`, async ({ page }) => {
    await open(page, { url, rows: names });
    for (const width of [320, 390, 700]) {
      await size(page, width);
      expect.soft(await page.locator(names).evaluateAll((els, word) => els.flatMap((e) => {
        e.textContent = word;
        const range = document.createRange();
        range.selectNodeContents(e);
        for (let x = e.parentElement; x && x !== document.body; x = x.parentElement) if (range.getBoundingClientRect().right > x.getBoundingClientRect().right + 0.5) return [`${e.className} leaves ${x.className || x.localName}`];
        return [];
      }), WORD), `${width} px`).toEqual([]);
      expect.soft(await over(page), `${width} px: the page is too wide by`).toBe(0);
    }
  });
}

/** Names and titles, whole at these widths. */
const NAMES: [string, string, number[], ((page: Page) => Promise<unknown>)?][] = [
  ["/traces", "tr[data-trace] > td:not(.none) > :not(.unit)", [320, 390, 700, 900, 901]],
  ["/logs", ".log-row > td:not(.none)", [320, 390, 700, 900]],
  ["/agents", ".rf-name", [320, 390, 700, 900]],
  ["/agents", ".un-name", [320, 390, 700, 901, 920]],
  // Beside each other the columns have room for 28 letters.
  ["/agents", '.un-name:not([title^="A weekly"])', [1001]],
  ["/status", ".un-name2", [320, 390, 700]],
  ["/status", ".now-run-name", [320, 390, 700]],
  ["/status", ".event-text", [320, 390, 430, 700], events],
  ["/summaries", ".candidate-title a, .candidate-why, .candidate-meta > *", [320, 390, 700]],
  ["/summaries", ".candidate-done-title", [320, 390, 700], finished],
  ["/summaries", ".recent-item-title", [320, 390, 700], shelf],
  ["/models", ".lc-row > *", [320, 390]],
  ["/status", ".home-card-title, .act-chip", [320, 390]],
  ["/status#users", ".overview-event > *", [320, 390, 700], user],
  ["/status#users", ".detail-stat-row > * > *", [320, 390, 540, 650, 700], user],
  ["/status#users", ".detail-user-name, .detail-user-platform", [320, 390, 700], async (page) => { await user(page); await page.locator(".detail-user-name, .detail-user-platform").evaluateAll((els, word) => { for (const e of els) e.firstChild!.textContent = `${word} `; }, WORD); }],
  ["/status#connectors", ".connector-card-name, .connector-field-value", [320, 390, 700, 901]],
  ["/research", ".source-row > *, .article-row > *", [320, 390, 700], answer],
  ["/summaries", ".job-strip > *, .similar-item-header > *", [320, 390, 700], capture(TITLE, "harbour/cranes")],
  ["/serena", ".instance-info > :not(.instance-meta), .meta-item, .instance-actions > *", [320, 390, 700]],
  ["/agents", ".run-title, .run-meta > *, .run-prog-label, .run-tool > *", [320, 390, 700, 901]],
  ["/agents", ".run-meta > *, .run-prog-label, .run-tool > *", [701, 1001, 1280]],
  ["/mcp-debug", ".server-name, .tool-item-name, .tool-detail h2", [320, 390, 700, 701, 901, 1280], async (page) => { await tools(page); await page.locator(".server-name").evaluate((e, word) => { e.textContent = word; }, WORD); }],
  ["/models", ".bc-name, .bc-fval > *, .seen-model, .lc-wiki, .sync-warn", [320, 390, 700]],
  ["/models", ".bc-name, .seen-model, .sync-warn, .mismatch-callout", [701, 900, 1001, 1280]],
  ["/plans/river", ".rv-name > *, .rv-lane, .rv-note", [320, 390, 700]],
  ["/plans/river?q=crane", ".rv-hits li > *", [320, 390, 700, 1280]],
  ["/wiki/gardener", ".bk-doc-row > *", [320, 390, 700], queue],
  ["/wiki/gardener", ".lint-path, .lint-msg", [320, 390, 700, 1280]],
];
for (const [url, selector, widths, then] of NAMES) {
  test(`${url}: ${selector} is neither squeezed nor cut`, async ({ page }) => {
    await open(page, { url, rows: selector, then });
    for (const width of widths) {
      await size(page, width);
      expect.soft(await cut(page, selector), `${width} px`).toEqual([]);
      expect.soft(await over(page), `${width} px: the page is too wide by`).toBe(0);
    }
  });
}

test("the gardener's queue pushes no page on a wide screen either", async ({ page }) => {
  await open(page, { url: "/wiki/gardener", rows: ".bk-doc-row", then: queue });
  for (const width of [701, 1280]) {
    await size(page, width);
    expect(await over(page), `${width} px`).toBe(0);
  }
});

/** Rows whose long title takes a line of its own on a phone. */
const SHORT: [string, string, string, (page: Page) => Promise<unknown>][] = [
  ["/research", ".source-row >> nth=-1", "*", answer], ["/summaries", ".job-strip", "*", capture("Ferry")], ["/serena", ".instance-card >> nth=0", "*", (page) => page.locator(".instance-name, .instance-path").evaluateAll((els) => { for (const e of els) e.textContent = "Quay"; })],
  ["/status#users", ".overview-event >> nth=0", "*", user], ["/wiki/gardener", ".bk-doc-row >> nth=-1", ".bk-doc-title, .bk-doc-date, .bk-doc-badge", queue],
];
for (const [url, row, parts, then] of SHORT) {
  test(`${url}: ${row} with a short title stays one line on a phone`, async ({ page }) => {
    await open(page, { url, rows: row, then });
    await size(page, 390);
    expect(await page.locator(row).evaluate((e, parts) => {
      const at = [...e.querySelectorAll(`:scope > :is(${parts})`)].filter((x) => x.checkVisibility()).map((x) => x.getBoundingClientRect());
      return at.length > 1 && Math.max(...at.map((r) => r.top)) < Math.min(...at.map((r) => r.bottom));
    }, parts)).toBe(true);
  });
}

test("a long title has its row's width on a phone, its marks under it or over it, and a source's number stands beside it", async ({ page }) => {
  await size(page, 390);
  for (const [url, row, title, marks, then] of [["/research", ".source-row", ".source-title", "", answer], ["/status#users", ".overview-event >> nth=1", ".overview-event-text", "over", user], ["/wiki/gardener", ".bk-doc-row", ".bk-doc-title", "under", queue], ["/summaries", ".job-strip", ".job-title", "under", capture(TITLE, "harbour/cranes")], ["/models", ".bc-title", ".bc-name", "", undefined],
    ["/benchmark/runs/r1", ".claim-head", ".claim-head > :last-child", "", (page: Page) => page.locator(".claim-head > :last-child").evaluate((e, title) => { e.textContent = title; }, TITLE)]] as const) {
    await open(page, { url, rows: row, then });
    expect(await page.locator(row).first().evaluate((e, title) => e.querySelector(title)!.getBoundingClientRect().width / e.clientWidth, title), url).toBeGreaterThan(0.8);
    if (marks) expect(await page.locator(row).first().evaluate((e, title) => {
      const text = e.querySelector(title)!.getBoundingClientRect(), others = [...e.children].filter((x) => !x.matches(title) && x.checkVisibility()).map((x) => x.getBoundingClientRect());
      return [others.length > 1, others.every((r) => r.bottom <= text.top) ? "over" : others.every((r) => r.top >= text.bottom) ? "under" : "beside"];
    }, title), `${url}: its marks`).toEqual([true, marks]);
  }
  await open(page, { url: "/research", rows: ".source-row", then: answer });
  expect(await page.locator(".source-row").evaluateAll((els) => els.every((e) => e.querySelector(".source-num")!.getBoundingClientRect().bottom > e.querySelector(".source-title")!.getBoundingClientRect().top))).toBe(true);
});

for (const url of ["/research", "/search"]) test(`${url}: on a phone an opened document's long title has a line of its own, and the document the rest`, async ({ page }) => {
  await page.route("**/document/**", (r) => r.fulfill({ json: { id: `ai/${TITLE}.md`, text: "A line on boats and berths. ".repeat(200) } }));
  for (const [width, height] of [[320, 568], [390, 844], [700, 844]] as const) {
    await size(page, width, height);
    await page.goto(url);
    await page.evaluate((title) => (window as unknown as { openDocPanel: (...a: string[]) => void }).openDocPanel("harbour", `ai/${title}.md`, "https://example.com/1"), TITLE);
    await expect(page.locator(".doc-panel-body")).toContainText("berths");
    const at = await page.locator(".doc-panel-header").evaluate((head) => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect(), title = box(".doc-panel-title");
      return { title: title.width / head.clientWidth, under: title.top >= Math.max(box(".doc-panel-close").bottom, box(".doc-panel-links").bottom), link: Math.round(head.getBoundingClientRect().right - box(".doc-panel-links").right), rest: box(".doc-panel-body").height / innerHeight };
    });
    expect(at, `${width} px`).toMatchObject({ under: true, link: 20 });
    expect(at.title, `${width} px: the title's part of the row`).toBeGreaterThan(0.8);
    expect(at.rest, `${width} px: the document's part of the window`).toBeGreaterThan(0.6);
    await page.locator("#docPanelTitle").evaluate((e) => { e.textContent = "Ferry"; });
    expect(await page.locator(".doc-panel-header > *").evaluateAll((els) => { const at = els.map((e) => e.getBoundingClientRect()); return Math.max(...at.map((r) => r.top)) < Math.min(...at.map((r) => r.bottom)); }), `${width} px: a short title beside the buttons`).toBe(true);
  }
});

test("Summaries: on a phone an opened summary's title stands beside «Back», and its buttons follow each other under it", async ({ page }) => {
  await size(page, 390);
  await open(page, { url: "/summaries", rows: ".recent-item", then: shelf });
  await page.locator(".recent-item").first().click();
  await expect(page.locator("#docPanelLinks a")).toBeVisible();
  expect(await page.locator(".doc-panel-header").evaluate((head) => {
    const at = (s: string) => head.querySelector(s)!.getBoundingClientRect(), title = at(".doc-panel-title"), ask = at("#docPanelFollowUp");
    return { beside: title.left > at(".doc-panel-close").right, under: ask.top >= title.bottom, gap: Math.round(at(".doc-panel-links").left - ask.right) };
  })).toEqual({ beside: true, under: true, gap: 12 });
});

test("Benchmark: on a phone a model's name is whole on one line", async ({ page }) => {
  await open(page, { url: "/benchmark", rows: ".model-cell" });
  for (const width of [320, 390, 700]) {
    await size(page, width);
    expect(await page.locator("td.model-cell").evaluateAll((els) => els.map((e) => { const range = document.createRange(); range.selectNodeContents(e); return [range.getClientRects().length, e.scrollWidth > e.clientWidth]; })), `${width} px`).toEqual([[1, false]]);
  }
});

test("Summaries: on a phone «Collapse» stands at the right end of a summary being made, with a long title and a short one", async ({ page }) => {
  for (const title of [TITLE, "Ferry"]) {
    await open(page, { url: "/summaries", rows: ".job-expand", then: capture(title, "harbour/cranes") });
    for (const width of [320, 390, 700]) {
      await size(page, width);
      expect(await page.locator(".job-strip").evaluate((e) => e.getBoundingClientRect().right - e.querySelector(".job-expand")!.getBoundingClientRect().right), `${width} px`).toBe(16);
    }
  }
});

test("Serena: on a phone a long path stands beside the dot and has the card's width, the buttons at the right end under it, and the proxy's numbers break between them", async ({ page }) => {
  await open(page, { url: "/serena", rows: ".instance-card.error" });
  for (const [width, letters] of [[320, ""], [390, ""], [700, ""], [320, "Verdana, 'DejaVu Sans'"]] as const) {
    await size(page, width);
    // The proxy's numbers fill their line only with wide letters.
    await page.locator("body").evaluate((e, letters) => { e.style.fontFamily = letters; }, letters);
    expect(await page.locator(".instance-card.error").evaluate((card) => {
      const at = (s: string) => card.querySelector(s)!.getBoundingClientRect(), dot = at(".status-dot"), info = at(".instance-info"), buttons = at(".instance-actions"), end = card.getBoundingClientRect().right - 21;
      return { beside: info.left > dot.right && info.top < dot.bottom, wide: info.right > end - 20, under: buttons.top >= info.bottom, end: Math.abs(buttons.right - end) < 0.5 };
    }), `${width} px`).toEqual({ beside: true, wide: true, under: true, end: true });
    expect(await page.locator(".proxy-meta > *").evaluateAll((els) => els.filter((e) => { const range = document.createRange(); range.selectNodeContents(e); return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1; }).map((e) => e.textContent)), `${width} px: broken`).toEqual([]);
  }
});

test("Serena: on a phone no link of an instance lies under its buttons", async ({ page }) => {
  await open(page, { url: "/serena", rows: ".instance-card.running" });
  for (const width of [320, 390]) {
    await size(page, width);
    expect(await page.locator(".instance-card").evaluateAll((els) => els.flatMap((card) => {
      const buttons = card.querySelector(".instance-actions")!.getBoundingClientRect();
      return [...card.querySelectorAll("a")].filter((a) => { const r = a.getBoundingClientRect(); return r.right > buttons.left && r.left < buttons.right && r.bottom > buttons.top && r.top < buttons.bottom; }).map((a) => a.textContent);
    })), `${width} px`).toEqual([]);
  }
});

test("Agents, finished: a name that is cut on a wide screen has its whole text as title", async ({ page }) => {
  await size(page, 1001);
  await open(page, { url: "/agents", rows: ".rf-row" });
  const names = await page.locator(".rf-name").evaluateAll((els) => els.map((e) => ({ cut: e.scrollWidth > e.clientWidth, title: (e as HTMLElement).title, parts: [e.firstChild!.textContent!.trim(), ...[...e.children].map((x) => x.textContent!)] })));
  expect(names.some((n) => n.cut), "a name that is cut").toBe(true);
  for (const n of names) expect(n.title).toBe(n.parts.join(" · "));
});

/**
 * Texts a phone may cut, and where one reads the rest. In a rule's own words, so a new rule needs a line of its own:
 * better is `wholeOnPhone("…")` after the text's own rule.
 */
const CUT_ON_A_PHONE: Record<string, string[]> = {
  "a press opens the card, with all of it": [".dsc-title", ".dsc-why"],
  "whole in the opened step, or on the line under the bar": [".waterfall-label", ".waterfall-input", ".wf-chip"],
  "the coloured strip's names stand in the list under it": [".stt-strip-seg"],
  "an extract of a longer text one can open": [".similar-snippet", ".card .said", ".sum-sim-why", ".sv-head h2", ".tip-preview"],
  "a question's row opens at a press, and is whole then": [".nm-compact .nm-head > .nm-peek", ".nm-compact .q-row-out", ".nm-compact .q-row-title", ".nm-compact .nm-qids"].flatMap((s) => [`.answer-body ${s}`, `.web-content ${s}`, `.us-md ${s}`]),
  "the opened menu names the page, and Agents what goes on": ["body > header > .nav-here", "body > header > .agent-status", "body > header > .agent-status > *"],
  "the question stands whole in the chat, the page is whole behind its link": [".src-head p.src-for", ".chat-explain-chip", ".chat-wiki-page"],
  "the chat's head has three lines for it when one opens it": [".thread-item-name"],
  "nowhere on a phone: the chat's list, head and side panel are left as they were": [".agt-peer", ".chat-description", ".chat-header-pill > span", ".chat-status", ".chat-title", ".ins-tool-name", ".sim-chat .rp-header span", ".sim-chat .rp-phase", ".sim-chat .rp-user", ".thread-item-desc"],
  "the map's line of where one is: the area stands whole in «Lists» and its card": [".pm-where"],
  "nothing cut, or for a screen reader only; this test cannot read «:has»": ["body:has(> .pm)", '.pm[data-layout="phone"][data-short]:has(.pm-card:not([hidden])) #mapHitsSaid', ".pm[data-short]:has(.pm-open) .pm-side .pm-list"].map((s) => `${s} (this test cannot read it)`),
};
/**
 * The page's rules that cut a text at this width, less those that another rule takes back. The browser says which rule
 * wins: each selector gets an element of its own, inside the boxes the selector names. So it sees what is not on the
 * page today, two rules that cut only together, and a box that hides what is on one line inside it.
 * Not seen: a box and its text that no selector names together (`kinds` looks at those, as far as the made-up rows go),
 * a fixed `height`, a rule inside another (`&`), a container's width, a variable set on a box the selector does not
 * name, and a rule that holds only between two of the widths.
 */
const cutting = (page: Page) => page.evaluate(() => {
  const IN = String.raw`\(((?:[^()]|\([^()]*\))*)\)`;
  const parts = (list: string) => list.match(new RegExp(`(?:[^,()]|${IN})+`, "g"))!.map((s) => s.trim());
  /** «.a :is(.b, .c)» is «.a .b» and «.a .c». */
  const each = (s: string): string[] => { const is = new RegExp(`:(?:is|where)${IN}`).exec(s); return is ? parts(is[1]!).flatMap((x) => each(s.replace(is[0], x))) : [s]; };
  const asked = new Set<string>(), left: string[] = [], hides = /hidden|clip/;
  const read = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) { if (/overflow|white-space|text-wrap|line-clamp|max-height/.test(rule.style.cssText)) parts(rule.selectorText).flatMap(each).forEach((x) => asked.add(x)); }
      else if (rule instanceof CSSGroupingRule) read(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) if (!sheet.href || new URL(sheet.href).origin === location.origin) read(sheet.cssRules);
  for (const selector of asked) {
    document.body.style.whiteSpace = "normal";
    const boxes = [document.body];
    for (const part of selector.replace(/^(?:html|body|:root)\b/, "").replace(new RegExp(`(^|[\\s>+~]):not${IN}`, "g"), "$1*").replace(new RegExp(`:not${IN}`, "g"), "").split(/[\s>+~]+/).filter(Boolean)) {
      const tag = /^[a-z][\w-]*/.exec(part)?.[0] ?? (/-table\b/.test(part) ? "table" : "div");
      for (let n = Number(/:nth-child\((\d+)\)/.exec(part)?.[1]); n > 1; n--) boxes.at(-1)!.append(document.createElement(tag));
      const e = boxes.at(-1)!.appendChild(document.createElement(tag));
      for (const [, kind, name] of part.matchAll(/([.#])([\w-]+)/g)) if (kind === ".") e.classList.add(name!); else e.id = name!;
      for (const [, name, value] of part.matchAll(/\[([\w-]+)(?:[~|^$*]?="?([^"\]]*)"?)?\]/g)) e.setAttribute(name!, value ?? "");
      boxes.push(e);
    }
    const e = boxes.at(-1)!, own = getComputedStyle(e);
    if (e === document.body) continue;
    if (!e.matches(selector)) left.push(`${selector} (this test cannot read it)`);
    // Dots at the end say that the text is cut, also where a box no selector names keeps it on one line.
    if (own.textOverflow === "ellipsis") document.body.style.whiteSpace = "nowrap";
    // The nearest box that does not let it out. A table grows with what is in it.
    const around = boxes.slice(1).reverse().map((x) => getComputedStyle(x)).find((s) => s.overflowX !== "visible" && !s.display.startsWith("table"));
    const oneLine = /^(?:nowrap|pre)$/.test(own.whiteSpace) && hides.test(around?.overflowX ?? "");
    const low = hides.test(own.overflowY) && Number.parseFloat(own.maxHeight) > 0;
    // One pixel wide: for a screen reader only.
    if (own.width !== "1px" && (oneLine || low || own.webkitLineClamp !== "none")) left.push(selector);
    boxes[1]!.remove();
  }
  return left;
});
test("no rule cuts a text on a phone, but where one can read the rest", async ({ page }) => {
  const found = new Set<string>();
  for (const url of new Set(CASES.map((c) => c.url.split(/[ #]/)[0]!))) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    for (const width of [320, 390, 560, 700]) {
      await size(page, width);
      for (const selector of await cutting(page)) found.add(selector);
    }
  }
  const may = Object.values(CUT_ON_A_PHONE).flat();
  expect([...found].filter((s) => !may.includes(s)), "cut on a phone: put wholeOnPhone(\"…\") after its last rule, or say in CUT_ON_A_PHONE where one reads the rest").toEqual([]);
  expect(may.filter((s) => !found.has(s)), "in CUT_ON_A_PHONE, and no page cuts it any more: take it out there").toEqual([]);
});

/** A row of a list, and how many words the longest says at least: a row with every value is among them. */
const LISTS: [string, string, number, ((page: Page) => Promise<unknown>)?][] = [
  ["/traces", "tr[data-trace]", 18], ["/logs", ".log-row", 60], ["/agents", ".rf-row", 20], ["/agents", ".un-row", 8],
  ["/status", ".event", 60, events], ["/status", ".un-row2", 7], ["/summaries", ".candidate-item", 50], ["/summaries", ".candidate-done-item", 30, finished], ["/summaries", ".recent-item", 35, shelf],
  ["/models", "#usageBody .lc-row", 13],
];
for (const [url, row, least, then] of LISTS) {
  test(`${url}: a phone's ${row} says all that a wide one says`, async ({ page }) => {
    await size(page, 1100);
    await open(page, { url, rows: row, then });
    const wide = await words(page, row);
    expect(Math.max(...wide.map((r) => r.length)), "a row with every value").toBeGreaterThanOrEqual(least);
    for (const width of [390, 700]) {
      await size(page, width);
      const phone = await words(page, row);
      expect(wide.map((w, i) => missing(w, phone[i]!)), `${width} px`).toEqual(wide.map(() => []));
    }
  });
}

test("Traces: a row that just fits at 1101 px fits at 1001 px too", async ({ page }) => {
  await open(page, { url: "/traces", rows: "tr[data-trace]" });
  // In parts of a pixel: how wide the times are hangs on the second the test began, and in whole ones that moves the difference by one.
  const least = async (width: number) => {
    await size(page, width);
    return page.locator(".trace-table").evaluate((e: HTMLElement) => { e.style.width = "0"; const least = e.getBoundingClientRect().width; e.style.width = ""; return least; });
  };
  expect(await least(1101) - await least(1001)).toBeGreaterThanOrEqual(100);
});

test("Traces: a bare number says what it counts, and how it went stands at the right end beside the name", async ({ page }) => {
  await size(page, 390);
  await open(page, { url: "/traces", rows: "tr[data-trace]" });
  await expect(page.locator(".badge-tools")).toHaveText(["12 tools", "1 tool"], { useInnerText: true });
  await expect(page.locator(".tokens").first()).toHaveText("48.2k in / 1.9k out", { useInnerText: true });
  expect(await unseen(page, "td.none"), "what is «-»").toEqual([]);
  const rows = await page.locator("tr[data-trace]").evaluateAll((els) => els.map((r) => {
    const top = (i: number) => { const range = document.createRange(), cell = (r as HTMLTableRowElement).cells[i]!; range.selectNodeContents(cell.querySelector(".badge") ?? cell); return range.getClientRects()[0]!.top; };
    const at = (i: number) => (r as HTMLTableRowElement).cells[i]!.getBoundingClientRect();
    return { end: r.getBoundingClientRect().right - at(6).right, first: Math.abs(top(0) - top(1)) < 4 && Math.abs(top(6) - top(1)) < 4, under: at(2).height <= 1 || at(2).top >= at(1).bottom };
  }));
  // The third says «ok» and «failed step», for which its first line has no room.
  const right = { end: 8, first: true, under: true };
  expect(rows).toEqual([right, right, { ...right, first: false }]);
  await size(page, 901);
  await expect(page.locator(".badge-tools").first(), "under a head").toHaveText("12", { useInnerText: true });
});

test("Traces on the smallest phones: how a run went stands beside its time, with a date and without one, and the day over the time up to 350 px only", async ({ page }) => {
  await serve(page, { "/api/traces": { traces: DAY } });
  await open(page, { url: "/traces", rows: "tr[data-trace]" });
  for (const width of [320, 344, 350, 390]) {
    await size(page, width);
    expect(await page.locator("tr[data-trace]").evaluateAll((els) => els.map((r) => {
      const [time, , , , , , status] = [...(r as HTMLTableRowElement).cells].map((c) => c.getBoundingClientRect());
      return status!.top < time!.bottom && status!.bottom > time!.top;
    })), `${width} px`).toEqual(DAY.map(() => true));
    expect(await over(page), `${width} px`).toBe(0);
  }
  for (const [width, lines] of [[350, 2], [351, 1]] as const) {
    await size(page, width);
    expect(await page.locator("tr[data-trace] > td:first-child").first().evaluate((e) => { const range = document.createRange(); range.selectNodeContents(e); return range.getClientRects().length; }), `${width} px: lines of a day with its time`).toBe(lines);
  }
});

test("Traces: with wide letters the list is no wider than a small laptop's page", async ({ page }) => {
  for (const [name, traces] of Object.entries({ "a plain day": DAY.slice(0, 4), "a person's long name": [TIGHT[0]], "a model's name of 25 letters": [TIGHT[1]] })) {
    await serve(page, { "/api/traces": { traces } });
    await open(page, { url: "/traces", rows: "tr[data-trace]" });
    await page.addStyleTag({ content: "* { font-family: Verdana, 'DejaVu Sans', sans-serif !important; }" });
    for (const width of [901, 960, 1000]) {
      await size(page, width);
      expect(await page.locator(".trace-table").evaluate((e) => e.getBoundingClientRect().right - e.parentElement!.getBoundingClientRect().right + 24), `${name} at ${width} px: past the margin`).toBeLessThanOrEqual(0.5);
    }
  }
});

test("Traces: on a small laptop a model's usual name stays on one line, and a longer one takes two at most", async ({ page }) => {
  await serve(page, { "/api/traces": { traces: [1, 3, 4, 5].map((n) => trace(n, { name: "scheduler_tick", botName: "harbour-masters", username: "harbour.pilot.crew", attributes: { workUnits: ["watcher:tides", "goal_checkin"], connector: "openai-compat", model: { 3: "harbour/crane-2.5-flash", 4: "harbour-crane-4-5-20251001-a" }[n] ?? "harbour-opus-5-5", toolCount: 12, inputTokens: 134_000, outputTokens: 11_300 } })) } });
  await open(page, { url: "/traces", rows: "tr[data-trace]" });
  for (const width of [901, 1024]) {
    await size(page, width);
    expect(await page.locator(".backend-model").evaluateAll((els) => els.map((e) => { const range = document.createRange(); range.selectNodeContents(e); return range.getClientRects().length; })).then(([a, b, long, c]) => [a, b, long! <= 2, c]), `${width} px`).toEqual([1, 1, true, 1]);
  }
});

const HEADS = { "/traces": ["Time", "Name", "Bot", "User", "Backend", "Duration", "Status", "Tools", "Tokens"], "/logs": ["Time", "Level", "Category", "Bot", "Message"] };
for (const [url, row, empty] of [["/traces", "tr[data-trace]", { "/api/traces": { traces: [] } }], ["/logs", ".log-row", { "/api/logs": { entries: [] } }]] as const) {
  test(`${url}: a screen reader is told each column's name and each cell where a row is two lines, and nobody sees more for it`, async ({ page }) => {
    await size(page, 1100);
    await open(page, { url, rows: row });
    const wide = await told(page);
    expect(wide.heads).toEqual(HEADS[url]);
    expect(wide.rows.flat(), "an empty cell").toContain("-");
    for (const width of [390, 900]) {
      await size(page, width);
      const { heads, rows } = await told(page);
      expect(heads, `${width} px`).toEqual(wide.heads);
      // Under its column a number needs no word.
      expect(rows.map((r) => r.map((c) => c.replace(/ (tools?|in|out)\b/g, ""))), `${width} px`).toEqual(wide.rows);
      expect(await unseen(page, "thead, td.none"), `${width} px`).toEqual([]);
    }
    await page.locator(row).first().click();
    await page.locator("#waterfallHostRow .waterfall-row, .log-detail.visible pre").first().waitFor();
    expect(await unseen(page, "thead, td.none"), "a row is opened").toEqual([]);
    await serve(page, empty);
    await open(page, { url, rows: ".empty" });
    expect(await unseen(page, "thead"), "an empty list").toEqual([]);
  });
}

test("Agents, up next: two lines, its kind beside its bot under a name with its whole text as title", async ({ page }) => {
  await open(page, { url: "/agents", rows: ".un-row" });
  for (const width of [320, 360, 390]) {
    await size(page, width);
    const rows = await page.locator(".un-row").evaluateAll((els) => els.map((e) => {
      const at = (s: string) => e.querySelector(s)!.getBoundingClientRect(), name = at(".un-name"), kind = at(".kind-chip"), bot = at(".un-bot");
      return { under: kind.top >= name.bottom - 1, beside: bot.left >= kind.right && bot.top < kind.bottom && bot.bottom > kind.top, begins: Math.abs(kind.left - name.left) < 2 };
    }));
    expect(rows, `${width} px`).toEqual(rows.map(() => ({ under: true, beside: true, begins: true })));
  }
  await expect(page.locator(".un-name").first()).toHaveAttribute("title", "Tide tables");
  for (const [width, columns] of [[1000, 1], [1001, 2]] as const) {
    await size(page, width);
    expect(await page.locator(".two-col").evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(" ").length), `${width} px: columns`).toBe(columns);
  }
});

test("Agents, finished: tokens never break before their word, and the link to the trace is at the right end", async ({ page }) => {
  await open(page, { url: "/agents", rows: ".rf-row" });
  const torn: number[] = [];
  for (let width = 320; width <= 700; width += 5) {
    await size(page, width);
    if (await page.locator(".rf-toks").evaluate((e) => {
      const text = e.firstChild as Text;
      return [...text.data.matchAll(/[\d.]+k?\s(in|out)/g)].some((m) => {
        const range = document.createRange();
        range.setStart(text, m.index);
        range.setEnd(text, m.index + m[0].length);
        return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1;
      });
    })) torn.push(width);
  }
  expect(torn).toEqual([]);
  expect(await page.locator(".rf-row").first().evaluate((e) => e.getBoundingClientRect().right - e.querySelector(".rf-trace")!.getBoundingClientRect().right)).toBe(8);
});

test("Summaries on a phone: the picture beside the title, the rest under it, the inbox's buttons under the text", async ({ page }) => {
  await size(page, 390);
  await open(page, { url: "/summaries", rows: ".candidate-item" });
  expect(await page.locator(".candidate-item").first().evaluate((e) => e.querySelector(".candidate-actions")!.getBoundingClientRect().top - e.querySelector(".candidate-body")!.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(0);
  // The small line breaks between its parts, so the longest has the text's whole width.
  await size(page, 320);
  expect(await page.locator(".candidate-meta").first().evaluate((e) => Math.max(...[...e.children].map((x) => x.getBoundingClientRect().width)) / e.clientWidth)).toBeGreaterThan(0.9);
  await size(page, 390);
  await shelf(page);
  await page.locator(".recent-item").first().waitFor();
  expect(await page.locator(".recent-item").first().evaluate((e) => {
    const at = (s: string) => e.querySelector(s)!.getBoundingClientRect(), title = at(".recent-item-title"), picture = at("img");
    return { beside: picture.right < title.left && picture.top < title.bottom, over: title.bottom <= at(".source-badge").top };
  })).toEqual({ beside: true, over: true });
  // The second has no picture.
  expect(await page.locator(".recent-item").nth(1).evaluate((e) => e.querySelector(".recent-item-title")!.getBoundingClientRect().bottom <= e.querySelector(".source-badge")!.getBoundingClientRect().top)).toBe(true);
});

test("Status: an event's text is a line of its own under when, what and whose", async ({ page }) => {
  await size(page, 390);
  await open(page, CASES[0]!);
  expect(await page.locator(".event").evaluateAll((els) => els.map((e) => {
    const text = e.querySelector(".event-main")!, { top, width } = text.getBoundingClientRect();
    return [[...e.children].every((x) => x === text || x.getBoundingClientRect().bottom <= top), width > e.clientWidth - 30];
  }).filter((e) => !e[0] || !e[1]))).toEqual([]);
});

test("Logs: a row holds the whole message, and an opened line does not say it again on a phone", async ({ page }) => {
  await open(page, { url: "/logs", rows: ".log-row" });
  const long = page.locator(".log-row", { hasText: "list was read" }), opened = page.locator(".log-detail.visible");
  await expect(long.locator(".msg-text")).toHaveText(MESSAGE);
  await long.click();
  await expect(opened.locator(".detail-message")).toBeVisible();
  await size(page, 390);
  expect(await unseen(page, "td.none")).toEqual([]);
  await expect(opened.locator("pre")).toContainText('"boats": 3');
  await expect(opened.locator(".detail-message")).toBeHidden();
  // The short one: a long line would be wide by itself.
  await page.locator(".log-row", { hasText: "Short" }).click();
  await expect(opened.locator("pre")).toContainText('"n": 1');
  for (const width of [320, 390, 900, 901, 1100]) {
    await size(page, width);
    const [line, list] = await page.evaluate(() => [".log-detail.visible > td", ".log-table"].map((s) => document.querySelector(s)!.getBoundingClientRect().width));
    expect(line, `as wide as the list at ${width} px`).toBe(list);
  }
  expect(await long.locator(".msg-text").evaluate((e) => e.clientWidth), "the room that is left").toBeGreaterThan(500);
});

test("every field has 16 px letters on a phone", async ({ page }) => {
  await size(page, 390);
  const small: string[] = [];
  let fields = 0;
  for (const c of CASES) {
    await open(page, c);
    const sizes = await page.locator('input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select').filter({ visible: true }).evaluateAll((els) => els.map((e) => [e.id || e.className, getComputedStyle(e).fontSize]));
    fields += sizes.length;
    small.push(...sizes.filter(([, letters]) => letters !== "16px").map((s) => `${c.url}: ${s.join(" ")}`));
  }
  expect(small).toEqual([]);
  expect(fields).toBeGreaterThan(25);
});

test("a field has its own size on a wide screen, and the chat's still grows with its text", async ({ page }) => {
  const fields: [string, string, string][] = [
    ["/search", "#searchInput", "15px"], ["/status#memsearch", ".ms-search-input", "15px"], ["/logs", "#searchInput", "13px"], ["/research", ".ask-input", "15px"], ["/chat", "#chatInput", "14px"],
    ["/summaries", ".capture-url-form input:not([type=checkbox])", "14px"], ["/summaries", ".submit-form textarea", "14px"], ["/summaries", ".submit-form-meta input >> nth=0", "14px"], ["/summaries", ".submit-form-meta input >> nth=1", "14px"],
  ];
  await size(page, 1100);
  for (const [url, selector, wide] of fields) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await expect(page.locator(selector), `${url} ${selector}`).toHaveCSS("font-size", wide);
  }
  await page.goto("/chat");
  await size(page, 390);
  const field = page.locator("#chatInput"), high = () => field.evaluate((e) => e.getBoundingClientRect().height);
  await field.evaluate((e: HTMLTextAreaElement) => { e.disabled = false; });
  const before = await high();
  await field.fill("one\ntwo\nthree");
  expect(await high()).toBeGreaterThan(before + 30);
});

test("the filters break between them and never inside a label, and none is wider than its row", async ({ page }) => {
  for (const [url, row, label] of [["/traces", ".filters", ".filter-check"], ["/logs", ".filters", ".auto-refresh, .filters label"], ["/search", ".filters", ".filter-label"], ["/status#memsearch", ".ms-filters", ".ms-filter-label"]] as const) {
    await open(page, { url, rows: `${row} select` });
    // A choice as long as a collection's or a bot's name can be.
    await page.locator(`${row} select`).evaluateAll((els) => els.forEach((e) => { const o = new Option("a rather long name of a harbour with many quays and boats", "long"); (e as HTMLSelectElement).add(o); o.selected = true; }));
    for (const width of [320, 390]) {
      await size(page, width);
      const faults = await page.evaluate(([row, label]) => {
        const box = document.querySelector(row!)!.getBoundingClientRect();
        const lines = (e: Element) => { const range = document.createRange(); range.selectNodeContents(e); return new Set([...range.getClientRects()].filter((r) => r.width > 20).map((r) => Math.round(r.top))).size; };
        return [
          ...[...document.querySelectorAll(label!)].filter((e) => e.checkVisibility() && lines(e) > 1).map((e) => `«${e.textContent!.trim()}» breaks`),
          ...[...document.querySelectorAll(`${row} select, ${row} input`)].filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > box.right + 0.5).map((e) => `${e.id} is wider than its row`),
        ];
      }, [row, label]);
      expect(faults, `${url} at ${width} px`).toEqual([]);
    }
  }
});

test("Benchmark on a phone: each choice has the form's width, and a step's name stands over its bar", async ({ page }) => {
  await size(page, 390);
  await open(page, { url: "/benchmark", rows: ".run-form" });
  const [form, ...choices] = await page.locator(".run-form, .run-form select").evaluateAll((els) => els.map((e) => e.clientWidth - Number.parseFloat(getComputedStyle(e).paddingLeft) * (e.tagName === "FORM" ? 2 : 0)));
  expect(choices.length).toBeGreaterThan(1);
  for (const wide of choices) expect(wide).toBeGreaterThan(form! - 4);
  await open(page, { url: "/benchmark/cells/live/t1", rows: ".lw-row" });
  expect(await cut(page, ".lw-label")).toEqual([]);
  expect(await page.locator(".lw-row").evaluateAll((els) => els.every((e) => e.querySelector(".lw-label")!.getBoundingClientRect().bottom <= e.querySelector(".lw-bar-track")!.getBoundingClientRect().top))).toBe(true);
  expect(await page.locator(".live-metrics").evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(" ").length), "numbers beside each other").toBeGreaterThan(1);
});

test("the live benchmark: a step's time stands beside its bar, not on it, and inside the card", async ({ page }) => {
  const at = (key: string, from: number, ms: number | null) => ({ id: key, parentId: key === "whole" ? null : "whole", name: key, kind: "span", status: "ok", startedAt: NOW - 754_000 + from, durationMs: ms, attributes: {} });
  const spans = [at("whole", 0, 754_000), at("first", 0, 300), at("middle", 300_000, 900), at("half", 1_000, 380_000), at("last", 752_500, 1_500), at("runs", 600_000, null)];
  await serve(page, { "/api/benchmark/cells/live/t1": { job: { traceId: "t1", status: "running", startedAt: NOW - 754_000, logs: [] }, spans } });
  await open(page, { url: "/benchmark/cells/live/t1", rows: ".lw-row" });
  for (const wider of [false, true]) {
    if (wider) await page.addStyleTag({ content: "* { font-family: Verdana, 'DejaVu Sans', sans-serif !important; }" });
    for (const width of [390, 1280]) {
      await size(page, width);
      const steps = await page.locator(".lw-row").evaluateAll((els) => els.map((e) => {
        const range = document.createRange(), bar = e.querySelector(".lw-bar")!.getBoundingClientRect(), card = e.closest(".live-waterfall")!.getBoundingClientRect(), row = e.getBoundingClientRect();
        range.selectNodeContents(e.querySelector(".lw-duration")!);
        const text = range.getBoundingClientRect(), gap = text.left - bar.right;
        return [range.toString(), gap >= 2 && gap <= 10 && text.top < bar.bottom && text.bottom > bar.top ? "beside" : `${Math.round(gap)} px from its bar`, text.right <= card.right && text.top >= row.top - 0.5 && text.bottom <= row.bottom + 0.5 ? "inside" : "outside"];
      }));
      expect(steps, `${width} px${wider ? ", wider letters" : ""}`).toEqual(["12m34s", "300ms", "900ms", "6m20s", "1.5s", "—"].map((time) => [time, "beside", "inside"]));
    }
  }
});

test("the filter buttons on Plans have small letters, and a chosen one is told apart", async ({ page }) => {
  await page.goto("/plans");
  await page.evaluate(() => document.querySelector(".pb")!.insertAdjacentHTML("beforeend", `<div id="probe"><button class="pb-chip" aria-pressed="false">a</button><button class="pb-chip" aria-pressed="true">b</button></div>`));
  const look = await page.locator("#probe button").evaluateAll((els) => els.map((e) => { const s = getComputedStyle(e); return { size: s.fontSize, weight: s.fontWeight, color: s.color }; }));
  expect(look.map((l) => [l.size, l.weight])).toEqual([["12px", "400"], ["12px", "600"]]);
  expect(look[0]!.color).not.toBe(look[1]!.color);
});

test("how long a search took moves nothing on a phone, also when it was slow", async ({ page }) => {
  await serve(page, { "/api/search/collections": { collections: [] } });
  await page.goto("/search");
  for (let width = 320; width <= 500; width += 10) {
    await size(page, width);
    const [quick, slow] = await page.evaluate(() => ["12ms", "12345ms"].map((ms) => { document.getElementById("searchTiming")!.textContent = ms; return document.querySelector(".filters")!.getBoundingClientRect().height; }));
    expect(slow, `${width} px`).toBe(quick);
  }
});
