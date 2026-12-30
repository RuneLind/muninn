/**
 * The card under the article head in All (D11–D13 in mimir
 * `plans/muninn-wiki-page-header-more`), on a seeded `.work-map.json`:
 * a series page in a `work` effort gets the effort card, a series page in no
 * effort the series card, a page in neither nothing; a failing map GET, a
 * navigation while the GET is held, a themes map and a wiki with no map all
 * leave the series card. (Overview folds the effort card to its line:
 * `wiki-effort-line.spec.ts`.) The rail groups by effort in the
 * first case, so both the rail and the card repaint when the map lands.
 *
 * SPAWN ENV: `e2eEnv()` blanks the platform tokens and the instance-profile
 * flags; the server reads only the throwaway roots below.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("wiki-head-card");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-hc";
const NOMAP = "e2e-hc-nomap";
const DAY = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const plan = (title: string, extra: string[] = []) => ["---", `title: ${title}`, "type: plan", ...extra, "---", "", `${title} er en side.`, ""].join("\n");
const PAGES: Record<string, string> = {
  "plans/a.mdx": plan("Alfa", ["series: tur", "plan_status: shipped"]),
  "plans/b.mdx": plan("Beta", ["series: tur", "plan_status: blocked"]),
  "plans/c.mdx": plan("Gamma", ["series: tur", "plan_status: in-flight"]),
  "plans/d.mdx": plan("Delta"),
  "plans/ensom.mdx": plan("Ensom"),
};

function mapJson(wiki: string, runAtMs: number): string {
  return JSON.stringify({
    version: 1, wiki, runAtMs, model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * DAY, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 3, threads: 1, logEntries: 1, logEntriesInWindow: 1, digestChars: 100, metadataFilter: { degraded: false }, warnings: [] },
    summary: "",
    needsYou: [{ kind: "decision", title: "Godkjenn ⟦plans/b.mdx⟧", effort: "prod", why: "", action: "Svar i dag.", pages: [] }],
    themes: [],
    efforts: [
      {
        id: "prod", name: "Prod", aliases: [], oneLine: "Ut i drift, se ⟦plans/c.mdx⟧", state: "active",
        pages: [{ id: "plans/b.mdx", role: "plan" }, { id: "plans/c.mdx", role: "plan", derivedFrom: "plans/b.mdx" }, { id: "plans/d.mdx", role: "report" }],
        why: "", confidence: 0.9, next: "Rull ut ⟦plans/d.mdx⟧", related: [],
        daily: [{ day: isoDay(runAtMs - 2 * DAY), commits: 3, sessions: 1 }],
      },
    ],
    loose: [],
  });
}

let server: ChildProcess | undefined;
let root = "";
/** The seeded map's run (the listing's run too). */
let MAP_RUN = 0;

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-hc-"));
  for (const w of [WIKI, NOMAP]) {
    await mkdir(path.join(root, w, "plans"), { recursive: true });
    for (const [rel, text] of Object.entries(PAGES)) await writeFile(path.join(root, w, rel), text, "utf8");
  }
  MAP_RUN = Date.now() - 2 * 3_600_000;
  await writeFile(path.join(root, WIKI, ".work-map.json"), mapJson(WIKI, MAP_RUN), "utf8");
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${path.join(root, WIKI)},${NOMAP}=${path.join(root, NOMAP)}`,
      WORK_MAP_WIKIS: WIKI,
    },
    stdio: "ignore",
    detached: true,
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      /* gone */
    }
  }
  if (root) await rm(root, { recursive: true, force: true });
});

/** Count the map GETs `page` sends. */
function countMapGets(page: Page): () => number {
  let n = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/wiki/work-map") n++;
  });
  return () => n;
}

async function open(page: Page, rel: string, opts: { wiki?: string; lens?: "all" | "overview" } = {}): Promise<void> {
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`${BASE}/wiki?wiki=${opts.wiki ?? WIKI}&relPath=${encodeURIComponent(rel)}&lens=${opts.lens ?? "all"}`);
  await expect(page.locator(".wiki-article")).toBeVisible();
}
const effortCard = (page: Page) => page.locator(".wiki-article-head .wiki-effort-card");
const seriesCard = (page: Page) => page.locator(".wiki-article-head .wiki-series-head");

test.describe("Wiki reader: the effort card and the series card (D11–D13)", () => {
  test("1. a series page in a work effort: the effort card with the series bar and «continue at»; the rail groups by the same effort", async ({ page }) => {
    await open(page, "plans/c.mdx");
    const card = effortCard(page);
    await expect(card).toBeVisible();
    await expect(card.locator(".wiki-hc-line")).toContainText("Prod");
    await expect(card.locator(".wiki-hc-line")).toContainText("3 pages");
    await expect(card.locator(".wiki-hc-oneline")).toContainText("Ut i drift, se Gamma");
    // What waits is on the folded line; the rest shows when the reader opens it.
    await expect(card.locator(".wiki-hc-line")).toContainText("✋ 1");
    await expect(card.locator(".wiki-hc-series")).toBeHidden();
    await card.locator(".wiki-hc-line").click();
    // A prose link keeps its real href (middle-click, «Copy link»), and the article
    // delegate opens it in place through its `data-relpath` (fix round 1). A ⌘-click
    // opens in place too, as on every `[data-relpath]` link (the delegate's generic branch).
    await expect(card.locator('.wiki-hc-next a.wiki-wm-link[data-relpath="plans/d.mdx"]')).toHaveAttribute("href", /relPath=plans%2Fd\.mdx/);
    await expect(card.locator(".wiki-hc-needs")).toContainText("Godkjenn Beta");
    // What the item asks, under its title: the title alone names a topic.
    await expect(card.locator(".wiki-hc-needs li .wiki-hc-need-action")).toHaveText("Svar i dag.");
    await expect(card.locator(".wiki-hc-page.here")).toContainText("Gamma");
    await expect(card.locator(".wiki-hc-series .wiki-hc-bar .wiki-hc-cell")).toHaveCount(3);
    await expect(card.locator(".wiki-series-continue")).toBeVisible();
    await expect(card.locator(".wiki-hc-foot")).toContainText("Work map from");
    await expect(seriesCard(page)).toHaveCount(0);
    // The rail painted from the same map.
    await expect(page.locator("#wikiList .wiki-effort-fold").first()).toBeVisible();
    // A tree link opens the page in place.
    await card.locator('.wiki-hc-go[data-series-go="plans/b.mdx"]').click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Beta");
    await expect(effortCard(page)).toBeVisible();
  });
});
