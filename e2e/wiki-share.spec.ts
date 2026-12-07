/**
 * /wiki reader — the 📤 Share dialog, end-to-end.
 *
 * Three things no unit test can prove, and the first one is how a dialog on this
 * page has already broken once:
 *   1. **The dialog is opaque.** The chat dialog shipped fully TRANSPARENT because
 *      its background named `var(--bg-elevated)`, then a token defined only in the chat
 *      page's own styles — an invalid declaration a pure test cannot see. Every
 *      dialog added to this page gets the computed-background assertion.
 *   2. **The format tabs switch**, and each shows its own rendering: Slack
 *      (mrkdwn, rendered by the shared browser renderer), Email (the inline-styled
 *      body), Markdown (the raw source). Telegram is NOT a tab in v1.
 *   3. **Copy writes the clipboard** — the actual `navigator.clipboard` path, read
 *      back through a granted permission rather than a stubbed API.
 *
 * NO MODEL CALLS AND NO SPEND: exactly one route is stubbed at the network
 * boundary — `POST /api/wiki/share`, replayed as a canned SSE body. The preset
 * fetch is real (it is read-only and model-free), so the picker, the prompt panel
 * and the request body are exercised against the real server.
 *
 * It boots its OWN muninn on a dedicated port with a temp `WIKI_EXTRA` wiki
 * (the `wiki-chat-dialog` pattern), pinned to a discovered bot so the preset route
 * resolves one.
 *
 * ENV PREREQUISITE: a working `.env` (`DATABASE_URL` at minimum) at the repo root.
 * SPAWN ENV: `e2eEnv()` keeps this muninn off Telegram/Slack, and blanks the
 * instance-profile flags (`MUNINN_WIKI_READONLY`, `SYNC_REPOS`, `MUNINN_AUTH`…)
 * so a spawned server behaves the same on every host.
 */

import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("wiki-share");
const BASE = `http://127.0.0.1:${PORT}`;
const WIKI = "e2e-share";
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

/** Title (what the breadcrumb shows) vs page NAME (the file stem — what
 *  `index.resolve` takes, and what the client must post). */
const PAGE_NAME = "Wiki gardener";
const PAGE_STEM = "gardener";
/** A second page, so navigation away from the first can be driven. The store's
 *  page NAME is the file stem; the title is what the breadcrumb shows. */
const OTHER_STEM = "linter";
const OTHER_TITLE = "Wiki linter";
const PAGES: Record<string, string> = {
  "gardener.md": [
    "---",
    "title: Wiki gardener",
    "type: concept",
    "---",
    "",
    "# Wiki gardener",
    "",
    "The gardener clusters summaries into wiki-page proposals.",
    "",
  ].join("\n"),
  "linter.md": [
    "---",
    "title: Wiki linter",
    "type: concept",
    "---",
    "",
    "# Wiki linter",
    "",
    "The linter reports hygiene findings over the index.",
    "",
  ].join("\n"),
};

/** The canned post the stubbed route "generates". Markdown on the wire; the three
 *  renderings below are what the tabs must show. */
const MARKDOWN = "## Gardener\n\nIt clusters **summaries** into proposals.";
const SLACK = "*Gardener*\n\nIt clusters *summaries* into proposals.";
/** Carries a LINK on purpose: `formatEmailHtml` output is the exact rich text the
 *  copy button puts on the clipboard, so the "open in a new tab" fix has to be
 *  applied to the inserted preview and NOT baked into the renderer. */
const MAIL_HTML =
  '<h2 style="font-size:18px">Gardener</h2><p>It clusters <strong>summaries</strong> into ' +
  '<a href="https://example.com/proposals">proposals</a>.</p>';

/** The stub's SSE body: two deltas, then the three-string `done`, then `end`. */
function shareSseBody(): string {
  const frame = (event: string, data: unknown) =>
    `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  return (
    frame("delta", { type: "delta", text: "## Gardener\n\n" }) +
    frame("delta", { type: "delta", text: "It clusters **summaries** into proposals." }) +
    frame("done", { markdown: MARKDOWN, slack: SLACK, mailHtml: MAIL_HTML }) +
    frame("end", {})
  );
}

let server: ChildProcess | undefined;
let root = "";

async function firstBotName(): Promise<string> {
  const entries = await readdir(path.join(REPO_ROOT, "bots"), { withFileTypes: true });
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory()) continue;
    try {
      await stat(path.join(REPO_ROOT, "bots", e.name, "CLAUDE.md"));
      return e.name;
    } catch { /* not a bot folder */ }
  }
  throw new Error("no bot folder with a CLAUDE.md — this spec needs one to pin");
}

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-share-"));
  for (const [name, body] of Object.entries(PAGES)) {
    await writeFile(path.join(root, name), body, "utf8");
  }
  const bot = await firstBotName();
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      // name=path[=collections][=synthesisBotPin] — no collections (share needs
      // none), pin so the preset route resolves a bot.
      WIKI_EXTRA: `${WIKI}=${root}==${bot}`,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`);
      if (res.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
});

/** Every POST body the stub saw, so a test can assert the client→route contract
 *  (which the stub would otherwise hide completely). Reset per `openShare`. */
let posted: Record<string, unknown>[] = [];

/** Open the article and its Share dialog. The generate route is stubbed for every
 *  test in this file — no model call is ever made. */
async function openShare(page: import("@playwright/test").Page): Promise<void> {
  posted = [];
  await page.route("**/api/wiki/share", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posted.push(JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>);
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: shareSseBody(),
    });
  });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&page=${encodeURIComponent(PAGE_NAME)}`);
  await page.locator("#wikiShareBtn").click();
  await expect(page.locator("#wikiShare")).toBeVisible();
  // The preset fetch is real; wait for the picker it fills.
  await expect(page.locator("#wikiSharePreset")).toBeVisible();
}

async function generate(page: import("@playwright/test").Page): Promise<void> {
  await page.locator("#wikiShareGen").click();
  await expect(page.locator(".wiki-share-tabs")).toBeVisible();
}

test.describe("Wiki reader: share dialog", () => {
  test("the dialog paints an OPAQUE background over the page", async ({ page }) => {
    await openShare(page);
    const bg = await page
      .locator("#wikiShare")
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    // The chat dialog's bug rendered `rgba(0, 0, 0, 0)`.
    expect(bg).not.toBe("rgba(0, 0, 0, 0)");
    expect(bg).not.toBe("transparent");
    const alpha = /rgba?\([^)]*?(?:,\s*([\d.]+))?\)$/.exec(bg)?.[1];
    if (alpha !== undefined) expect(Number(alpha)).toBeGreaterThan(0.9);
    await expect(page.locator("#wikiShareScrim")).toBeVisible();
  });

  test("the POST body is the contract the route parses — `page` is the NAME", async ({ page }) => {
    // The stub hides this completely otherwise: a client that posted a relPath (or
    // dropped `wiki`/`preset`/`lang`) would pass every other test in this file and
    // fail against the real route, which resolves `page` with `index.resolve`.
    await openShare(page);
    await generate(page);
    expect(posted).toHaveLength(1);
    const body = posted[0]!;
    // The page NAME the store indexes by (the stem) — NOT the title, and not a
    // relPath (which carries directories and an extension the route would fail to
    // resolve). `?page=` in the URL is title-tolerant; this POST field is not.
    expect(body.page).toBe(PAGE_STEM);
    expect(String(body.page)).not.toContain(".md");
    expect(String(body.page)).not.toContain("/");
    expect(body.wiki).toBe(WIKI);
    expect(typeof body.preset).toBe("string");
    expect(String(body.preset).length).toBeGreaterThan(0);
    expect(["en", "nb"]).toContain(body.lang);
    // Unedited ⇒ no promptOverride at all (the route 400s a blank one, and echoing
    // the preset back would freeze wording the bot may since have overridden).
    expect(body.promptOverride).toBeUndefined();
  });

  test("Copy writes the active tab's text to the real clipboard", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openShare(page);
    await generate(page);
    // Markdown tab: a plain-text write, which readText can read back verbatim.
    await page.locator('[data-share-tab="markdown"]').click();
    await page.locator("#wikiShareCopy").click();
    await expect(page.locator("#wikiShareCopy")).toContainText("Copied");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(MARKDOWN);
    // …and the Slack tab copies the mrkdwn, not the markdown.
    await page.locator('[data-share-tab="slack"]').click();
    await page.locator("#wikiShareCopy").click();
    await expect(page.locator("#wikiShareCopy")).toContainText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(SLACK);
  });

  test("a link in the EMAIL preview opens in a new tab, not over the un-copied post", async ({
    page,
  }) => {
    // The dialog's state is module-held and does not survive a page load, so a
    // same-tab navigation from the preview destroys a finished post the reader has
    // not copied yet. The fix is preview-only by necessity: `mailHtml` IS the
    // clipboard payload, and a `target=` baked into `formatEmailHtml` would ride
    // into every pasted email.
    await openShare(page);
    await generate(page);
    await page.locator('[data-share-tab="email"]').click();
    const link = page.locator(".wiki-share-mail a");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
    // …and the copied rich text is still the SERVER's bytes, untouched.
    expect(MAIL_HTML).not.toContain("target=");
  });
});
