/**
 * `/summaries` — the doc panel as a reader: the Latest rail, and (PR 1b) the
 * header's ⋯ More menu, the article hero, the outline and the Similar cards.
 *
 * The rail lists the last 14 days of summaries under day headings, keeps its
 * state across opens (it is not part of the per-open rewrite of the panel
 * body), and rebuilds when the listing memo is force-refreshed or the domain
 * filter changes. A fake huginn serves a listing across three days inside the
 * window plus one older day, and the listing is MUTABLE (`listing` below), so
 * a spec can add or drop a document and drive the refresh the way a finished
 * capture or a delete does. Later reader PRs extend this file; add documents
 * with `put()`.
 *
 * Dates are relative to the real UTC today, and the browser runs in UTC, so
 * "Today" in a heading and the watermark's UTC day are the same day here.
 *
 * PR 2 adds Same story this week (the fake answers `/api/collections` and a
 * multi-collection `/api/search`) and In your wiki, which reads wiki_proposals:
 * this file's only database writes are its own proposal rows (`E2E_BOT`),
 * inserted and removed around the one test that needs them. The first of
 * those bots has a temp wiki of its own (`WIKI_EXTRA`), so the applied row's
 * link is followed to the page it names.
 *
 * NO MODEL CALLS. Ports come from `e2e/ports.ts`.
 */

import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { RAIL_READ_STORAGE_KEY, railAddDays, railDayLabel } from "../src/summaries/latest-rail.ts";
import { paintedContrast } from "./contrast.ts";
import { SIMILAR_DEBOUNCE_MS } from "../src/dashboard/views/components/sum-reader.ts";

/** Long enough for the debounced Similar search to have gone out. */
const AFTER_SIMILAR_DEBOUNCE_MS = SIMILAR_DEBOUNCE_MS * 2 + 100;

const PORT = e2ePort("summaries-reader");
const HUGINN_PORT = e2ePort("summaries-reader/huginn");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

test.use({ timezoneId: "UTC" });

const TODAY = new Date().toISOString().slice(0, 10);
const YESTERDAY = railAddDays(TODAY, -1);
const FIVE_BACK = railAddDays(TODAY, -5);
const OLD = railAddDays(TODAY, -40);

interface FakeDoc {
  id: string;
  date: string;
  modifiedTime: string;
  url: string;
}

const COLLECTIONS: Record<string, string> = {
  youtube: "youtube-summaries",
  "x-article": "x-articles",
  vimeo: "vimeo-summaries",
};

/** collection -> id -> doc. Mutated by `put`/`drop` and reset per test. */
let listing: Record<string, Map<string, FakeDoc>> = {};

function put(source: string, id: string, date: string, mtime: string, url?: string): void {
  const coll = COLLECTIONS[source]!;
  (listing[coll] ??= new Map()).set(id, {
    id,
    date,
    modifiedTime: `${date}T${mtime}.000000`,
    url: url ?? `https://example.com/${encodeURIComponent(id)}`,
  });
}

/** `<collection>/<id>` -> the stored text and metadata a document answers
 *  with. A document with no entry answers "Body of <title>." and no metadata. */
let bodies: Record<string, { text: string; metadata: Record<string, unknown> }> = {};

function putBody(source: string, id: string, text: string, metadata: Record<string, unknown>): void {
  bodies[`${COLLECTIONS[source]!}/${id}`] = { text, metadata };
}

/** What the fake /api/search answers (the Similar panel's query). */
let searchResults: unknown[] = [];

/** What the fake /api/search answers for a MULTI-collection search (the
 *  same-story route's), and the queries it was asked. */
let sameStoryResults: unknown[] = [];
let sameStoryQueries: string[] = [];

/** The collections the fake /api/collections serves: every summary source's
 *  but article-summaries, so the same-story route has one to leave out. A
 *  search listing an unserved collection answers 404, as huginn does. */
const SERVED = ["youtube-summaries", "x-articles", "anthropic-summaries", "tiktok-summaries", "vimeo-summaries", "wiki"];

function drop(source: string, id: string): void {
  listing[COLLECTIONS[source]!]?.delete(id);
}

/** Collections the fake huginn answers 500 for (`*`: every one), as a
 *  timed-out source does. The documents route still answers 200 while one
 *  source loads, and 503 when none does. */
let failing = new Set<string>();

const A1 = "ai/agents/Today first.md";
const A2 = "ai/agents/Today second.md";
const A3 = "ai/tools/Today third.md";
const B1 = "ai/agents/Yesterday one.md";
const B2 = "ai/tools/Yesterday two.md";
const C1 = "ai/tools/Five days back.md";
const D1 = "ai/agents/Forty days back.md";
const L1 = "health/sleep/Life today.md";

function seed(): void {
  listing = {};
  failing = new Set();
  bodies = {};
  searchResults = [];
  sameStoryResults = [];
  sameStoryQueries = [];
  // Today: A1 has the latest modifiedTime, so it leads its day.
  put("youtube", A1, TODAY, "12:00:00");
  put("youtube", A2, TODAY, "11:00:00");
  put("youtube", A3, TODAY, "10:00:00");
  put("youtube", B1, YESTERDAY, "09:00:00");
  put("youtube", B2, YESTERDAY, "08:00:00");
  put("youtube", C1, FIVE_BACK, "08:00:00");
  put("youtube", D1, OLD, "08:00:00");
  put("x-article", L1, TODAY, "09:30:00");
}

const title = (id: string) => id.split("/").pop()!.replace(/\.md$/, "");

let server: ChildProcess | undefined;
let huginn: Server | undefined;
let wikiRoot = "";

test.beforeAll(async () => {
  wikiRoot = mkdtempSync(path.join(tmpdir(), "muninn-e2e-reader-wiki-"));
  mkdirSync(path.join(wikiRoot, "sources"));
  writeFileSync(path.join(wikiRoot, APPLIED_PAGE), `---\ntitle: ${APPLIED_TITLE}\n---\n\n# ${APPLIED_TITLE}\n\nDrafted from a summary.\n`);
  huginn = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const p = decodeURIComponent(url.pathname);
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (p.startsWith("/api/collection/") && p.endsWith("/documents")) {
      const coll = p.slice("/api/collection/".length, -"/documents".length);
      if (failing.has(coll) || failing.has("*")) return json({ error: "down" }, 500);
      return json({ documents: [...(listing[coll]?.values() ?? [])] });
    }
    if (p.startsWith("/api/document/")) {
      const rest = p.slice("/api/document/".length);
      const id = rest.slice(rest.indexOf("/") + 1);
      const stored = bodies[rest];
      const listed = listing[rest.slice(0, rest.indexOf("/"))]?.get(id);
      const body = stored ? stored.text : `Body of ${title(id)}.`;
      if (url.searchParams.get("raw") === "1") {
        res.writeHead(200, { "content-type": "text/markdown" });
        return res.end(`---\ndate: "${TODAY}"\n---\n\n${body}\n`);
      }
      return json({ id, text: body, ...(listed ? { url: listed.url } : {}), ...(stored ? { metadata: stored.metadata } : {}) });
    }
    if (p === "/api/collections") return json({ collections: SERVED.map((name) => ({ name })) });
    if (p === "/api/search") {
      const asked = url.searchParams.getAll("collection");
      const absent = asked.find((c) => !SERVED.includes(c));
      if (absent) return json({ detail: `Collection '${absent}' not found` }, 404);
      if (asked.length > 1) {
        sameStoryQueries.push(url.searchParams.get("q") ?? "");
        return json({ results: sameStoryResults });
      }
      return json({ results: searchResults });
    }
    return json({});
  });
  await new Promise<void>((resolve) => huginn!.listen(HUGINN_PORT, "127.0.0.1", resolve));

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      KNOWLEDGE_API_URL: `http://127.0.0.1:${HUGINN_PORT}`,
      WIKI_EXTRA: `${E2E_BOTS[0]}=${wikiRoot}`,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/live`)).ok) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(() => {
  server?.kill("SIGTERM");
  huginn?.close();
  if (wikiRoot) rmSync(wikiRoot, { recursive: true, force: true });
});

test.beforeEach(() => seed());

const rail = (page: Page) => page.locator("#sumLatestRail");
const day = (page: Page, d: string) => page.locator(`#sumRailList .sum-latest-day[data-day="${d}"]`);
const row = (page: Page, id: string) => page.locator(`#sumRailList .sum-latest-row[data-doc-id="${id}"]`);
const current = (page: Page) => page.locator("#sumRailList .sum-latest-row.current");

async function openDeepLink(page: Page, id: string, source = "youtube"): Promise<void> {
  await page.goto(`${BASE}/summaries?doc=${encodeURIComponent(id)}&source=${source}`);
  await expect(page.locator("#sumArticleMain")).toContainText(`Body of ${title(id)}.`);
  await expect(row(page, id)).toHaveClass(/current/);
}

// --- Fix round 1 -----------------------------------------------------------

type PageWindow = Record<string, (...args: unknown[]) => unknown> & { docsByCategory: unknown; __gates: Array<() => void> };

// --- Fix round 2 -----------------------------------------------------------

const forceRefresh = (page: Page) =>
  page.evaluate(() => (window as unknown as PageWindow).getSummaryDocuments!(true));

// A deleted doc's key holds the deleted row's modifiedTime. Each row is one
// state of that rule: the delete lands while huginn still lists the doc, then
// the steps run, each followed by a forced refresh; after the first one the
// rows are pulled again, as deleteSummaryDoc does after its refetch. The row
// stays hidden after every step but the last, and the last decides `shown`.
type DeleteStep = "lag" | "drop" | "fail" | "same" | "new";
const DELETE_STATES: Array<{ name: string; source: string; id: string; unlisted?: boolean; steps: DeleteStep[]; shown: boolean }> = [
  { name: "(a) a lagging listing with the same modifiedTime hides it", source: "youtube", id: A3, steps: ["lag"], shown: false },
  { name: "(b) caught up, then a lagging listing again: still hidden", source: "youtube", id: A3, steps: ["drop", "same"], shown: false },
  { name: "(c) its source fails, then lags: still hidden", source: "youtube", id: A3, steps: ["fail", "lag"], shown: false },
  { name: "(d) the only doc of its source, re-captured: shown", source: "x-article", id: L1, steps: ["drop", "new"], shown: true },
  { name: "(e) a doc beside others in its source, re-captured: shown", source: "youtube", id: A3, steps: ["drop", "new"], shown: true },
  { name: "(f) the only doc of its source, re-listed with the same modifiedTime: hidden", source: "x-article", id: L1, steps: ["drop", "same"], shown: false },
  { name: "(g) deleted before the rail listed it: adopts the first listing, then a re-capture shows", source: "youtube", id: "ai/agents/Unlisted.md", unlisted: true, steps: ["lag", "new"], shown: true },
];

// --- PR 1b: header, article hero, outline, Similar cards ---------------------

const YT_URL = "https://www.youtube.com/watch?v=rmr-LdARqHE";
const VIMEO_THUMB = "https://i.vimeocdn.com/video/e2e-295x166.jpg";

/** A new-shape YouTube summary: italic lede, `## Key takeaways`, `##`
 *  sections, the closing 💬 Takeaway, a windowed transcript. */
const NEW_DOC = "ai/general/New shape talk.md";
const NEW_TEXT = [
  "*A short talk arguing that AI already beats humans at every task.*",
  "",
  "## Key takeaways",
  "- 🧠 Machine learning lets AI build its own intelligence.",
  "- 🏆 AI is the world champion at every task so far.",
  "",
  "## From instructions to learned intelligence",
  "Telling versus showing. " + "Words fill the section. ".repeat(40),
  "",
  "### Collective learning",
  "Cars learn from each other.",
  "",
  "```",
  "const aVeryLongIdentifierThatDoesNotWrap = someFunctionWithALongName(argumentOne, argumentTwo);",
  "```",
  "",
  "## Why it doesn't matter",
  "Twice as smart is the turning point. " + "More words here. ".repeat(60),
  "",
  "## 💬 Takeaway",
  "The closer stays where the model put it.",
  "",
  "## Transcript",
  "",
  "### [00:00:00]",
  "so today I want to talk about machines",
  "",
  "### [00:02:00]",
  "and that is why it does not matter",
].join("\n");

/** An old-shape summary: `###` sections, no lede, no kind, no transcript. */
const OLD_DOC = "ai/claude-code/Old shape tips.md";
const OLD_TEXT = [
  "### 🎯 Main Thesis",
  "- **Claude Code** has a print mode.",
  "",
  "### 🏗️ The Four Zones",
  "Zones of an agent.",
  "",
  "### 💡 Key Takeaways",
  "- Keep it simple.",
].join("\n");

/** A Vimeo-shaped talk: author, `upload_date` as `YYYY-MM-DD HH:MM:SS`,
 *  `duration_sec`, a poster frame. */
const VIMEO_DOC = "ai/talks/Vimeo shaped talk.md";
const VIMEO_TEXT = "*A conference talk.*\n\n## Opening\nHello.\n\n## Transcript\n\n### [00:00:00]\nhi\n\n### [00:12:00]\nbye";

/** A frames-off capture: a flat transcript under a bare `## Transcript`. */
const FLAT_DOC = "ai/general/Flat transcript talk.md";
const FLAT_TEXT = "## Summary\nShort summary.\n\n## Transcript\n\nflat words with no window headings";

function seedReaderDocs(): void {
  put("youtube", NEW_DOC, TODAY, "05:00:00", YT_URL);
  putBody("youtube", NEW_DOC, NEW_TEXT, { date: TODAY, url: YT_URL, summary_kind: "deep", category: "ai/general" });
  put("youtube", OLD_DOC, OLD, "05:00:00");
  putBody("youtube", OLD_DOC, OLD_TEXT, { date: OLD, category: "ai/claude-code" });
  put("vimeo", VIMEO_DOC, YESTERDAY, "05:00:00", "https://vimeo.com/424242");
  putBody("vimeo", VIMEO_DOC, VIMEO_TEXT, {
    date: YESTERDAY,
    url: "https://vimeo.com/424242",
    summary_kind: "deep",
    category: "ai/talks",
    author: "JavaZone",
    upload_date: "2026-09-03 06:49:18",
    duration_sec: 3220,
    thumbnail_url: VIMEO_THUMB,
  });
  put("youtube", FLAT_DOC, FIVE_BACK, "05:00:00", YT_URL);
  putBody("youtube", FLAT_DOC, FLAT_TEXT, { date: FIVE_BACK, category: "ai/general" });
}

/** Thumbnails come from real CDNs; the spec answers them itself. */
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
async function stubImages(page: Page): Promise<void> {
  for (const host of ["https://i.ytimg.com/**", "https://i.vimeocdn.com/**"]) {
    await page.route(host, (r) => r.fulfill({ status: 200, contentType: "image/png", body: PNG_1PX }));
  }
}

async function openReaderDoc(page: Page, id: string, source = "youtube", expectText?: string): Promise<void> {
  await stubImages(page);
  await page.goto(`${BASE}/summaries?doc=${encodeURIComponent(id)}&source=${source}`);
  await expect(page.locator("#sumArticleBody")).toContainText(expectText ?? "");
}

const pills = (page: Page) => page.locator("#sumArticleMain .sum-pill");
const pillKeys = (page: Page) => pills(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-pill")));
const pill = (page: Page, key: string) => page.locator(`#sumArticleMain .sum-pill[data-pill="${key}"] .sum-pill-v`);

test("new shape: pills, TL;DR, takeaways card, outline and transcript links", async ({ page }) => {
  // The day this file loaded on, also when UTC midnight has passed since: the pill counts from the browser's clock.
  await page.clock.setFixedTime(`${TODAY}T12:00:00Z`);
  seedReaderDocs();
  await openReaderDoc(page, NEW_DOC, "youtube", "Telling versus showing");
  expect(await pillKeys(page)).toEqual(["source", "captured", "kind", "category", "length", "read"]);
  await expect(pill(page, "source")).toHaveText("YouTube");
  await expect(pill(page, "captured")).toHaveText(`${TODAY} · today`);
  await expect(pill(page, "kind")).toHaveText("deep");
  await expect(pill(page, "category")).toHaveText("ai/general");
  // The length is estimated from the transcript: the last window's start plus
  // its words at the earlier window's rate (8 words per 120 s), so 240 s.
  await expect(pill(page, "length")).toHaveText("~4 min");
  await expect(page.locator('.sum-pill[data-pill="length"] .sum-pill-est')).toHaveText("est.");
  await expect(pill(page, "read")).toHaveText("2 min read"); // the words before ## Transcript only
  await expect(page.locator(".sum-hero-thumb")).toHaveAttribute("src", "https://i.ytimg.com/vi/rmr-LdARqHE/mqdefault.jpg");
  await expect(page.locator(".sum-hero-thumb")).toHaveAttribute("referrerpolicy", "no-referrer");

  // The lede is the TL;DR, and is not repeated in the body.
  await expect(page.locator(".sum-tldr")).toContainText("A short talk arguing");
  await expect(page.locator("#sumArticleBody")).not.toContainText("A short talk arguing");
  // Key takeaways is a card; the closing 💬 Takeaway is not.
  await expect(page.locator(".sum-takeaways h2")).toHaveText("Key takeaways");
  await expect(page.locator(".sum-takeaways")).not.toContainText("From instructions");
  await expect(page.locator("#sumArticleBody > h2", { hasText: "💬 Takeaway" })).toHaveCount(1);

  // The outline: the ## headings, then the transcript.
  const outline = page.locator("#sumOutline a.sum-outline-link");
  await expect(outline).toHaveText([
    "Key takeaways", "From instructions to learned intelligence", "Why it doesn't matter", "💬 Takeaway", "Transcript",
  ]);
  // The transcript <details> stays in the article column, closed.
  const details = page.locator("#sumArticleMain details.sum-transcript");
  await expect(details).not.toHaveAttribute("open", "");
  await page.locator("#sumOutline a.sum-outline-transcript").click();
  await expect(details).toHaveAttribute("open", "");
  await expect(details.locator("summary")).toBeInViewport();
  // Window headings link to that second of the video, in a new tab.
  const stamp = details.locator("h3 a", { hasText: "[00:02:00]" });
  await expect(stamp).toHaveAttribute("href", `${YT_URL}&t=120s`);
  await expect(stamp).toHaveAttribute("target", "_blank");
});

// --- PR 2: Same story this week, In your wiki --------------------------------

/** The bot names this file's proposal rows are filed under: no real bot has
 *  them, so the cleanup cannot touch a developer's rows. */
const E2E_BOTS = ["e2e-reader-wiki", "e2e-reader-wiki-2"];

/** The applied proposal's page, present in E2E_BOTS[0]'s temp wiki. */
const APPLIED_PAGE = "sources/e2e-reader-applied.mdx";
const APPLIED_TITLE = "E2E applied source page";

async function withProposals(rows: Array<{ bot: string; topic: string; status: string; docId: string; target?: string }>, fn: () => Promise<void>): Promise<void> {
  const sql = postgres(TEST_DB, { max: 1, onnotice: () => {} });
  const clean = () => sql`DELETE FROM wiki_proposals WHERE bot_name IN ${sql(E2E_BOTS)}`;
  try {
    await clean();
    for (const r of rows) {
      const docs = [{ collection: "youtube-summaries", docId: r.docId, title: title(r.docId), url: YT_URL }];
      await sql`INSERT INTO wiki_proposals (bot_name, topic_key, kind, mode, target_path, draft, source_docs, status)
                VALUES (${r.bot}, ${r.topic}, 'source', 'create', ${r.target ?? "sources/" + r.topic + ".mdx"}, '# x', ${sql.json(docs as never)}, ${r.status})`;
    }
    await fn();
  } finally {
    await clean();
    await sql.end();
  }
}

test("a summary has the focus when it opens, and gives it back, also after another was opened in it", async ({ page }) => {
  await page.goto(`${BASE}/summaries`);
  const link = page.locator(".recent-item-link").first();
  const panel = page.locator("#docOverlay");
  await page.getByRole("tab", { name: /^Shelf/ }).or(page.getByRole("button", { name: /^Shelf/ })).first().click();
  // The row itself takes no focus: its link has it, as when a list is read with the keyboard.
  await link.focus();
  await page.locator(".recent-item").first().dispatchEvent("click");
  await expect(panel).toBeVisible();
  await expect(page.locator("#docPanelBody")).toBeFocused();
  // Another one in the open window: what opened the window is still the row.
  await page.locator('.sum-rail-view[data-view="category"]').press("Enter");
  const other = page.locator("#sumCatPanel .sum-cat-article:not(.current)").filter({ visible: true }).first();
  await other.press("Enter");
  await page.locator(".doc-panel-close").focus();
  for (let i = 0; i < 4; i++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(panel).toBeHidden();
  await expect(link).toBeFocused();
});
