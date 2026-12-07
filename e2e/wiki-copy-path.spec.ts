/**
 * ⧉ Copy path in the /wiki reader's breadcrumb.
 *
 * What the unit tests cannot reach, and the reason this file exists:
 *
 *  1. **The root actually arrives.** `wikiPagePath` is a pure join; whether the
 *     reader hands it anything depends on a chain with four links — the route's
 *     `servedRoot`, the view's `__WIKI_ROOT__`, `readActiveWikiRoot`, and the
 *     button's `data-copy-path`. Every unit test in that chain is green with the
 *     chain broken, and the symptom is a button that copies a bare relPath.
 *  2. **Every registered wiki, not just mimir.** Both wikis here are temp
 *     directories registered through `WIKI_EXTRA`, and the assertion is the
 *     absolute path of THAT root — a reader that fell back to a default or to
 *     the other wiki's root would still copy something path-shaped.
 *  3. **It survives a navigation.** The breadcrumb's innerHTML is rewritten per
 *     page, so a direct listener works exactly once and the path is per-page
 *     state. The second half of the third case is the whole point.
 *  4. **It is NOT an egress control.** On a wiki registered in
 *     `WIKI_READONLY_ROOTS` the reader dims Share/Fact check/Discuss. Copying a
 *     path spends nothing and reaches nothing, so it must stay live — and a
 *     regression there is invisible on the writable wiki.
 *
 * No model calls: nothing here leaves the process except the clipboard write.
 *
 * ENV PREREQUISITE / SPAWN ENV: as every other spec in this directory — a
 * working `.env` at the repo root, and `e2eEnv()` to keep this muninn off
 * Telegram/Slack and off the host's instance-profile flags. `WIKI_READONLY_ROOTS`
 * is set EXPLICITLY rather than inherited: `e2eEnv()` deliberately leaves it
 * alone (it is a permission guard, not a profile flag), so the spec must own it.
 */

import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import {
  COPY_PATH_BTN_ID,
  COPY_PATH_IDLE,
  COPY_PATH_OK,
} from "../src/dashboard/views/components/copy-path.ts";

/** The id the render keys on, imported rather than re-typed. */
const BTN = `#${COPY_PATH_BTN_ID}`;

const PORT = e2ePort("wiki-copy-path");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

/** The writable wiki, and the read-only one. Two ROOTS, one process. */
const WIKI = "e2e-copy";
const RO_WIKI = "e2e-copy-ro";

/** A page in a SUBFOLDER: its relPath carries a directory, which is the half a
 *  root-only or a stem-only implementation gets wrong. Its title is deliberately
 *  nothing like its filename — the breadcrumb's leaf is the title, so a button
 *  that copied the visible trail would copy a string naming no file. */
const PAGE = [
  "---",
  "title: OpenCode sessions in claude-usage: the same quantity, for once",
  "---",
  "",
  "# OpenCode sessions in claude-usage",
  "",
  "A page whose on-disk name and whose displayed title share nothing.",
  "",
].join("\n");

const OTHER_PAGE = ["---", "title: Second Page", "---", "", "# Second Page", "", "Another one.", ""].join("\n");

const RO_PAGE = ["---", "title: Read Only Page", "---", "", "# Read Only Page", "", "Look, don't touch.", ""].join("\n");

const PAGE_REL = "plans/opencode-sessions.md";
const OTHER_REL = "second-page.md";
const RO_REL = "read-only-page.md";

let server: ChildProcess | undefined;
let root = "";
let roRoot = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-copy-"));
  roRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-copy-ro-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, PAGE_REL), PAGE, "utf8");
  await writeFile(path.join(root, OTHER_REL), OTHER_PAGE, "utf8");
  await writeFile(path.join(roRoot, RO_REL), RO_PAGE, "utf8");

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root},${RO_WIKI}=${roRoot}`,
      WIKI_READONLY_ROOTS: roRoot,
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
  if (roRoot) await rm(roRoot, { recursive: true, force: true });
});

/** Open a page by relPath and wait for the breadcrumb's button to be there. */
async function openPage(
  page: import("@playwright/test").Page,
  wiki: string,
  relPath: string,
): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(relPath)}`);
  await expect(page.locator(BTN)).toBeVisible();
}

test.describe("Wiki reader: ⧉ Copy path", () => {
  test("copies the page's ABSOLUTE on-disk path, folder and all", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openPage(page, WIKI, PAGE_REL);

    const btn = page.locator(BTN);
    await btn.click();
    await expect(btn).toHaveText(COPY_PATH_OK);

    // The acceptance: this is the string that reaches an agent brief.
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${root}/${PAGE_REL}`);
  });

  /**
   * The regression the first version of this spec structurally could not see,
   * now stated as the RULE the CSS comment used to spell out as a table.
   *
   * `.wiki-bc-trail` is the breadcrumb row's ONLY shrinkable item, so every
   * action button added to that row comes out of the trail's width. Measured on
   * the unfixed commit: 27px at 1280 (the common laptop width) and 0px at 800,
   * where the last action hung 72px past the pane and the whole document
   * scrolled sideways. Every other assertion in this file stayed green —
   * `toContainText` reads `textContent`, which is intact at 3px wide.
   *
   * ⚠️ **Two axes, and the second is the one three rounds of hand-sweeping
   * missed.** Width is the obvious one. The other is HOW MANY buttons are in
   * the row: ✨ Explain and ✓ Fact check are hidden until the reader selects
   * text, so every measurement taken without a selection is of a row two items
   * shorter than the one a reader who is about to explain a passage sees. The
   * cases below run both.
   *
   * What is asserted is the rule, not a layout: the trail stays legible and the
   * row never overflows its pane. Since the two-row bar (D2 in mimir
   * plans/muninn-wiki-page-header-more, PR 940) the third half is ROW 1: the
   * trail, the lens switch and «Mer» share one line, and every other item the
   * bar displays starts below it. That replaced the one-row bar's no-wrap
   * counterfactual, which the forced break made vacuous (a `nowrap` row gives
   * the trail 0px beside a 100%-wide break).
   */
  async function breadcrumbGeometry(page: import("@playwright/test").Page) {
    // Row 1's dates and Discuss are placed by a ResizeObserver (placeBarRow1,
    // PR 947), which runs at the next rendering step, before paint: read after it.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    return page.evaluate(() => {
      const trail = document.querySelector(".wiki-bc-trail");
      const bc = document.querySelector(".wiki-breadcrumb") as HTMLElement | null;
      // The row's LAST displayed item, measured: the last tool (or Discuss
      // where the narrow rules put it last); #wikiBcTools (display: contents)
      // and the closed popover measure 0 wide.
      const share = Array.from(bc!.children)
        .filter((c) => c.getBoundingClientRect().width > 0)
        .pop();
      const pane = bc?.parentElement;
      const t = trail!.getBoundingClientRect();
      const sh = share!.getBoundingClientRect();
      return {
        trail: t.width,
        shareOverflow: sh.right - pane!.getBoundingClientRect().right,
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        // Row 1 (D2, as the header follow-up amends it): the trail, the
        // switch and «Mer» on one line — each one's top above the trail's
        // bottom — with the dates and 💬 Discuss there too unless the narrow
        // rules sent them under it (\`order\` 1), and every other displayed
        // item of the bar starting at or below «Mer»'s bottom. Comparing
        // against a BOTTOM edge, not a top, is what "on the next line" means
        // at any font size (baseline alignment moves a button's top within one line).
        row1: (() => {
          const more = document.getElementById("wikiMoreBtn")!.getBoundingClientRect();
          const sw = bc!.querySelector(".wiki-lens-switch")?.getBoundingClientRect();
          const mayRow1 = Array.from(bc!.querySelectorAll<HTMLElement>(":scope > .wiki-bc-date, :scope > .wiki-bc-date-one, :scope > .wiki-bc-discuss"))
            .filter((c) => c.getBoundingClientRect().width > 0 && getComputedStyle(c).order === "0");
          const together = more.top < t.bottom - 2 && (!sw || sw.top < t.bottom - 2) && mayRow1.every((c) => c.getBoundingClientRect().top < t.bottom - 2);
          const strays = Array.from(bc!.querySelectorAll(":scope > *, :scope > #wikiBcTools > *"))
            .filter((c) => !c.matches(".wiki-bc-trail, .wiki-lens-switch, .wiki-bc-more, #wikiBcTools, .wiki-bc-break") && !mayRow1.includes(c as HTMLElement))
            .filter((c) => c.getBoundingClientRect().width > 0 && c.getBoundingClientRect().top < more.bottom - 2)
            .map((c) => c.id || c.className.split(" ")[0]);
          return { together, strays };
        })(),
        // The boxes compared, so a red on CI reads from the log alone.
        boxes: `trail ${t.top}–${t.bottom}, last item ${share!.id || share!.className} ${sh.top}–${sh.bottom}`,
      };
    });
  }

  /** Select a run of article text, which is what reveals ✨ Explain and ✓ Fact
   *  check — two more items in the row under test. */
  async function selectArticleText(page: import("@playwright/test").Page): Promise<void> {
    await page.evaluate(() => {
      // The article body, not a `p`: `formatWebHtml` emits prose as text nodes
      // under `.wiki-article`, so this fixture page has no paragraph element at
      // all and a `p` selector silently selects nothing.
      const body = document.querySelector(".wiki-article");
      if (!body) throw new Error("no article body to select");
      const r = document.createRange();
      r.selectNodeContents(body);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
      // The reveal is wired to `mouseup` on #articleWrap (selectionchange only
      // HIDES), so a programmatic selection has to dispatch the event the
      // reader's drag would have.
      document.getElementById("articleWrap")!.dispatchEvent(
        new MouseEvent("mouseup", { bubbles: true }),
      );
    });
    await expect(page.locator("#wikiExplainBtn")).toBeVisible();
  }

  /** The swept viewport widths: 760–1920 in 20px steps. */
  const GRID = Array.from({ length: (1920 - 760) / 20 + 1 }, (_, i) => 760 + i * 20);
});
