/**
 * The Your work card (plan `muninn-wiki-work-map`, P2) as wired into the /wiki
 * start view.
 *
 * The rendering rules are unit-tested (`wiki-work-card.test.ts`); what only a
 * real page can hold:
 *
 *  1. **The health strip (your-work board P1)**: its cells count the live
 *     listing, a cell opens its list and «+N more» expands it, a wiki taking no
 *     answers reads «owner not set», an adopt repaints the count, a themes map
 *     has no strip and keeps its markup when only the strip's inputs change.
 *     Focus on a cell or on «+N more», and an expanded list, survive that repaint.
 *     A long title wraps in the list; focus on an open cell shows in every theme,
 *     hover answers on an enabled cell, and forced colors keep open and focus apart.
 *  2. **The GitHub check (your-work board P2)**, with its GET stubbed: the fifth
 *     cell in one row with the others, its list, the struck, warning and neutral
 *     marks, «checking…», «refreshing» and its three more fetches, the «not
 *     checked» remedies, a repaint that keeps a fold and focus, a new map's
 *     refetch and no mark from the previous answer while it is pending or after
 *     it fails, and a themes map that never asks. Its list's three groups and
 *     their keyboard rule, focus and selection across a repaint, and the strip's
 *     layout, measured: equal cell widths and no word broken at six widths. Its
 *     lifecycle: a late answer dropped, and no fetch or timer added by a render.
 *
 * One muninn on its own port over the temp wikis `wiki-work-card-fixture.ts`
 * seeds. `SCHEDULER_ENABLED=false` keeps the work-map loop off and every wiki
 * not organizable. No model calls.
 */

import { test, expect, type Locator, type Page, type Route } from "@playwright/test";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { e2ePort } from "./ports.ts";
import { contrastOf, token } from "./contrast.ts";
import { WIKI_REFETCH_MIN_INTERVAL_MS } from "../src/dashboard/views/components/wiki-refresh.ts";
import type { WorkMapChecksBody } from "../src/wiki/work-map/gh-check.ts";
import {
  SWEEP,
  STRIP,
  STRIP_OFF,
  STRIP_GROW,
  STRIP_LONG,
  STRIP_KEEP_CELL,
  STRIP_KEEP_MORE,
  STRIP_KEEP_OPEN,
  THEME_HOLD,
  GH,
  GH_DROP_OK,
  GH_DROP_FAIL,
  GH_DROP_DONE,
  GH_ADOPT,
  BOARD,
  GH_DROP_RUN,
  LONG_TOKEN,
  HOUR,
  waitPage,
  mapJson,
  server,
  roots,
  openStart,
  checksPainted,
  openSettled,
  forceAdopt,
  boardCard,
  boardNeeds,
  holdChecks,
  GH_MERGED_AT,
  checksBody,
  GH_NEEDS,
  stubChecks,
  GH_UNLINKED,
  GH_UNCHECKED,
  pressPoint,
  DIGEST_OK,
  organizable,
  THEMES,
  sweepThemesMap,
  useWorkCardServer,
} from "./wiki-work-card-fixture.ts";

const PORT = e2ePort("wiki-work-card-strip");
const BASE = `http://127.0.0.1:${PORT}`;
useWorkCardServer(PORT);

test("the health strip's cells count the live listing, and the listing says the same", async ({ page }) => {
  const listing = (await (await page.request.get(`${BASE}/api/wiki/pages?wiki=${STRIP}`)).json()) as {
    waitsCounted: boolean;
    pages: { relPath: string; movesWaiting?: number; waitingSince?: string }[];
  };
  expect(listing.waitsCounted).toBe(true);
  const at = (rel: string) => listing.pages.find((p) => p.relPath === rel)!;
  expect(at("plans/two.mdx").movesWaiting).toBe(2);
  expect(at("plans/other.mdx").movesWaiting).toBeUndefined();
  await openStart(page, STRIP);
  const cell = (name: string) => page.locator(`#wikiWorkCard [data-wm-cell="${name}"]`);
  await expect(page.locator("#wikiWorkCard .wiki-wm-cell")).toHaveCount(4);
  await expect(cell("decisions").locator("b")).toHaveText("14");
  await expect(cell("decisions")).toHaveClass(/\bwarn\b/);
  await expect(cell("oldest").locator("b")).toHaveText(/^(28|29|30) d$/);
  await expect(cell("oldest")).toHaveClass(/\bwarn\b/);
  await expect(cell("steps").locator("b")).toHaveText("3");
  await expect(cell("shipped").locator("b")).toHaveText("1");
  await expect(cell("shipped")).toHaveClass(/\bmuted\b/);
  // The layout of the prototype's Proposed view: the strip opens the card, in one row at this width.
  const boxes = await page.locator("#wikiWorkCard .wiki-wm-cell").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  expect(new Set(boxes).size).toBe(1);
});

/** A wait lands and an adopt takes it: the strip's key moves, so the card repaints. */
async function adoptNewWait(page: Page, wiki: string): Promise<void> {
  await writeFile(path.join(roots[wiki]!, "plans/new-wait.mdx"), waitPage("New wait", ["O1"], "2026-01-02"), "utf8");
  await page.clock.fastForward(WIKI_REFETCH_MIN_INTERVAL_MS + 1_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("#wikiList")).toContainText("New wait");
}

for (const [reason, text] of [
  ["no-gh", "not checked: install gh"],
  ["auth", "not checked: log in with gh auth login"],
  ["sso", "not checked: authorize the token for the organization (gh auth refresh)"],
  ["no-access", "not checked: your gh login cannot see acme/gears (gh auth status)"],
] as const) {
}

/**
 * The strip as laid out. `rows` holds the cell widths per rendered row; a `.wide`
 * cell spans its row and is left out of `narrow`. `broken` names each word whose
 * box spans two lines or leaves its cell: `scrollWidth` cannot show this, since
 * a word that may break never overflows.
 */
async function stripLayout(page: Page): Promise<{ rows: number[][]; narrow: number[]; broken: string[] }> {
  return page.locator("#wikiWorkCard .wiki-wm-strip").evaluate((strip) => {
    const rows = new Map<number, number[]>();
    const narrow: number[] = [];
    const broken: string[] = [];
    for (const cell of Array.from(strip.querySelectorAll<HTMLElement>(".wiki-wm-cell"))) {
      const box = cell.getBoundingClientRect();
      const top = Math.round(box.top);
      rows.set(top, [...(rows.get(top) ?? []), box.width]);
      if (!cell.classList.contains("wide")) narrow.push(box.width);
      const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        // A hyphen is a line-break opportunity, not a word's middle.
        for (const m of n.textContent!.matchAll(/[^\s-]+/g)) {
          const range = document.createRange();
          range.setStart(n, m.index);
          range.setEnd(n, m.index + m[0].length);
          const rects = Array.from(range.getClientRects());
          if (new Set(rects.map((r) => Math.round(r.top))).size > 1 || rects.some((r) => r.right > box.right + 0.5)) broken.push(`${m[0]} in a ${Math.round(box.width)} px cell`);
        }
      }
    }
    return { rows: [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, w]) => w), narrow, broken };
  });
}

const STRIP_WIDTHS = [1280, 1265, 1200, 900, 800, 700, 480];

// A repo name has no break of its own: only the remedy's cell may break it.
for (const [width, length] of [[1280, 100], [700, 100], [700, 50], [480, 50]] as const) {
}

for (const width of STRIP_WIDTHS) {
}

/** How many checks answers the page has read. The page's own chain on `json()` runs in that promise's microtask
 *  checkpoint, so once this counts one, the page has handled it by the next `evaluate`. */
async function countChecksAnswers(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __checksRead: number };
    w.__checksRead = 0;
    const json = Response.prototype.json;
    Response.prototype.json = function (this: Response) {
      const p = json.call(this);
      if (this.url.includes("/work-map/checks")) void p.then(() => { w.__checksRead += 1; });
      return p;
    };
  });
  return () => page.evaluate(() => (window as unknown as { __checksRead: number }).__checksRead);
}

/** Select a page-title's text in the card, the way a reader's drag ends up. */
const selectNeedTitle = (page: Page) =>
  page.evaluate(() => {
    const r = document.createRange();
    r.selectNodeContents(document.querySelector("#wikiWorkCard .wiki-wm-need-title")!);
    const sel = getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    return sel.toString();
  });

/** A check that answers «refreshing» first and a contradiction next, with the reader's selection in between. */
async function checksChangeUnderSelection(page: Page) {
  await page.clock.install();
  const read = await countChecksAnswers(page);
  const stub = await stubChecks(page, (n) =>
    n === 1 ? checksBody({ refreshing: true }) : checksBody({ contradictions: [GH_CONTRADICTION] }));
  await openStart(page, GH);
  const card = page.locator("#wikiWorkCard");
  const github = card.locator('[data-wm-cell="github"]');
  await expect(github).toContainText("refreshing");
  await card.locator(".wiki-wm-strip").evaluate((el) => el.setAttribute("data-before-repaint", ""));
  const selected = await selectNeedTitle(page);
  expect(selected.length).toBeGreaterThan(0);
  await stub.retry(2);
  await expect.poll(read).toBe(2);
  return { card, github, selected };
}

/** A held checks answer on a board whose strip is painted and marked, with no timer in the way. */
async function boardWithHeldAnswer(page: Page) {
  const read = await countChecksAnswers(page);
  const release = await holdChecks(page, () => checksBody({ needs: boardNeeds() }));
  await openStart(page, BOARD);
  const card = boardCard(page);
  await card.locator(".wiki-wm-strip").evaluate((el) => el.setAttribute("data-before-repaint", ""));
  const land = async () => {
    release();
    await expect.poll(read).toBe(1);
  };
  return { card, land };
}

const selectCardTitle = (page: Page) =>
  page.evaluate(() => {
    getSelection()!.selectAllChildren(document.querySelector("#wikiWorkCard .wiki-wn-title")!);
    return getSelection()!.toString();
  });

for (const [name, lane, opened] of [
  ["opens a closed lane", '[data-wm-lane="cooling"]', true],
  ["closes an open lane", '[data-wm-lane="moving"]', false],
] as const) {
}

for (const [name, heal] of [
  ["a hover with no button down", async (page: Page, at: { x: number; y: number }) => { await page.mouse.move(at.x, at.y); await page.mouse.move(at.x + 4, at.y); }],
  ["a context menu", async (page: Page) => { await page.evaluate(() => document.dispatchEvent(new MouseEvent("contextmenu"))); }],
] as const) {
}

/** Open a page off the card, and come back. */
async function visitAndReturn(page: Page): Promise<void> {
  await page.locator("#wikiWorkCard").locator('.wiki-wm-pages a[data-relpath], .wiki-wm-summary a[data-relpath]').first().click();
  await expect(page.locator(".wiki-start")).toHaveCount(0);
  await page.goBack();
  await expect(page.locator(".wiki-start")).toBeVisible();
}

const GH_CONTRADICTION = { page: "plans/alpha.mdx", pr: 369, repo: "acme/gears", rowState: "open", ghState: "MERGED" as const, mergedAt: GH_MERGED_AT };

for (const [name, first] of [
  ["a remedy", { notChecked: { reason: "auth", repos: ["acme/gears"] } }],
  ["no access", { notChecked: { reason: "no-access", repos: ["acme/gears"] } }],
  ["rows left unchecked", { checked: 0, unchecked: 85 }],
] as [string, Partial<WorkMapChecksBody>][]) {
}

// ── The check's lifecycle ─────────────────────────────────────────────
const GH_REFRESHING = (): WorkMapChecksBody => checksBody({ refreshing: true, checked: 1, unchecked: 3, uncheckedRows: [{ page: "plans/beta.mdx", pr: 4, repo: "acme/gears" }] });
const CHECKS_PATH = "/api/wiki/work-map/checks";
const mapFile = (wiki: string) => path.join(roots[wiki]!, ".work-map.json");

for (const [what, wiki, late] of [
  ["An answer", GH_DROP_OK, (route: Route) => route.fulfill({ json: checksBody({ refreshing: true, contradictions: [GH_CONTRADICTION] }) })],
  ["A failure", GH_DROP_FAIL, (route: Route) => route.fulfill({ status: 500, json: { error: "x" } })],
] as const) {
}

for (const [what, answer] of [
  ["rows left unchecked", (route: Route) => route.fulfill({ json: checksBody({ checked: 1, unchecked: 3, uncheckedRows: [{ page: "plans/beta.mdx", pr: 4, repo: "acme/gears" }] }) })],
  ["a failed GET", (route: Route) => route.fulfill({ status: 500, json: { error: "x" } })],
] as const) {
}

// The new map shares a title with the old one, so an old answer would land on it.
async function refreshToNewMap(page: Page, second: (route: Route) => Promise<void>): Promise<{ card: Locator; checks: () => number }> {
  let n = 0;
  await page.route("**/api/wiki/work-map/checks*", async (route) => (++n === 1 ? route.fulfill({ json: checksBody({ needs: GH_NEEDS, contradictions: [{ page: "plans/alpha.mdx", pr: 369, repo: "acme/gears", rowState: "open", ghState: "MERGED", mergedAt: GH_MERGED_AT }] }) }) : second(route)));
  const newRun = Date.now();
  let posted = false;
  await page.route("**/api/wiki/work-map?*", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { map: { runAtMs: number } } & Record<string, unknown>;
    await route.fulfill({ json: { ...body, organizable: true, lastSuccessAt: Date.now() - HOUR, map: posted ? { ...body.map, runAtMs: newRun } : body.map } });
  });
  await page.route("**/api/wiki/work-map/refresh*", (route) => {
    posted = true;
    return route.fulfill({ status: 202, json: { state: "started", startedAt: Date.now() } });
  });
  await page.clock.install();
  await openStart(page, GH);
  const card = page.locator("#wikiWorkCard");
  await expect(card.locator(".wiki-wm-ghnote.done")).toHaveCount(1);
  await card.locator("#wikiWorkMapRefresh").click();
  await expect
    .poll(async () => {
      await page.clock.runFor(1_000);
      return n;
    })
    .toBe(2);
  return { card, checks: () => n };
}

test("a new map shows no mark from the previous answer while its own GET is pending", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const { card } = await refreshToNewMap(page, async (route) => {
    await held;
    await route.fulfill({ json: checksBody({ needs: [{ kind: "followup", title: "Only mentions", pr: 3556, state: "MERGED", mergedAt: "2026-10-28T12:00:00Z", asksForIt: false }] }) });
  });
  const cell = card.locator('[data-wm-cell="github"]');
  await expect(card.locator(".wiki-wm-ghnote")).toHaveCount(0);
  await expect(card.locator(".wiki-wm-need.gh-done")).toHaveCount(0);
  expect(await card.locator(".wiki-wm-need").filter({ hasText: "Merge the fix" }).locator(".wiki-wm-action").evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("none");
  // The old answer still counts the rows, muted.
  await expect(cell.locator("b")).toHaveText("1");
  await expect(cell).toHaveClass(/\bmuted\b/);
  await expect(cell).not.toHaveClass(/\bbad\b/);
  await expect(cell).toContainText("checking…");
  // Its own answer marks.
  release();
  await expect(card.locator(".wiki-wm-ghnote.info")).toHaveText("GitHub: #3556 merged 28.10");
  await expect(card.locator(".wiki-wm-ghnote")).toHaveCount(1);
  await expect(cell).not.toHaveClass(/\bmuted\b/);
});

test("a new map whose GET answers 500 keeps no mark from the previous answer", async ({ page }) => {
  const { card, checks } = await refreshToNewMap(page, (route) => route.fulfill({ status: 500, json: { error: "x" } }));
  const cell = card.locator('[data-wm-cell="github"]');
  await expect(card.locator(".wiki-wm-ghnote")).toHaveCount(0);
  await expect(card.locator(".wiki-wm-need.gh-done")).toHaveCount(0);
  await expect(cell).toContainText("not checked");
  await expect(cell.locator("b")).toHaveText("1");
  await expect(cell).toHaveClass(/\bmuted\b/);
  // No retry loop on the same map.
  await page.clock.runFor(30_000);
  await page.waitForTimeout(100);
  expect(checks()).toBe(2);
  await expect(card.locator(".wiki-wm-ghnote")).toHaveCount(0);
});

for (const width of [1280, 700]) {
}

for (const theme of THEMES) {
}

/** How often `cellPaint` reads, 50 ms apart, before it calls the card repainting for good. */
const CELL_PAINT_READS = 40;

/** All a cell's border, ring and shadow paint: what a state change has to move.
 *  `Locator.evaluate` finds the element, then reads it: a repaint between the two
 *  reads a detached element, whose computed style is empty, so this paint's fields
 *  would be "" and the outline " " (CI, #787). */
async function cellPaint(cell: Locator) {
  await checksPainted(cell.page());
  for (let read = 0; read < CELL_PAINT_READS; read++) {
    const paint = await cell.evaluate(
      (el) => {
        if (!el.isConnected) return null;
        const c = getComputedStyle(el);
        return { outline: `${c.outlineStyle} ${c.outlineWidth}`, outlineColor: c.outlineColor, shadow: c.boxShadow, border: c.borderTopColor, borderWidth: c.borderTopWidth };
      },
      undefined,
      { timeout: 5_000 },
    );
    if (paint) return paint;
    await cell.page().waitForTimeout(50);
  }
  throw new Error(`cellPaint: ${cell} was detached on all ${CELL_PAINT_READS} reads, so the card keeps repainting`);
}

for (const theme of THEMES) {
}

for (const scheme of ["light", "dark"] as const) {
}
