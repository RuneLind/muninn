/**
 * /wiki rail — the tabs (plan `muninn-wiki-rail-tabs`, PR 1): in effort mode
 * the rail draws Efforts, Latest and Earlier instead of one list.
 *
 * The rules are unit-tested (`wiki-rail-tabs.test.ts`); what only a real page
 * holds:
 *  1. A work-map wiki: a tab row of three above the list, Efforts first, with
 *     a heading for every effort of the map (the quiet one Activity never
 *     ranks too), a sub-effort indented right under its parent; no Pick up,
 *     no Activity, no Other pages; `#wikiCount` counts the tab's pages.
 *  2. Latest lists every page with day labels; a row's effort chip opens that
 *     effort in the Efforts tab. Earlier holds the «Earlier work» shelf.
 *  3. The chosen tab is remembered per wiki through a reload.
 *  4. D15: the open page in another tab gets one line naming that tab, and a
 *     click goes there; the tab never switches by itself.
 *  5. D14: a search hides the tabs and draws the flat list.
 *  6. The tab row fits on one row at the 300 px default and the 260 px
 *     minimum rail, in both themes.
 *  7. A themes map: the first tab says Themes.
 *  8. A wiki with no map: today's rail, Pick up included, no tab row.
 *  9. PR 2, a wiki with an earlier list: the Earlier tab's headings with their
 *     state, day and tree, a heading's link to the effort page, «Earlier in
 *     this effort» under a living one with its rows inside the rail, each page
 *     drawn once, Latest's chips to both places, and a rewrite of the list
 *     alone on screen after a listing refresh.
 * 10. PR 3, the same list with the series script's mark: no shelf, the series
 *     an effort with its tree, and chips that split the earlier efforts, name
 *     the tab itself when one hides the open page, and fit the rail.
 * 11. PR 4, a placed list with a preview of the run over the rest: written,
 *     edited and deleted on disk, it comes and goes at listing refreshes; its
 *     chip lists a new effort with its tree and a living one with the page it
 *     gets; nothing else in the rail or on the effort page shows it.
 *
 * One muninn over six temp wikis and one fake `node:http` claude-usage
 * with one session on the no-map wiki, so Pick up is on screen there.
 * Synthetic names only. No model calls; the only writes are the reader's
 * localStorage.
 *
 * SPAWN ENV: `e2eEnv()` blanks `CLAUDE_USAGE_URL`, so it is set AFTER it.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { stubBootLine } from "./wiki-work-card-fixture.ts";
import { WIKI_REFETCH_MIN_INTERVAL_MS } from "../src/dashboard/views/components/wiki-refresh.ts";
import { osloDay } from "../src/wiki/work-map/ids.ts";
import { RAIL_WIDTH_KEY } from "../src/dashboard/views/components/wiki-rail-width.ts";

test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const PORT = e2ePort("wiki-rail-tabs");
const LEDGER_PORT = e2ePort("wiki-rail-tabs/ledger");
const BASE = `http://127.0.0.1:${PORT}`;
const LEDGER_BASE = `http://127.0.0.1:${LEDGER_PORT}`;
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const TABS = "e2e-rail-tabs";
const THEMES = "e2e-rail-tabs-themes";
const NOMAP = "e2e-rail-tabs-nomap";
/** Two-digit tab counts, as on a real wiki: 12 efforts and 12 series. */
const BIG = "e2e-rail-tabs-big";
const BIG_N = 12;
/** A map and an earlier list beside it (PR 2). */
const PAST = "e2e-rail-tabs-past";
/** A placed list, and pages in no effort for a preview to place (PR 4). */
const NEXT = "e2e-rail-tabs-next";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
/** Noon of the local day after the one holding `ms`. */
const nextNoon = (ms: number) => new Date(ms).setHours(36, 0, 0, 0);
/** A start for a browser clock the test moves on by minutes: now, or the next local midnight when that is under 10 minutes away, so no day label changes between two reads. */
const clearOfMidnight = (now = Date.now()) => Math.max(now, new Date(now + 10 * 60_000).setHours(0, 0, 0, 0));
const TAB_KEY = (wiki: string) => `muninn.wiki.railTab.v1:${wiki}`;

/** relPath, title, hours since its last change, effort, series. */
const PAGES: [string, string, number, string | null, string | null][] = [
  ["plans/alpha.md", "Alpha plan", 1, "alpha", null],
  ["plans/alpha-two.md", "Alpha two", 30, "alpha", null],
  ["plans/sub.md", "Sub plan", 2, "alpha-sub", null],
  // Eight older steps of the sub-effort, so its open fold ends in «+N more»;
  // two are in series hs, whose third page is in no effort, so the series is
  // drawn at the sub-effort's foot (it holds 2 of 3).
  ...Array.from({ length: 8 }, (_, i): [string, string, number, string, string | null] => [`plans/sub-step-${i + 1}.md`, `Sub step ${i + 1}`, (10 + i) * 24, "alpha-sub", i < 2 ? "hs" : null]),
  ["archive/hs-out.md", "HS outside", 50 * 24, null, "hs"],
  ["plans/gamma.md", "Gamma plan", 3, "gamma", null],
  ["plans/delta.md", "Delta plan", 5, "delta", null],
  // Quiet and old: Activity never ranks it, so today's rail drew no heading for it (F1).
  ["plans/quiet.md", "Quiet plan", 40 * 24, "quiet", null],
  ["archive/ser-1.md", "Series one", 30 * 24, null, "ser"],
  ["archive/ser-2.md", "Series two", 31 * 24, null, "ser"],
  ["notes/loose-1.md", "Loose one", 20 * 24, null, null],
  ["notes/loose-2.md", "Loose two", 21 * 24, null, null],
];
/** The Efforts tab's order: by last work, the sub-effort under its parent. */
const EFFORT_ORDER = ["alpha", "alpha-sub", "gamma", "delta", "quiet"];

function mapJson(runAtMs: number): string {
  const e = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id, name, aliases: [], oneLine: `About ${name}.`, state: "active",
    pages: PAGES.filter((p) => p[3] === id).map((p, i) => ({ id: p[0], role: i === 0 ? "plan" : "report" })),
    why: "", confidence: 0.9, next: "", related: [], daily: [], ...extra,
  });
  return JSON.stringify({
    version: 1, wiki: TABS, runAtMs, model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * DAY, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 5, threads: 0, logEntries: 0, digestChars: 1, warnings: [] },
    summary: "", themes: [], needsYou: [],
    // Map order is not the rail's order: the quiet effort comes first here.
    efforts: [
      e("quiet", "Quiet work", { state: "quiet" }),
      e("gamma", "Gamma work"),
      e("alpha-sub", "Alpha sub work", { parent: "alpha" }),
      e("alpha", "Alpha work"),
      e("delta", "Delta work"),
    ],
    loose: [],
  });
}

const THEME_PAGES: [string, string, number][] = [
  ["sources/rise-one.mdx", "Rise source one", 1],
  ["sources/new-one.mdx", "New source one", 2],
];
function themesJson(runAtMs: number): string {
  const theme = (id: string, name: string, state: string, pages: string[]) => ({
    id, name, oneLine: `About ${name}.`, state, domain: "ai", pages: pages.map((p) => ({ id: p, role: "source" })),
    hubs: [], readFirst: [pages[0]], takeaway: "", disagreement: "", confidence: 0.8, related: [], weekly: [], trend: { recent: 1, earlier: 0 },
  });
  return JSON.stringify({
    version: 1, kind: "themes", wiki: THEMES, runAtMs, model: "test-model",
    coverage: { activeSources: 2, hubs: 0, driftHubs: 0, placed: 2, digestChars: 1000, windowDays: 28, warnings: [] },
    summary: "", needsYou: [], themes: [{ name: "AI & tech", efforts: ["rise", "fresh"] }],
    efforts: [theme("rise", "Rising kites", "rising", ["sources/rise-one.mdx"]), theme("fresh", "Fresh larks", "new", ["sources/new-one.mdx"])],
    retired: [], loose: [],
  });
}

const NOMAP_PAGES: [string, string, number][] = [
  ["plans/thread-one.md", "Thread one", 1],
  ["notes/plain.md", "Plain page", 2],
];

function bigMapJson(runAtMs: number): string {
  return JSON.stringify({
    version: 1, wiki: BIG, runAtMs, model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * DAY, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: BIG_N, threads: 0, logEntries: 0, digestChars: 1, warnings: [] },
    summary: "", themes: [], needsYou: [], loose: [],
    efforts: Array.from({ length: BIG_N }, (_, i) => ({
      id: `big-${i}`, name: `Big work ${i}`, aliases: [], oneLine: "", state: "active", pages: [{ id: `plans/big-${i}.md`, role: "plan" }],
      why: "", confidence: 0.9, next: "", related: [], daily: [],
    })),
  });
}

/** relPath, title, hours since its last change. */
const PAST_PAGES: [string, string, number][] = [
  ["plans/kite.md", "Kite plan", 1],
  ["plans/kite-tail.md", "Kite tail", 60 * 24],
  ["plans/kite-knots.md", "Kite knots", 61 * 24],
  ["plans/pond.md", "Pond plan", 40 * 24],
  ["plans/pond-fish.md", "Pond fish", 41 * 24],
  ["plans/Pond-reeds.md", "Pond reeds", 42 * 24],
  ["plans/frogs.md", "Frog plan", 45 * 24],
  ["plans/moss.md", "Moss plan", 50 * 24],
  ["archive/ser-1.md", "Series one", 70 * 24],
  ["archive/ser-2.md", "Series two", 71 * 24],
];
const pastMap = (runAtMs: number) =>
  JSON.stringify({
    version: 1, wiki: PAST, runAtMs, model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * DAY, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 1, threads: 0, logEntries: 0, digestChars: 1, warnings: [] },
    summary: "", themes: [], needsYou: [], loose: [],
    efforts: [{ id: "kite", name: "Kite work", aliases: [], oneLine: "Flying.", state: "active", pages: [{ id: "plans/kite.md", role: "plan" }], why: "", confidence: 0.9, next: "", related: [], daily: [] },
      // Its page is not in the wiki: no heading, until an entry gives it earlier pages.
      { id: "tent", name: "Tent work", aliases: [], oneLine: "Folded up.", state: "quiet", pages: [{ id: "plans/tent.md", role: "plan" }], why: "", confidence: 0.9, next: "", related: [], daily: [] }],
  });
const pastEntry = (id: string, name: string, pages: string[], extra: Record<string, unknown> = {}) => ({
  id, name, state: "shipped", oneLine: `About ${name}.`, pages: pages.map((p, i) => ({ id: p, role: i ? "report" : "plan", source: "map" })), ...extra,
});
const PAST_LIST = {
  version: 1,
  entries: [
    pastEntry("kite", "Kite work", ["plans/kite-tail.md", "plans/kite-knots.md"]),
    pastEntry("frogs", "Frog work", ["plans/frogs.md"], { parent: "pond" }),
    pastEntry("pond", "Pond work", ["plans/pond.md", "plans/pond-fish.md", "plans/Pond-reeds.md"]),
  ],
  edges: [
    { id: "kite", from: [["plans/kite-knots.md", "plans/kite-tail.md"]] },
    { id: "pond", from: [["plans/pond-fish.md", "plans/pond.md"], ["plans/Pond-reeds.md", "plans/pond-fish.md"]] },
  ],
};
/** The same list once the series script has run: its mark, and the series an effort. */
const PLACED_LIST = {
  ...PAST_LIST,
  placed: "2026-12-19",
  entries: [...PAST_LIST.entries, { id: "ser", name: "Old series", state: "shipped", oneLine: "", series: "ser", pages: ["archive/ser-1.md", "archive/ser-2.md"].map((id) => ({ id, role: "report", source: "series" })) }],
  edges: [...PAST_LIST.edges, { id: "ser", from: [["archive/ser-1.md", "archive/ser-2.md"]] }],
};
const PAST_FILE = ".work-map-earlier.json";

/** relPath, title, hours since its last change. */
const NEXT_PAGES: [string, string, number][] = [
  ["plans/kite.md", "Kite plan", 1],
  ["plans/pond.md", "Pond plan", 40 * 24],
  ["plans/moss.md", "Moss plan", 50 * 24],
  ["plans/moss-two.md", "Moss two", 49 * 24],
  ["archive/moss-report.md", "Moss report", 48 * 24],
  ["archive/kite-report.md", "Kite report", 47 * 24],
  ["plans/alone.md", "Alone plan", 46 * 24],
];
const NEXT_LIST = { version: 1, placed: "2026-12-19", entries: [pastEntry("pond", "Pond work", ["plans/pond.md"])], edges: [] };
const PREVIEW_FILE = ".work-map-preview.json";
const previewEntry = (id: string, name: string, pages: string[], extra: Record<string, unknown> = {}) => ({
  id, name, state: "shipped", oneLine: `About ${name}.`, pages: pages.map((p) => ({ id: p, role: p.startsWith("archive/") ? "report" : "plan", source: "run" })), from: [], ...extra,
});
const PREVIEW = {
  version: 1, runAtMs: NOW, model: "test-model",
  entries: [
    previewEntry("kite", "Kite work", ["archive/kite-report.md"]),
    previewEntry("moss", "Moss garden", ["plans/moss.md", "plans/moss-two.md", "archive/moss-report.md"], {
      new: true, from: [["plans/moss-two.md", "plans/moss.md"], ["archive/moss-report.md", "plans/moss-two.md"]],
    }),
  ],
};

const roots: Record<string, string> = {};
let server: ChildProcess | undefined;
let ledger: Server | undefined;

/** One session on the no-map wiki's thread page, so Pick up draws there. */
function startLedger(): Promise<Server> {
  const at = NOW - 2 * HOUR;
  const srv = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const json = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname !== "/api/files") {
      res.writeHead(404).end();
      return;
    }
    const root = url.searchParams.get("root") ?? "";
    const mine = root === roots[NOMAP];
    const rel = "plans/thread-one.md";
    if (url.searchParams.get("sessions") === "1") {
      return json({
        form: "sessions", root, since: Number(url.searchParams.get("since")), until: Date.now(), limit: 200, truncated: false,
        sessions: mine
          ? [{
              id: "t1", provider: "claude", title: "session t1", first: at - 30 * 60_000, last: at, bulk: false,
              text: { from: "prompt", paths: [rel], links: [], files: [] },
              files: [{ p: rel, edits: 3, firstMs: at - 30 * 60_000, lastMs: at }],
            }]
          : [],
      });
    }
    if (url.searchParams.get("until")) return json({ root, pages: [], pageCount: 0, bulk: 10, limit: 5000, truncated: false, until: Number(url.searchParams.get("until")) });
    json({ root, pages: mine ? [{ p: rel, w: at, s: 1 }] : [], pageCount: mine ? 1 : 0, bulk: 10, limit: 5000, truncated: false });
  });
  return new Promise((resolve) => srv.listen(LEDGER_PORT, "127.0.0.1", () => resolve(srv)));
}

async function writePage(root: string, rel: string, title: string, hours: number, fm: string[] = []): Promise<void> {
  const abs = path.join(root, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, ["---", `title: ${title}`, "created: 2025-01-01", ...fm, "---", "", `Body of ${title}.`, ""].join("\n"), "utf8");
  const stamp = new Date(NOW - hours * HOUR);
  await utimes(abs, stamp, stamp);
}

test.beforeAll(async () => {
  for (const name of [TABS, THEMES, NOMAP, BIG, PAST, NEXT]) {
    roots[name] = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${name}-`));
  }
  const reader = { activity: { agePenalty: 0, hubPenalty: 0, planBoost: 0, rows: 12 } };
  await writeFile(path.join(roots[TABS]!, ".wiki-reader.json"), JSON.stringify(reader), "utf8");
  for (const [rel, title, hours, , series] of PAGES) {
    await writePage(roots[TABS]!, rel, title, hours, series ? [`series: ${series}`, "series_label: Old series", "plan_status: shipped"] : []);
  }
  await writeFile(path.join(roots[TABS]!, ".work-map.json"), mapJson(NOW - HOUR / 2), "utf8");

  await writeFile(path.join(roots[THEMES]!, ".wiki-reader.json"), JSON.stringify({ workMap: { kind: "themes" }, ...reader }), "utf8");
  for (const [rel, title, hours] of THEME_PAGES) await writePage(roots[THEMES]!, rel, title, hours, ["type: source"]);
  await writeFile(path.join(roots[THEMES]!, ".work-map.json"), themesJson(NOW - HOUR / 2), "utf8");

  await writeFile(path.join(roots[NOMAP]!, ".wiki-reader.json"), JSON.stringify(reader), "utf8");
  for (const [rel, title, hours] of NOMAP_PAGES) await writePage(roots[NOMAP]!, rel, title, hours);

  await writeFile(path.join(roots[BIG]!, ".wiki-reader.json"), JSON.stringify(reader), "utf8");
  for (let i = 0; i < BIG_N; i++) {
    await writePage(roots[BIG]!, `plans/big-${i}.md`, `Big plan ${i}`, 1 + i);
    for (const j of [1, 2]) await writePage(roots[BIG]!, `archive/ser-${i}-${j}.md`, `Series ${i} page ${j}`, 30 * 24 + i, [`series: ser${i}`, "plan_status: shipped"]);
  }
  await writeFile(path.join(roots[BIG]!, ".work-map.json"), bigMapJson(NOW - HOUR / 2), "utf8");

  await writeFile(path.join(roots[PAST]!, ".wiki-reader.json"), JSON.stringify(reader), "utf8");
  for (const [rel, title, hours] of PAST_PAGES) await writePage(roots[PAST]!, rel, title, hours, rel.startsWith("archive/") ? ["series: ser", "series_label: Old series", "plan_status: shipped"] : rel === "plans/frogs.md" ? ["plan_status: in-flight"] : []);
  // The heading's day is the last git touch here (the fake ledger has no row for this wiki).
  for (const [rel, , hours] of PAST_PAGES) {
    const at = new Date(NOW - hours * HOUR).toISOString();
    const git = (...args: string[]) => spawnSync("git", ["-C", roots[PAST]!, "-c", "user.name=e2e", "-c", "user.email=e2e@example.com", ...args], { env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } });
    if (rel === PAST_PAGES[0]![0]) git("init", "-q");
    git("add", rel);
    git("commit", "-q", "-m", `write ${rel}`);
  }
  await writeFile(path.join(roots[PAST]!, ".work-map.json"), pastMap(NOW - HOUR / 2), "utf8");
  await writeFile(path.join(roots[PAST]!, PAST_FILE), JSON.stringify(PAST_LIST), "utf8");

  await writeFile(path.join(roots[NEXT]!, ".wiki-reader.json"), JSON.stringify(reader), "utf8");
  for (const [rel, title, hours] of NEXT_PAGES) await writePage(roots[NEXT]!, rel, title, hours);
  await writeFile(path.join(roots[NEXT]!, ".work-map.json"), pastMap(NOW - HOUR / 2), "utf8");
  await writeFile(path.join(roots[NEXT]!, PAST_FILE), JSON.stringify(NEXT_LIST), "utf8");

  ledger = await startLedger();
  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WORK_MAP_WIKIS: "",
      WIKI_DIR: "",
      WIKI_EXTRA: `${TABS}=${roots[TABS]},${THEMES}=${roots[THEMES]},${NOMAP}=${roots[NOMAP]},${BIG}=${roots[BIG]},${PAST}=${roots[PAST]},${NEXT}=${roots[NEXT]}`,
      CLAUDE_USAGE_URL: LEDGER_BASE,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${TABS}`);
  const warm = Date.now() + 20_000;
  for (;;) {
    const b = (await (await fetch(`${BASE}/api/wiki/pages?wiki=${NOMAP}&refresh=1`)).json()) as { work?: { threads: unknown[] } };
    if (b.work?.threads.length === 1) break;
    if (Date.now() > warm) throw new Error("the work-sessions memo never warmed");
    await new Promise((r) => setTimeout(r, 300));
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  await new Promise<void>((resolve) => (ledger ? ledger.close(() => resolve()) : resolve()));
  for (const r of Object.values(roots)) await rm(r, { recursive: true, force: true });
});

const tabRow = (page: Page) => page.locator("#wikiRailTabs");
const tab = (page: Page, t: string) => page.locator(`#wikiRailTabs [data-rail-tab="${t}"]`);
const effortRows = (page: Page) => page.locator("#wikiList .wiki-list-group.effort");
const effortRow = (page: Page, id: string) => page.locator(`#wikiList .wiki-list-group.effort[data-effort="${id}"]`);
const pageRow = (page: Page, rel: string) => page.locator(`#wikiList .wiki-list-item[data-relpath="${rel}"]`);

async function open(page: Page, wiki = TABS, query = ""): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${wiki}${query}`);
  await expect(page.locator("#wikiList .wiki-list-item, #wikiList .wiki-list-group").first()).toBeVisible();
}

test.describe("Wiki rail: tabs", () => {
  test("a work-map wiki: three tabs, Efforts first with every effort, a sub-effort under its parent, no Pick up", async ({ page }) => {
    await open(page);
    await expect(tabRow(page)).toBeVisible();
    await expect(page.locator("#wikiRailTabs [data-rail-tab]")).toHaveText(["Efforts5", "Latest", "Earlier1"]);
    await expect(tab(page, "efforts")).toHaveAttribute("aria-selected", "true");
    expect(await effortRows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-effort")))).toEqual(EFFORT_ORDER);
    await expect(effortRow(page, "alpha-sub")).toHaveClass(/\bsub\b/);
    await expect(page.locator("#wikiList .wiki-list-group.effort.sub")).toHaveCount(1);
    // The sub-effort's heading starts further right than its parent's.
    const x = async (id: string) => (await effortRow(page, id).boundingBox())!.x;
    expect(await x("alpha-sub")).toBeGreaterThan(await x("alpha"));
    // The tab's head, the lens beside it; no Pick up, no Activity, no Other pages.
    await expect(page.locator('#wikiList [data-tab-head="efforts"] .wiki-sec-label')).toHaveText("5 efforts");
    await expect(page.locator('#wikiList [data-tab-head="efforts"] [data-rail-lens]')).toHaveCount(2);
    await expect(page.locator('#wikiList .wiki-list-sec[data-section="pickup"], #wikiList .wiki-pickup')).toHaveCount(0);
    await expect(page.locator('#wikiList .wiki-list-sec[data-section="activity"], #wikiList .wiki-list-sec[data-section="all"]')).toHaveCount(0);
    // The count is the tab's pages, the closed folds' included, over the listing.
    await expect(page.locator("#wikiCount")).toHaveText(`15 / ${PAGES.length}`);
    // «Collapse all» closes every open fold.
    await page.locator("#wikiList [data-rail-collapse]").click();
    await expect(page.locator("#wikiList .wiki-list-group.effort:not(.folded)")).toHaveCount(0);
    await expect(page.locator("#wikiList [data-rail-collapse]")).toHaveCount(0);
    await expect(page.locator("#wikiCount")).toHaveText(`15 / ${PAGES.length}`);
  });

  test("Latest lists every page with day labels and effort chips; a chip opens its effort; Earlier holds the shelf", async ({ page }) => {
    await page.addInitScript(([k]) => localStorage.setItem(k as string, JSON.stringify(["closed:effort:gamma"])), [`muninn.wiki.folds.v1:${TABS}`] as const);
    // The day labels count from the browser's clock, or the server's scan time when that is later. The newest page is an hour older than NOW,
    // so on the real clock it is under «Today», or «Yesterday» in the hour after midnight. The day after it, it is always under «Yesterday».
    await page.clock.setFixedTime(nextNoon(NOW - HOUR));
    await open(page);
    await tab(page, "latest").click();
    await expect(tab(page, "latest")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('#wikiList .wiki-list-item[data-section="latest"]')).toHaveCount(PAGES.length);
    await expect(page.locator("#wikiList .wiki-list-day").first()).toHaveText("Yesterday");
    await expect(page.locator("#wikiCount")).toHaveText(`${PAGES.length} / ${PAGES.length}`);
    const chip = pageRow(page, "plans/gamma.md").locator("[data-rail-effort-jump]");
    await expect(chip).toHaveText("in Gamma work");
    await expect(pageRow(page, "notes/loose-1.md").locator("[data-rail-effort-jump]")).toHaveCount(0);
    // The chip opens Gamma in the Efforts tab, though the reader had closed it, and does not open the page.
    await chip.click();
    await expect(tab(page, "efforts")).toHaveAttribute("aria-selected", "true");
    await expect(effortRow(page, "gamma").locator(".wiki-effort-fold")).toHaveAttribute("aria-expanded", "true");
    await expect(effortRow(page, "gamma").locator(".wiki-effort-fold")).toBeFocused();
    await expect(page).not.toHaveURL(/relPath=/);
    // Earlier: today's shelf, by its own rules.
    await tab(page, "earlier").click();
    await expect(page.locator("#wikiList .wiki-list-shelf")).toHaveCount(1);
    await expect(page.locator('#wikiList [data-tab-head="earlier"] .wiki-sec-label')).toHaveText("1 series");
    await expect(page.locator("#wikiCount")).toHaveText(`2 / ${PAGES.length}`);
  });

  test("the chosen tab is remembered per wiki through a reload", async ({ page }) => {
    await open(page);
    await tab(page, "latest").click();
    expect(await page.evaluate((k) => localStorage.getItem(k), TAB_KEY(TABS))).toBe("latest");
    await page.reload();
    await expect(tab(page, "latest")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('#wikiList .wiki-list-item[data-section="latest"]').first()).toBeVisible();
    // ← → move between the tabs.
    await tab(page, "latest").focus();
    await page.keyboard.press("ArrowRight");
    await expect(tab(page, "earlier")).toHaveAttribute("aria-selected", "true");
    await expect(tab(page, "earlier")).toBeFocused();
  });

  test("D15: the open page in another tab gets a line naming it; a click goes there", async ({ page }) => {
    await open(page, TABS, `&relPath=${encodeURIComponent("archive/ser-1.md")}`);
    await expect(page.locator(".wiki-article h1, #articleWrap h1").first()).toContainText("Series one");
    // Still the Efforts tab: it never switches by itself.
    await expect(tab(page, "efforts")).toHaveAttribute("aria-selected", "true");
    const line = page.locator("#wikiList [data-rail-tab-go]");
    await expect(line).toHaveAttribute("data-rail-tab-go", "earlier");
    await expect(line).toContainText("Series one");
    await expect(line).toContainText("in Earlier →");
    await line.click();
    await expect(tab(page, "earlier")).toHaveAttribute("aria-selected", "true");
    await expect(pageRow(page, "archive/ser-1.md")).toHaveClass(/\bactive\b/);
    await expect(page.locator("#wikiList [data-rail-tab-go]")).toHaveCount(0);
  });

  test("D15 by keyboard: Enter on the line puts focus on the page's row in the other tab", async ({ page }) => {
    await open(page, TABS, `&relPath=${encodeURIComponent("archive/ser-1.md")}`);
    await page.locator("#wikiList [data-rail-tab-go]").focus();
    await page.keyboard.press("Enter");
    await expect(tab(page, "earlier")).toHaveAttribute("aria-selected", "true");
    await expect(pageRow(page, "archive/ser-1.md")).toBeFocused();
  });

  test("D14: a search hides the tabs and draws the flat list", async ({ page }) => {
    await open(page);
    await page.locator("#wikiSearch").fill("plan");
    await expect(tabRow(page)).toBeHidden();
    await expect(page.locator("#wikiList .wiki-list-sec, #wikiList .wiki-list-group")).toHaveCount(0);
    // The five titles that say «plan», one flat row each.
    await expect(page.locator("#wikiList .wiki-list-item")).toHaveCount(5);
    await page.locator("#wikiSearch").fill("");
    await expect(tabRow(page)).toBeVisible();
  });

  test("everything an open sub-effort draws sits one step under its parent, at 300 and 260 px, in both lenses", async ({ page }) => {
    await open(page);
    for (const width of [null, 260]) {
      await page.evaluate(([k, v]) => (v ? localStorage.setItem(k!, v) : localStorage.removeItem(k!)), [RAIL_WIDTH_KEY, width ? String(width) : ""]);
      await page.reload();
      for (const lens of ["all", "overview"] as const) {
        await page.locator(`#wikiList [data-rail-lens="${lens}"]`).click();
        await expect(page.locator(`#wikiList [data-rail-lens="${lens}"]`)).toHaveAttribute("aria-pressed", "true");
        const where = `${width ?? 300}px ${lens}`;
        await expect(effortRow(page, "alpha-sub").locator(".wiki-effort-fold")).toHaveAttribute("aria-expanded", "true");
        const parentRow = (await pageRow(page, "plans/alpha.md").boundingBox())!;
        const subRow = (await pageRow(page, "plans/sub.md").boundingBox())!;
        const parentHead = (await effortRow(page, "alpha").boundingBox())!;
        const subHead = (await effortRow(page, "alpha-sub").boundingBox())!;
        expect(subHead.x, `${where}: heading`).toBeGreaterThan(parentHead.x);
        expect(subRow.x, `${where}: a sub-effort's row starts right of its parent's row`).toBeGreaterThan(parentRow.x);
        expect(subRow.x + subRow.width, `${where}: inside the rail`).toBeLessThanOrEqual(parentRow.x + parentRow.width + 0.5);
        // Its «+N more» and the series drawn at its foot sit one step in too.
        const more = (await page.locator("#wikiList .wiki-list-more.wiki-effort-more").boundingBox())!;
        const series = (await page.locator('#wikiList .wiki-list-group.series.in-effort[data-group="series:hs"]').boundingBox())!;
        expect(more.x, `${where}: «+N more»`).toBeGreaterThan(parentRow.x);
        expect(series.x, `${where}: the hosted series fold`).toBeGreaterThan(parentRow.x);
      }
    }
  });

  test("the tab row fits on one row at the 300 px default and the 260 px minimum, in both themes, with two-digit counts", async ({ page }) => {
    await open(page, BIG);
    await expect(page.locator("#wikiRailTabs [data-rail-tab]")).toHaveText([`Efforts${BIG_N}`, "Latest", `Earlier${BIG_N}`]);
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const width of [null, 260]) {
        await page.evaluate(([k, v]) => (v ? localStorage.setItem(k!, v) : localStorage.removeItem(k!)), [RAIL_WIDTH_KEY, width ? String(width) : ""]);
        await page.reload();
        await expect(tab(page, "efforts")).toBeVisible();
        const geo = await page.locator("#wikiRailTabs").evaluate((el) => {
          const tabs = Array.from(el.querySelectorAll<HTMLElement>("[data-rail-tab]")).map((t) => t.getBoundingClientRect());
          const box = el.getBoundingClientRect();
          // A label clipped inside a shrunken button would still pass the box
          // checks: each tab's content must fit its own box too.
          const clipped = Array.from(el.querySelectorAll<HTMLElement>("[data-rail-tab]")).filter((t) => t.scrollWidth > t.clientWidth).map((t) => `${t.textContent} ${t.scrollWidth}>${t.clientWidth}`);
          return { tops: tabs.map((t) => Math.round(t.top)), right: Math.max(...tabs.map((t) => t.right)), boxRight: box.right, rail: document.getElementById("wikiRailPane")!.getBoundingClientRect().width, clipped };
        });
        expect(geo.clipped, `${scheme} ${width ?? 300}px: no label overflows its tab`).toEqual([]);
        expect(Math.round(geo.rail), `${scheme} rail`).toBe(width ?? 300);
        expect(new Set(geo.tops).size, `${scheme} ${width ?? 300}px: one row`).toBe(1);
        expect(geo.right, `${scheme} ${width ?? 300}px: inside the rail`).toBeLessThanOrEqual(geo.boxRight);
      }
    }
  });

  test("a themes map: the first tab says Themes", async ({ page }) => {
    await open(page, THEMES);
    await expect(page.locator("#wikiRailTabs [data-rail-tab]")).toHaveText(["Themes2", "Latest", "Earlier0"]);
    await expect(page.locator('#wikiList [data-tab-head="efforts"] .wiki-sec-label')).toHaveText("2 themes");
  });

  test("a wiki with no map: today's rail, Pick up included, no tab row", async ({ page }) => {
    await open(page, NOMAP);
    await expect(tabRow(page)).toBeHidden();
    await expect(page.locator('#wikiList .wiki-list-sec[data-section="pickup"]')).toHaveCount(1);
    await expect(page.locator("#wikiList .wiki-pickup-row")).not.toHaveCount(0);
    await expect(page.locator('#wikiList .wiki-list-sec[data-section="activity"]')).toHaveCount(1);
    await expect(page.locator("#wikiList [data-tab-head]")).toHaveCount(0);
  });

  test("earlier efforts: headings with «earlier» and a day, the tree, the link to the effort page", async ({ page }) => {
    await open(page, PAST);
    await tab(page, "earlier").click();
    await expect(tab(page, "earlier")).toHaveText("Earlier3");
    await expect(page.locator('#wikiList [data-tab-head="earlier"] .wiki-sec-label')).toHaveText("2 earlier efforts · 1 series");
    // Newest last work first, the sub-effort under its parent, all closed, the shelf below.
    expect(await effortRows(page).evaluateAll((els) => els.map((e) => [e.getAttribute("data-effort"), e.classList.contains("sub"), e.classList.contains("folded")]))).toEqual([["pond", false, true], ["frogs", true, true]]);
    expect((await page.locator("#wikiList .wiki-list-shelf").boundingBox())!.y).toBeGreaterThan((await effortRow(page, "frogs").boundingBox())!.y);
    const state = `earlier · ${osloDay(NOW - 40 * DAY)}`;
    await expect(effortRow(page, "pond").locator(".wiki-effort-state")).toContainText(state);
    await effortRow(page, "pond").locator(".wiki-effort-info").click();
    await expect(page.locator("#wikiEffortPop .wiki-effort-state")).toHaveText(state);
    await page.keyboard.press("Escape");
    // Open in All: the tree.
    await page.locator('#wikiList [data-rail-lens="all"]').click();
    await effortRow(page, "pond").locator(".wiki-effort-fold").click();
    const level = (rel: string) => pageRow(page, rel).getAttribute("data-tree-level");
    expect([await level("plans/pond.md"), await level("plans/pond-fish.md"), await level("plans/Pond-reeds.md")]).toEqual(["0", "1", "2"]);
    // Remembered through a reload.
    await page.reload();
    await expect(pageRow(page, "plans/pond-fish.md")).toBeVisible();
    // The link opens the effort, not «no longer in the map».
    await effortRow(page, "pond").hover();
    await effortRow(page, "pond").locator(".wiki-effort-open").click();
    const article = page.locator("#wikiEffortPage");
    await expect(article.locator("h1")).toHaveText("Pond work");
    await expect(article).toContainText("About Pond work.");
    await expect(article.locator("[data-effort-last-active]")).toHaveText(`last worked on ${osloDay(NOW - 40 * DAY)}`);
    expect(await article.locator(".wiki-ef-page").evaluateAll((els) => els.map((e) => e.getAttribute("data-depth")))).toEqual(["0", "1", "2"]);
    await expect(article).not.toContainText("no longer in the map");
  });

  test("«Earlier in this effort»: a closed fold under the living effort, its rows one step in and inside the rail; each page is drawn once", async ({ page }) => {
    await open(page, PAST);
    await page.locator('#wikiList [data-rail-lens="all"]').click();
    expect(await effortRows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-effort")))).toEqual(["kite"]);
    const sub = page.locator('#wikiList [data-earlier-in="kite"]');
    await expect(sub).toContainText("Earlier in this effort");
    await expect(sub).toContainText("2 pages");
    await expect(pageRow(page, "plans/kite-tail.md")).toHaveCount(0);
    await sub.locator("button").click();
    await expect(pageRow(page, "plans/kite-knots.md")).toHaveAttribute("data-tree-level", "1");
    for (const width of [null, 260]) {
      await page.evaluate(([k, v]) => (v ? localStorage.setItem(k!, v) : localStorage.removeItem(k!)), [RAIL_WIDTH_KEY, width ? String(width) : ""]);
      await page.reload();
      // Drawn only once the map and the list have loaded: the boot paint before it is replaced.
      await expect(pageRow(page, "plans/kite-tail.md")).toHaveAttribute("data-tree-level", "0");
      const own = (await pageRow(page, "plans/kite.md").boundingBox())!;
      const past = (await pageRow(page, "plans/kite-tail.md").boundingBox())!;
      expect(past.x, `${width ?? 300}px`).toBeGreaterThan(own.x);
      expect(past.x + past.width, `${width ?? 300}px: inside the rail`).toBeLessThanOrEqual(own.x + own.width + 0.5);
    }
    // Every fold of both tabs open: no page is drawn twice, and only moss, in nothing, is missing.
    await page.evaluate(([k]) => localStorage.setItem(k!, JSON.stringify(["earlier-in:kite", "earlier:pond", "earlier:frogs", "section:earlier-work", "series:ser"])), [`muninn.wiki.folds.v1:${PAST}`]);
    await page.reload();
    const drawn = () => page.locator("#wikiList .wiki-list-item").evaluateAll((els) => els.map((e) => e.getAttribute("data-relpath")!));
    await expect(pageRow(page, "plans/kite-tail.md")).toBeVisible();
    const efforts = await drawn();
    await tab(page, "earlier").click();
    await expect(pageRow(page, "plans/frogs.md")).toBeVisible();
    const all = [...efforts, ...(await drawn())].sort();
    expect(all).toEqual(PAST_PAGES.map(([rel]) => rel).filter((r) => r !== "plans/moss.md").sort());
  });

  test("a Latest chip opens the effort where it is drawn: an earlier one in Earlier, an earlier page under its living effort", async ({ page }) => {
    await open(page, PAST);
    await tab(page, "latest").click();
    await pageRow(page, "plans/pond-fish.md").locator("[data-rail-effort-jump]").click();
    await expect(tab(page, "earlier")).toHaveAttribute("aria-selected", "true");
    await expect(pageRow(page, "plans/pond-fish.md")).toBeVisible();
    await tab(page, "latest").click();
    await pageRow(page, "plans/kite-tail.md").locator("[data-rail-effort-jump]").click();
    await expect(tab(page, "efforts")).toHaveAttribute("aria-selected", "true");
    await expect(pageRow(page, "plans/kite-tail.md")).toBeVisible();
  });

  test("an effort drawn only for its earlier pages: ⓘ opens its summary, and the heading says what it holds", async ({ page }) => {
    const file = path.join(roots[PAST]!, PAST_FILE);
    try {
      await writeFile(file, JSON.stringify({ ...PAST_LIST, entries: [...PAST_LIST.entries, pastEntry("tent", "Tent work", ["plans/moss.md"])] }), "utf8");
      await open(page, PAST);
      await page.locator('#wikiList [data-rail-lens="all"]').click();
      await effortRow(page, "tent").locator(".wiki-effort-info").click();
      await expect(page.locator("#wikiEffortPop")).toContainText("Folded up.");
      await expect(effortRow(page, "tent").locator(".wiki-effort-meta")).toContainText("1 earlier page");
    } finally {
      await writeFile(file, JSON.stringify(PAST_LIST), "utf8");
    }
  });

  test.describe("a placed list", () => {
    const file = () => path.join(roots[PAST]!, PAST_FILE);
    const chip = (page: Page, c: string) => page.locator(`#wikiList [data-rail-earlier-chip="${c}"]`);
    const shelf = (page: Page) => page.locator("#wikiList .wiki-list-shelf");
    const efforts = (page: Page) => effortRows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-effort")));
    test.afterEach(async () => {
      await writeFile(file(), JSON.stringify(PAST_LIST), "utf8");
    });

    test("the shelf is there with no mark; with it the series is an effort with its tree, and a page", async ({ page }) => {
      await open(page, PAST);
      await tab(page, "earlier").click();
      await expect(shelf(page)).toHaveCount(1);
      await expect(page.locator("#wikiList .wiki-earlier-chips")).toHaveCount(0);
      await writeFile(file(), JSON.stringify(PLACED_LIST), "utf8");
      await page.reload();
      await expect(effortRow(page, "ser")).toBeVisible();
      await expect(shelf(page)).toHaveCount(0);
      await expect(page.locator("#wikiList .wiki-list-group.series")).toHaveCount(0);
      await expect(tab(page, "earlier")).toHaveText("Earlier3");
      await expect(page.locator('#wikiList [data-tab-head="earlier"] .wiki-sec-label')).toHaveText("3 earlier efforts");
      expect(await efforts(page)).toEqual(["pond", "frogs", "ser"]);
      await page.locator('#wikiList [data-rail-lens="all"]').click();
      await effortRow(page, "ser").locator(".wiki-effort-fold").click();
      await expect(pageRow(page, "archive/ser-1.md")).toHaveAttribute("data-tree-level", "1");
      await expect(pageRow(page, "archive/ser-2.md")).toHaveAttribute("data-tree-level", "0");
      await effortRow(page, "ser").hover();
      await effortRow(page, "ser").locator(".wiki-effort-open").click();
      await expect(page.locator("#wikiEffortPage h1")).toHaveText("Old series");
      await expect(page.locator("#wikiEffortPage")).toContainText("not in the work map now");
    });

    test("the chips split the efforts and list the page in none; the tab's number stays; a jump and leaving the tab set All", async ({ page }) => {
      await writeFile(file(), JSON.stringify(PLACED_LIST), "utf8");
      await open(page, PAST);
      await tab(page, "earlier").click();
      await expect(page.locator("#wikiList .wiki-earlier-chip")).toHaveText(["All3", "Open ends1", "Finished2", "Not in an effort1"]);
      await expect(chip(page, "all")).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#wikiCount")).toHaveText(`6 / ${PAST_PAGES.length}`);
      await chip(page, "open").click();
      await expect(chip(page, "open")).toHaveAttribute("aria-pressed", "true");
      await expect(chip(page, "open")).toBeFocused();
      expect(await efforts(page)).toEqual(["frogs"]);
      await expect(page.locator("#wikiCount")).toHaveText(`1 / ${PAST_PAGES.length}`);
      await expect(tab(page, "earlier")).toHaveText("Earlier3");
      await chip(page, "finished").click();
      expect(await efforts(page)).toEqual(["pond", "ser"]);
      await chip(page, "none").click();
      expect(await efforts(page)).toEqual([]);
      await expect(page.locator("#wikiList .wiki-list-item")).toHaveCount(1);
      await expect(pageRow(page, "plans/moss.md")).toBeVisible();
      await expect(page.locator("#wikiCount")).toHaveText(`1 / ${PAST_PAGES.length}`);
      // Latest's chip opens the effort, under All.
      await tab(page, "latest").click();
      await pageRow(page, "plans/frogs.md").locator("[data-rail-effort-jump]").click();
      await expect(chip(page, "all")).toHaveAttribute("aria-pressed", "true");
      await expect(pageRow(page, "plans/frogs.md")).toBeVisible();
      // Not remembered.
      await chip(page, "finished").click();
      await page.reload();
      await expect(chip(page, "all")).toHaveAttribute("aria-pressed", "true");
    });

    test("the open page under a chip that hides its effort: the line names this tab, and a click shows it", async ({ page }) => {
      await writeFile(file(), JSON.stringify(PLACED_LIST), "utf8");
      await open(page, PAST, `&relPath=${encodeURIComponent("plans/pond-fish.md")}`);
      await tab(page, "earlier").click();
      await expect(pageRow(page, "plans/pond-fish.md")).toHaveClass(/\bactive\b/);
      await chip(page, "open").click();
      await expect(pageRow(page, "plans/pond-fish.md")).toHaveCount(0);
      const line = page.locator("#wikiList [data-rail-tab-go]");
      await expect(line).toContainText("in Earlier →");
      await line.click();
      await expect(chip(page, "all")).toHaveAttribute("aria-pressed", "true");
      await expect(pageRow(page, "plans/pond-fish.md")).toBeVisible();
      await expect(line).toHaveCount(0);
    });

    test("Enter on that line keeps the keyboard in the list: on the page's row, or on its effort's heading when no row is drawn; a mouse click moves no focus", async ({ page }) => {
      await writeFile(file(), JSON.stringify(PLACED_LIST), "utf8");
      const line = page.locator("#wikiList [data-rail-tab-go]");
      const at = `&relPath=${encodeURIComponent("plans/pond-fish.md")}`;
      await open(page, PAST, at);
      await tab(page, "earlier").click();
      await chip(page, "open").click();
      await line.focus();
      await page.keyboard.press("Enter");
      await expect(chip(page, "all")).toHaveAttribute("aria-pressed", "true");
      await expect(pageRow(page, "plans/pond-fish.md")).toBeFocused();
      // The reader switches window and comes back: the browser then sends the
      // focused element a blur and keeps it the active one, as this event does.
      await pageRow(page, "plans/pond-fish.md").evaluate((row) => row.dispatchEvent(new FocusEvent("blur")));
      await expect(pageRow(page, "plans/pond-fish.md")).toHaveAttribute("tabindex", "-1");
      await expect(pageRow(page, "plans/pond-fish.md")).toBeFocused();
      // Tab goes on from the row, not from the top of the page.
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !!document.activeElement?.closest("#wikiList"))).toBe(true);
      await expect(pageRow(page, "plans/pond-fish.md")).not.toHaveAttribute("tabindex");
      await chip(page, "open").click();
      await line.click();
      await expect(pageRow(page, "plans/pond-fish.md")).toBeVisible();
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      // Pinned: the Earlier tab has the effort, and no row of the page. The
      // effort is looked up by the folded path, and this one has a capital.
      await page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [`muninn.wiki.pins.v1:${PAST}`, JSON.stringify(["plans/Pond-reeds.md"])]);
      await page.goto(`${BASE}/wiki?wiki=${PAST}&relPath=${encodeURIComponent("plans/Pond-reeds.md")}`);
      await chip(page, "open").click();
      await line.focus();
      await page.keyboard.press("Enter");
      await expect(pageRow(page, "plans/Pond-reeds.md")).toHaveCount(0);
      await expect(effortRow(page, "pond").locator(".wiki-effort-fold")).toBeFocused();
    });

    test("the mark going and coming back at listing refreshes takes the shelf away and back, and puts the chip on All", async ({ page }) => {
      await page.clock.install();
      await open(page, PAST);
      await tab(page, "earlier").click();
      await expect(shelf(page)).toHaveCount(1);
      const rewrite = async (list: object) => {
        await writeFile(file(), JSON.stringify(list), "utf8");
        await page.clock.fastForward(WIKI_REFETCH_MIN_INTERVAL_MS + 1_000);
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      };
      await rewrite(PLACED_LIST);
      await expect(shelf(page)).toHaveCount(0);
      await chip(page, "none").click();
      await page.locator("#wikiSearch").fill("plan");
      await expect(tabRow(page)).toBeHidden();
      await page.locator("#wikiSearch").fill("");
      await expect(chip(page, "none")).toHaveAttribute("aria-pressed", "true");
      await rewrite(PAST_LIST);
      await expect(shelf(page)).toHaveCount(1);
      await expect(page.locator("#wikiList .wiki-earlier-chips")).toHaveCount(0);
      await rewrite(PLACED_LIST);
      await expect(shelf(page)).toHaveCount(0);
      await expect(chip(page, "all")).toHaveAttribute("aria-pressed", "true");
      expect(await efforts(page)).toEqual(["pond", "frogs", "ser"]);
    });

    test("the chips stay inside the rail at 300 and 260 px, in both themes", async ({ page }) => {
      await writeFile(file(), JSON.stringify(PLACED_LIST), "utf8");
      await open(page, PAST);
      await tab(page, "earlier").click();
      for (const scheme of ["dark", "light"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        for (const width of [null, 260]) {
          await page.evaluate(([k, v]) => (v ? localStorage.setItem(k!, v) : localStorage.removeItem(k!)), [RAIL_WIDTH_KEY, width ? String(width) : ""]);
          await page.reload();
          await expect(chip(page, "none")).toBeVisible();
          const over = await page.locator("#wikiList").evaluate((list) => {
            const right = list.getBoundingClientRect().left + list.clientWidth;
            return Array.from(list.querySelectorAll<HTMLElement>(".wiki-earlier-chip")).filter((c) => c.getBoundingClientRect().right > right || c.scrollWidth > c.clientWidth).map((c) => c.textContent);
          });
          expect(over, `${scheme} ${width ?? 300}px`).toEqual([]);
        }
      }
    });
  });

  test.describe("a preview of the run over the rest", () => {
    const file = () => path.join(roots[NEXT]!, PREVIEW_FILE);
    const chip = (page: Page, c: string) => page.locator(`#wikiList [data-rail-earlier-chip="${c}"]`);
    const line = (page: Page) => page.locator("#wikiList .wiki-rail-preview-line");
    const heading = (page: Page, id: string) => page.locator(`#wikiList [data-preview-effort="${id}"]`);
    const listHtml = (page: Page) => page.locator("#wikiList").innerHTML();
    const refresh = async (page: Page) => {
      await page.clock.fastForward(WIKI_REFETCH_MIN_INTERVAL_MS + 1_000);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    };
    test.afterEach(async () => {
      await rm(file(), { force: true });
    });

    test("written, edited, broken and deleted on disk, it comes and goes at listing refreshes; the other chips and tabs never change", async ({ page }) => {
      // Four refreshes move the clock on by two minutes, and `others` holds Latest's day labels.
      await page.clock.install({ time: clearOfMidnight() });
      await open(page, NEXT);
      // The tabs come with the work map, after the pages.
      await expect(tabRow(page)).toBeVisible();
      const others = async () => {
        const out: string[] = [await tabRow(page).innerText()];
        for (const t of ["efforts", "latest"]) {
          await tab(page, t).click();
          await expect(tab(page, t)).toHaveAttribute("aria-selected", "true");
          out.push(await listHtml(page));
        }
        await tab(page, "earlier").click();
        await chip(page, "none").click();
        out.push((await pageRow(page, "plans/moss.md").innerHTML()) + (await page.locator("#wikiCount").textContent()));
        return out;
      };
      const before = await others();
      await expect(page.locator("#wikiList .wiki-earlier-chip")).toHaveText(["All1", "Open ends0", "Finished1", "Not in an effort5"]);

      await writeFile(file(), JSON.stringify(PREVIEW), "utf8");
      await refresh(page);
      await expect(line(page)).toHaveText("Preview: 1 new effort, 1 that gets pages, 4 pages placed, nothing written");
      await expect(page.locator("#wikiList .wiki-earlier-chip")).toHaveText(["All1", "Open ends0", "Finished1", "Not in an effort5", "Preview2"]);
      expect(await others()).toEqual(before);

      await chip(page, "preview").click();
      await expect(chip(page, "preview")).toBeFocused();
      expect(await page.locator("#wikiList [data-preview-effort]").evaluateAll((els) => els.map((e) => e.getAttribute("data-preview-effort")))).toEqual(["moss", "kite"]);
      await expect(page.locator("#wikiCount")).toHaveText(`4 / ${NEXT_PAGES.length}`);
      // Open from the start, the tree in both lenses.
      const level = (rel: string) => pageRow(page, rel).getAttribute("data-tree-level");
      for (const lens of ["overview", "all"]) {
        await page.locator(`#wikiList [data-rail-lens="${lens}"]`).click();
        await expect(page.locator(`#wikiList [data-rail-lens="${lens}"]`)).toHaveAttribute("aria-pressed", "true");
        expect([await level("plans/moss.md"), await level("plans/moss-two.md"), await level("archive/moss-report.md")]).toEqual(["0", "1", "2"]);
      }
      await expect(heading(page, "moss")).toContainText("new");
      await expect(heading(page, "moss").locator("a")).toHaveCount(0);
      await expect(heading(page, "kite")).toContainText("gets 1 page");
      // The hovers say it is the preview.
      await expect(pageRow(page, "plans/moss.md")).toHaveAttribute("title", /Preview: in the new effort Moss garden\. Nothing is written yet/);
      await expect(pageRow(page, "archive/kite-report.md")).toHaveAttribute("title", /Preview: the effort Kite work would get this page\. Nothing is written yet/);
      await expect(pageRow(page, "plans/moss.md").locator(".wiki-effort-role")).toHaveAttribute("title", "Role in the previewed effort: plan");
      // A heading closes and keeps the focus, and nothing of it is stored.
      const stored = () => page.evaluate(() => JSON.stringify(localStorage));
      const was = await stored();
      await heading(page, "moss").locator("button").click();
      await expect(pageRow(page, "plans/moss.md")).toHaveCount(0);
      await expect(heading(page, "moss").locator("button")).toBeFocused();
      await expect(page.locator("#wikiCount")).toHaveText(`4 / ${NEXT_PAGES.length}`);
      expect(await stored()).toBe(was);

      // A session renames it: the chip stays on.
      await writeFile(file(), JSON.stringify(PREVIEW).replace("Moss garden", "Moss in the garden"), "utf8");
      await refresh(page);
      await expect(heading(page, "moss")).toContainText("Moss in the garden");
      await expect(chip(page, "preview")).toHaveAttribute("aria-pressed", "true");
      await writeFile(file(), "{", "utf8");
      await refresh(page);
      await expect(line(page)).toHaveText("The preview of new efforts could not be read, so it is not shown.");
      await expect(chip(page, "preview")).toHaveCount(0);
      await expect(chip(page, "all")).toHaveAttribute("aria-pressed", "true");
      await rm(file());
      await refresh(page);
      await expect(line(page)).toHaveCount(0);
      expect(await others()).toEqual(before);
    });

    /** Hold every map GET from here on, and watch each change of the rail for a
     *  moment with no tab. `letThrough` lets the held ones go. */
    const slowed = async (page: Page) => {
      const held: (() => void)[] = [];
      await page.route("**/api/wiki/work-map?*", async (route) => {
        await new Promise<void>((r) => held.push(r));
        await route.continue();
      });
      await page.evaluate(() => {
        const w = window as unknown as { tablessPaints: number; railPaints: number };
        w.tablessPaints = 0;
        w.railPaints = 0;
        const row = document.getElementById("wikiRailTabs")!;
        const list = document.getElementById("wikiList")!;
        new MutationObserver((ms) => {
          // One record per `innerHTML` swap, so two paints in one tick count as two.
          w.railPaints += ms.filter((m) => m.target === list && m.type === "childList").length;
          if (row.hidden || !row.querySelector("[data-rail-tab]") || !list.querySelector("[data-tab-head]")) w.tablessPaints++;
        }).observe(row.parentElement!, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
      });
      return {
        held,
        letThrough: () => held.splice(0).forEach((go) => go()),
        seen: () => page.evaluate(() => { const w = window as unknown as { tablessPaints: number; railPaints: number }; return { tabless: w.tablessPaints, paints: w.railPaints }; }),
      };
    };

    test("an edit while a person reads: with a slow GET the tab never goes, and the scroll place and the focused heading stay", async ({ page }) => {
      await writeFile(file(), JSON.stringify(PREVIEW), "utf8");
      await page.clock.install();
      await open(page, NEXT);
      await page.setViewportSize({ width: 1400, height: 430 });
      await tab(page, "earlier").click();
      await chip(page, "preview").click();
      const list = page.locator("#wikiList");
      const toggle = heading(page, "kite").locator("button");
      await toggle.focus();
      await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      const top = await list.evaluate((el) => el.scrollTop);
      expect(top).toBeGreaterThan(50);
      const gate = await slowed(page);
      const place = async () => [await list.evaluate((el) => el.scrollTop), await toggle.evaluate((el) => el === document.activeElement)];

      await writeFile(file(), JSON.stringify(PREVIEW).replace("Moss garden", "Moss bed"), "utf8");
      await refresh(page);
      await expect.poll(() => gate.held.length).toBe(1);
      await expect.poll(async () => (await gate.seen()).paints).toBe(1);
      await expect(heading(page, "moss")).toContainText("Moss garden");
      await expect(chip(page, "preview")).toHaveAttribute("aria-pressed", "true");
      expect(await place()).toEqual([top, true]);
      gate.letThrough();
      await expect(heading(page, "moss")).toContainText("Moss bed");
      expect(await place()).toEqual([top, true]);
      // One paint for the listing, one for the map.
      expect(await gate.seen()).toEqual({ tabless: 0, paints: 2 });
      expect(gate.held).toHaveLength(0);
    });

    test("a map GET that fails once is sent again at the next listing refresh, though the listing is the same, and never by a repaint", async ({ page }) => {
      await writeFile(file(), JSON.stringify(PREVIEW), "utf8");
      await page.clock.install();
      await open(page, NEXT);
      await page.setViewportSize({ width: 1400, height: 430 });
      await tab(page, "earlier").click();
      await chip(page, "preview").click();
      const list = page.locator("#wikiList");
      const toggle = heading(page, "kite").locator("button");
      let maps = 0;
      await page.route("**/api/wiki/work-map?*", (route) => (++maps === 1 ? route.fulfill({ status: 500, body: "{}" }) : route.continue()));
      let listings = 0;
      page.on("response", (r) => { if (r.url().includes("/api/wiki/pages")) listings++; });
      await writeFile(file(), JSON.stringify(PREVIEW).replace("Moss garden", "Moss bed"), "utf8");
      await refresh(page);
      await expect.poll(() => maps).toBe(1);
      // Repaints of the reader's own: the old body, and no GET.
      for (const c of ["none", "preview"]) await chip(page, c).click();
      await expect(heading(page, "moss")).toContainText("Moss garden");
      expect(maps).toBe(1);

      await toggle.focus();
      await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      const top = await list.evaluate((el) => el.scrollTop);
      expect(top).toBeGreaterThan(50);
      await refresh(page);
      await expect(heading(page, "moss")).toContainText("Moss bed");
      expect([await list.evaluate((el) => el.scrollTop), await toggle.evaluate((el) => el === document.activeElement)]).toEqual([top, true]);
      expect([maps, listings]).toEqual([2, 2]);
      await refresh(page);
      await expect.poll(() => listings).toBe(3);
      expect(maps).toBe(2);
    });

    test("a preview that is written while the Efforts tab is read: the tab never goes and its heading keeps the focus", async ({ page }) => {
      await page.clock.install();
      await open(page, NEXT);
      const toggle = effortRow(page, "kite").locator("[data-fold-key]").first();
      await toggle.focus();
      const before = await listHtml(page);
      const gate = await slowed(page);
      await writeFile(file(), JSON.stringify(PREVIEW), "utf8");
      await refresh(page);
      await expect.poll(() => gate.held.length).toBe(1);
      await expect.poll(async () => (await gate.seen()).paints).toBe(1);
      expect(await listHtml(page)).toBe(before);
      await expect(toggle).toBeFocused();
      gate.letThrough();
      await expect.poll(async () => (await gate.seen()).paints).toBe(2);
      expect(await gate.seen()).toEqual({ tabless: 0, paints: 2 });
      expect(await listHtml(page)).toBe(before);
      await expect(toggle).toBeFocused();
    });

    test("a living effort's heading opens its page, which says nothing of the preview; the open page keeps its heading open", async ({ page }) => {
      await writeFile(file(), JSON.stringify(PREVIEW), "utf8");
      await open(page, NEXT, `&relPath=${encodeURIComponent("plans/moss-two.md")}`);
      await tab(page, "earlier").click();
      await expect(page.locator("#wikiList [data-rail-tab-go]")).toContainText("in Latest →");
      await chip(page, "preview").click();
      await expect(page.locator("#wikiList [data-rail-tab-go]")).toHaveCount(0);
      await expect(pageRow(page, "plans/moss-two.md")).toHaveClass(/\bactive\b/);
      await expect(heading(page, "moss").locator("button")).toBeDisabled();
      await heading(page, "kite").hover();
      await heading(page, "kite").locator(".wiki-effort-open").click();
      const article = page.locator("#wikiEffortPage");
      await expect(article.locator("h1")).toHaveText("Kite work");
      await expect(article).not.toContainText("Kite report");
      // Not remembered.
      await page.reload();
      await expect(chip(page, "all")).toHaveAttribute("aria-pressed", "true");
    });

    test("the line, the chips and the headings stay inside the rail at 300 and 260 px, in both themes", async ({ page }) => {
      await writeFile(file(), JSON.stringify(PREVIEW), "utf8");
      await open(page, NEXT);
      await tab(page, "earlier").click();
      for (const scheme of ["dark", "light"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        for (const width of [null, 260]) {
          await page.evaluate(([k, v]) => (v ? localStorage.setItem(k!, v) : localStorage.removeItem(k!)), [RAIL_WIDTH_KEY, width ? String(width) : ""]);
          await page.reload();
          await chip(page, "preview").click();
          await expect(heading(page, "moss")).toBeVisible();
          const over = await page.locator("#wikiList").evaluate((list) => {
            const right = list.getBoundingClientRect().left + list.clientWidth;
            return Array.from(list.querySelectorAll<HTMLElement>(".wiki-earlier-chip, .wiki-rail-preview-line, [data-preview-effort], .wiki-list-item"))
              .filter((c) => c.getBoundingClientRect().right > right + 0.5 || c.scrollWidth > c.clientWidth)
              .map((c) => c.textContent);
          });
          expect(over, `${scheme} ${width ?? 300}px`).toEqual([]);
        }
      }
    });
  });

  test("a rewrite of the earlier list alone is on screen after a listing refresh, and a broken one says so", async ({ page }) => {
    await page.clock.install();
    await open(page, PAST);
    await tab(page, "earlier").click();
    await expect(effortRows(page)).toHaveCount(2);
    const refresh = async () => {
      await page.clock.fastForward(WIKI_REFETCH_MIN_INTERVAL_MS + 1_000);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    };
    const file = path.join(roots[PAST]!, PAST_FILE);
    try {
      await writeFile(file, JSON.stringify({ ...PAST_LIST, entries: [...PAST_LIST.entries, pastEntry("moss", "Moss work", ["plans/moss.md"])] }), "utf8");
      await refresh();
      await expect(effortRow(page, "moss")).toBeVisible();
      await expect(page.locator('#wikiList [data-tab-head="earlier"] .wiki-sec-label')).toHaveText("3 earlier efforts · 1 series");
      await writeFile(file, "{", "utf8");
      await refresh();
      await expect(page.locator("#wikiList .wiki-rail-earlier-error")).toBeVisible();
      await expect(effortRows(page)).toHaveCount(0);
      await expect(page.locator("#wikiList .wiki-list-shelf")).toHaveCount(1);
    } finally {
      await writeFile(file, JSON.stringify(PAST_LIST), "utf8");
    }
  });
});
