/**
 * The /wiki reader's pane toggles: collapse Connections/Ask to an icon strip
 * (remembered), and a focus mode that drops both side panes (not remembered).
 *
 * What the unit tests (`wiki-panes.test.ts`) cannot reach. Every LAYOUT
 * assertion here is on a BOUNDING BOX, never on a class: a class the grid does
 * not read would still "toggle". Classes and localStorage are asserted only for
 * what they are — the selected tab, the stored preference.
 *  1. Collapse → the pane is the strip width and the article gained the
 *     difference; a reload keeps it (localStorage).
 *  2. A strip icon expands the pane AND selects that tab.
 *  3. F → rail and pane gone, article spans the layout; Esc restores; a reload
 *     does NOT bring focus back.
 *  4. `]` typed into the Ask textarea is a character, not a toggle.
 *  5. ⇧M hides the whole header and shows it again (a plain `m` is «Mer»); the choice is remembered
 *     across a reload and on the other pages, and the reader's layout takes
 *     the freed height (it is sized against the header via `--header-h`).
 *
 * No model calls. ENV / SPAWN: as every spec here — `e2eEnv()` keeps this
 * muninn off Telegram/Slack and off the host's instance-profile flags.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { PANES_KEY, STRIP_WIDTH } from "../src/dashboard/views/components/wiki-panes.ts";
import { HEADER_HIDDEN_KEY, HEADER_HINT_TEXT } from "../src/dashboard/views/shared-styles.ts";

const PORT = e2ePort("wiki-pane-toggles");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-panes";

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-panes-"));
  await writeFile(path.join(root, "one.md"), ["---", "title: One", "---", "", "# One", "", "Links to [[Two]].", ""].join("\n"), "utf8");
  await writeFile(path.join(root, "two.md"), ["---", "title: Two", "---", "", "# Two", "", "Body.", ""].join("\n"), "utf8");

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root}`,
    },
    stdio: "ignore",
  });

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`);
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
});

const LAYOUT = ".wiki-layout";
const RAIL = ".wiki-layout > .wiki-pane:first-child";
const ARTICLE = ".wiki-layout > .wiki-pane:nth-child(2)";
const CONN = ".wiki-layout > .wiki-conn-pane";

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=one.md`);
  await expect(page.locator(".wiki-list-item")).toHaveCount(2);
  await expect(page.locator(".wiki-article-head h1")).toHaveText("One");
}

async function width(page: Page, sel: string): Promise<number> {
  const box = await page.locator(sel).boundingBox();
  if (!box) throw new Error(`${sel} not laid out`);
  return Math.round(box.width);
}

test.describe("Wiki pane toggles", () => {
  test("collapse folds the pane to the strip, widens the article, and a reload keeps it", async ({ page }) => {
    await open(page);
    const connBefore = await width(page, CONN);
    const artBefore = await width(page, ARTICLE);
    expect(connBefore).toBeGreaterThan(STRIP_WIDTH + 100);

    await page.locator(".wiki-conn-tabs [data-pane-toggle='right']").click();
    expect(await width(page, CONN)).toBe(STRIP_WIDTH);
    // The article gets exactly what the pane gave up (the grid gap is unchanged).
    expect(await width(page, ARTICLE)).toBe(artBefore + (connBefore - STRIP_WIDTH));
    await expect(page.locator(".wiki-conn-tabs")).toBeHidden();
    await expect(page.locator("#wikiConnStrip")).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), PANES_KEY)).toBe("collapsed");

    await page.reload();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("One");
    expect(await width(page, CONN)).toBe(STRIP_WIDTH);

    // ] brings it back, and forgets the preference.
    await page.locator("body").press("]");
    expect(await width(page, CONN)).toBe(connBefore);
    expect(await page.evaluate((k) => localStorage.getItem(k), PANES_KEY)).toBeNull();
  });

  // One test per width (the copy-path sweep's shape): a second setViewportSize
  // inside one test trips Chromium's window-bounds protocol error.
  for (const w of [1000, 1400]) {
  }
});
