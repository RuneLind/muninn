/**
 * The /wiki reader at phone and tablet widths (issue #623), in a real browser
 * over two temp wikis.
 *
 * Before the fix the rail kept its column at every width: at 390 px the
 * article was 0 px wide and the document scrolled sideways. Column widths,
 * `scrollWidth`, focus and what a toggle shows are layout outcomes no unit
 * test sees.
 *  1. At 390, 430, 600 and 768 px the article pane spans the viewport less a
 *     16 px gutter each side, the rail and the right pane take no column, and
 *     neither the document nor the layout scrolls sideways — on a page with a
 *     wide table, a long code line and an unbroken URL, which breaks. The
 *     same holds in focus mode, with the right pane stored collapsed, on the
 *     Atlas tab and on the start view.
 *  2. The Pages button shows the rail in the article's place and hides the
 *     article without losing its scroll position; nothing of the article (an
 *     Atlas node) shows through or takes a tap or Tab.
 *  3. What closes the panel: the button, Escape, opening a page, an effort
 *     link, the rail's link to the start view, Back, and a window grown past
 *     768 px (opened at 390 and at 768).
 *  4. Focus: into the rail on opening and on Show in list; to the button when
 *     closing would strand it (in the rail or on the body); left alone when
 *     it is elsewhere. Escape belongs to an open menu, and to a menu whose
 *     own handler already took it.
 *  5. At 1440 px the three columns measure what they did before the fix, and
 *     the button is not on screen.
 *
 * Fixture: `e2e-phone` (a report page and a second page that link to each
 * other) and `e2e-phone-map` (one plan page and a `.work-map.json`, so its
 * rail carries an effort link; `WORK_MAP_WIKIS` is blank, so no map run
 * starts). Two stand-ins are injected where the real control needs a fixture
 * this spec does not build, each named at its test: a `role="menu"` in the
 * rail, and the footer's `#wikiCoverageLink`.
 *
 * `WIKI_PHONE_SHOTS=<dir>` also writes a screenshot per width and theme (the
 * PR's pictures); unset, the spec takes none.
 *
 * One muninn on its own port (the shared 3011 server's wikis are the
 * developer's). No model calls, no DB writes. ENV / SPAWN ENV: the spawn
 * inherits `DATABASE_URL` and `e2eEnv()` blanks the platform tokens and the
 * host's instance-profile flags.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { PANES_KEY } from "../src/dashboard/views/components/wiki-panes.ts";
import { RAIL_WIDTH_DEFAULT } from "../src/dashboard/views/components/wiki-rail-width.ts";
import { stubBootLine } from "./wiki-work-card-fixture.ts";

// The Your work card asks for its boot line; answered with a fixed payload so no spec runs git here or reaches GitHub.
test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const PORT = e2ePort("wiki-phone-width");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-phone";
/** A second wiki with a work map, so its rail carries an effort link. */
const WIKI_MAP = "e2e-phone-map";
const SHOTS = process.env.WIKI_PHONE_SHOTS ?? "";

const NARROW = [390, 430, 600, 768] as const;
const GUTTER = 16;

const para = (n: number) =>
  Array.from({ length: n }, (_, k) => `Paragraph ${k + 1}: a reader on a phone reads this text in one column, and it wraps inside the viewport.`).join("\n\n");

const REPORT = [
  "---",
  "title: Phone report",
  "type: report",
  "---",
  "",
  "# Phone report",
  "",
  "## Summary",
  "",
  para(3),
  "",
  "See [[notes/second-page]] and https://example.com/a/very/long/path/that/does/not/break/anywhere/at/all/in/the/middle/of/the/line/because/it/has/no/spaces.",
  "",
  "## Numbers",
  "",
  "| Width | Rail before | Article before | Document scroll width | Right pane | Verdict | Note |",
  "|---|---|---|---|---|---|---|",
  "| 390 | 301 | 0 | 439 | hidden | broken | the article has no width |",
  "| 430 | 301 | 40 | 430 | hidden | broken | a sliver |",
  "| 600 | 301 | 210 | 600 | hidden | cramped | under a readable measure |",
  "",
  "```ts",
  "const aVeryLongLine = someFunction(withManyArguments, thatKeepGoing, pastTheEdge, ofAnyPhone, everMade, andThenSome, more);",
  "```",
  "",
  "## Detail",
  "",
  para(8),
  "",
].join("\n");

const SECOND = ["---", "title: Second page", "type: concept", "---", "", "# Second page", "", "Back to [[phone-report]].", "", para(2), ""].join("\n");

const HOUR = 3_600_000;
const mapJson = (runAtMs: number) =>
  JSON.stringify({
    version: 1,
    wiki: WIKI_MAP,
    runAtMs,
    model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * 24 * HOUR, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 1, threads: 1, logEntries: 1, digestChars: 1, warnings: [] },
    summary: "Phone work moves.",
    needsYou: [],
    themes: [{ name: "Reader", efforts: ["phone"] }],
    efforts: [
      { id: "phone", name: "Phone layout", aliases: [], oneLine: "", state: "active", pages: [{ id: "plans/phone.md", role: "plan" }], why: "", confidence: 0.9, next: "", related: [], daily: [] },
    ],
    loose: [],
  });

let server: ChildProcess | undefined;
let root = "";
let rootMap = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-phone-"));
  await mkdir(path.join(root, "notes"), { recursive: true });
  await writeFile(path.join(root, "phone-report.md"), REPORT, "utf8");
  await writeFile(path.join(root, "notes", "second-page.md"), SECOND, "utf8");
  rootMap = await mkdtemp(path.join(tmpdir(), "muninn-e2e-phone-map-"));
  await mkdir(path.join(rootMap, "plans"), { recursive: true });
  await writeFile(path.join(rootMap, "plans", "phone.md"), ["---", "title: Phone plan", "type: plan", "---", "", "# Phone plan", "", para(2), ""].join("\n"), "utf8");
  await writeFile(path.join(rootMap, ".work-map.json"), mapJson(Date.now() - 2 * HOUR), "utf8");
  if (SHOTS) await mkdir(SHOTS, { recursive: true });

  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WORK_MAP_WIKIS: "",
      WIKI_EXTRA: `${WIKI}=${root},${WIKI_MAP}=${rootMap}`,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${WIKI}`);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
  if (rootMap) await rm(rootMap, { recursive: true, force: true });
});

const RAIL = ".wiki-layout > .wiki-pane:first-child";
const ARTICLE_PANE = ".wiki-layout > .wiki-pane:nth-child(2)";
const CONN = ".wiki-layout > .wiki-conn-pane";
const TOGGLE = "#wikiRailToggle";

async function open(page: Page, width: number, height = 844): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=phone-report.md`);
  await expect(page.locator(".wiki-article-head h1")).toHaveText("Phone report");
  await expect(page.locator(".wiki-article table")).toBeVisible();
}

type Measure = {
  docScroll: number;
  docClient: number;
  layoutScroll: number;
  layoutClient: number;
  rail: { x: number; w: number; shown: boolean };
  pane: { x: number; w: number };
  wrap: { x: number; w: number };
  article: { x: number; w: number };
  conn: { x: number; w: number; shown: boolean };
};

/** Bounding boxes, never classes: a class the grid does not read still toggles. */
async function measure(page: Page): Promise<Measure> {
  return page.evaluate(
    ([railSel, paneSel, connSel]) => {
      const box = (el: Element | null) => {
        const r = el?.getBoundingClientRect();
        return { x: Math.round(r?.x ?? -1), w: Math.round(r?.width ?? -1) };
      };
      const shown = (el: Element | null) => !!el && getComputedStyle(el).display !== "none" && el.getBoundingClientRect().width > 0;
      const layout = document.querySelector(".wiki-layout")!;
      const rail = document.querySelector(railSel!);
      const conn = document.querySelector(connSel!);
      return {
        docScroll: document.documentElement.scrollWidth,
        docClient: document.documentElement.clientWidth,
        layoutScroll: layout.scrollWidth,
        layoutClient: layout.clientWidth,
        rail: { ...box(rail), shown: shown(rail) },
        pane: box(document.querySelector(paneSel!)),
        wrap: box(document.querySelector("#articleWrap")),
        article: box(document.querySelector(".wiki-article")),
        conn: { ...box(conn), shown: shown(conn) },
      };
    },
    [RAIL, ARTICLE_PANE, CONN],
  );
}

async function shots(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`) });
  }
}

test.describe("Wiki reader at phone width", () => {
  for (const w of NARROW) {
    test(`${w}px: the article takes the viewport with a 16px gutter and nothing scrolls sideways`, async ({ page }) => {
      await open(page, w);
      const m = await measure(page);
      console.log(`measure ${w}: ${JSON.stringify(m)}`);
      // Prose never runs past the pane: the unbroken URL breaks. (A wide table
      // and a long code line still scroll inside the pane, by design.) The
      // reader draws a paragraph as bare text between <br>s, so the URL is a
      // text node of the article: measure its own line boxes.
      const url = await page.evaluate(() => {
        const article = document.querySelector(".wiki-article")!;
        const edge = document.querySelector("#articleWrap")!.getBoundingClientRect().right;
        const node = Array.from(article.childNodes).find((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.includes("example.com/a/very/long"));
        if (!node) return null;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = Array.from(range.getClientRects());
        return { lines: rects.length, past: rects.filter((r) => r.right > edge + 0.5).length };
      });
      expect(url, "the URL's text node").not.toBeNull();
      expect(url!.past, "URL line boxes past the pane's right edge").toBe(0);
      if (w <= 430) expect(url!.lines, "the URL takes more than one line").toBeGreaterThan(1);
      await shots(page, `w${w}`);

      expect(m.docScroll, "document scrollWidth").toBe(w);
      expect(m.layoutScroll, "layout scrollWidth").toBe(m.layoutClient);
      expect(m.rail.shown, "rail takes no column").toBe(false);
      expect(m.conn.shown, "right pane takes no column").toBe(false);
      expect(m.pane.x, "left gutter").toBe(GUTTER);
      expect(m.pane.w, "article pane width").toBe(w - 2 * GUTTER);
      // The article: the pane less its 1px border and 16px padding, each side.
      expect(m.article.x, "article left edge").toBe(GUTTER + 1 + 16);
      expect(m.article.w, "article width").toBe(w - 2 * (GUTTER + 1 + 16));
      await expect(page.locator(TOGGLE)).toBeVisible();
    });
  }

  test("390px: the Pages toggle shows the rail over the article, and Esc, the toggle and opening a page hide it", async ({ page }) => {
    await open(page, 390);
    const toggle = page.locator(TOGGLE);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(RAIL)).toBeHidden();

    await page.locator("#articleWrap").evaluate((el) => el.scrollTo(0, 300));
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(RAIL)).toBeVisible();
    await expect(page.locator(".wiki-list-item")).toHaveCount(2);
    const open1 = await measure(page);
    // In the article's cell, over it: the article keeps its box underneath.
    expect(open1.rail).toEqual({ x: GUTTER, w: 390 - 2 * GUTTER, shown: true });
    expect(open1.pane).toEqual({ x: GUTTER, w: 390 - 2 * GUTTER });
    const top = await page.evaluate((sel) => document.elementFromPoint(195, 400)?.closest(sel) !== null, RAIL);
    expect(top, "the rail is what a tap in the middle reaches").toBe(true);
    expect(open1.docScroll).toBe(390);
    await shots(page, "w390-rail-open");

    await page.keyboard.press("Escape");
    await expect(page.locator(RAIL)).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(await page.locator("#articleWrap").evaluate((el) => el.scrollTop)).toBe(300);

    await toggle.click();
    await expect(page.locator(RAIL)).toBeVisible();
    await toggle.click();
    await expect(page.locator(RAIL)).toBeHidden();

    // Opening a page from the rail closes it: the reader asked for the page.
    await toggle.click();
    await page.locator(".wiki-list-item", { hasText: "Second page" }).click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Second page");
    await expect(page.locator(RAIL)).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect((await measure(page)).docScroll).toBe(390);
  });

  // Review finding 1: the Atlas's nodes carry their own z-index (5 to 7) and
  // the article pane makes no stacking context, so a selected node was drawn
  // over the open page list and took its taps.
  test("390px, Atlas tab: nothing of the Atlas shows through the open rail", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&view=atlas`);
    const node = page.locator('.wiki-atlas-canvas[data-view="types"] .wiki-atlas-node').first();
    await expect(node).toBeVisible();
    await node.click();
    await expect(page.locator(".wiki-atlas-node.on")).toHaveCount(1);
    const at = await page.locator(".wiki-atlas-node.on").evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.locator(TOGGLE).click();
    await expect(page.locator(RAIL)).toBeVisible();
    const hit = await page.evaluate(([p, sel]) => document.elementFromPoint((p as { x: number }).x, (p as { y: number }).y)?.closest(sel as string) !== null, [at, RAIL] as const);
    expect(hit, "the rail is what a tap on the selected node's place reaches").toBe(true);
    await expect(page.locator(".wiki-atlas-node.on")).toBeHidden();
  });

  // Review finding 2: the covered article stayed in the tab order, Tab from
  // the button left the page, and a closed panel dropped focus on <body>.
  test("390px: focus goes into the open rail, the covered article takes none, and closing returns it to the button", async ({ page }) => {
    await open(page, 390);
    const toggle = page.locator(TOGGLE);
    const inRail = () => page.evaluate((sel) => document.activeElement?.closest(sel) !== null, RAIL);
    const railId = await page.locator(RAIL).getAttribute("id");
    expect(railId).toBeTruthy();
    await expect(toggle).toHaveAttribute("aria-controls", railId!);

    await toggle.click();
    expect(await inRail(), "focus is in the rail after opening").toBe(true);
    // The article under the panel is not rendered to the reader or to Tab.
    await expect(page.locator("#articleWrap")).toBeHidden();
    await page.keyboard.press("Tab");
    expect(await inRail(), "Tab stays in the rail").toBe(true);

    await page.locator(".wiki-list-item", { hasText: "Second page" }).click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Second page");
    await expect(toggle, "opening a page returns focus to the button").toBeFocused();
    await expect(page.locator("#articleWrap")).toBeVisible();

    // Show in list is pressed from the article, which the panel then covers.
    await page.locator("#wikiLocateBtn").click();
    await expect(page.locator(RAIL)).toBeVisible();
    expect(await inRail(), "focus is in the rail after Show in list").toBe(true);
    await page.keyboard.press("Escape");
    await expect(toggle, "Escape returns focus to the button").toBeFocused();
  });

  // Review finding 5: with a menu open and focus on <body>, the panel's Escape
  // ran first and prevented the menu's own. The menu here is a stand-in with
  // the role the rail's Group menu and the reader's popovers carry: the rule
  // under test is "a rendered menu or dialog owns Escape", whoever drew it.
  test("390px: Escape belongs to an open menu, wherever focus is", async ({ page }) => {
    await open(page, 390);
    await page.locator(TOGGLE).click();
    await expect(page.locator(RAIL)).toBeVisible();
    await page.locator("#wikiList").evaluate((el) => {
      el.insertAdjacentHTML("afterbegin", '<div role="menu" id="e2eMenu">menu</div>');
      (document.activeElement as HTMLElement | null)?.blur();
    });
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    const prevented = await page.evaluate(() => new Promise<boolean>((resolve) => {
      document.addEventListener("keydown", (e) => resolve(e.defaultPrevented), { once: true });
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    }));
    expect(prevented, "the panel left the menu's Escape alone").toBe(false);
    await expect(page.locator(RAIL)).toBeVisible();
    // With the menu gone, Escape is the panel's again.
    await page.locator("#e2eMenu").evaluate((el) => el.remove());
    await page.keyboard.press("Escape");
    await expect(page.locator(RAIL)).toBeHidden();
  });

  // Fix round 2: the rail's Group menu takes its own Escape in a listener on
  // the list, removes itself and prevents the default without stopping the
  // event; the panel's handler then saw no menu left and closed the panel
  // too. The stand-in has that shape (the real menu needs a work-thread
  // fixture; `wiki-rail-controller.ts`, the list's keydown listener).
  test("390px: Escape that a menu in the rail already took does not close the panel", async ({ page }) => {
    await open(page, 390);
    await page.locator(TOGGLE).click();
    await expect(page.locator(RAIL)).toBeVisible();
    await page.locator("#wikiList").evaluate((list) => {
      list.insertAdjacentHTML("afterbegin", '<div role="menu" id="e2eMenu"><button role="menuitem" id="e2eItem">item</button></div>');
      list.addEventListener("keydown", (ev) => {
        const e = ev as KeyboardEvent;
        if (e.key !== "Escape" || !document.getElementById("e2eMenu")) return;
        document.getElementById("e2eMenu")!.remove();
        e.preventDefault();
      });
      document.getElementById("e2eItem")!.focus();
    });
    await page.keyboard.press("Escape");
    await expect(page.locator("#e2eMenu")).toHaveCount(0);
    await expect(page.locator(RAIL), "the menu's Escape leaves the panel open").toBeVisible();
    await expect(page.locator(TOGGLE)).toHaveAttribute("aria-expanded", "true");
  });

  // Fix round 2: the footer's coverage link is a rail control that opens the
  // start view, which rendered under the open panel. The link is painted
  // only on an instance with the tools flag and a coverage answer, so the
  // test supplies the element the shell's click delegate looks for.
  test("390px: the rail's link to the start view closes the panel", async ({ page }) => {
    await open(page, 390);
    await page.locator(TOGGLE).click();
    await page.locator("#wikiCoverageFoot").evaluate((foot) => {
      (foot as HTMLElement).style.display = "";
      if (!document.getElementById("wikiCoverageLink")) foot.insertAdjacentHTML("beforeend", '<span id="wikiCoverageLink">2 pages</span>');
    });
    await page.locator("#wikiCoverageLink").click();
    await expect(page.locator(".wiki-start")).toBeVisible();
    await expect(page.locator(RAIL)).toBeHidden();
    await expect(page.locator(TOGGLE)).toHaveAttribute("aria-expanded", "false");
  });

  // Review finding 3: only the two page loaders closed the panel, so an
  // effort link in the rail and Back to the start view rendered under it.
  test("390px: an effort link in the rail closes the panel over the effort page", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/wiki?wiki=${WIKI_MAP}&relPath=${encodeURIComponent("plans/phone.md")}`);
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Phone plan");
    await page.locator(TOGGLE).click();
    // «Open →» shows on the heading's hover; hidden it takes no pointer, so
    // a click without the hover would land on the heading's toggle.
    const head = page.locator(`${RAIL} .wiki-list-group.effort[data-effort="phone"]`);
    await head.hover();
    const link = head.locator('a.wiki-effort-open[data-effort-link="phone"]');
    await expect(link).toBeVisible();
    await link.click();
    await expect(page.locator("#wikiEffortPage")).toBeVisible();
    await expect(page.locator(RAIL)).toBeHidden();
    await expect(page.locator(TOGGLE)).toHaveAttribute("aria-expanded", "false");
  });

  test("390px: Back to the start view closes the panel", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
    await expect(page.locator(".wiki-start")).toBeVisible();
    await page.locator(TOGGLE).click();
    await page.locator(".wiki-list-item", { hasText: "Second page" }).click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Second page");
    await page.locator(TOGGLE).click();
    await expect(page.locator(RAIL)).toBeVisible();
    await page.goBack();
    await expect(page.locator(".wiki-start")).toBeVisible();
    await expect(page.locator(RAIL)).toBeHidden();
    await expect(page.locator(TOGGLE)).toHaveAttribute("aria-expanded", "false");
  });

  // Review finding 4: `.rail-open` outlived a trip to a wide window, where
  // nothing could close it, and the panel was open again on the way back.
  test("a rail opened at 390 is the desktop column at 1440 and is closed back at 390", async ({ page }) => {
    await open(page, 390);
    await page.locator(TOGGLE).click();
    await expect(page.locator(RAIL)).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    const m = await measure(page);
    expect(m.rail).toEqual({ x: 24, w: RAIL_WIDTH_DEFAULT, shown: true });
    expect(m.pane.x).toBe(24 + RAIL_WIDTH_DEFAULT + 16);
    await expect(page.locator("#articleWrap")).toBeVisible();
    // The pane is focusable only as the panel.
    await expect.soft(page.locator(RAIL)).not.toHaveAttribute("tabindex", /.*/);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator(RAIL)).toBeHidden();
    await expect(page.locator(TOGGLE)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#articleWrap")).toBeVisible();
  });

  // Fix round 2: the breakpoint the close listens on is the CSS one. A panel
  // opened AT 768 and widened by one pixel is the case a narrower query misses
  // (no change event) and a wider one misses too.
  test("a rail opened at 768 is closed one pixel wider", async ({ page }) => {
    await open(page, 768);
    await page.locator(TOGGLE).click();
    await expect(page.locator(".wiki-layout")).toHaveClass(/rail-open/);
    await page.setViewportSize({ width: 769, height: 844 });
    await expect(page.locator(".wiki-layout")).not.toHaveClass(/rail-open/);
    await expect(page.locator(RAIL)).not.toHaveAttribute("tabindex", /.*/);
    await expect(page.locator(TOGGLE)).toBeHidden();
    expect((await measure(page)).rail.shown).toBe(true);
  });

  // Fix round 2: closing moves only focus it would strand. Focus on <body>
  // (a click that focused nothing) goes to the button; focus on a control
  // outside the rail stays where the reader put it.
  test("390px: closing the panel moves focus from the body to the button, and leaves focus elsewhere alone", async ({ page }) => {
    await open(page, 390);
    const toggle = page.locator(TOGGLE);
    await toggle.click();
    await page.locator(".wiki-list-item", { hasText: "Second page" }).click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Second page");

    await toggle.click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.goBack();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Phone report");
    await expect(page.locator(RAIL)).toBeHidden();
    await expect(toggle, "focus on the body goes to the button").toBeFocused();

    await toggle.click();
    await page.locator("#themeToggle").focus();
    await page.keyboard.press("Escape");
    await expect(page.locator(RAIL)).toBeHidden();
    await expect(page.locator("#themeToggle"), "focus outside the rail is not moved").toBeFocused();
  });

  // Review finding 7: the narrow states the first spec left out. Each has a
  // wider rule of its own that the narrow block must outrank.
  test("390px: focus mode, a stored collapsed right pane and the start view keep the one-column layout, and Pages opens in each", async ({ page }) => {
    const oneColumn = async (label: string) => {
      const m = await measure(page);
      expect(m.pane, label).toEqual({ x: GUTTER, w: 390 - 2 * GUTTER });
      expect(m.docScroll, label).toBe(390);
      expect(m.rail.shown, label).toBe(false);
      await page.locator(TOGGLE).click();
      expect((await measure(page)).rail, label).toEqual({ x: GUTTER, w: 390 - 2 * GUTTER, shown: true });
      await page.locator(TOGGLE).click();
      await expect(page.locator(RAIL)).toBeHidden();
    };
    await open(page, 390);
    await page.locator("body").press("f");
    await expect(page.locator("#wikiFocusExit")).toBeVisible();
    await oneColumn("focus mode");
    await page.keyboard.press("Escape");
    await expect(page.locator("#wikiFocusExit")).toBeHidden();

    await page.evaluate((k) => localStorage.setItem(k, "collapsed"), PANES_KEY);
    await page.reload();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Phone report");
    await expect(page.locator(".wiki-layout")).toHaveClass(/right-collapsed/);
    await oneColumn("right pane collapsed");
    await page.evaluate((k) => localStorage.removeItem(k), PANES_KEY);

    await page.goto(`${BASE}/wiki?wiki=${WIKI}&view=atlas`);
    await expect(page.locator(".wiki-layout")).toHaveClass(/atlas-full/);
    await oneColumn("Atlas tab");
    await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
    await expect(page.locator(".wiki-start")).toBeVisible();
    await oneColumn("start view");
  });

  test("1440px: the three columns measure what they did before the fix and the toggle is not on screen", async ({ page }) => {
    await open(page, 1440, 900);
    const m = await measure(page);
    console.log(`measure 1440: ${JSON.stringify(m)}`);
    await shots(page, "w1440");

    // Measured on main 379e67d4 before the fix, this fixture, 1440×900.
    expect(m).toEqual(DESKTOP_BEFORE);
    await expect(page.locator(TOGGLE)).toBeHidden();
  });
});

const DESKTOP_BEFORE: Measure = {
  docScroll: 1440,
  docClient: 1440,
  layoutScroll: 1440,
  layoutClient: 1440,
  rail: { x: 24, w: 300, shown: true },
  pane: { x: 340, w: 760 },
  wrap: { x: 341, w: 758 },
  article: { x: 373, w: 694 },
  conn: { x: 1116, w: 300, shown: true },
};

// The effort heading on a touch screen (plan muninn-wiki-rail-effort-headings,
// D2): with no hover, «Open →» always shows and takes a tap, and a tap on the
// rest of the heading folds it.
test.describe("Wiki reader at phone width: an effort heading under (hover: none)", () => {
  test.use({ hasTouch: true, isMobile: true });
  async function openMapRail(page: Page): Promise<void> {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/wiki?wiki=${WIKI_MAP}`);
    await page.locator(TOGGLE).tap();
    await expect(page.locator(`${RAIL} .wiki-list-group.effort[data-effort="phone"]`)).toBeVisible();
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
  }

  test("390px: «Open →» shows with no hover, takes the pointer, and a tap on it opens the effort page", async ({ page }) => {
    await openMapRail(page);
    const link = page.locator(`${RAIL} .wiki-list-group.effort[data-effort="phone"] a.wiki-effort-open`);
    await expect(link).toHaveCSS("opacity", "1");
    await expect(link).toHaveCSS("pointer-events", "auto");
    await link.tap();
    await expect(page.locator("#wikiEffortPage")).toBeVisible();
    await expect(page.locator("#wikiEffortPage")).toHaveAttribute("data-effort", "phone");
  });

  test("390px: a tap on the heading row folds it and does not navigate", async ({ page }) => {
    await openMapRail(page);
    const head = page.locator(`${RAIL} .wiki-list-group.effort[data-effort="phone"]`);
    const toggle = head.locator("button.wiki-effort-toggle");
    const before = await toggle.getAttribute("aria-expanded");
    const url = page.url();
    const meta = await head.locator(".wiki-effort-meta").boundingBox();
    await page.touchscreen.tap(meta!.x + 12, meta!.y + meta!.height / 2);
    await expect(toggle).toHaveAttribute("aria-expanded", before === "true" ? "false" : "true");
    expect(page.url()).toBe(url);
    await expect(page.locator("#wikiEffortPage")).toBeHidden();
  });
});
