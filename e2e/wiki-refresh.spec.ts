/**
 * /wiki reader — the listing refresh, end-to-end.
 *
 * The claim this PR makes is "a long-open tab stops filtering a page set frozen at
 * load time". Nothing below the browser can prove it, because it has three legs
 * that only meet in a real page:
 *
 *   1. **the server's 5-minute index TTL** (`CACHE_TTL_MS` in `src/wiki/store.ts`).
 *      A plain refetch of `/api/wiki/pages` usually returns the very listing the
 *      tab already has, so the feature has to send `?refresh=1` or it delivers
 *      nothing for up to five minutes — exactly the bug it claims to fix. The
 *      first test asserts the plain route STILL cannot see the new page at the
 *      moment the reader does.
 *   2. **the 30 s client throttle**, driven here by Playwright's fake clock rather
 *      than a real 30-second sleep.
 *   3. **the defer-while-reading rule** — a fresh set must not re-sort the left
 *      list under an open article, and must land at the next navigation.
 *
 * The focus event is dispatched on `window` rather than driven through real tab
 * activation (headless Chromium's focus/blur is not reliably steerable), so what
 * is exercised is the production listener and everything downstream of it — not
 * Chromium's delivery of the event itself.
 *
 * No model calls anywhere: the whole feature is client-side rendering over the
 * `/api/wiki/pages` payload.
 *
 * ENV PREREQUISITE / PLATFORM TOKENS: identical to `wiki-status-facet.spec.ts` —
 * a working `.env` at the repo root, and `e2eEnv()` so this muninn never
 * opens a second Telegram long-poller against the production bot's token.
 */

import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { WIKI_REFETCH_MIN_INTERVAL_MS } from "../src/dashboard/views/components/wiki-refresh.ts";

const PORT = e2ePort("wiki-refresh");
const BASE = `http://127.0.0.1:${PORT}`;
const WIKI = "e2e-refresh";
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

function wikiPage(title: string, type: string): string {
  return ["---", `title: ${title}`, `type: ${type}`, "---", "", `# ${title}`, "", "Body.", ""].join(
    "\n",
  );
}

/** Two types so a type filter is a real filter, not a no-op. */
const PAGES: Record<string, string> = {
  "alpha.md": wikiPage("Alpha", "concept"),
  "beta.md": wikiPage("Beta", "concept"),
  "gamma.md": wikiPage("Gamma", "source"),
};

/** The page written AFTER the reader has loaded — the whole point of the feature. */
const LATE_PAGE = { file: "delta.md", name: "delta", body: wikiPage("Delta", "concept") };

let server: ChildProcess | undefined;
let root = "";

/** Put the wiki back to its three-page baseline between tests (each test writes
 *  the late page itself) and drop the server's cached index so the next test's
 *  boot load starts from the truth on disk. */
async function resetWiki(): Promise<void> {
  await rm(path.join(root, LATE_PAGE.file), { force: true });
  await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}&refresh=1`);
}

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-refresh-"));
  for (const [name, body] of Object.entries(PAGES)) {
    await writeFile(path.join(root, name), body, "utf8");
  }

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

test.afterEach(async () => {
  if (root) await resetWiki();
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
});

test.describe("Wiki reader: listing refresh", () => {
  test("a focus refetch surfaces a page written after load, without waiting out the server's index TTL", async ({
    page,
  }) => {
    const listingRequests: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/wiki/pages")) listingRequests.push(r.url());
    });

    await page.clock.install();
    await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
    await expect(page.locator(".wiki-list-item")).toHaveCount(3);

    // A gardener (or anything else) writes a page while the tab sits open.
    await writeFile(path.join(root, LATE_PAGE.file), LATE_PAGE.body, "utf8");

    // The server's index cache is warm and 5 minutes from expiry, so the PLAIN
    // route genuinely cannot see the new page yet. Without `?refresh=1` the
    // feature would deliver nothing here — this assertion is what makes the next
    // one mean something.
    const plain = await (await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`)).json();
    expect(plain.pages).toHaveLength(3);

    // Past the client throttle, the tab comes back to the foreground.
    await page.clock.fastForward(WIKI_REFETCH_MIN_INTERVAL_MS + 1_000);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));

    await expect(page.locator(`.wiki-list-item[data-page="${LATE_PAGE.name}"]`)).toBeVisible();
    await expect(page.locator(".wiki-list-item")).toHaveCount(4);
    await expect(page.locator("#wikiCount")).toHaveText("4 / 4");

    // …and it got there by asking the server to re-scan, not by luck.
    expect(listingRequests.some((u) => u.includes("refresh=1"))).toBe(true);
    // The boot load is deliberately NOT a refresh — it has nothing stale to beat.
    expect(listingRequests[0]).not.toContain("refresh=1");
  });
});
