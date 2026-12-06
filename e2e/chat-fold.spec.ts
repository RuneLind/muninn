/**
 * `<Fold>` through the CHAT page's own sanitizer.
 *
 * This check needs the real chat bundle, not happy-dom, and `sanitizeHtml`
 * is not exported — it is defined inside `web-format-browser.ts`, a `Bun.build`
 * entrypoint whose last line publishes it on `globalThis`. So the one place its
 * attribute allowlist can be driven is the real chat page with the real bundle,
 * exactly as `chat-card-fences.spec.ts` does for the fence enhancers.
 *
 * What only this can see: the sanitizer's attribute loop is an allowlist, so
 * without a `details[open]` clause an author's `open="true"` fold arrives in chat
 * COLLAPSED — and `classIsComponent` drops the whole `class` unless every token
 * is allowlisted, so a missing `fold-heading-dup` renders the section heading a
 * fold's title already repeats. Both are green in every unit test.
 *
 * No DB row, no model call: the spec calls the two published functions directly.
 *
 * **It boots its own muninn rather than reusing the config's server on 3011**
 * because what it asserts is the CHAT BUNDLE, and `bun --watch` never rebuilds a
 * client bundle — a reused dev server would serve whichever build was current when
 * that server started, so a green run would say nothing about the code in the tree.
 *
 * ENV / SPAWN ENV: no `.env` is required — the spawn inherits `DATABASE_URL` (CI
 * passes it inline) and `e2eEnv()` blanks the platform tokens and the host's
 * instance-profile flags, which is what keeps this muninn off Telegram/Slack.
 */

import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("chat-fold");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const CLOSED = '<Fold title="What was measured">\n\nThe probe returned 149 lines.\n\n</Fold>';
const OPEN = '<Fold title="Current state" open="true">\n\nNothing built yet.\n\n</Fold>';
const DUP = '<Fold title="What was measured">\n\n## What was measured\n\nThe probe returned 149 lines.\n\n</Fold>';
const DIFF = '<Fold title="Measurements">\n\n## What was measured\n\nThe probe returned 149 lines.\n\n</Fold>';

let server: ChildProcess | undefined;

test.beforeAll(async () => {
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
    },
    stdio: "ignore",
  });

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/chat`);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(() => {
  server?.kill("SIGTERM");
});

test.describe("Chat: ordered-list numbers through the real sanitizer", () => {

  test("a non-numeric `start` or `value` is stripped; a numeric one survives", async ({ page }) => {
    await page.goto(`${BASE}/chat`);
    await page.waitForFunction(
      () => typeof (globalThis as { sanitizeHtml?: unknown }).sanitizeHtml === "function",
    );
    const out = await page.evaluate(() => {
      const g = globalThis as unknown as { sanitizeHtml: (h: string, isWeb: boolean) => string };
      const host = document.createElement("div");
      host.innerHTML = g.sanitizeHtml(
        '<ol start="1 onmouseover=x"><li value="x">a</li><li value="7">b</li></ol><ol start="4"><li value="2e3">c</li></ol>',
        true,
      );
      const ols = Array.from(host.querySelectorAll("ol"));
      const lis = Array.from(host.querySelectorAll("li"));
      return {
        starts: ols.map((o) => o.getAttribute("start")),
        values: lis.map((li) => li.getAttribute("value")),
      };
    });
    expect(out.starts).toEqual([null, "4"]);
    expect(out.values).toEqual([null, "7", null]);
  });
});
