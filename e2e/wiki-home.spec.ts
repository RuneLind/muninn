/**
 * Remember the wiki · return to the overview · the start tab survives — the
 * /wiki reader's "where was I" rules (`components/wiki-home.ts`) as wired.
 *
 * The pure rules are unit-tested; what only a real page can hold:
 *
 *  1. **A bare `/wiki` lands on the wiki last opened by URL.** The store write,
 *     the picker-options check and the `location.replace` are three DOM steps
 *     the unit test cannot see, and a fresh context must still land on the
 *     server's default — so both wikis here are temp roots in ONE process, and
 *     the remembered one is the SECOND registered (never the default).
 *  2. **The breadcrumb's wiki crumb returns to the overview** and pushes the
 *     overview URL (the coverage footer used to call `renderStart` and leave
 *     the article's URL in the address bar).
 *  3. **The start tab is in the URL and remembered per wiki**: a reload and Back
 *     from an article both land on the tab the reader left, and the other wiki
 *     opens on Hubs.
 *
 * No model calls. ENV: as every spec here — a working `.env`, plus `e2eEnv()`.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { LAST_WIKI_KEY } from "../src/dashboard/views/components/wiki-home.ts";

const PORT = e2ePort("wiki-home");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const WIKI = "e2e-home";
const OTHER = "e2e-home-other";
const ARTICLE = "concepts/alpha.md";

function md(title: string): string {
  return `---\ntitle: ${title}\n---\n\nBody of ${title}.\n`;
}

let server: ChildProcess | undefined;
let root = "";
let otherRoot = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-home-"));
  otherRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-home-other-"));
  await mkdir(path.join(root, "concepts"), { recursive: true });
  await writeFile(path.join(root, ARTICLE), md("Alpha"), "utf8");
  await writeFile(path.join(root, "concepts/beta.md"), md("Beta"), "utf8");
  await writeFile(path.join(otherRoot, "only-here.md"), md("Only Here"), "utf8");

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      // Blanked (assigned, never deleted — the child re-reads .env): a developer's
      // WIKI_DIR would make bare /wiki the env override, rendered as "", which the
      // redirect rule leaves alone by design — red here, green on another host.
      WIKI_DIR: "",
      WIKI_EXTRA: `${WIKI}=${root},${OTHER}=${otherRoot}`,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/wiki/pages?wiki=${OTHER}`);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
  if (otherRoot) await rm(otherRoot, { recursive: true, force: true });
});

const renderedWiki = (page: Page) => page.evaluate(() => (window as unknown as { __WIKI_NAME__: string }).__WIKI_NAME__);
const activeTab = (page: Page) => page.locator(".wiki-tab.active").getAttribute("data-tab");

async function openStart(page: Page, wiki: string): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}`);
  await expect(page.locator(".wiki-start")).toBeVisible();
}

test("the start tab lives in the URL, survives reload and Back, and is per wiki", async ({ page }) => {
  await openStart(page, WIKI);
  expect(await activeTab(page)).toBe("hubs");
  await page.locator('.wiki-tab[data-tab="timeline"]').click();
  expect(await activeTab(page)).toBe("timeline");
  expect(new URL(page.url()).searchParams.get("view")).toBe("timeline");

  await page.reload();
  await expect(page.locator(".wiki-start")).toBeVisible();
  expect(await activeTab(page)).toBe("timeline");

  // Stored, not just in the URL: the bare wiki URL opens on the remembered tab.
  await openStart(page, WIKI);
  expect(await activeTab(page)).toBe("timeline");

  await page.locator(`.wiki-list-item[data-relpath="${ARTICLE}"]`).click();
  await expect(page.locator("a.wiki-bc-wiki")).toBeVisible();
  await page.goBack();
  await expect(page.locator(".wiki-start")).toBeVisible();
  expect(await activeTab(page)).toBe("timeline");

  // A shared link names the tab; the OTHER wiki has its own memory (Hubs).
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&view=hubs`);
  await expect(page.locator(".wiki-start")).toBeVisible();
  expect(await activeTab(page)).toBe("hubs");
  await openStart(page, OTHER);
  expect(await activeTab(page)).toBe("hubs");
});

test("in the reader the header's «Wiki» leads to the wiki on screen, also when another one was opened last", async ({ page }) => {
  await openStart(page, OTHER);
  // A page's address that names no wiki stays in the server's own.
  await page.goto(`${BASE}/wiki?relPath=${ARTICLE}`);
  const shown = await renderedWiki(page);
  expect(shown).not.toBe(OTHER);
  expect(await page.evaluate((key) => localStorage.getItem(key), LAST_WIKI_KEY)).toBe(OTHER);
  const links = page.locator("body > header a").filter({ hasText: /^Wiki$/ });
  expect(await links.evaluateAll((all) => all.map((a) => a.getAttribute("href")))).toEqual(Array(2).fill(`/wiki?wiki=${shown}`));
});

/**
 * The coverage footer is the one return-to-overview trigger reachable FROM the
 * start view, so it is how the push guard is driven. It renders on a non-degraded
 * `/api/wiki/index-coverage` answer — stubbed at muninn's own boundary the way
 * `wiki-start-cards.spec.ts` does; nothing else is intercepted.
 */
async function stubCoverage(page: Page): Promise<void> {
  await page.route("**/api/wiki/index-coverage**", (route) =>
    route.fulfill({
      json: { collections: ["e2e"], totalMd: 2, indexed: 2, missing: [], excludedByRule: [], ghosts: [], htmlPages: 0, generatedAt: Date.now() },
    }),
  );
}
