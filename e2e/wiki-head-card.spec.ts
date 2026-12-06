/**
 * The card under the article head in All (D11–D13 in mimir
 * `plans/muninn-wiki-page-header-more`), on a seeded `.work-map.json`:
 * a series page in a `work` effort gets the effort card, a series page in no
 * effort the series card, a page in neither nothing; a failing map GET, a
 * navigation while the GET is held, a themes map and a wiki with no map all
 * leave the series card; Overview hides both. The rail groups by effort in the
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
    needsYou: [{ kind: "decision", title: "Godkjenn ⟦plans/b.mdx⟧", effort: "prod", why: "", action: "", pages: [] }],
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
    await expect(card.locator(".wiki-hc-head")).toContainText("Prod");
    await expect(card.locator(".wiki-hc-head")).toContainText("3 pages");
    await expect(card.locator(".wiki-hc-oneline")).toContainText("Ut i drift, se Gamma");
    // A prose link keeps its real href (middle-click, «Copy link»), and the article
    // delegate opens it in place through its `data-relpath` (fix round 1). A ⌘-click
    // opens in place too, as on every `[data-relpath]` link (the delegate's generic branch).
    await expect(card.locator('.wiki-hc-next a.wiki-wm-link[data-relpath="plans/d.mdx"]')).toHaveAttribute("href", /relPath=plans%2Fd\.mdx/);
    await expect(card.locator(".wiki-hc-needs")).toContainText("Godkjenn Beta");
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

  test("2. a series page in no effort: the series card, «not part of an effort», the live part", async ({ page }) => {
    await open(page, "plans/a.mdx");
    const card = seriesCard(page);
    await expect(card).toContainText("not part of an effort");
    await expect(card.locator(".wiki-hc-live")).toHaveText("Live part: 2 of 3 pages are in «Prod»");
    await expect(card.locator(".wiki-hc-bar .wiki-hc-cell")).toHaveCount(3);
    await expect(effortCard(page)).toHaveCount(0);
    // «Live part» reads at the head line's size, not the body's (fix round 1).
    const size = (sel: string) => card.locator(sel).evaluate((e) => getComputedStyle(e).fontSize);
    expect(await size(".wiki-hc-live")).toBe(await size(".wiki-series-strip"));
  });

  test("3. a page in neither: no card", async ({ page }) => {
    await open(page, "plans/ensom.mdx");
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Ensom");
    await page.waitForTimeout(300);
    await expect(effortCard(page)).toHaveCount(0);
    await expect(seriesCard(page)).toHaveCount(0);
  });

  test("4. the map GET fails: the series card, and a second render sends no second GET", async ({ page }) => {
    // Effort grouping off, so the rail never asks for the map and only the card's
    // own failure (`effortMapFor`) can latch the run (fix round 1).
    await page.addInitScript((w) => localStorage.setItem(`muninn.wiki.folds.v1:${w}`, JSON.stringify(["toggle:no-efforts"])), WIKI);
    const gets = countMapGets(page);
    await page.route("**/api/wiki/work-map*", (r) => r.fulfill({ status: 500, json: { error: "boom" } }));
    await open(page, "plans/b.mdx");
    await expect(seriesCard(page)).toBeVisible();
    await expect.poll(gets).toBe(1);
    // Grouping off is proven by the latch: without `effortMapFor`'s write a second
    // render sends a second GET (a failed map draws no fold either way).
    await seriesCard(page).locator(".wiki-series-go").first().click();
    await expect(page.locator(".wiki-article-head h1")).not.toHaveText("Beta");
    await expect(seriesCard(page)).toBeVisible();
    await page.waitForTimeout(300);
    expect(gets()).toBe(1);
    await expect(effortCard(page)).toHaveCount(0);
  });

  test("5. a navigation while the GET is held: the old page's card never paints on the new page", async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/wiki/work-map*", async (r: Route) => {
      await held;
      await r.continue().catch(() => {});
    });
    await open(page, "plans/b.mdx");
    await expect(seriesCard(page)).toBeVisible();
    // B's «continue at» opens another member in place while the GET is held.
    await seriesCard(page).locator(".wiki-series-go").first().click();
    await expect(page.locator(".wiki-article-head h1")).not.toHaveText("Beta");
    const shown = (await page.locator(".wiki-article-head h1").textContent())!;
    release();
    // The new page's own card follows the map; B's effort card never lands here.
    await page.waitForTimeout(500);
    await expect(page.locator(".wiki-article-head h1")).toHaveText(shown);
    if (shown === "Alfa") {
      await expect(effortCard(page)).toHaveCount(0);
      await expect(seriesCard(page)).toContainText("not part of an effort");
    } else {
      await expect(effortCard(page).locator(".wiki-hc-page.here")).toContainText(shown);
    }
  });

  test("5b. the map lands after the reader left for the effort page: no card is drawn there", async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/wiki/work-map*", async (r: Route) => {
      await held;
      await r.continue().catch(() => {});
    });
    await open(page, "plans/b.mdx");
    await expect(seriesCard(page)).toBeVisible();
    // The effort page has a `.wiki-article-head` of its own, the slot a stray
    // repaint would draw into.
    // In-app: the reader routes a popstate to the effort view (the held GET survives).
    await page.evaluate((w) => {
      history.pushState(null, "", `/wiki?wiki=${w}&effort=prod&lens=all`);
      dispatchEvent(new PopStateEvent("popstate"));
    }, WIKI);
    await expect(page.locator("#wikiEffortPage")).toBeVisible();
    release();
    await page.waitForTimeout(500);
    await expect(page.locator("#wikiEffortPage .wiki-effort-card, #wikiEffortPage .wiki-series-head")).toHaveCount(0);
  });

  test("9. focus on «edit series» moves to the effort card's «edit series» when the map lands", async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/wiki/work-map*", async (r: Route) => {
      await held;
      await r.continue().catch(() => {});
    });
    await open(page, "plans/b.mdx");
    await seriesCard(page).locator("[data-series-edit]").focus();
    release();
    await expect(effortCard(page)).toBeVisible();
    expect(await page.evaluate(() => !!document.activeElement?.matches(".wiki-effort-card [data-series-edit]"))).toBe(true);
  });

  test("10. a need ticked under the map's own run stays off the card when the listing's run is older", async ({ page }) => {
    // The GET answers a map one minute newer than the listing's run, as when the
    // map was rebuilt while the listing waited behind an open article. The start
    // card writes ticks under the map's `runAtMs`; the card must read them there.
    const newer = MAP_RUN + 60_000;
    await page.route("**/api/wiki/work-map*", async (r: Route) => {
      const body = (await (await r.fetch()).json()) as { map: Record<string, unknown> };
      await r.fulfill({ status: 200, json: { ...body, map: { ...body.map, runAtMs: newer } } });
    });
    await page.addInitScript(
      ([w, run]) => localStorage.setItem(`muninn.wiki.workMapDone.v1:${w}`, JSON.stringify({ runAt: run, items: ["decision|Godkjenn ⟦plans/b.mdx⟧"] })),
      [WIKI, newer] as const,
    );
    await open(page, "plans/c.mdx");
    await expect(effortCard(page)).toBeVisible();
    await expect(effortCard(page).locator(".wiki-hc-oneline")).toBeVisible();
    await expect(effortCard(page).locator(".wiki-hc-needs")).toHaveCount(0);
  });

  test("6. a themes map: the series card", async ({ page }) => {
    const runAt = JSON.parse(mapJson(WIKI, 0)) as Record<string, unknown>;
    await page.route("**/api/wiki/work-map*", async (r: Route) => {
      const real = await r.fetch();
      const body = (await real.json()) as { map: Record<string, unknown> };
      await r.fulfill({ status: 200, json: { ...body, map: { ...runAt, ...body.map, kind: "themes" } } });
    });
    await open(page, "plans/b.mdx");
    await page.waitForTimeout(500);
    await expect(seriesCard(page)).toBeVisible();
    await expect(effortCard(page)).toHaveCount(0);
  });

  test("7. a wiki with no map: no GET at all, the series card", async ({ page }) => {
    const gets = countMapGets(page);
    await open(page, "plans/b.mdx", { wiki: NOMAP });
    await expect(seriesCard(page)).toBeVisible();
    await expect(seriesCard(page)).not.toContainText("not part of an effort");
    await page.waitForTimeout(400);
    expect(gets()).toBe(0);
  });

  test("8. Overview hides both cards", async ({ page }) => {
    await open(page, "plans/c.mdx", { lens: "overview" });
    await page.waitForTimeout(500);
    await expect(effortCard(page)).toBeHidden();
    await open(page, "plans/a.mdx", { lens: "overview" });
    await expect(seriesCard(page)).toBeHidden();
  });
});
