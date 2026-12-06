/**
 * The Your work card (plan `muninn-wiki-work-map`, P2) as wired into the /wiki
 * start view.
 *
 * The rendering rules are unit-tested (`wiki-work-card.test.ts`); what only a
 * real page can hold:
 *
 *  1. **The slot choice.** A wiki whose listing carries `workMap` shows the
 *     card and makes NO `/api/wiki/digest` request (What's new's model call
 *     stops there); a wiki without a map still shows What's new.
 *  2. **The card against a seeded `.work-map.json`**: its age, coverage, a
 *     marker to a gone page as plain text, the stale mark past 26 h, ↻ hidden
 *     when the GET says not organizable.
 *  3. **✓ dismiss persists across a reload and clears when `runAt` changes** —
 *     the localStorage half and the listing's mtime-cached `runAt`.
 *  4. **↻'s refusal copy**, against a stubbed GET (`organizable: true`) and a
 *     stubbed 429: no run is started, so no model call.
 *  5. **A background adopt leaves the start cards alone**: a no-map wiki's
 *     digest is asked for no more often than before and its in-flight ↻ stays
 *     disabled; a lane the reader opened stays open across a repaint.
 *  6. **A ↻ poll whose GET keeps failing settles** and re-enables ↻; a first
 *     GET answered 4xx, or failing on the network twice, yields What's new.
 *     ✓ lasts the page's life when localStorage throws.
 *  7. **A page declared after the run (P6)** joins its effort on a listing
 *     refresh though the run did not move: its step on the board, and first on
 *     the effort page.
 *  8. **The boot line** (its GET stubbed: CI's checkout is shallow, and no
 *     spec reaches GitHub) is the card's last child, a «restart» row takes
 *     the attention colour, its late landing does not repaint the card, and
 *     it goes with the card when the map goes. An unchanged landing keeps the
 *     node (a selection on it survives), a changed one waits out a held press,
 *     no ask goes out while no card shows, a return to the card from an
 *     article asks again, and a request that never answers
 *     is aborted so the next ask goes out.
 *
 * One muninn on its own port over the temp wikis `wiki-work-card-fixture.ts`
 * seeds. `SCHEDULER_ENABLED=false` keeps the work-map loop off and every wiki
 * not organizable. No model calls.
 */

import { test, expect, type Page } from "@playwright/test";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { e2ePort } from "./ports.ts";
import { paintedContrast, token } from "./contrast.ts";
import { WIKI_REFETCH_MIN_INTERVAL_MS } from "../src/dashboard/views/components/wiki-refresh.ts";
import {
  FRESH,
  STALE,
  DONE,
  NONE,
  LONG,
  FLIP,
  GROW,
  GROW_ERR,
  GROW_LATE,
  FB,
  P_LOAD,
  P_LATE,
  P_LATE5,
  P_POST,
  P_POLL,
  P_FOCUS,
  P_DUP,
  P_WHY,
  DECL,
  BOARD,
  LONG_WHY,
  HOUR,
  WHY_CLAMPED_AT,
  WHY_FITS_AT,
  mapJson,
  roots,
  openStart,
  openSettled,
  checksPainted,
  forceAdopt,
  boardCard,
  pressPoint,
  checksBody,
  DIGEST_OK,
  organizable,
  useWorkCardServer,
  BOOT,
  BOOT_LINE_STUB,
} from "./wiki-work-card-fixture.ts";

const PORT = e2ePort("wiki-work-card-slot");
const BASE = `http://127.0.0.1:${PORT}`;
useWorkCardServer(PORT);

test("a wiki with a map shows the card and never asks for the digest", async ({ page }) => {
  const digests = await openStart(page, FRESH);
  const card = page.locator("#wikiWorkCard");
  await expect(card).toBeVisible();
  await expect(card.locator(".wiki-wn-title")).toHaveText("Your work");
  await expect(card.locator(".wiki-wm-age")).toHaveText("organized 2 h ago");
  await expect(card.locator(".wiki-wm-stale")).toHaveCount(0);
  await expect(card.locator(".wiki-wm-coverage")).toContainText("3 active pages · 2 threads · log: the newest 120 of 150 shown");
  // A live marker is a reader link; a marker to a gone page is plain text.
  await expect(card.locator('.wiki-wm-summary a[data-relpath="plans/alpha.mdx"]')).toHaveText("Alpha plan");
  await expect(card.locator('.wiki-wm-summary a[data-relpath="plans/gone.mdx"]')).toHaveCount(0);
  // An inline page link is bounded at rest, not only on hover.
  await expect(card.locator('.wiki-wm-summary a[data-relpath="plans/alpha.mdx"]')).toHaveCSS("text-decoration-line", "underline");
  await expect(card.locator(".wiki-wm-summary")).toContainText("the old gone was removed");
  // An effort name is a link and reads as one at rest, not only on hover.
  await expect(card.locator('a.wiki-wm-effort-name[data-effort-link="alpha"]')).toHaveCSS("text-decoration-line", "underline");
  // The columns: Waiting on you and Moving open, the other three folded.
  await expect(card.locator("details.wiki-wm-col")).toHaveCount(5);
  await expect(card.locator('[data-wm-lane="you"]')).toHaveAttribute("open", "");
  await expect(card.locator('[data-wm-lane="moving"]')).toHaveAttribute("open", "");
  for (const id of ["cooling", "quiet", "shipped"]) await expect(card.locator(`[data-wm-lane="${id}"]`)).not.toHaveAttribute("open", "");
  // Not organizable on this instance: no ↻.
  await expect(card.locator("#wikiWorkMapRefresh")).toHaveCount(0);
  await expect(page.locator("#wikiWhatsNew")).toBeHidden();
  // Give a late digest fetch the chance to happen before asserting it did not.
  await page.waitForTimeout(500);
  expect(digests).toEqual([]);
  // A page link opens the page in the reader.
  await card.locator('.wiki-wm-summary a[data-relpath="plans/alpha.mdx"]').click();
  await expect(page.locator(".wiki-start")).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get("relPath")).toBe("plans/alpha.mdx");
});

test("a wiki without a map still renders What's new", async ({ page }) => {
  // The digest is stubbed at the network boundary: no model call.
  await page.route("**/api/wiki/digest*", (route) =>
    route.fulfill({
      json: { digest: { bullets: "- x", html: "<ul><li>Something changed</li></ul>", generatedAt: Date.now(), logMtimeMs: 0, entryCount: 1, fromDate: "2026-10-28", toDate: "2026-10-29" } },
    }),
  );
  const listing = (await (await fetch(`${BASE}/api/wiki/pages?wiki=${NONE}`)).json()) as Record<string, unknown>;
  expect("workMap" in listing).toBe(false);
  const digests = await openStart(page, NONE);
  await expect(page.locator("#wikiWhatsNew")).toBeVisible();
  await expect(page.locator("#wikiWhatsNew")).toContainText("Something changed");
  await expect(page.locator("#wikiWorkCard")).toBeHidden();
  expect(digests.length).toBeGreaterThan(0);
});

test("a page declared after the load joins its effort on a listing refresh: its step on the board, the page first on the effort page (P6)", async ({ page }) => {
  await page.clock.install();
  await openStart(page, DECL);
  const alpha = page.locator('#wikiWorkCard .wiki-wm-effort[data-effort-id="alpha"]');
  await expect(alpha.locator(".wiki-wm-pills")).toHaveCount(0);
  // The run does not move: only the listing learns of the declaration.
  await writeFile(path.join(roots[DECL]!, "plans/declared-today.mdx"), `---\ntitle: Declared today\neffort: alpha\n---\n\n<NextMoves>\n\n<Lane kind="you">\n\n- One\n\n</Lane>\n\n</NextMoves>\n`, "utf8");
  await page.clock.fastForward(WIKI_REFETCH_MIN_INTERVAL_MS + 1_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("#wikiList")).toContainText("Declared today");
  // On the board without a reload, and one click from its page.
  await expect(alpha.locator(".wiki-wm-pill")).toHaveText(["1 step"]);
  await alpha.locator("a.wiki-wm-effort-name").click();
  await expect(page.locator(".wiki-effort a[data-relpath]").first()).toHaveText("Declared today");
});

test("an adopt that drops the map brings What's new back, and one that restores it brings the card", async ({ page }) => {
  await page.route("**/api/wiki/digest*", (route) => route.fulfill({ json: DIGEST_OK }));
  await page.clock.install();
  const digests = await openStart(page, FLIP);
  const card = page.locator("#wikiWorkCard");
  const wn = page.locator("#wikiWhatsNew");
  await expect(card.locator("[data-wm-need]")).toHaveCount(2);
  expect(digests).toHaveLength(0);
  await rm(path.join(roots[FLIP]!, ".work-map.json"));
  await forceAdopt(page, FLIP);
  await expect(card).toBeHidden();
  await expect(wn).toContainText("Something changed");
  await forceAdopt(page, FLIP);
  expect(digests).toHaveLength(1);
  await writeFile(path.join(roots[FLIP]!, ".work-map.json"), mapJson(FLIP, Date.now() - HOUR), "utf8");
  await forceAdopt(page, FLIP);
  await expect(card.locator("[data-wm-need]")).toHaveCount(2);
  await expect(wn).toBeHidden();
  expect(digests).toHaveLength(1);
});

// ── Class check (round 3): one slot state, one focus resolver, card CSS keeps
// its interactive states. The slot transitions are unit-tested in
// `wiki-start-slot.test.ts`; these pin the wiring.

/** Hold the first `/api/wiki/work-map` GET until `release` is called. */
async function holdFirstGet(page: Page, opts: { status?: number } = {}) {
  const st = { gets: 0, release: null as null | (() => Promise<void>) };
  await page.route("**/api/wiki/work-map?*", async (route) => {
    st.gets++;
    if (st.gets !== 1) return route.continue();
    if (opts.status) {
      st.release = () => route.fulfill({ status: opts.status!, json: { error: "x" } });
      return;
    }
    const body = await (await route.fetch()).json();
    st.release = () => route.fulfill({ json: body });
  });
  return st;
}

const activeDesc = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    return !a || a === document.body ? "body" : `${a.tagName.toLowerCase()}${a.id ? "#" + a.id : ""}.${a.className}`;
  });

for (const theme of [
  { label: "Light", stored: "light", scheme: "dark" as const },
  { label: "Dark", stored: "dark", scheme: "light" as const },
]) {
}

// The boot line (mimir plan «Drain the owner-step queue», P1). The rows are unit-tested on real git
// (boot-line.test.ts); here the GET answers a fixed «restart» row, held until the card has settled.
const RESTART_TEXT = "started from 409bfd1a (#864) on 14.11 20:58 · the checkout holds 1 newer PR: #865: restart";

/** Routes the boot-line GET through `answer`, called with the request's 1-based number; counts every request. */
async function routeBootLine(page: Page, answer: (n: number) => object | null): Promise<{ count: () => number }> {
  // The test above removes BOOT's map; each of these needs the card.
  await writeFile(path.join(roots[BOOT]!, ".work-map.json"), mapJson(BOOT, Date.now() - 2 * HOUR), "utf8");
  let n = 0;
  await page.route("**/api/wiki/boot-line*", async (route) => {
    const body = answer(++n);
    // null: the request never answers (a laptop asleep, a server stalled mid-restart).
    if (body === null) return new Promise<void>(() => {});
    await route.fulfill({ json: { ...BOOT_LINE_STUB, ...body } });
  });
  await page.route("**/api/wiki/digest*", (route) => route.fulfill({ json: DIGEST_OK }));
  return { count: () => n };
}

const BOOT_ASK_MS = 60_000;
