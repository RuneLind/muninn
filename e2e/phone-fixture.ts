/**
 * Made-up rows as long as real ones, and what `pages-fit-a-phone.spec.ts` and
 * `phone-what-opens.spec.ts` measure them with. No spec of its own.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

export const NOW = Date.now();
export const LONG_MODEL = "harbour-model-with-a-name-of-40-letters1";
export const LONG_TOOL = "a_tool_with_a_name_of_fifty_six_letters_in_all_x (harbour)";
/** No place to break. */
export const WORD = "averyveryverylongnamewithoutanyplacetobreakitatallinthewholeofit_seven";
export const ADDRESS = `/srv/harbour/${"boats_and_cranes_".repeat(6)}list.md`;
const TITLE = "The harbour's longest title: how a lighthouse, two cranes and a very patient ferry crew learned to share one narrow quay through a whole winter of storms, late boats and visitors who all wanted coffee too";
export const MESSAGE = `The harbour list was read again: ${"a line about boats and berths; ".repeat(9)}the end of the message`;
const ERROR = `The crane did not answer: ${"it was asked again and it was silent. ".repeat(10)}`;

export const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const trace = (n: number, more: object) => ({ traceId: id(n), name: "chat", startedAt: NOW - n * 86_400_000, durationMs: 83_000, status: "ok", attributes: {}, ...more });
const TRACES = [
  trace(1, {
    name: "scheduler_tick", botName: "harbourmaster", username: "a.colleague.with.a.long.name",
    attributes: { workUnits: ["watcher:harbour-highlights", "watcher:tide-tables", "goal_checkin", "one_more"], connector: "claude-sdk", model: LONG_MODEL, toolCount: 12, inputTokens: 48_200, outputTokens: 1_900 },
  }),
  trace(2, {}),
  trace(3, { botName: "capra", failure: { own: false, kind: "failed", steps: ["crane"] }, attributes: { quietSkips: 2, toolCount: 1 } }),
];
const span = (key: string, parentId: string | null, name: string, at: number, ms: number, attributes: object = {}) => ({ id: key, parentId, name, kind: parentId ? "span" : "root", status: "ok", startedAt: NOW + at, durationMs: ms, attributes });
const tool = (key: string, name: string, at: number, ms: number, input: object, more: object = {}) => span(key, "b", name, at, ms, { toolName: name, input: JSON.stringify(input), ...more });
const asked = (query: string) => ({ query });
/** The first run: tools of every place in the run. The second: twenty in a row. */
const SPANS: Record<string, object[]> = {
  [id(1)]: [
    span("a", null, "scheduler_tick", 0, 100_000),
    span("b", "a", "watcher:harbour-highlights", 0, 100_000, { connector: "claude-sdk", model: LONG_MODEL }),
    tool("whole", "whole_tool", 0, 100_000, asked("the tool that takes the whole run was asked about cranes")),
    tool("early", "early_tool", 100, 900, asked("the first boat of the week and who was on it")),
    tool("search", "search_boats", 40_000, 20_000, asked("boats that came late to the harbour this week"), {
      searchTrace: { schemaVersion: 1, query: { text: "late boats" }, collections: [{ name: "harbour", candidates: ["Tern", "Auk", "Gull"].map((docTitle, i) => ({ docTitle, documentId: docTitle, kept: true, stages: Object.fromEntries(["faiss", "bm25", "rrf", "ce", "final"].map((s) => [s, { rank: i + 1, score: 0.5 }])) })) }] },
    }),
    span("stage", "search", "index.fetch", 41_000, 10, { synthesized: true }),
    tool("wide", LONG_TOOL, 30_000, 42_000, asked("cranes that nest by the old lighthouse, and since when")),
    tool("late", "yggdrasil-read_source", 99_000, 1_000, { repo: "harbour", path: ADDRESS }),
  ],
  [id(2)]: [
    span("a", null, "chat", 0, 60_000), span("b", "a", "claude", 0, 60_000),
    ...Array.from({ length: 20 }, (_, i) => tool(`t${i + 1}`, `tool_${i + 1}`, i * 2_900, 2_000, asked(`the boat with number ${i + 1}`))),
  ],
};
const LOGS = [
  { ts: new Date(NOW - 5000).toISOString(), level: "error", category: "harbour/berths/list", message: "Short", n: 1 },
  { ts: new Date(NOW).toISOString(), level: "warning", category: "harbour/berths/list", botName: "harbourmaster", message: MESSAGE, boats: 3 },
];
const recent = { kind: "scheduled_task", finishedAt: NOW - 3_600_000 };
const next = { kind: "scheduled_task", bot: "harbour" };
const OVERVIEW = {
  upNext: [
    { ...next, name: "Tide tables", kind: "watcher", nextRunAt: NOW + 600_000 },
    { ...next, name: "Boats that are late at all", kind: "goal_reminder", bot: "capra", nextRunAt: NOW + 44_000_000 },
    { ...next, name: "watcher:harbour-hilights", kind: "watcher", nextRunAt: NOW + 80_000_000 },
    { ...next, name: "A weekly look at every boat that is late to the harbour", nextRunAt: NOW + 81_000_000 },
  ],
  recent: [
    { ...recent, name: "A finished look at every boat that is late to the harbour", bot: "harbourmaster", durationMs: 83_000, costUsd: 0.0123, inputTokens: 48_200, outputTokens: 1_900, model: LONG_MODEL, traceId: id(1), status: "error" },
    { ...recent, name: "Bare" },
  ],
  estimates: {}, errors: [],
};
const DOCS = [
  { id: `ai/harbour/${TITLE}.md`, source: "youtube", date: "2026-09-02", url: "https://example.com/1", thumbnail_url: "https://example.com/frame.png" },
  { id: "ai/harbour/A second title that is far too long for one line of a phone.md", source: "x-article", date: "2026-09-01", url: "https://example.com/2" },
];
const candidate = { source: "anthropic", kind: "blog", status: "new", score: 0.93, title: TITLE, url: "https://example.com/3", candidateSrc: "Harbour news, the long edition for the whole coast", why: "It is about boats.", createdAt: NOW - 7_200_000 };
const CANDIDATES = [{ ...candidate, id: "1", source: "x", kind: "x-link", metadata: { postUrl: "https://example.com/post" } }, { ...candidate, id: "2", status: "summarized", docId: DOCS[0]!.id }];
const USAGE = { configured: true, reachable: true, baseUrl: "http://127.0.0.1:9", rows: [{ label: "What the boats burned", value: "$1,234.56 of $2,000.00", note: "over the last seven days", caveat: "one boat is not counted" }], errors: [] };
const MARKDOWN = `## Boats of the harbour

The list is at https://example.com/${"boats_and_cranes_".repeat(5)}list.html and \`${ADDRESS}\` has the rest.

| Boat | From | What it carried | When | Who |
|---|---|---|---|---|
| Tern | \`north_harbour_of_the_old_town\` | Salt, rope and four crates of lamps | 2026-12-27 | The crew of the ferry |

One more line.
`;
const KINDS = ["boats", "cranes", "ropes", "tides", "maps", "lamps", "winds", "ferries", "berths", "buoys", "nets"];
const GRAPH = { nodes: KINDS.map((k, i) => ({ id: `d${i}`, title: `A page about ${k}`, category: `harbour/${k}`, community: i % 3 })), edges: [{ source: "d0", target: "d1", similarity: 0.8 }], communities: [], stats: {} };
const TOOLS = Array.from({ length: 40 }, (_, i) => ({ name: `list_boats_${i}`, description: "Lists every boat", inputSchema: { type: "object", properties: { quay: { type: "string" }, only: { type: "string", enum: ["late", "early"] }, more: { type: "object" } } } }));
const LIVE_RUN = {
  job: { traceId: "t1", status: "running", startedAt: NOW - 60_000, logs: [] },
  spans: [span("a", null, "analysis", -50_000, 40_000), span("b", "a", `mcp__${LONG_TOOL}`, -40_000, 12_000, { toolName: "x" })],
};

const ANSWERS: Record<string, unknown> = {
  "/api/traces": { traces: TRACES },
  ...Object.fromEntries(Object.entries(SPANS).map(([k, spans]) => [`/api/traces/${k}`, { spans }])),
  "/api/logs/dates": { dates: ["2026-09-02"] }, "/api/logs": { entries: LOGS },
  "/api/agents/overview": OVERVIEW,
  "/api/summaries/documents": { documents: DOCS },
  "/api/anthropic/candidates": { candidates: CANDIDATES, authorTiers: null },
  "/api/search/health": { status: "ok" },
  "/api/search/collections": { collections: [{ name: `a-collection-with-${LONG_MODEL}`, document_count: 3, chunk_count: 3, embedding_count: 3 }] },
  "/api/search/search": { results: [{ title: TITLE, collection: "harbour", relevance: 0.75, confidenceBand: "medium", matchedChunks: [{ content: "Neap tide", relevance: 0.75 }], metadata: {} }], reranked: true },
  "/api/claude-usage/overview": USAGE,
  "/api/graph/collections": { collections: [{ name: "harbour" }] }, "/api/graph/similarity": GRAPH,
  "/api/mcp/bots": { bots: ["harbour"] }, "/api/mcp/config": { mcpServers: { quay: {} } }, "/api/mcp/connect": { tools: TOOLS, serverInfo: { name: "quay", version: "1" } },
  "/api/benchmark/cells/live/t1": LIVE_RUN,
};

/** The pages of the benchmark, drawn by its own functions: its tables are not in `db/init.sql`. By bun, as the server does; a spec runs under node. */
export function benchmarkPages(): Record<string, string> {
  const run = {
    id: "r1", issueKey: "HARBOUR-1234", candidatePath: "reports/harbour-1234.md", goldPath: "gold/HARBOUR-1234.md", goldContentHash: "a".repeat(64), judgePromptVersion: "judge-v4", judgeModel: LONG_MODEL, startedAt: NOW, finishedAt: NOW, status: "done", error: null, wallclockMs: 83_000,
    inputTokens: 123_456, outputTokens: 12_345, judgeResult: { goldClaims: [{ id: "C1", claim: `The crane stops, as ${ADDRESS} says`, section: "Cranes", highlighted: true, verdict: "found", evidenceQuote: ADDRESS, notes: "" }], stats: { totalClaims: 1, found: 1 } },
    hitRate: 0.5, highlightedRate: 0.5, foundCount: 2, partialCount: 1, missingCount: 3, highlightedTotal: 4, highlightedFound: 2, treatment: null, fullPromptHash: "b".repeat(64), modelSnapshotId: LONG_MODEL, parentRunId: null,
  };
  const label = `${LONG_MODEL}-${LONG_MODEL}`;
  const asks = {
    list: [[run], [{ issueKey: "HARBOUR-1234", title: TITLE }], [{ path: "/x", label }]],
    evals: [{ id: "e1", status: "done", startedAt: NOW, targetFilter: null, queryCount: 12, metrics: null }],
    detail: [run, [{ ...run, id: "c1", parentRunId: "r1" }]],
    live: { traceId: "t1", issueKey: "HARBOUR-1234", treatmentLabel: label, startedAt: NOW - 60_000, status: "running", logs: [] },
  };
  return JSON.parse(execFileSync("bun", ["--no-env-file", "-e", `
    const at = "./src/dashboard/views/benchmark/", a = ${JSON.stringify(asks)};
    const [l, r, d, v] = await Promise.all(["list-page", "retrieval-list-page", "detail-page", "live-page"].map((f) => import(at + f + ".ts")));
    process.stdout.write(JSON.stringify({
      "/benchmark": await l.renderBenchmarkListPage(...a.list), "/benchmark/retrieval": r.renderRetrievalListPage(a.evals),
      "/benchmark/runs/r1": d.renderBenchmarkDetailPage(...a.detail), "/benchmark/cells/live/t1": await v.renderBenchmarkRunLivePage(a.live),
    }));
  `], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8", maxBuffer: 20_000_000 }));
}

/** The pages' answers, and a clock that stands: «in 10m» says the same at every width. `answers` takes the place of one. */
export async function serve(page: Page, answers: Record<string, unknown> = {}): Promise<void> {
  const all = { ...ANSWERS, ...answers };
  await page.clock.setFixedTime(NOW);
  await page.route((u) => u.pathname in all, (r) => r.fulfill({ json: all[new URL(r.request().url()).pathname] }));
  await page.route((u) => u.pathname.startsWith("/api/") && u.pathname.includes("/document/"), (r) => r.fulfill({ json: { id: "Boats.md", text: r.request().url().includes("Breaks.md") ? MARKDOWN.replaceAll("_", "-") : MARKDOWN } }));
  await page.route("https://example.com/**", (r) => r.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }));
  // Graph's library comes from the net. In its place one with its default size, the window's, and its two setters.
  await page.route("https://cdn.jsdelivr.net/**", (r) => r.abort());
  await page.addInitScript(() => {
    (window as unknown as { ForceGraph: unknown }).ForceGraph = () => (box: HTMLElement) => {
      const canvas = box.appendChild(document.createElement("canvas"));
      canvas.style.cssText = `display: block; width: ${innerWidth}px; height: ${innerHeight}px`;
      const graph: object = new Proxy({}, { get: (_, name) => (value: unknown) => {
        if (name === "width" || name === "height") canvas.style[name] = `${value}px`;
        return name === "graphData" && !value ? { nodes: [], links: [] } : graph;
      } });
      return graph;
    };
  });
}

/** One row for each list, with a word that has no place to break in every part. */
export const WORDS: Record<string, unknown> = {
  "/api/traces": { traces: [trace(1, { name: WORD, botName: WORD, username: WORD, attributes: { connector: WORD, model: WORD, toolCount: 1 } }), trace(2, { name: "scheduler_tick", attributes: { workUnits: [WORD, WORD] } })] },
  "/api/logs": { entries: [{ ts: new Date(NOW).toISOString(), level: "error", category: WORD, botName: WORD, message: WORD }] },
  "/api/agents/overview": { ...OVERVIEW, upNext: [{ ...next, name: WORD, nextRunAt: NOW + 80_000_000 }], recent: [{ ...OVERVIEW.recent[0], name: WORD, bot: WORD, model: WORD }] },
  "/api/summaries/documents": { documents: [{ ...DOCS[0], id: `${WORD}/harbour/${WORD}.md` }] },
  "/api/anthropic/candidates": { candidates: [{ ...candidate, id: "1", source: WORD, title: WORD, candidateSrc: WORD, why: WORD }, { ...candidate, id: "2", title: WORD, status: "summarized", docId: "x" }], authorTiers: null },
};

/** Events of Status, put in by the page's own function. */
export const events = (page: Page) => page.evaluate(([error, now]) => {
  const add = (window as unknown as { addEvent: (e: object) => void }).addEvent;
  add({ id: "e1", type: "error", timestamp: now, text: error, botName: "harbourmaster", username: "a.colleague.with.a.long.name", durationMs: 83_000 });
  add({ id: "e2", type: "message_in", timestamp: now, text: "Which boats are late?", botName: "harbourmaster", username: "ann" });
}, [ERROR, NOW] as const);

export const size = (page: Page, width: number, height = 844) => page.setViewportSize({ width, height });
/** How far the page can be pushed sideways. */
export const over = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Opens the shelf. The page chooses the inbox itself when its rows come, so not before. */
export async function shelf(page: Page): Promise<void> {
  await page.locator(".candidate-item").first().waitFor();
  await page.locator('.section-tab[data-tab="shelf"]').click();
}
export const finished = (page: Page) => page.locator("#candidateDoneToggle").click();

/** The texts of which something is outside the boxes around them, or that stand in a column too narrow to read. */
export async function cut(page: Page, selector: string): Promise<string[]> {
  await page.locator(selector).first().waitFor();
  return page.locator(selector).evaluateAll((els) => (els as HTMLElement[]).flatMap((e) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    const text = range.getBoundingClientRect(), name = `«${e.textContent!.trim().slice(0, 30)}»`;
    if (text.width < 1) return [`${name} is not seen`];
    const box = { left: 0, right: document.documentElement.clientWidth, top: -Infinity, bottom: Infinity };
    let scrolls = false; // up and down: then nothing further out cuts it
    for (let x: Element | null = e; x && x !== document.documentElement; x = x.parentElement) {
      const s = getComputedStyle(x), r = x.getBoundingClientRect();
      if (s.overflowX !== "visible") { box.left = Math.max(box.left, r.left); box.right = Math.min(box.right, r.right); }
      scrolls ||= s.overflowY === "auto" || s.overflowY === "scroll";
      if (s.overflowY === "hidden" && !scrolls) { box.top = Math.max(box.top, r.top); box.bottom = Math.min(box.bottom, r.bottom); }
    }
    const shown = Math.min(text.right, box.right) - Math.max(text.left, box.left);
    if (shown < text.width - 1.5) return [`${name}: ${Math.round(shown)} of ${Math.round(text.width)} px`];
    if (text.top < box.top - 2 || text.bottom > box.bottom + 2) return [`${name} is cut below`];
    const letters = range.toString().trim().length, lines = text.height / Number.parseFloat(getComputedStyle(e).fontSize) / 1.2;
    return letters > 20 && letters / lines < 4 ? [`${name}: ${Math.round(lines)} lines for ${letters} letters`] : [];
  }));
}

/** The words of each row that have a box one can see. «-» is no word. */
export async function words(page: Page, row: string): Promise<string[][]> {
  await page.locator(row).first().waitFor();
  return page.locator(row).evaluateAll((rows) => rows.map((r) => {
    const texts = document.createTreeWalker(r, NodeFilter.SHOW_TEXT), out: string[] = [];
    while (texts.nextNode()) {
      const text = texts.currentNode, range = document.createRange();
      range.selectNodeContents(text);
      if (text.parentElement!.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && range.getBoundingClientRect().width > 0) out.push(...text.textContent!.split(/\s+/));
    }
    return out.filter((w) => w && w !== "-");
  }));
}

/** What `all` holds that `some` does not, each as often as it is there. */
export function missing(all: string[], some: string[]): string[] {
  const left = [...some];
  return all.filter((w) => {
    const at = left.indexOf(w);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

/** Turns the wheel over an element, as a finger would move it: `overflow: hidden` does not follow. */
export async function wheel(page: Page, selector: string, by: number): Promise<void> {
  const box = (await page.locator(selector).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, by);
}

export async function openRun(page: Page, n: number): Promise<void> {
  await page.goto("/traces");
  await page.locator(`tr[data-trace="${id(n)}"]`).click();
  await expect(page.locator(".waterfall-row").first()).toBeVisible();
}
export const step = (page: Page, name: string) => page.locator(".waterfall-row", { has: page.locator(`.waterfall-label[title*="${name}"]`) });
