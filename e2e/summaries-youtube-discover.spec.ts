/**
 * `/summaries` — the doc panel's ▶ Find on YouTube, end to end through the
 * REAL `POST /api/summaries/discover`.
 *
 * What only this tier can see: the button appearing on a YouTube document and
 * not on a Vimeo one, the section mounting above the article, the loading
 * state, the ranked list as the route answers it (seed and already-captured
 * videos gone — the known set read from the fake huginn listing), the title
 * linking to the watch URL built from the id in a new tab, and Summarize
 * posting `{title, url, video_id}` to `/api/youtube/summarize` once per click,
 * then showing "Started" (button disabled) or the error (button enabled, so a
 * transient refusal can be retried).
 *
 * **What is faked and why.** huginn is an in-process `node:http` server
 * serving the two documents, their raw files and the `youtube-summaries`
 * listing. muninn is booted through `e2e/youtube-discover-boot.ts`, which cans
 * the two model calls and the yt-dlp search in-process (`discoverTestSeam`);
 * everything after those seams is production code. The Summarize POST is
 * answered by `page.route`: the real capture route would start a yt-dlp probe
 * and a transcript fetch for an invented id, and it has its own tests — this
 * spec proves what the panel sends and how it reads the answer. Invented ids
 * and titles only (public repo). Ports come from `e2e/ports.ts`.
 *
 * PR 3's seed bar runs last (it replaces the reader's shelf): Last 7 days over
 * the fake listing's two documents, both dated today, runs one search per seed
 * in turn; the fix rounds' tests pin focus, held shelves, the announcer and listing re-reads.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("summaries-youtube-discover");
const FAKE_PORT = e2ePort("summaries-youtube-discover/huginn");
const BASE = `http://127.0.0.1:${PORT}`;
const FAKE = `http://127.0.0.1:${FAKE_PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const BOT = "e2eytdiscover";
const TODAY = new Date().toISOString().slice(0, 10);

const SEED = "e2eSeed0001";
const KNOWN = "e2eKnown001";
const NEW_A = "e2eNewAAA01";
const NEW_B = "e2eNewBBB02";
const NEW_C = "e2eNewCCC03";

const YT_DOC = { collection: "youtube-summaries", id: "ai/e2e/E2E discover seed.md" };
const VIMEO_DOC = { collection: "vimeo-summaries", id: "ai/e2e/E2E vimeo talk.md" };
const FILES: Record<string, Record<string, string>> = {
  [YT_DOC.collection]: {
    [YT_DOC.id]: `---\ndate: "2026-03-22"\nurl: "https://www.youtube.com/watch?v=${SEED}"\ncategory: "ai/e2e"\n---\n\nAn invented summary about evaluating coding agents.\n`,
    "ai/e2e/E2E already captured.md": `---\ndate: "2026-03-21"\nurl: "https://www.youtube.com/watch?v=${KNOWN}"\ncategory: "ai/e2e"\n---\n\nAnother invented summary.\n`,
  },
  [VIMEO_DOC.collection]: {
    [VIMEO_DOC.id]: `---\ndate: "2026-03-20"\nurl: "https://vimeo.com/123456789"\ncategory: "ai/e2e"\n---\n\nAn invented conference talk.\n`,
  },
};

const hit = (id: string, title: string, channel: string, durationSec: number, viewCount: number) => ({
  videoId: id,
  title,
  channel,
  durationSec,
  viewCount,
  url: `https://www.youtube.com/watch?v=${id}`,
});
const FIXTURE = {
  queries: JSON.stringify([
    { query: "agent evals deep dive", why: "same topic" },
    { query: "coding agent benchmarks", why: "adjacent" },
    { query: "broken search", why: "fails" },
  ]),
  // Over the fresh list [NEW_A, NEW_B, NEW_C]: B ranks first, C is omitted.
  rank: JSON.stringify([
    { n: 1, score: 0.7, why: "Invented reason A" },
    { n: 2, score: 0.95, why: "Invented reason B" },
  ]),
  search: {
    "agent evals deep dive": [hit(SEED, "The seed itself", "Seed Channel", 900, 10), hit(NEW_A, "Invented eval talk", "Channel A", 1834, 12345)],
    "coding agent benchmarks": [hit(KNOWN, "Already captured", "K", 60, 1), hit(NEW_B, "Invented benchmark tour", "Channel B", 3723, 2_400_000), hit(NEW_C, "Invented clickbait", "C", 30, 5)],
    "broken search": null,
  },
  // The drawer's details probe, per video (`null` = the probe failed).
  details: {
    [NEW_B]: {
      description: "An invented description of the benchmark tour.",
      chapters: [
        { start: 0, title: "Invented intro" },
        { start: 125, title: "Invented results" },
      ],
      likeCount: 4321,
      viewCount: 2_400_100,
      uploadDate: "20250619",
      channelFollowerCount: 22_400,
      tags: ["benchmarks"],
    },
    [NEW_A]: null,
  },
};

/** The listing's second YouTube document: a seed for the seed bar (PR 3). */
const CAPTURED_DOC = "ai/e2e/E2E already captured.md";
/** A shelf no seed-bar run replaces (its seed is not in the listing). */
const BATCH_SEED = "ai/e2e/E2E batch seed.md";
const BATCH_IDS = ["e2eBatch001", "e2eBatch002"] as const;

/** A shelf seeded straight into the DB with five cards: the reader flow only ever makes two. */
const FOCUS_SEED = "ai/e2e/E2E focus seed.md";
const FOCUS_IDS = ["e2eFocus001", "e2eFocus002", "e2eFocus003", "e2eFocus004", "e2eFocus005"] as const;

/** Two shelves of different seeds that both hold `DUP.shared` (follow-up to #861: its deferred focus defects). */
const DUP_SEEDS = { a: "ai/e2e/E2E dup seed A.md", b: "ai/e2e/E2E dup seed B.md" } as const;
const DUP = { shared: "e2eDupl0001", short: "e2eDupl0002", a3: "e2eDupl0003", b4: "e2eDupl0004", b5: "e2eDupl0005" } as const;

/** Rows an earlier run of this spec left: a dismissed or queued video would join the known set. */
async function clearStoredRuns(): Promise<void> {
  const sql = postgres(TEST_DB, { max: 1, onnotice: () => {} });
  try {
    await sql`DELETE FROM youtube_discover_hits WHERE video_id IN (${NEW_A}, ${NEW_B}, ${NEW_C})`;
    await sql`DELETE FROM youtube_discover_runs WHERE seed_doc_id IN (${YT_DOC.id}, ${FOCUS_SEED}, ${CAPTURED_DOC})`;
    await sql`DELETE FROM youtube_discover_hits WHERE video_id LIKE 'e2eFocus%'`;
    await sql`DELETE FROM youtube_discover_runs WHERE seed_doc_id = ${BATCH_SEED}`;
    await sql`DELETE FROM youtube_discover_hits WHERE video_id LIKE 'e2eBatch%'`;
    await sql`DELETE FROM youtube_discover_runs WHERE seed_doc_id IN (${DUP_SEEDS.a}, ${DUP_SEEDS.b})`;
    await sql`DELETE FROM youtube_discover_hits WHERE video_id LIKE 'e2eDupl%'`;
  } finally {
    await sql.end();
  }
}

let server: ChildProcess | undefined;
let fake: Server | undefined;
let tmpRoot: string | undefined;

async function startFake(): Promise<Server> {
  const srv = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const p = decodeURIComponent(url.pathname);
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const list = /^\/api\/collection\/([^/]+)\/documents$/.exec(p);
    if (list) {
      const docs = FILES[list[1]!] ?? {};
      return json({
        documents: Object.entries(docs).map(([id, raw]) => ({
          id,
          url: /^url: "([^"]+)"/m.exec(raw)?.[1],
          date: TODAY,
          modifiedTime: `${TODAY}T01:00:00.000000`,
        })),
      });
    }
    const m = /^\/api\/document\/([^/]+)\/(.+)$/.exec(p);
    if (m) {
      const file = FILES[m[1]!]?.[m[2]!];
      if (!file) return json({ detail: "not found" }, 404);
      if (url.searchParams.get("raw") === "1") {
        res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
        return res.end(file);
      }
      return json({ id: m[2], url: /^url: "([^"]+)"/m.exec(file)?.[1], text: file.replace(/^---\n[\s\S]*?\n---\n/, "") });
    }
    if (p === "/api/collections") return json({ collections: Object.keys(FILES).map((name) => ({ name })) });
    if (p === "/api/search") return json({ results: [] });
    return json({ status: "ok" });
  });
  await new Promise<void>((resolve) => srv.listen(FAKE_PORT, "127.0.0.1", resolve));
  return srv;
}

function writeFixtures(): { botsRoot: string; fixture: string } {
  const root = mkdtempSync(path.join(tmpdir(), "muninn-e2e-ytdiscover-"));
  const dir = path.join(root, "bots", BOT);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "CLAUDE.md"), "# e2e Find on YouTube summarizer\n\nCreated by e2e/summaries-youtube-discover.spec.ts.\n");
  // The model calls are canned, so this connector is never spawned.
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({ connector: "claude-sdk" }, null, 2));
  const fixture = path.join(root, "fixture.json");
  writeFileSync(fixture, JSON.stringify(FIXTURE));
  tmpRoot = root;
  return { botsRoot: path.join(root, "bots"), fixture };
}

function cleanup(): void {
  server?.kill("SIGTERM");
  fake?.close();
  if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true });
  tmpRoot = undefined;
}
function handleSignal(signal: NodeJS.Signals): void {
  cleanup();
  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
  process.kill(process.pid, signal);
}
const onSigint = () => handleSignal("SIGINT");
const onSigterm = () => handleSignal("SIGTERM");

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await clearStoredRuns();
  fake = await startFake();
  const { botsRoot, fixture } = writeFixtures();
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  server = spawn("bun", ["run", "e2e/youtube-discover-boot.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      MUNINN_BOTS_DIR: botsRoot,
      SUMMARIZER_BOT: BOT,
      KNOWLEDGE_API_URL: FAKE,
      YOUTUBE_DISCOVER_E2E_FIXTURE: fixture,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/live`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(() => {
  cleanup();
  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
});

// The drawer's player is a third-party embed. Unrouted, the runner loads the real page into the iframe,
// and that page can take focus whenever it finishes loading: CI read `activeElement` as IFRAME where the
// test expected the player box. An empty document keeps the iframe and its `src` in the DOM and keeps
// the network out of every focus check.
test.beforeEach(async ({ page }) => {
  await page.route("https://www.youtube-nocookie.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>embed stub</title>" }),
  );
});

async function openDoc(page: Page, source: string, docId: string, text: string): Promise<void> {
  await page.goto(`${BASE}/summaries?source=${source}&doc=${encodeURIComponent(docId)}`);
  await expect(page.locator("#docOverlay")).toHaveClass(/visible/);
  await expect(page.locator("#sumArticleMain")).toContainText(text, { timeout: 15_000 });
}

test("lists the ranked new videos, then Summarize posts once per click, and an error can be retried", async ({ page }) => {
  const posts: unknown[] = [];
  await page.route("**/api/youtube/summarize", async (route) => {
    const req = route.request();
    posts.push({ body: req.postDataJSON(), ct: req.headers()["content-type"] });
    const body = req.postDataJSON() as { video_id: string };
    if (body.video_id === NEW_A && posts.filter((p) => (p as { body: { video_id: string } }).body.video_id === NEW_A).length === 1) {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Invented refusal.", code: "x" }) });
    } else {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ job_id: "job-1", dashboard_url: "/summaries?source=youtube&job=job-1" }) });
    }
  });

  await openDoc(page, "youtube", YT_DOC.id, "evaluating coding agents");
  const btn = page.locator("#docPanelDiscover");
  await expect(btn).toBeVisible();
  await btn.click();
  const panel = page.locator("#sumDiscover");
  await expect(panel.locator(".sum-discover-note")).toContainText("Writing search queries");
  // Above the article body.
  expect(
    await page.evaluate(() => {
      const d = document.getElementById("sumDiscover");
      const body = document.getElementById("sumArticleBody");
      return !!d && !!body && (d.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    }),
  ).toBe(true);

  const rows = panel.locator(".sum-discover-row");
  await expect(rows).toHaveCount(2, { timeout: 15_000 });
  // Seed and known dropped (5 found, 2 already summarized), ranked by score, C omitted by the gate.
  await expect(panel.locator(".sum-discover-note").first()).toContainText("5 found, 2 already summarized");
  await expect(panel.locator(".sum-discover-note").first()).toContainText("agent evals deep dive");
  const first = rows.nth(0).locator("a.sum-discover-title");
  await expect(first).toHaveText("Invented benchmark tour");
  await expect(first).toHaveAttribute("href", `https://www.youtube.com/watch?v=${NEW_B}`);
  await expect(first).toHaveAttribute("target", "_blank");
  await expect(first).toHaveAttribute("rel", "noopener");
  await expect(rows.nth(0).locator(".sum-discover-meta")).toHaveText("Channel B · 1:02:03 · 2.4M views");
  await expect(rows.nth(0).locator(".sum-discover-why")).toHaveText("Invented reason B");
  await expect(rows.nth(1).locator("a.sum-discover-title")).toHaveText("Invented eval talk");
  await expect(rows.nth(1).locator(".sum-discover-meta")).toHaveText("Channel A · 30:34 · 12.3k views");
  await expect(panel).not.toContainText("Invented clickbait");
  await expect(panel).not.toContainText("Already captured");
  await expect(panel).not.toContainText("The seed itself");
  expect(posts).toHaveLength(0); // D2: nothing is captured without a click.

  const sumB = rows.nth(0).getByRole("button", { name: "Summarize" });
  await sumB.click();
  await expect(rows.nth(0).locator(".sum-discover-status")).toContainText("Started");
  await expect(sumB).toBeDisabled();
  await expect(rows.nth(0).locator(".sum-discover-status a")).toHaveAttribute("href", "/summaries?source=youtube&job=job-1");

  const sumA = rows.nth(1).getByRole("button", { name: "Summarize" });
  await sumA.click();
  await expect(rows.nth(1).locator(".sum-discover-status")).toHaveText("Invented refusal.");
  await expect(rows.nth(1).locator(".sum-discover-status")).toHaveClass(/error/);
  // An error leaves the row retryable (a transient 503 must not need a reload); the retry succeeds.
  await expect(sumA).toBeEnabled();
  await sumA.click();
  await expect(rows.nth(1).locator(".sum-discover-status")).toContainText("Started");
  await expect(sumA).toBeDisabled();
  await sumB.click({ force: true });

  const bodyA = { title: "Invented eval talk", url: `https://www.youtube.com/watch?v=${NEW_A}`, video_id: NEW_A };
  expect(posts).toEqual([
    { body: { title: "Invented benchmark tour", url: `https://www.youtube.com/watch?v=${NEW_B}`, video_id: NEW_B }, ct: "application/json" },
    { body: bodyA, ct: "application/json" },
    { body: bodyA, ct: "application/json" },
  ]);
});

test("Later, Dismiss with Undo and Summarize persist, and dismissed and queued videos are never suggested again", async ({ page, request }) => {
  const posts: unknown[] = [];
  await page.route("**/api/youtube/summarize", async (route) => {
    posts.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ job_id: "job-2" }) });
  });
  await page.goto(`${BASE}/summaries/discover`);
  const shelf = page.locator("section.dsc-shelf").filter({ has: page.locator("h3 a", { hasText: "E2E discover seed" }) });
  const card = (title: string) => shelf.locator(".dsc-card").filter({ hasText: title });

  // Later toggles and survives a reload.
  await card("Invented eval talk").getByRole("button", { name: "☆ Later" }).click();
  await expect(card("Invented eval talk").locator('[data-act="later"]')).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(card("Invented eval talk").locator('[data-act="later"]')).toHaveAttribute("aria-pressed", "true");

  // Dismiss, Undo, Dismiss again.
  await card("Invented benchmark tour").hover();
  await card("Invented benchmark tour").getByRole("button", { name: "Not interested" }).click();
  await expect(card("Invented benchmark tour")).toHaveCount(0);
  await expect(page.locator("#dscToast")).toContainText("Dismissed. It won't be suggested again.");
  await page.locator("#dscToast").getByRole("button", { name: "Undo" }).click();
  await expect(card("Invented benchmark tour")).toHaveCount(1);
  await card("Invented benchmark tour").hover();
  await card("Invented benchmark tour").getByRole("button", { name: "Not interested" }).click();
  await expect(card("Invented benchmark tour")).toHaveCount(0);

  // Summarize posts the capture route, then the card reads Queued, after a reload too.
  await card("Invented eval talk").getByRole("button", { name: "Summarize" }).click();
  await expect(card("Invented eval talk").getByRole("button", { name: "✓ Queued" })).toBeDisabled();
  expect(posts).toEqual([{ title: "Invented eval talk", url: `https://www.youtube.com/watch?v=${NEW_A}`, video_id: NEW_A }]);
  await page.reload();
  await expect(card("Invented benchmark tour")).toHaveCount(0);
  await expect(card("Invented eval talk").getByRole("button", { name: "✓ Queued" })).toBeDisabled();
  await expect(shelf.locator(".dsc-meta").first()).toContainText("1 shown");

  // A new run from the same seed: the dismissed and the queued video are known now.
  const res = await request.post(`${BASE}/api/summaries/discover`, { data: { source: "youtube", docId: YT_DOC.id } });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { results: { videoId: string }[]; known: number };
  expect(body.known).toBe(4);
  expect(body.results.map((r) => r.videoId)).toEqual([NEW_C]);
});

// The header with every control a YouTube document shows: the title keeps real
// width and no control spills out of the header, at every width the reader
// lays out differently (phone, the 701–1000 px band, the breakpoint, the band
// where the controls wrap, desktop). Above 700 px the primary action stays on
// the title's row; from 1280 px everything fits on one row.
for (const width of [390, 800, 1000, 1100, 1280, 1440]) {
}

/** A fresh batch shelf, and no stored run for CAPTURED_DOC, so a Last 7 days run adds that shelf. */
async function seedBatchShelf(): Promise<void> {
  const sql = postgres(TEST_DB, { max: 1, onnotice: () => {} });
  try {
    await sql`DELETE FROM youtube_discover_runs WHERE seed_doc_id IN (${BATCH_SEED}, ${CAPTURED_DOC})`;
    await sql`DELETE FROM youtube_discover_hits WHERE video_id LIKE 'e2eBatch%'`;
    const [run] = await sql`
      INSERT INTO youtube_discover_runs (seed_doc_id, seed_title, seed_video_id, seed_category, queries, searched, known, origin)
      VALUES (${BATCH_SEED}, 'E2E batch seed', NULL, 'ai/e2e', '[]'::jsonb, 2, 0, 'reader') RETURNING id`;
    for (const [i, id] of BATCH_IDS.entries()) {
      await sql`
        INSERT INTO youtube_discover_hits (run_id, video_id, title, channel, duration_sec, view_count, score, why, query, rank)
        VALUES (${run!.id}, ${id}, ${`Batch card ${i + 1}`}, 'B', 600, 10, ${0.9 - i / 10}, 'invented', 'q', ${i + 1})`;
    }
  } finally {
    await sql.end();
  }
}

/** Answer the shelves GET with what the server read when asked, `ms` later. */
async function holdShelves(page: Page, ms: number): Promise<void> {
  await page.route("**/api/summaries/discover/shelves", async (route) => {
    const res = await route.fetch();
    await new Promise((r) => setTimeout(r, ms));
    await route.fulfill({ response: res });
  });
}

const batchShelf = (page: Page) => page.locator("section.dsc-shelf").filter({ has: page.locator("h3 a", { hasText: "E2E batch seed" }) });

test("a Later pressed while a shelves re-read is in flight survives that re-read (fix round 1 batch 3)", async ({ page }) => {
  await seedBatchShelf();
  await page.goto(`${BASE}/summaries/discover`);
  await holdShelves(page, 1500);
  await page.getByRole("button", { name: "+ Last 7 days" }).click();
  const shelvesAsked = page.waitForRequest("**/api/summaries/discover/shelves");
  await page.locator("#dscSeedPanel").getByRole("button", { name: /Search from/ }).click();
  await shelvesAsked;
  const later = batchShelf(page).locator(`.dsc-card[data-video="${BATCH_IDS[0]}"] [data-act="later"]`);
  await later.click();
  await expect(later).toHaveAttribute("aria-pressed", "true");
  // The first re-read renders before the progress moves on: read once, no polling (the second re-read
  // would bring the write back inside a polling window and hide the overwrite).
  await expect(page.locator("#dscProgress")).toContainText("Searching 2 of 2", { timeout: 20_000 });
  expect(await later.getAttribute("aria-pressed")).toBe("true");
  await expect(page.locator("#dscProgress")).toContainText("Done", { timeout: 20_000 });
  await expect(later).toHaveAttribute("aria-pressed", "true");
});

/** The batch shelf, plus a stored CAPTURED_DOC shelf with two invented cards that a Last 7 days run replaces. */
async function seedBatchAndCapturedShelves(): Promise<string> {
  await seedBatchShelf();
  const sql = postgres(TEST_DB, { max: 1, onnotice: () => {} });
  try {
    await sql`DELETE FROM youtube_discover_hits WHERE video_id LIKE 'e2eCapt%'`;
    const [run] = await sql`
      INSERT INTO youtube_discover_runs (seed_doc_id, seed_title, seed_video_id, seed_category, queries, searched, known, origin)
      VALUES (${CAPTURED_DOC}, 'E2E already captured', ${KNOWN}, 'ai/e2e', '[]'::jsonb, 2, 0, 'reader') RETURNING id`;
    for (const [i, id] of ["e2eCapt0001", "e2eCapt0002"].entries()) {
      await sql`
        INSERT INTO youtube_discover_hits (run_id, video_id, title, channel, duration_sec, view_count, score, why, query, rank)
        VALUES (${run!.id}, ${id}, ${`Captured card ${i + 1}`}, 'C', 600, 10, ${0.9 - i / 10}, 'invented', 'q', ${i + 1})`;
    }
    return run!.id as string;
  } finally {
    await sql.end();
  }
}

/** The seeds route answers `docs` (one category each) on the next read: a listing that changed. */
async function routeSeeds(page: Page, docs: { id: string; category: string }[]): Promise<void> {
  await page.unroute("**/api/summaries/discover/seeds");
  await page.route("**/api/summaries/discover/seeds", (route) =>
    route.fulfill({
      json: {
        docs: docs.map((d) => ({ id: d.id, title: d.id.split("/").pop()!.replace(/\.md$/, ""), category: d.category, date: "2026-11-14" })),
        categories: [...new Set(docs.map((d) => d.category))].map((category) => ({ category, count: docs.filter((d) => d.category === category).length })),
        now: Date.parse("2026-11-14T12:00:00Z"),
      },
    }),
  );
}

/**
 * Seed A (older) holds shared, short and a3; seed B (newer, so the FIRST shelf) holds shared, b4 and b5.
 * Answers the two run ids. Every hit row is new, so no state from an earlier run of the spec carries over.
 */
async function seedDupShelves(): Promise<{ a: string; b: string }> {
  const sql = postgres(TEST_DB, { max: 1, onnotice: () => {} });
  try {
    await sql`DELETE FROM youtube_discover_runs WHERE seed_doc_id IN (${DUP_SEEDS.a}, ${DUP_SEEDS.b})`;
    await sql`DELETE FROM youtube_discover_hits WHERE video_id LIKE 'e2eDupl%'`;
    const shelf = async (seed: string, title: string, ageSec: number, hits: [string, string, number][]) => {
      const [run] = await sql`
        INSERT INTO youtube_discover_runs (seed_doc_id, seed_title, seed_video_id, seed_category, queries, searched, known, origin, created_at)
        VALUES (${seed}, ${title}, NULL, 'ai/e2e', '[]'::jsonb, 3, 0, 'reader', now() - make_interval(secs => ${ageSec})) RETURNING id`;
      for (const [i, [id, t, dur]] of hits.entries()) {
        await sql`
          INSERT INTO youtube_discover_hits (run_id, video_id, title, channel, duration_sec, view_count, score, why, query, rank)
          VALUES (${run!.id}, ${id}, ${t}, 'D', ${dur}, 10, ${0.9 - i / 10}, 'invented', 'q', ${i + 1})`;
      }
      return run!.id as string;
    };
    const a = await shelf(DUP_SEEDS.a, "E2E dup seed A", 60, [
      [DUP.shared, "Dup shared card", 900],
      [DUP.short, "Dup short card", 300],
      [DUP.a3, "Dup A card 3", 900],
    ]);
    const b = await shelf(DUP_SEEDS.b, "E2E dup seed B", 0, [
      [DUP.shared, "Dup shared card", 900],
      [DUP.b4, "Dup B card 4", 900],
      [DUP.b5, "Dup B card 5", 900],
    ]);
    return { a, b };
  } finally {
    await sql.end();
  }
}

/** The focused element, by the keys the page restores focus by. */
const activeEl = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    return {
      tag: a?.tagName ?? null,
      id: a?.id || null,
      key: a?.dataset.act ?? a?.dataset.fk ?? null,
      run: a?.closest<HTMLElement>("[data-run]")?.dataset.run ?? null,
      video: a?.closest<HTMLElement>("[data-video]")?.dataset.video ?? null,
      inDrawer: !!a?.closest("#dscDrawer"),
    };
  });

const dupCard = (page: Page, run: string, video: string) => page.locator(`.dsc-card[data-run="${run}"][data-video="${video}"]`);

test("Summarize keeps focus on its button during the request and after, on a card and in the drawer (#861 follow-up 4)", async ({ page }) => {
  const runs = await seedDupShelves();
  const posts: string[] = [];
  let release!: () => void;
  let reached!: () => void;
  let held = new Promise<void>((r) => (release = r));
  let atServer = new Promise<void>((r) => (reached = r));
  await page.route("**/api/youtube/summarize", async (route) => {
    posts.push((route.request().postDataJSON() as { video_id: string }).video_id);
    reached();
    await held;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ job_id: "job-dup" }) });
  });
  await page.goto(`${BASE}/summaries/discover`);

  const card = dupCard(page, runs.b, DUP.b4);
  await card.locator('[data-act="sum"]').focus();
  await page.keyboard.press("Enter");
  await atServer;
  expect(await activeEl(page), "focus while the request runs").toMatchObject({ key: "sum", video: DUP.b4, run: runs.b });
  await page.keyboard.press("Enter"); // a second press while it runs posts nothing
  release();
  await expect(card.getByRole("button", { name: "✓ Queued" })).toHaveCount(1);
  expect(await activeEl(page), "focus after the request").toMatchObject({ key: "sum", video: DUP.b4, run: runs.b });
  expect(posts).toEqual([DUP.b4]);
  await expect(card.getByRole("button", { name: "✓ Queued" })).toBeDisabled();

  held = new Promise<void>((r) => (release = r));
  atServer = new Promise<void>((r) => (reached = r));
  await dupCard(page, runs.b, DUP.b5).click();
  const drawer = page.locator("#dscDrawer");
  await expect(drawer).toBeVisible();
  await drawer.locator('[data-act="sum"]').focus();
  await page.keyboard.press("Enter");
  await atServer;
  expect(await activeEl(page), "drawer focus while the request runs").toMatchObject({ key: "sum", inDrawer: true });
  release();
  await expect(drawer.getByRole("button", { name: "✓ Queued" })).toHaveCount(1);
  expect(await activeEl(page), "drawer focus after the request").toMatchObject({ key: "sum", inDrawer: true });
  expect(posts).toEqual([DUP.b4, DUP.b5]);
  await page.unroute("**/api/youtube/summarize");
});
