/**
 * The Your work card's tab row and Sync tab, and the `/models` Sources card
 * (mimir plan `muninn-wiki-status-loop`, PR 2). The entries, the pill's rule
 * and the tab markup are unit-tested (`src/wiki/sources/entries.test.ts`,
 * `wiki-sync-tab.test.ts`, `routes/wiki-sources.test.ts`); what only a real
 * server and page hold: the tab row on a work map's card and none on a themes
 * card, switching by click and by arrow key with focus kept, the choice kept
 * per wiki across a reload, the pill's colour from the live sources, Run now
 * through the real `POST /api/wiki/status-sweep/run` and the row updating from
 * what the run kept, and the same list on `/models`.
 *
 * Its own muninn, because the status run is on only with `SCHEDULER_ENABLED=true`
 * and its two variables set. `STATUS_SWEEP_BIN` is a stub Bun file that writes
 * an empty facts file at its `--wiki` and prints a made-up sweep (a Jira
 * snapshot three days old); no test reaches GitHub or Jira. `HOME` is a temp
 * dir, so the run's state lands there; the second wiki's state reads a success
 * a minute ago, so the loop's first check (2 min after boot) finds it not due.
 * The stub takes 5 s for the second wiki, so the last test can watch a run it
 * did not start turn both surfaces good without a reload.
 * Set `E2E_SHOTS_DIR` to save light and dark screenshots of both surfaces.
 * ENV PREREQUISITE: `bun run db:setup:test`.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv, schedulerOnEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { commitAll, mapJson, md, stubBootLine, sweepThemesMap } from "./wiki-work-card-fixture.ts";

const PORT = e2ePort("wiki-work-card-sync");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const A = "e2e-sync-a";
const B = "e2e-sync-b";
const THEMES_WIKI = "e2e-sync-themes";
const HOUR = 3_600_000;

let server: ChildProcess | undefined;
let tmp = "";

const STUB = `const args = process.argv.slice(2);
const root = args[args.indexOf("--wiki") + 1];
// ${B}'s run takes 5 s, so a page can watch it run and end.
if (root.endsWith("/${B}")) await Bun.sleep(5000);
await Bun.write(root + "/.wiki-facts.json", "{}");
const d = new Date(Date.now() - 3 * 86_400_000);
const p = (n) => String(n).padStart(2, "0");
const snap = d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes()) + ":00";
process.stdout.write(JSON.stringify({
  version: 1,
  meta: { checkedAt: "", wiki: root, jiraSnapshot: snap, missingPages: [], unreadablePages: [], jiraDir: null, releases: {}, pages: 1, staleLimits: {}, stale: { totals: {} }, grammar: {},
    facts: { file: root + "/.wiki-facts.json", error: null, prs: 2, keys: 1, written: 2, kept: [], missing: [], searched: [], searchFailures: {} } },
  report: [{ page: "plans/open.mdx", title: "Open plan", flags: [] }],
}));
`;

async function seed(name: string, map: string): Promise<string> {
  const root = path.join(tmp, name);
  await mkdir(path.join(root, "plans"), { recursive: true });
  for (const p of ["alpha", "beta", "gamma"]) await writeFile(path.join(root, `plans/${p}.mdx`), md(`${p} plan`), "utf8");
  await writeFile(path.join(root, "plans/open.mdx"), "---\ntitle: Open plan\nplan_status: in-flight\n---\n\nBody.\n", "utf8");
  await writeFile(path.join(root, ".work-map.json"), map, "utf8");
  commitAll(root, Date.now() - 3 * HOUR);
  return root;
}

test.beforeAll(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), "muninn-e2e-sync-"));
  const now = Date.now();
  const roots = {
    [A]: await seed(A, mapJson(A, now - 2 * HOUR, [])),
    [B]: await seed(B, mapJson(B, now - 2 * HOUR, [])),
    [THEMES_WIKI]: await seed(THEMES_WIKI, JSON.stringify(sweepThemesMap(now - 2 * HOUR))),
  };
  const bin = path.join(tmp, "stub-sweep.ts");
  await writeFile(bin, STUB, "utf8");
  const home = path.join(tmp, "home");
  await mkdir(path.join(home, ".muninn", "status-sweep"), { recursive: true });
  const ok = now - 60_000;
  await writeFile(path.join(home, ".muninn", "status-sweep", `${B}.state.json`), JSON.stringify({ wiki: B, lastSuccessAt: ok, attempts: [{ startedAt: ok, finishedAt: ok + 1000, outcome: "success", pages: 1 }] }), "utf8");
  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      HOME: home,
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      ...schedulerOnEnv(),
      WIKI_DIR: "",
      WORK_MAP_WIKIS: "",
      WIKI_EXTRA: Object.entries(roots).map(([n, r]) => `${n}=${r}`).join(","),
      STATUS_SWEEP_BIN: bin,
      STATUS_SWEEP_WIKIS: `${A},${B}`,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${A}`);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

const card = (page: Page) => page.locator("#wikiWorkCard");
const tab = (page: Page, name: string) => card(page).getByRole("tab", { name });

async function openStart(page: Page, wiki: string): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}`);
  await expect(page.locator(".wiki-start")).toBeVisible();
  await expect(card(page).locator(".wiki-wn-title").first()).toBeVisible();
}

async function shots(page: Page, name: string, target: ReturnType<Page["locator"]>): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  if (!dir) return;
  await page.setViewportSize({ width: 1280, height: 2400 });
  for (const scheme of ["light", "dark"] as const) {
    await page.evaluate((s) => localStorage.setItem("muninn-theme", s), scheme);
    await page.reload();
    await expect(target).toBeVisible();
    await target.screenshot({ path: path.join(dir, `${name}-${scheme}.png`) });
  }
  await page.evaluate(() => localStorage.removeItem("muninn-theme"));
}

test("the tab row: Overview first, Sync by click and back by arrow key, focus on the tab", async ({ page }) => {
  await openStart(page, B);
  await expect(card(page).getByRole("tablist")).toHaveAttribute("aria-label", "Your work views");
  await expect(card(page).getByRole("tab")).toHaveText(["Overview", "Respond", "Status", "Sync"]);
  await expect(tab(page, "Overview")).toHaveAttribute("aria-selected", "true");
  await expect(card(page).locator('[data-wm-panel="overview"] .wiki-wm-strip')).toBeVisible();
  await expect(card(page).locator('[data-wm-panel="overview"] .wiki-wn-title')).toHaveText("Your work");

  await tab(page, "Sync").click();
  await expect(tab(page, "Sync")).toHaveAttribute("aria-selected", "true");
  await expect(card(page).locator('[data-wm-panel="sync"] .wiki-src-row')).toHaveCount(10);
  await expect(card(page).locator('[data-wm-panel="overview"]')).toHaveCount(0);
  await expect(tab(page, "Sync")).toBeFocused();

  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "Status")).toHaveAttribute("aria-selected", "true");
  await expect(tab(page, "Status")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(tab(page, "Overview")).toHaveAttribute("aria-selected", "true");
  await expect(tab(page, "Overview")).toBeFocused();
  await page.keyboard.press("End");
  await expect(tab(page, "Sync")).toHaveAttribute("aria-selected", "true");
  await expect(tab(page, "Sync")).toBeFocused();
  // Only the chosen tab is in the tab order.
  await expect(tab(page, "Overview")).toHaveAttribute("tabindex", "-1");
  // Every tab's aria-controls names a panel in the page; the unchosen one is hidden.
  for (const name of ["Overview", "Respond", "Status", "Sync"]) {
    const id = await tab(page, name).getAttribute("aria-controls");
    await expect(card(page).locator(`#${id}[role="tabpanel"]`)).toHaveCount(1);
  }
  await expect(card(page).locator("#wikiWorkPanel-overview")).toBeHidden();
});

test("Re-organize on the Sync tab shows the route's answer on the Work map row", async ({ page }) => {
  // This instance organizes no wiki, so its row offers no button: the read is patched to offer one,
  // and the real POST answers with its refusal.
  await page.route("**/api/wiki/sources?*", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { entries: { id: string; refresh: unknown }[] };
    for (const e of body.entries) if (e.id === "work-map") e.refresh = { kind: "run", action: "work-map", label: "Re-organize" };
    await route.fulfill({ response: res, json: body });
  });
  await openStart(page, A);
  await tab(page, "Sync").click();
  const row = card(page).locator('[data-wm-panel="sync"] [data-src="work-map"]');
  const posted = page.waitForRequest((r) => r.url().includes("/api/wiki/work-map/refresh") && r.method() === "POST");
  await row.getByRole("button", { name: "Re-organize" }).click();
  await posted;
  await expect(row.locator(".wiki-src-msg")).toContainText("Can’t re-organize here:");
  await expect(row.getByRole("button", { name: "Re-organize" })).toBeEnabled();
  await expect(tab(page, "Sync")).toHaveAttribute("aria-selected", "true");
});

test("the chosen tab is kept per wiki across a reload", async ({ page }) => {
  await openStart(page, B);
  await tab(page, "Sync").click();
  await expect(tab(page, "Sync")).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(tab(page, "Sync")).toHaveAttribute("aria-selected", "true");
  await expect(card(page).locator('[data-wm-panel="sync"] .wiki-src-row').first()).toBeVisible();
  // Another wiki has its own choice: Overview until it is changed there.
  await openStart(page, A);
  await expect(tab(page, "Overview")).toHaveAttribute("aria-selected", "true");
  await openStart(page, B);
  await expect(tab(page, "Sync")).toHaveAttribute("aria-selected", "true");
  await tab(page, "Overview").click();
  await page.reload();
  await expect(tab(page, "Overview")).toHaveAttribute("aria-selected", "true");
});

test("a themes card has no tabs and no pill", async ({ page }) => {
  await openStart(page, THEMES_WIKI);
  await expect(card(page).locator(".wiki-wn-title").first()).toBeVisible();
  await expect(card(page).getByRole("tablist")).toHaveCount(0);
  await expect(card(page).locator("#wikiSourcesPill")).toHaveCount(0);
});

test("Run now starts the status run, the row updates from what it kept, and the pill turns amber on the old Jira snapshot", async ({ page }) => {
  await openStart(page, A);
  const pill = card(page).locator("#wikiSourcesPill");
  // Nothing recorded is out of date: every set-up source is fresh, the rest are off.
  await expect(pill).toHaveClass(/\bgood\b/);
  await expect(pill).toHaveText("sources fresh");
  await pill.click();
  await expect(tab(page, "Sync")).toHaveAttribute("aria-selected", "true");
  const sweep = card(page).locator('[data-src="status-sweep"]');
  const jira = card(page).locator('[data-src="jira"]');
  const facts = card(page).locator('[data-src="facts"]');
  await expect(sweep).toHaveClass(/\boff\b/);
  await expect(sweep).toContainText("not recorded: no run yet");
  await expect(jira).toContainText("not recorded: no status sweep result to read it from");
  await expect(facts).toContainText("not recorded: this wiki has no facts file");
  // Off rows: the one not set up here says so.
  await expect(card(page).locator('[data-src="repo-sync"]')).toContainText("not set up on this machine: SYNC_REPOS does not cover this wiki");

  // A run this short can end before the first look at the row, which takes «Started» away: the card's next read waits until it is seen.
  let seen = () => {};
  const started = new Promise<void>((resolve) => (seen = resolve));
  await page.route("**/api/wiki/sources?*", async (route) => {
    await started;
    await route.continue();
  });
  const posted = page.waitForRequest((r) => r.url().includes("/api/wiki/status-sweep/run") && r.method() === "POST");
  await sweep.getByRole("button", { name: "Run now" }).click();
  const req = await posted;
  expect(req.headers()["content-type"]).toBe("application/json");
  expect(new URL(req.url()).searchParams.get("wiki")).toBe(A);
  await expect(sweep.locator(".wiki-src-msg")).toContainText(/Started|joined/);
  seen();

  await expect(sweep).toHaveClass(/\bgood\b/, { timeout: 30_000 });
  await expect(sweep).toContainText("1 open plan");
  await expect(sweep).toContainText(/last good run (just now|1 min ago)/);
  await expect(facts).toHaveClass(/\bgood\b/);
  await expect(facts).toContainText("2 PRs and 1 Jira keys in the last run");
  await expect(jira).toHaveClass(/\bamber\b/);
  await expect(jira).toContainText("newest issue change 3 d ago");
  await expect(jira).toContainText("amber after 2 d");
  await expect(pill).toHaveClass(/\bamber\b/);
  await expect(pill).toHaveText("1 source to look at");

  // A second click inside the cooldown is refused with the route's 429, in words.
  await sweep.getByRole("button", { name: "Run now" }).click();
  await expect(sweep.locator(".wiki-src-msg")).toContainText("A run started less than 10 minutes ago: try again in");

  await shots(page, "card-sync", card(page));
});

test("the /models Sources card lists each status-run wiki with the same rows", async ({ page }) => {
  await page.goto(`${BASE}/models`);
  const section = page.locator("#sourcesSection");
  await expect(section).toBeVisible();
  const boxes = section.locator("[data-src-wikiname]");
  await expect(boxes).toHaveCount(2);
  await expect(boxes.nth(0)).toHaveAttribute("data-src-wikiname", A);
  await expect(boxes.nth(1)).toHaveAttribute("data-src-wikiname", B);
  await expect(boxes.nth(1).locator(".wiki-src-row")).toHaveCount(10);
  await expect(boxes.nth(1).locator('[data-src="status-sweep"]')).toContainText("last good run");
  await expect(boxes.nth(1).locator(".src-pill")).toBeVisible();
  await shots(page, "models-sources", section);
});

test("a run started elsewhere turns the open Sync row and the /models row good without a reload, within 10 s of its end", async ({ page, context }) => {
  // The run waits out the 60 s gap after the earlier test's run, then takes 5 s.
  test.setTimeout(150_000);
  const started = await page.request.post(`${BASE}/api/wiki/status-sweep/run?wiki=${B}&force=1`, { data: {}, headers: { "content-type": "application/json" } });
  expect(started.status()).toBe(202);
  await openStart(page, B);
  await tab(page, "Sync").click();
  const button = card(page).locator('[data-src="status-sweep"] .wiki-src-run');
  await expect(button).toHaveText("Running…");
  await expect(button).toBeDisabled();
  const models = await context.newPage();
  await models.goto(`${BASE}/models`);
  const modelsButton = models.locator(`[data-src-wikiname="${B}"] [data-src="status-sweep"] .wiki-src-run`);
  await expect(modelsButton).toHaveText("Running…");
  // The server's own word for the run's end; the pages have 10 s from there.
  await expect
    .poll(
      async () => {
        const body = (await (await page.request.get(`${BASE}/api/wiki/sources?wiki=${B}`)).json()) as { entries: { id: string; running?: boolean }[] };
        return !!body.entries.find((e) => e.id === "status-sweep")?.running;
      },
      { timeout: 120_000, intervals: [500] },
    )
    .toBe(false);
  await expect(button).toHaveText("Run now", { timeout: 10_000 });
  await expect(button).toBeEnabled();
  await expect(card(page).locator('[data-src="status-sweep"]')).toContainText(/last good run (just now|1 min ago)/);
  await expect(modelsButton).toHaveText("Run now", { timeout: 10_000 });
  await expect(modelsButton).toBeEnabled();
});
