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
import { expect, test, type Page } from "@playwright/test";
import { MESSAGE, WORDS, cut, drawnPages, events, finished, id, kinds, missing, over, serve, shelf, size, step, words } from "./phone-fixture.ts";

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
const section = (name: string, kinds: number, rows: string): Case => ({ url: `/status#${name}`, kinds, rows: `[data-section="${name}"] ${rows}`, margin: [24, `[data-section="${name}"] > *`] });
const CASES: Case[] = [
  { url: "/status#overview", kinds: 36, rows: ".event-timing", margin: [24, "#overviewTiles", ".home-card"], then: events },
  { url: "/status#slack", kinds: 13, rows: ".slack-user-item" },
  section("users", 20, ".md-row"), section("memories-goals", 19, ".md-row >> nth=1"), section("schedules-watchers", 19, ".md-row >> nth=1"),
  section("connectors", 16, ".connector-card"), section("memsearch", 17, ".ms-filters select"),
  { url: "/agents", kinds: 33, rows: ".rf-row", margin: [28, ".pghdr", ".rf-card"] },
  { url: "/traces", kinds: 27, rows: "tr[data-trace]", margin: [24, ".pghdr", ".filters > *", ".trace-table"], elsewhere: TABLE },
  { url: "/traces (an opened run)", kinds: 48, rows: "#spanDetailsJson .tdr-chip", then: opened, elsewhere: TABLE },
  { url: "/logs", kinds: 19, rows: ".log-row", margin: [24, ".pghdr", ".filters > *", ".log-table"], elsewhere: TABLE },
  { url: "/logs (an opened line)", kinds: 21, rows: ".log-detail.visible pre", then: (page) => page.locator(".log-row", { hasText: "Short" }).click(), elsewhere: { box: `${TABLE.box}, .detail-message` } }, // The row above says it whole.
  { url: "/models", kinds: 40, rows: "#usageBody .lc-row", margin: [28, ".pghdr", ".section"] },
  { url: "/indexing", kinds: 19, rows: ".idx-row", margin: [28, ".pghdr"] },
  { url: "/search?q=tide", kinds: 22, rows: ".result-card", margin: [24, ".pghdr", ".search-switch-row > *", ".error-banner", ".search-input-row", ".filters > *", ".result-card"], then: banner },
  { url: "/search/slides", kinds: 12, rows: ".card", margin: [16, ".slides > *"] },
  // Over 700 px an address with no place to break pushes it still.
  { url: "/search/document/harbour/Breaks.md", kinds: 7, rows: ".doc-content table", margin: [24, ".doc-header > *", ".doc-content > *"] },
  { url: "/summaries", kinds: 27, rows: ".candidate-item", margin: [24, ".sum-page-head"] },
  { url: "/summaries (the shelf)", kinds: 24, rows: ".recent-item", margin: [24, "#shelfSection", ".recent-item"], then: shelf },
  { url: "/summaries/prompts", kinds: 13, rows: ".page-content td", margin: [24, ".page-content > *"] },
  { url: "/summaries/discover", kinds: 18, rows: ".dsc-title", margin: [16, ".dsc-page > *"] },
  { url: "/research", kinds: 7, rows: ".ask-input", margin: [24, ".page-content > *"] },
  { url: "/plans", kinds: 27, rows: ".pb-chip", margin: [24, ".pb h1"] },
  { url: "/answer-checks", kinds: 13, rows: ".ac-red", margin: [20, ".ac-page > *"] },
  { url: "/serena", kinds: 13, rows: ".instance-card", margin: [24, ".page-header"] },
  { url: "/wiki/gardener", kinds: 28, rows: ".gard-card", margin: [24, ".gard-head", ".gard-sub"], then: head },
  { url: "/wiki/issues", kinds: 22, rows: "#boardKeylessWrap td", margin: [24, ".board-wrap > *"] },
  { url: "/jira", kinds: 10, rows: ".ja-row", margin: [24, ".ja h1"] },
  { url: "/jira?draft=d1", kinds: 19, rows: ".ja-preview table", margin: [24, ".ja > *"] },
  { url: "/benchmark", kinds: 14, rows: ".runs-table td", margin: [24, ".run-form", ".runs-scroll"] },
  { url: "/benchmark/retrieval", kinds: 6, rows: ".runs-table td", margin: [24, ".page-header", ".runs-scroll"] },
  { url: "/benchmark/runs/r1", kinds: 25, rows: ".rejudge-children td", margin: [24, ".bench-container > *"] },
  { url: "/benchmark/cells/live/t1", kinds: 11, rows: ".lw-row", margin: [24, ".bench-container > *"] },
  { url: "/mcp-debug", kinds: 17, rows: ".mcp-layout", margin: [344, ".right-panel > *"], then: tools },
  { url: "/", kinds: 24, rows: ".day-follows li" }, { url: "/graph", kinds: 12, rows: ".cat-chip" },
  { url: "/chat", kinds: 4, rows: "#chatInput", elsewhere: { box: ".sim-sidebar, .sim-inspector", at: "#threadsBtn, #sideBtn" } },
];
async function open(page: Page, { url, rows, then }: Pick<Case, "url" | "rows" | "then">): Promise<void> {
  await page.goto(url.split(" ")[0]!, { waitUntil: "domcontentloaded" });
  await then?.(page);
  await page.locator(rows).first().waitFor();
}

for (const c of CASES) {
  test(`${c.url} fits, up to 700 px its content begins 16 px from the edge, and nothing seen on a wide screen is gone`, async ({ page }) => {
    const { box, at } = c.elsewhere ?? {}, wide = () => size(page, 1280).then(() => kinds(page, box));
    await size(page, 1280);
    await open(page, c);
    await expect.poll(async () => Object.keys(await wide()).length, { message: "kinds of text and control at 1280 px" }).toBeGreaterThanOrEqual(c.kinds);
    const before = await wide(), faults: string[] = [], seen: [number, Record<string, number>][] = [];
    for (const width of [320, 390, 650, 700, 701, 900, 901, 1001, 1100]) {
      await size(page, width);
      const pushed = await over(page);
      if (pushed) faults.push(`${width} px: ${pushed} px too wide`);
      const [own, ...parts] = c.margin ?? [0];
      if (width <= 701) for (const part of parts) {
        const left = await page.locator(part).filter({ visible: true }).first().evaluate((e) => e.getBoundingClientRect().left);
        if (left !== (width <= 700 ? 16 : own)) faults.push(`${width} px: ${part} begins at ${left}`);
      }
      if (width <= 900) seen.push([width, await kinds(page, box)]);
      if (at && width === 390) await expect(page.locator(at).filter({ visible: true }), "the way to what a phone has elsewhere").toHaveCount(at.split(",").length);
    }
    // What has gone on a wide screen too was the page's own doing: a word that it loads, a run that ended.
    const after = await wide();
    for (const [width, there] of seen) for (const kind in before) {
      const all = Math.min(before[kind]!, after[kind] ?? 0), left = there[kind] ?? 0;
      if (left < all) faults.push(`${width} px: ${all - left} of ${all} ${kind} are gone`);
    }
    expect(faults).toEqual([]);
  });
}

/** Where such a word may break. */
const WORD_IN: Record<string, string> = {
  "tr[data-trace]": ".badge, .backend-model, .long", ".log-row": ".badge, .msg-text", ".rf-row": ".rf-name", ".un-row": ".un-name", ".candidate-item": ".candidate-title a, .candidate-why, .candidate-meta > *", ".recent-item": ".recent-item-title, .category-badge",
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
];
for (const [url, selector, widths, then] of NAMES) {
  test(`${url}: ${selector} is neither squeezed nor cut`, async ({ page }) => {
    await open(page, { url, rows: selector, then });
    for (const width of widths) {
      await size(page, width);
      expect.soft(await cut(page, selector), `${width} px`).toEqual([]);
    }
  });
}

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
  const least = async (width: number) => {
    await size(page, width);
    return page.locator(".trace-table").evaluate((e: HTMLElement) => { e.style.width = "0"; const least = e.offsetWidth; e.style.width = ""; return least; });
  };
  expect(await least(1101) - await least(1001)).toBeGreaterThanOrEqual(100);
});

test("Traces: a bare number says what it counts, and how it went stands at the right end beside the name", async ({ page }) => {
  await size(page, 390);
  await open(page, { url: "/traces", rows: "tr[data-trace]" });
  await expect(page.locator(".badge-tools")).toHaveText(["12 tools", "1 tool"], { useInnerText: true });
  await expect(page.locator(".tokens").first()).toHaveText("48.2k in / 1.9k out", { useInnerText: true });
  await expect(page.locator("td.none").filter({ visible: true }), "what is «-»").toHaveCount(0);
  const rows = await page.locator("tr[data-trace]").evaluateAll((els) => els.map((r) => {
    const top = (i: number) => { const range = document.createRange(), cell = (r as HTMLTableRowElement).cells[i]!; range.selectNodeContents(cell.querySelector(".badge") ?? cell); return range.getClientRects()[0]!.top; };
    const at = (i: number) => (r as HTMLTableRowElement).cells[i]!.getBoundingClientRect();
    return { end: r.getBoundingClientRect().right - at(6).right, first: Math.abs(top(0) - top(1)) < 4 && Math.abs(top(6) - top(1)) < 4, under: at(2).height === 0 || at(2).top >= at(1).bottom };
  }));
  // The third says «ok» and «failed step», for which its first line has no room.
  const right = { end: 8, first: true, under: true };
  expect(rows).toEqual([right, right, { ...right, first: false }]);
  await size(page, 901);
  await expect(page.locator(".badge-tools").first(), "under a head").toHaveText("12", { useInnerText: true });
});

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
  await expect(page.locator(".log-row > td.none")).toBeHidden();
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
