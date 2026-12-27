/**
 * Every page fits a phone, and no detail goes: a row takes two lines instead.
 *
 * A check for width alone does not see a title squeezed to nothing, so the names
 * and titles are measured against the boxes that cut them, and what a row says
 * on a wide screen is looked for on a phone.
 *
 * On the shared server, with made-up answers and long values. The benchmark's
 * tables are not in `db/init.sql`, so its page is drawn here by its own function.
 */
import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

const NOW = Date.now();
const LONG_MODEL = "harbour-model-with-a-name-of-40-letters1"; // 40 letters
const TITLE = "The harbour's longest title: how a lighthouse, two cranes and a very patient ferry crew learned to share one narrow quay through a whole winter of storms, late boats and visitors who all wanted coffee too"; // 200 letters
const MESSAGE = `The harbour list was read again: ${"a line about boats and berths; ".repeat(9)}the end of the message`;

const trace = (n: number, more: object) => ({ traceId: `00000000-0000-4000-8000-00000000000${n}`, name: "chat", startedAt: NOW - n * 86_400_000, durationMs: 83_000, status: "ok", attributes: {}, ...more });
const TRACES = [
  trace(1, {
    name: "scheduler_tick", botName: "harbourmaster", username: "a.colleague.with.a.long.name", status: "ok", failure: { own: false, kind: "failed", steps: ["crane"] },
    attributes: { workUnits: ["watcher:harbour-highlights", "watcher:tide-tables", "goal_checkin", "one_more"], connector: "claude-sdk", model: LONG_MODEL, toolCount: 12, inputTokens: 48_200, outputTokens: 1_900 },
  }),
  trace(2, {}),
  trace(3, { botName: "capra", attributes: { quietSkips: 2, toolCount: 1 } }),
];
const span = (id: string, parentId: string | null, name: string, at: number, ms: number, attributes: object = {}) => ({ id, parentId, name, kind: parentId ? "span" : "root", status: "ok", startedAt: NOW + at, durationMs: ms, attributes });
const SPANS = [
  span("a", null, "scheduler_tick", 0, 83_000),
  span("b", "a", "watcher:harbour-highlights", 0, 83_000, { connector: "claude-sdk", model: LONG_MODEL }),
  span("c", "b", "search_boats (harbour)", 80_000, 20, { toolName: "search_boats", input: '{"query":"boats that came late to the harbour this week"}' }),
  span("d", "c", "index.fetch", 80_000, 10, { synthesized: true }),
  span("e", "b", "early_tool", 100, 900, { toolName: "early_tool", input: '{"query":"the first boat"}' }),
];
const LOGS = [
  { ts: new Date(NOW - 5000).toISOString(), level: "error", category: "harbour/berths/list", message: "Short", n: 1 },
  { ts: new Date(NOW).toISOString(), level: "warning", category: "harbour/berths/list", botName: "harbourmaster", message: MESSAGE, boats: 3 },
];
const recent = { kind: "scheduled_task", finishedAt: NOW - 3_600_000 };
const OVERVIEW = {
  upNext: [{ kind: "scheduled_task", name: "A weekly look at every boat that is late to the harbour", bot: "harbourmaster", nextRunAt: NOW + 80_000_000 }],
  recent: [
    { ...recent, name: "A finished look at every boat that is late to the harbour", bot: "harbourmaster", durationMs: 83_000, costUsd: 0.0123, inputTokens: 48_200, outputTokens: 1_900, model: LONG_MODEL, traceId: TRACES[0]!.traceId, status: "error" },
    { ...recent, name: "Bare" },
  ],
  estimates: {}, errors: [],
};
const DOCS = [
  { id: `ai/harbour/${TITLE}.md`, source: "youtube", date: "2026-09-02", url: "https://example.com/1", thumbnail_url: "https://example.com/frame.png" },
  { id: "ai/harbour/A second title that is far too long for one line of a phone.md", source: "x-article", date: "2026-09-01", url: "https://example.com/2" },
];
const CANDIDATE = { id: "1", source: "anthropic", kind: "blog", status: "new", score: 0.93, title: TITLE, url: "https://example.com/3", candidateSrc: "Harbour news, the long edition", why: "It is about boats.", createdAt: NOW - 7_200_000 };
const RUN = {
  requestId: "r1", botName: "harbourmaster", username: "harbour", userId: "viewer-1", kind: "chat", phase: "calling_claude", connectorLabel: "Claude SDK", model: "claude-opus-5-6", startedAt: NOW - 24_000,
  tools: [
    { name: "list", displayName: "list_boats", input: '{"query":"every boat in the harbour in the last week of the year"}', startedAt: NOW - 22_000, endedAt: NOW - 19_000, durationMs: 3_000 },
    { name: "ask", displayName: "research_boats", input: '{"question":"which cranes nest by the old lighthouse, and since when"}', startedAt: NOW - 18_000 },
  ],
};

let benchmark: Record<string, string>;
test.beforeAll(() => {
  // By bun, as the server does: this file runs under node.
  const row = { id: "r1", issueKey: "HARBOUR-1234", status: "done", hitRate: 0.5, highlightedRate: 0.5, foundCount: 2, partialCount: 1, missingCount: 3, highlightedTotal: 4, highlightedFound: 2, outputTokens: 12_345, wallclockMs: 83_000, startedAt: NOW, treatment: null, modelSnapshotId: LONG_MODEL };
  const list = [[row], [{ issueKey: "HARBOUR-1234", title: TITLE }], [{ path: "/x", label: `${LONG_MODEL}-${LONG_MODEL}` }]];
  const evals = [{ id: "e1", status: "done", startedAt: NOW, targetFilter: null, queryCount: 12, metrics: null }];
  benchmark = JSON.parse(execFileSync("bun", ["--no-env-file", "-e", `
    const { renderBenchmarkListPage } = await import("./src/dashboard/views/benchmark/list-page.ts");
    const { renderRetrievalListPage } = await import("./src/dashboard/views/benchmark/retrieval-list-page.ts");
    process.stdout.write(JSON.stringify({ "/benchmark": await renderBenchmarkListPage(...${JSON.stringify(list)}), "/benchmark/retrieval": renderRetrievalListPage(${JSON.stringify(evals)}) }));
  `], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", maxBuffer: 20_000_000 }));
});

test.beforeEach(async ({ page }) => {
  const answer = (url: string, json: object) => page.route(url, (r) => r.fulfill({ json }));
  await answer("**/api/traces?*", { traces: TRACES });
  await answer("**/api/traces/*", { spans: SPANS });
  await answer("**/api/logs/dates", { dates: ["2026-09-02"] });
  await answer("**/api/logs?*", { entries: LOGS });
  await answer("**/api/agents/overview*", OVERVIEW);
  await answer("**/api/summaries/documents*", { documents: DOCS });
  await answer("**/api/anthropic/candidates", { candidates: [CANDIDATE], authorTiers: null });
  await answer("**/api/search/health", { status: "ok" });
  await answer("**/api/search/collections", { collections: [{ name: `a-collection-with-${LONG_MODEL}`, document_count: 3, chunk_count: 3, embedding_count: 3 }] });
  await page.route("https://example.com/**", (r) => r.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }));
  for (const url of ["/benchmark", "/benchmark/retrieval"]) await page.route((u) => u.pathname === url, (r) => r.fulfill({ contentType: "text/html", body: benchmark[url]! }));
});

const size = (page: Page, width: number) => page.setViewportSize({ width, height: 844 });
/** How far the page can be pushed sideways. */
const over = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const shelf = async (page: Page) => page.locator('.section-tab[data-tab="shelf"]').click();

/** What a row says, by element: its text, «-» and nothing left out. */
const said = (page: Page, row: string, part: string) => page.locator(row).evaluateAll((rows, part) => rows.map((r) => [...r.querySelectorAll<HTMLElement>(part)].map((c) => c.innerText.replace(/\s+/g, " ").trim()).filter((t) => t !== "" && t !== "-")), part);

/** The texts of which something is outside the boxes around them, or that stand in a column too narrow to read. */
function cut(page: Page, selector: string): Promise<string[]> {
  return page.locator(selector).evaluateAll((els) => {
    if (!els.length) return ["nothing there"];
    return (els as HTMLElement[]).flatMap((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      const text = range.getBoundingClientRect(), name = `«${e.textContent!.trim().slice(0, 30)}»`;
      if (text.width < 1) return [`${name} is not seen`];
      const box = { left: 0, right: document.documentElement.clientWidth, top: -Infinity, bottom: Infinity };
      for (let x: Element | null = e; x && x !== document.documentElement; x = x.parentElement) {
        const s = getComputedStyle(x), r = x.getBoundingClientRect();
        if (s.overflowX !== "visible") { box.left = Math.max(box.left, r.left); box.right = Math.min(box.right, r.right); }
        if (s.overflowY === "hidden") { box.top = Math.max(box.top, r.top); box.bottom = Math.min(box.bottom, r.bottom); }
      }
      const shown = Math.min(text.right, box.right) - Math.max(text.left, box.left);
      if (shown < text.width - 1.5) return [`${name}: ${Math.round(shown)} of ${Math.round(text.width)} px`];
      if (text.top < box.top - 2 || text.bottom > box.bottom + 2) return [`${name} is cut below`];
      const letters = range.toString().trim().length, lines = text.height / Number.parseFloat(getComputedStyle(e).fontSize) / 1.2;
      return letters > 20 && letters / lines < 7 ? [`${name}: ${Math.round(lines)} lines for ${letters} letters`] : [];
    });
  });
}

/** Each page, what its content begins with, and where that stands over 700 px (null: not asked). */
const PAGES: [string, string, number | null, ((page: Page) => Promise<unknown>)?][] = [
  ["/status#overview", "#overviewTiles", 24],
  ["/status#slack", "body", null], // its panel waits for numbers
  ...["users", "memories-goals", "schedules-watchers", "connectors", "memsearch"].map((t): [string, string, number] => [`/status#${t}`, `[data-section="${t}"] > *`, 24]),
  ["/agents", ".pghdr", 28], ["/traces", ".pghdr", 24], ["/logs", ".pghdr", 24], ["/models", ".pghdr", 28], ["/indexing", ".pghdr", 28], ["/search", ".pghdr", 24],
  ["/summaries", ".sum-page-head", 24], ["/summaries", "#shelfSection", 24, shelf], ["/summaries/prompts", ".page-content > *", 24], ["/research", ".page-content > *", 24],
  ["/summaries/discover", ".dsc-page > *", null], ["/plans", ".pb h1", 24], ["/answer-checks", ".ac-page > *", 20], ["/serena", ".page-header", 24],
  ["/wiki/gardener", ".gard-head", 24], ["/jira", ".ja h1", 24], ["/search/slides", ".slides > *", null],
  ["/benchmark", ".run-form", 24], ["/benchmark/retrieval", ".page-header", 24], ["/mcp-debug", ".left-panel > *", null], ["/", "body", null], ["/graph", "body", null],
];

test("no page is wider than the screen, and up to 700 px its content begins 16 px from the edge", async ({ page }) => {
  for (const [url, first, wide, then] of PAGES) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await then?.(page);
    if (url === "/traces") await expect(page.locator("tr[data-trace]")).toHaveCount(3);
    if (url === "/logs") await expect(page.locator(".log-row")).toHaveCount(2);
    if (url === "/agents") await expect(page.locator(".rf-row")).toHaveCount(2);
    for (const width of [320, 390, 700, 701, 900, 901, 1100]) {
      await size(page, width);
      expect.soft(await over(page), `${url} at ${width} px`).toBe(0);
      const left = first === "body" ? null : width <= 700 ? 16 : width === 701 ? wide : null;
      if (left !== null) expect.soft(await page.locator(first).first().evaluate((e) => e.getBoundingClientRect().left), `${url} at ${width} px: the margin`).toBe(left);
    }
  }
});

test("no name and no title is squeezed or cut", async ({ page }) => {
  const see = async (selector: string, widths = [320, 390, 700]) => {
    for (const width of widths) {
      await size(page, width);
      expect.soft(await cut(page, selector), `${selector} at ${width} px`).toEqual([]);
    }
  };
  await page.goto("/traces");
  await see("tr[data-trace] > td:not(.none) > *", [320, 390, 700, 900, 901]);
  await page.goto("/logs");
  await see(".log-row > td:not(.none)", [320, 390, 700, 900]);
  await page.goto("/agents");
  await see(".rf-name", [320, 390, 700, 900]);
  await see(".un-name, .un-bot");
  await page.goto("/summaries");
  await see(".candidate-title a, .candidate-why, .candidate-meta > *");
  await size(page, 390);
  const below = await page.locator(".candidate-item").evaluate((e) => e.querySelector(".candidate-actions")!.getBoundingClientRect().top - e.querySelector(".candidate-body")!.getBoundingClientRect().bottom);
  expect(below, "the buttons stand under the text").toBeGreaterThanOrEqual(0);
  await shelf(page);
  await see(".recent-item-title");
  const place = await page.locator(".recent-item").first().evaluate((e) => {
    const at = (s: string) => e.querySelector(s)!.getBoundingClientRect();
    return { besidePicture: at("img").right < at(".recent-item-title").left && at("img").top < at(".recent-item-title").bottom, over: at(".recent-item-title").bottom <= at(".source-badge").top };
  });
  expect(place).toEqual({ besidePicture: true, over: true });
});

test("a row says on a phone all it says on a wide screen", async ({ page }) => {
  for (const [url, row, part, parts] of [["/traces", "tr[data-trace]", "td", 9], ["/logs", ".log-row", "td", 5], ["/agents", ".rf-row", ":scope > *", 7]] as const) {
    await page.goto(url);
    await size(page, 1100);
    await expect(page.locator(row).first()).toBeVisible();
    const wide = await said(page, row, part);
    expect(Math.max(...wide.map((r) => r.length)), `${url}: a row with every value`).toBe(parts);
    await size(page, 390);
    const phone = await said(page, row, part);
    for (const [i, values] of wide.entries()) for (const value of values) expect(phone[i]!.join(" | "), `${url}, row ${i}`).toContain(value);
    expect(await cut(page, `${row} > :not(.none):not(:empty)`), url).toEqual([]);
    if (url === "/logs") await expect(page.locator(".msg-text").filter({ hasText: "list was read" }), "the whole message").toHaveText(MESSAGE);
  }
  await page.goto("/traces");
  await expect(page.locator(".badge-tools")).toHaveText(["12 tools", "1 tool"], { useInnerText: true });
  const ends = await page.locator("tr[data-trace]").evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().right - r.children[6]!.getBoundingClientRect().right));
  expect(ends, "how it went, at the right end").toEqual([8, 8, 8]);
});

test("an opened run on a phone: names, bars and times are seen, and a tap on a step opens it", async ({ page }) => {
  await size(page, 390);
  await page.goto("/traces");
  await page.locator("tr[data-trace]").first().click();
  const steps = page.locator(".waterfall-row");
  await expect(steps).toHaveCount(4);
  expect(await cut(page, ".waterfall-duration, .waterfall-input")).toEqual([]);
  const rows = await steps.evaluateAll((els) => els.map((e) => {
    const at = (s: string) => e.querySelector(s)!.getBoundingClientRect(), box = e.closest(".waterfall-container")!.getBoundingClientRect();
    return at(".waterfall-label").height > 10 && at(".waterfall-label").bottom <= at(".waterfall-bar").top && at(".waterfall-bar").width > 0 && at(".waterfall-duration").right < box.right;
  }));
  expect(rows).toEqual([true, true, true, true]);
  // Two letters in: a place that is neither the bar nor its time.
  await steps.nth(1).locator(".waterfall-label").click({ position: { x: 40, y: 6 } });
  await expect(page.locator("#spanDetailsTitle")).toContainText("watcher:harbour-highlights");
  await page.evaluate(() => document.getElementById("spanDetails")!.classList.remove("visible"));
  await page.locator(".waterfall-toggle[data-toggle-id]").click();
  await expect(steps).toHaveCount(5);
  await expect(page.locator("#spanDetails")).toBeHidden();
  for (const width of [320, 700, 701, 900, 901, 1100, 1440]) {
    await size(page, width);
    expect(await over(page), `an opened run at ${width} px`).toBe(0);
    expect(await cut(page, ".waterfall-duration"), `${width} px`).toEqual([]);
    const [box, list] = await page.evaluate(() => [".waterfall-container", ".trace-table"].map((s) => document.querySelector(s)!.getBoundingClientRect().width));
    expect(box, `as wide as the list at ${width} px`).toBe(list);
  }
  expect(await cut(page, ".waterfall-input"), "what a tool was asked, on a wide screen").toEqual([]);
});

test("an opened line of the log is as wide as the list, at every width", async ({ page }) => {
  await size(page, 390);
  await page.goto("/logs");
  // The short one: a long line would be wide by itself.
  await page.locator(".log-row", { hasText: "Short" }).click();
  await expect(page.locator(".log-detail.visible pre")).toContainText('"n": 1');
  for (const width of [320, 390, 900, 901, 1100]) {
    await size(page, width);
    expect(await over(page), `${width} px`).toBe(0);
    const [line, list] = await page.evaluate(() => [".log-detail.visible > td", ".log-table"].map((s) => document.querySelector(s)!.getBoundingClientRect().width));
    expect(line, `${width} px`).toBe(list);
  }
});

test("MCP Debug: what is chosen stands under the list and has the screen's width", async ({ page }) => {
  await size(page, 390);
  await page.goto("/mcp-debug");
  await page.evaluate(`connectedServers = { harbour: { tools: Array.from({ length: 40 }, (_, i) => ({ name: "tool_" + i, description: "Lists every boat", inputSchema: {} })) } }; activeServer = "harbour"; renderTools();`);
  await page.locator(".tool-item").first().click();
  const seen = await page.evaluate(() => {
    const [list, chosen] = [".left-panel", ".right-panel"].map((s) => document.querySelector(s)!.getBoundingClientRect());
    return { under: chosen!.top >= list!.bottom, width: chosen!.width, high: list!.height <= innerHeight * 0.45 + 1 };
  });
  expect(seen).toEqual({ under: true, width: 390, high: true });
});

test("a field has 16 px letters on a phone and its own size on a wide screen", async ({ page }) => {
  const fields: [string, string, string][] = [
    ["/search", "#searchInput", "15px"], ["/status#memsearch", ".ms-search-input", "15px"], ["/logs", "#searchInput", "13px"], ["/research", ".ask-input", "15px"], ["/chat", "#chatInput", "14px"],
    ["/summaries", ".capture-url-form input:not([type=checkbox])", "14px"], ["/summaries", ".submit-form textarea", "14px"], ["/summaries", ".submit-form-meta input >> nth=0", "14px"], ["/summaries", ".submit-form-meta input >> nth=1", "14px"],
  ];
  for (const [url, selector, wide] of fields) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    for (const [width, letters] of [[390, "16px"], [1100, wide]] as const) {
      await size(page, width);
      await expect(page.locator(selector), `${url} ${selector} at ${width} px`).toHaveCSS("font-size", letters);
    }
  }
  // The chat's field still grows with its text.
  await page.goto("/chat");
  await size(page, 390);
  const field = page.locator("#chatInput"), high = () => field.evaluate((e) => e.getBoundingClientRect().height);
  await field.evaluate((e: HTMLTextAreaElement) => { e.disabled = false; });
  const before = await high();
  await field.fill("one\ntwo\nthree");
  expect(await high()).toBeGreaterThan(before + 30);
});

test("the filter buttons on Plans have small letters, and a chosen one is told apart", async ({ page }) => {
  await page.goto("/plans");
  await page.evaluate(() => document.querySelector(".pb")!.insertAdjacentHTML("beforeend", `<div id="probe"><button class="pb-chip" aria-pressed="false">a</button><button class="pb-chip" aria-pressed="true">b</button></div>`));
  const look = await page.locator("#probe button").evaluateAll((els) => els.map((e) => { const s = getComputedStyle(e); return { size: s.fontSize, weight: s.fontWeight, color: s.color }; }));
  expect(look.map((l) => [l.size, l.weight])).toEqual([["12px", "400"], ["12px", "600"]]);
  expect(look[0]!.color).not.toBe(look[1]!.color);
});

for (const where of ["/status", "/chat"]) {
  test(`a request that runs, on ${where}: each step's time and what it was asked are seen`, async ({ page }) => {
    await page.route("**/chat/bots", (r) => r.fulfill({ json: { bots: [{ name: "harbourmaster", showWaterfall: true }], connectors: [] } }));
    await page.route("**/api/users*", (r) => r.fulfill({ json: { users: [{ userId: "viewer-1", username: "harbour", platform: "web" }] } }));
    await page.route("**/chat/bot-preferences/**", (r) => r.fulfill({ json: { userId: null } }));
    await page.route("**/chat/events*", (r) => r.fulfill({ contentType: "text/event-stream", body: `event: request_progress\ndata: ${JSON.stringify(RUN)}\n\n` }));
    await page.goto(where);
    // The dashboard's stream is shared between tabs, so the frame is handed to the page's own function there,
    // which then hears no more: the server's own «nothing runs» would close the panel.
    if (where === "/status") await page.evaluate((run) => {
      const w = window as unknown as { updateRequestProgress: (r: object) => void };
      w.updateRequestProgress(run);
      w.updateRequestProgress = () => {};
    }, RUN);
    const steps = page.locator(".rp-wf-row");
    await expect(steps).toHaveCount(2);
    for (const width of [390, 1440]) {
      await size(page, width);
      // The panel opens over a third of a second.
      await expect.poll(() => cut(page, ".rp-wf-dur, .rp-wf-label"), { message: `${width} px` }).toEqual([]);
      const asked = await steps.locator(".rp-wf-input").evaluateAll((els) => els.map((e) => {
        const row = e.closest(".rp-wf-row")!, at = (s: string) => row.querySelector(s)!.getBoundingClientRect(), r = e.getBoundingClientRect(), bar = at(".rp-wf-track");
        return { room: r.width > 100, clear: r.right <= bar.left || r.bottom <= bar.top, whole: (e as HTMLElement).title };
      }));
      expect(asked, `${width} px`).toEqual(["every boat in the harbour in the last week of the year", "which cranes nest by the old lighthouse, and since when"].map((whole) => ({ room: true, clear: true, whole })));
      if (width === 390) expect(await steps.evaluateAll((els) => els.every((e) => e.querySelector(".rp-wf-what")!.getBoundingClientRect().bottom <= e.querySelector(".rp-wf-track")!.getBoundingClientRect().top)), "the name over its bar").toBe(true);
    }
  });
}

test("how long a search took moves nothing on a phone, also when it was slow", async ({ page }) => {
  await page.route("**/api/search/collections", (r) => r.fulfill({ json: { collections: [] } }));
  await page.goto("/search");
  for (let width = 320; width <= 500; width += 10) {
    await size(page, width);
    const [quick, slow] = await page.evaluate(() => ["12ms", "12345ms"].map((ms) => { document.getElementById("searchTiming")!.textContent = ms; return document.querySelector(".filters")!.getBoundingClientRect().height; }));
    expect(slow, `${width} px`).toBe(quick);
  }
});
