/**
 * The FIND PALETTE in the /wiki reader — `/` and ⌘K/Ctrl-K.
 *
 * What the unit tests cannot reach, and the reason this file exists:
 *
 *  1. **The key contract.** The palette's root stops every keydown, and the
 *     reader's own shortcuts (`]`, `f` → pane toggles and fullscreen, Escape →
 *     focus mode) are document listeners that would otherwise fire on a key
 *     typed in it. Only a real page has all of them installed at once.
 *  2. **The near map travels.** `/api/wiki/page` ships `near`, the shell keeps
 *     it beside the open page, and the ranking boosts by it — a one-hop page
 *     outranks an equal text match two hops away only if every link holds.
 *  3. **Open, close, focus.** Focus returns to whatever opened the palette, and
 *     ⌘K toggles it rather than reopening.
 *  4. **Timing and state the shell owns.** A key inside the 120 ms debounce, an
 *     IME composition, a listing that has not arrived (or failed), a deep-link
 *     boot's own page load, a background listing adoption, a Back press, a
 *     failed or aborted page load and an open header menu — each needs the real
 *     shell around the palette.
 *
 * Fixture: a temp wiki whose pages all share one mtime (`settleWikiMtimes`,
 * then `utimesSync` on the pair the near-boost case compares), because an
 * untracked temp wiki dates its pages by mtime and the recency term would
 * otherwise decide the order.
 *
 * Isolation: no model calls, and nothing leaves the process — huginn and
 * claude-usage point at closed ports (`wiki-find/dead-*`), so the Everywhere
 * section below the local rows reaches no live service, and `MUNINN_BOTS_DIR`
 * is a temp dir holding one wiki-less bot, so no developer bot wiki is registered beside the
 * fixture. The Everywhere section itself is `wiki-find-everywhere.spec.ts`;
 * here its rows are excluded from `rows()`, and `find()` waits for it to
 * settle so a key pressed after it never depends on landing inside a debounce
 * (the in-debounce cases dispatch their keys synchronously, `keysNow`).
 *
 * ENV PREREQUISITE / SPAWN ENV: as every other spec in this directory — a
 * working `.env` at the repo root, and `e2eEnv()` to keep this muninn off
 * Telegram/Slack and off the host's instance-profile flags.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { utimesSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { SETTLED_CREATED_LINE, settleWikiMtimes } from "./settled-wiki.ts";

const PORT = e2ePort("wiki-find");
const DEAD_HUGINN = e2ePort("wiki-find/dead-huginn");
const DEAD_LEDGER = e2ePort("wiki-find/dead-ledger");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-find";
const OPEN = "plans/open.mdx";

function md(title: string, fm: string[], body: string): string {
  return ["---", `title: ${title}`, SETTLED_CREATED_LINE, ...fm, "---", "", body, ""].join("\n");
}

/**
 *  - `open` links `hop1` and `bridge`; `bridge` links `far` — so `hop1` is one
 *    hop away and `far` two, with the SAME title.
 *  - `four-fix-rounds` — the two-word query and the `#500` number.
 *  - a series `two-words` labelled "Two words" (head `alpha`, member `beta`),
 *    plus a loose page that also says "member": the chip and the quoted `in:`.
 *  - `gamma-report` — a no-series page that out-scores a series group.
 *  - `shared-wiki` says "felles" only in its `status_note`; `wiki-glossary`
 *    shares just the word "wiki" — the full row and the partial row.
 *  - `ledger-totals` carries "ledger" but not "notes", and "widget" but not
 *    500: a partial row under "ledger notes", and no row at all under
 *    `widget #500` (`#<digits>` is required in both bands).
 */
const PAGES: Array<[string, string]> = [
  [OPEN, md("Open plan", [], "Links [[hop1]] and [[bridge]].")],
  ["plans/hop1.mdx", md("Ledger notes", [], "Near.")],
  ["plans/bridge.mdx", md("Bridge", [], "Links [[far]].")],
  ["notes/far.mdx", md("Ledger notes", [], "Far.")],
  ["archive/four-fix-rounds.mdx", md("Four fix rounds on widget #500", [], "The class check fired.")],
  ["plans/alpha.mdx", md("Alpha member", ["series: two-words", "series_label: Two words"], "x")],
  ["plans/beta.mdx", md("Beta member", ["series: two-words"], "x")],
  ["plans/loose.mdx", md("Loose member", [], "x")],
  ["plans/gamma-one.mdx", md("Gamma one", ["series: greek"], "x")],
  ["plans/gamma-two.mdx", md("Gamma two", ["series: greek"], "x")],
  ["plans/gamma-report.mdx", md("Gamma gamma report", ["tags: [gamma]", "description: All about gamma."], "x")],
  ["plans/shared-wiki.mdx", md("Shared wiki rollout", ["plan_status: active", "status_note: felles bucket live"], "x")],
  ["plans/wiki-glossary.mdx", md("Wiki glossary", [], "x")],
  ["plans/ledger-totals.mdx", md("Ledger totals for widget", [], "x")],
];

let server: ChildProcess | undefined;
let root = "";
let botsDir = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-find-"));
  // One wiki-less bot: muninn refuses to boot with none, and no developer
  // bot (or its wiki) under bots/ may join the registry.
  botsDir = await mkdtemp(path.join(tmpdir(), "muninn-e2e-find-bots-"));
  await mkdir(path.join(botsDir, "e2e-find-bot"));
  await writeFile(path.join(botsDir, "e2e-find-bot", "CLAUDE.md"), "# throwaway e2e bot, no wiki\n", "utf8");
  for (const [rel, body] of PAGES) {
    await mkdir(path.join(root, path.dirname(rel)), { recursive: true });
    await writeFile(path.join(root, rel), body, "utf8");
  }
  await settleWikiMtimes(root);
  const same = new Date("2024-01-02T12:00:00Z");
  utimesSync(path.join(root, "plans/hop1.mdx"), same, same);
  utimesSync(path.join(root, "notes/far.mdx"), same, same);

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root}`,
      MUNINN_BOTS_DIR: botsDir,
      KNOWLEDGE_API_URL: `http://127.0.0.1:${DEAD_HUGINN}`,
      CLAUDE_USAGE_URL: `http://127.0.0.1:${DEAD_LEDGER}`,
      WIKI_FIND_LOG_DIR: path.join(botsDir, "find-log"),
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
  if (botsDir) await rm(botsDir, { recursive: true, force: true });
});

const palette = (page: Page) => page.locator("#wikiFind");
const input = (page: Page) => page.locator("#wikiFindInput");
// Local rows only: the Everywhere section below them is `wiki-find-everywhere.spec.ts`.
const rows = (page: Page) => page.locator("#wikiFindList .wiki-find-row:not(.wiki-find-every-row)");
/** Rows in the full band — every free word hit, no `partial m/n` pill. */
const fullRows = (page: Page) => rows(page).filter({ hasNot: page.locator(".wiki-find-partial") });

/** "ledger notes": the two full matches, then `ledger-totals` as a partial row. */
async function expectLedgerNotes(page: Page, first: string, second: string): Promise<void> {
  await expect(fullRows(page)).toHaveCount(2);
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).first()).toHaveAttribute("data-relpath", first);
  await expect(rows(page).nth(1)).toHaveAttribute("data-relpath", second);
  await expect(rows(page).nth(2)).toHaveAttribute("data-relpath", "plans/ledger-totals.mdx");
  await expect(rows(page).nth(2).locator(".wiki-find-partial")).toHaveText("partial 1/2");
}

async function openReader(page: Page): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(OPEN)}`);
  await expect(page.locator(".wiki-article-head h1")).toHaveText("Open plan");
  await expect(page.locator("#wikiList .wiki-list-item").first()).toBeVisible();
}

async function find(page: Page, query: string): Promise<void> {
  await page.locator("body").press("/");
  await expect(palette(page)).toBeVisible();
  await input(page).fill(query);
  await expect(rows(page).first()).toBeVisible();
  // The Everywhere section has answered (or is off for this query): nothing
  // repaints under the next key.
  await expect(page.locator("#wikiFindEvery")).not.toContainText("Searching everywhere…");
}

test("a two-word query ranks the expected page first; `#<digits>` finds a numbered title", async ({ page }) => {
  await openReader(page);
  await find(page, "fix rounds");
  await expect(rows(page).first().locator(".wiki-find-title")).toHaveText("Four fix rounds on widget #500");
  await expect(fullRows(page)).toHaveCount(1);
  await input(page).fill("#500");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first().locator(".wiki-find-title")).toHaveText("Four fix rounds on widget #500");
  // `#<digits>` stays required: "Ledger totals for widget" hits widget, not 500, and is no row at all.
  // "widget" alone lists both first, so the drop to one row proves the fresh list rendered.
  await input(page).fill("widget");
  await expect(rows(page)).toHaveCount(2);
  await input(page).fill("widget #500");
  await expect(rows(page)).toHaveCount(1);
  await expect(fullRows(page)).toHaveCount(1);
  await expect(rows(page).first()).toHaveAttribute("data-relpath", "archive/four-fix-rounds.mdx");
});

type LogLine = { q: string; shown: string; session: string; opened: { relPath: string; rank: number; section: string; wiki: string } | null; rows: { local: number; everywhere: number | null } };
/** The query log's lines whose typed text is `q`. Each case types a text no other test types (odd inner spacing). */
async function loggedFor(q: string): Promise<LogLine[]> {
  const text = await readFile(path.join(botsDir, "find-log", "queries.jsonl"), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as LogLine).filter((l) => l.q === q);
}
const opens = (lines: LogLine[]) => lines.map((l) => l.opened?.relPath ?? null);

const h1 = (page: Page) => page.locator(".wiki-article-head h1");

/** Dispatch keydowns on the input synchronously — every one lands inside the
 *  debounce, which `page.keyboard` cannot promise. */
async function keysNow(page: Page, steps: Array<{ value?: string; key?: string; init?: Record<string, unknown> }>) {
  await page.evaluate((list) => {
    const box = document.getElementById("wikiFindInput") as HTMLInputElement;
    for (const s of list) {
      if (s.value !== undefined) {
        box.value = s.value;
        box.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (s.key) {
        box.dispatchEvent(new KeyboardEvent("keydown", { key: s.key, bubbles: true, cancelable: true, ...(s.init ?? {}) }));
      }
    }
  }, steps);
}

test("a word one letter wrong is offered above an empty list: by mouse, and by Tab and Enter", async ({ page }) => {
  await openReader(page);
  const offer = page.locator("#wikiFindChips [data-find-offer]");
  for (const how of ["mouse", "keyboard"]) {
    await page.locator("body").press("/");
    await input(page).fill("glosary");
    await expect(offer).toHaveText("Look for “glossary”?");
    await expect(rows(page)).toHaveCount(0);
    if (how === "mouse") await offer.click();
    else {
      await input(page).press("Tab");
      await expect(offer).toBeFocused();
      await page.keyboard.press("Enter");
    }
    await expect(input(page)).toHaveValue("glossary");
    await expect(input(page)).toBeFocused();
    await expect(rows(page).first()).toHaveAttribute("data-relpath", "plans/wiki-glossary.mdx");
    await expect(offer).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(palette(page)).toHaveCount(0);
  }
});
