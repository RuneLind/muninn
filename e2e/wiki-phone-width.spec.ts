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
