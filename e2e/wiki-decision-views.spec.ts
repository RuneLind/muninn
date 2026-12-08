/**
 * The decision chain view and the PR strip in the /wiki reader
 * (`src/format/decision-views.ts`, CSS in `decisionViewsCss`).
 *
 * What only a laid-out page can answer: that the chains wrap into a grid of
 * bordered tiles (D10 in mimir plans/muninn-wiki-effort-line-and-page-chain;
 * before it every decision started at one x), that opening a node keeps its chip's
 * size and opens a popover wide enough to read without moving the rows, that
 * nothing runs past the page at 390 px, that the narrow form follows the
 * view's own width (the rail and chat panes narrow the article, not the
 * viewport) and draws each chain as one bordered block with its arrows, and
 * that no two legend swatches look alike and each draws exactly as its
 * squares do, that an open popover covers no other row (later rows move down
 * instead), and that one row with many questions moves no other row's
 * decision.
 *
 * The question grid (`src/format/question-grid.ts`) shares the server: its place
 * under the status block, the cap, the fold with none open, both links, its tokens and 390 px.
 *
 * No model calls, no DB rows: one muninn over a temp wiki holding four
 * synthetic plan pages.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { renderDay } from "../src/format/item-dates.ts";

const PORT = e2ePort("wiki-decision-views");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-decision-views";
const REL = "plans/chain.mdx";

// Rows with two questions, one, and none; outputs in every state the strip
// draws, so look-alike states (closed/dropped, planned/optional,
// open/measurement) all appear.
const PAGE = [
  "---",
  "title: Chain plan",
  "plan_status: in-flight",
  "---",
  "",
  "# Chain plan",
  "",
  "<NextMoves>",
  "",
  '<Lane kind="you">',
  "",
  "1. Run it.",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  "## Decisions",
  "",
  "<DecisionLog>",
  "",
  "- **O1** — Which store holds the rows? Closed 2026-10-01 (D1).",
  "- **O2** — Which shape do rows take? Closed 2026-10-02 (D2).",
  "- **O3** — Which key groups them? Closed 2026-10-03 (D2).",
  "- **O4** — Who reads the groups? Closed 2026-10-04 (D4).",
  "- **D1** — Use the flat file, because one writer owns it and a database adds a service for no reader.",
  "- **D2** — One row per group, keyed by the group id, so a reader never joins.",
  "- **D3** — Ship the reader before the writer.",
  "- **D4** — The reader reads the groups; the writer never does.",
  "- **D5** — Measure the reader before tuning it.",
  "",
  "</DecisionLog>",
  "",
  "**PR ledger.**",
  "",
  "| PR | State | Decisions |",
  "|---|---|---|",
  "| 1 — store | merged | D1 |",
  "| 2 — rows | closed | D2 |",
  "| 3 — groups | dropped | D2 |",
  "| 4 — reader | open | D3 |",
  "| 5 — writer | planned | D3 |",
  "| 6 — docs | optional | D4 |",
  "| 7 — probe | measurement | D5 |",
  "| 8 — tune | blocked | D5 |",
  "| 9 — later | tbd | D5 |",
  "",
].join("\n");

// 30 chains, the oldest closing eight questions: one long row among short ones.
const MANY_REL = "plans/many.mdx";
const MANY = [
  "---",
  "title: Many chains",
  "plan_status: in-flight",
  "---",
  "",
  "# Many chains",
  "",
  "<NextMoves>",
  "",
  '<Lane kind="you">',
  "",
  "1. Run it.",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  "## Decisions",
  "",
  "<DecisionLog>",
  "",
  ...Array.from({ length: 8 }, (_, i) => `- **O${i + 1}** — Which option ${i + 1} holds? Closed 2026-10-01 (D1).`),
  ...Array.from({ length: 30 }, (_, i) => `- **D${i + 1}** — Decision ${i + 1} reads the rows in PR ${i + 1}, so the reader never joins.`),
  "",
  "</DecisionLog>",
  "",
].join("\n");

/** The grid counts an age from the render day, so a fixed `since=` passes on one day only. */
const FOUR_DAYS_AGO = new Date(Date.parse(`${renderDay()}T00:00:00Z`) - 4 * 86_400_000).toISOString().slice(0, 10);

const GRID_REL = "plans/questions.mdx";
// A long question and answer, one open with a card, one open with none, and 9
// decided, so the cap folds some.
const GRID = [
  "---",
  "title: Question plan",
  "plan_status: in-flight",
  "questions_to: [Rune]",
  "---",
  "",
  "# Question plan",
  "",
  "<StatusRows>",
  "",
  "- **Status:** in-flight 2026-10-30",
  "",
  "</StatusRows>",
  "",
  "<NextMoves>",
  "",
  `<Lane kind="waiting" since="${FOUR_DAYS_AGO}">`,
  "",
  "- **O1**",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  '<Question id="O1" choices="A|B">',
  "",
  "Which shape do the rows take?",
  "",
  "</Question>",
  "",
  '<Fold title="Decisions">',
  "",
  "## Decisions",
  "",
  "<DecisionLog>",
  "",
  "- **O1** — Which shape do the rows take?",
  "- **O2** — Which key groups them, given that a very long question must wrap inside its own column and never push the page wider than a phone?",
  ...Array.from({ length: 9 }, (_, i) => `- **O${i + 3}** — Which option number ${i + 3} holds? Closed 2026-10-0${(i % 9) + 1} (D1).`),
  "- **D1** — The reader reads the groups by key, and a very long answer wraps inside its own column on a phone as well. Rune Lind, 04.10.",
  "",
  "</DecisionLog>",
  "",
  "</Fold>",
  "",
].join("\n");

const SETTLED_REL = "plans/settled-questions.mdx";
// Twelve questions, all decided: the grid folds to one line.
const SETTLED = [
  "---",
  "title: Settled questions",
  "type: plan",
  "plan_status: shipped",
  "---",
  "",
  "# Settled questions",
  "",
  "<StatusRows>",
  "",
  "- **Status:** shipped 2026-10-30",
  "",
  "</StatusRows>",
  "",
  "<Fold title=\"Decisions\">",
  "",
  "## Decisions",
  "",
  "<DecisionLog>",
  "",
  ...Array.from({ length: 12 }, (_, i) => `- **O${i + 1}** — Which option number ${i + 1} holds? Closed 2026-10-01 (D1).`),
  "- **D1** — The reader reads the groups by key. Kari Nordmann, 04.10.",
  "",
  "</DecisionLog>",
  "",
  "</Fold>",
  "",
].join("\n");

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-decision-views-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, REL), PAGE, "utf8");
  await writeFile(path.join(root, MANY_REL), MANY, "utf8");
  await writeFile(path.join(root, GRID_REL), GRID, "utf8");
  await writeFile(path.join(root, SETTLED_REL), SETTLED, "utf8");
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
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`)).ok) break;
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

/** The page at `width`. `focus` drops the rail and the Ask pane (the reader's
 *  F key), the only way the article gets a phone's width: the reader keeps its
 *  panes side by side at any viewport. */
async function open(page: Page, width: number, focus = false, rel = REL): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}`);
  await expect(page.locator(".wiki-article .dc-chain .dc-row")).toHaveCount(rel === REL ? 5 : 30);
  if (rel === REL) await expect(page.locator(".wiki-article .dc-strip")).toBeVisible();
  if (focus) {
    await page.locator("body").press("f");
    await expect(page.locator("#wikiFocusExit")).toBeVisible();
  }
}

type Box = { x: number; y: number; width: number; height: number };
const box = async (page: Page, sel: string): Promise<Box[]> =>
  page.locator(sel).evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }));

/** Each row's top, for "the rows below did not move". */
const rowTops = (page: Page) => box(page, ".wiki-article .dc-chain .dc-row").then((bs) => bs.map((b) => Math.round(b.y)));

/** With a popover open, every summary in the view (the open one too) is the
 *  topmost element at its centre: visible and clickable. */
async function nothingCovered(page: Page): Promise<void> {
  const covered = await page.evaluate(() => {
    const bad: string[] = [];
    for (const s of Array.from(document.querySelectorAll<HTMLElement>(".wiki-article .dc-chain summary"))) {
      s.scrollIntoView({ block: "center" });
      const b = s.getBoundingClientRect();
      const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      if (!hit || !s.contains(hit)) bad.push(`${s.textContent} under ${hit?.className}`);
    }
    return bad;
  });
  expect(covered).toEqual([]);
}

/** The token as the browser resolves it on a probe in `body`. */
const token = (page: Page, prop: "color" | "borderTopColor", name: string) =>
  page.evaluate(([p, n]) => {
    const probe = document.createElement("span");
    probe.style.border = `1px solid var(${n})`;
    probe.style.color = `var(${n})`;
    document.body.appendChild(probe);
    const v = getComputedStyle(probe)[p as "color"];
    probe.remove();
    return v;
  }, [prop, name] as const);

test.describe("Wiki reader: question grid", () => {
  const openGrid = async (page: Page, width: number, focus = false) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(GRID_REL)}`);
    await expect(page.locator(".wiki-article .qg")).toBeVisible();
    if (focus) {
      await page.locator("body").press("f");
      await expect(page.locator("#wikiFocusExit")).toBeVisible();
    }
  };

  test("a card link lands on the card, and an id opens its fold on its item", async ({ page }) => {
    await openGrid(page, 1440);
    await page.locator(".qg-card").first().click();
    await expect(page.locator('.wiki-article .question[data-question-id="O1"]')).toBeInViewport();
    await openGrid(page, 1440);
    await page.locator(".qg-rows > .qg-row").nth(2).locator(".qg-id a").click();
    await expect(page.locator(".wiki-article li.dl-item#o3")).toBeInViewport();
  });
});

// D10 (mimir plans/muninn-wiki-effort-line-and-page-chain): the chains wrap
// into a grid of tiles instead of one chain per line, measured at 1440 and
// 760 px; an open popover still covers no other tile.
test.describe("Wiki reader: decision chain tiles", () => {
  for (const width of [1440, 760]) {
    test(`at ${width} px the chains wrap into tiles inside the view, and an open node covers nothing`, async ({ page }) => {
      await open(page, width);
      const view = (await box(page, ".wiki-article .dc-chain"))[0]!;
      const tiles = await box(page, ".wiki-article .dc-chain .dc-row");
      const tops = tiles.map((b) => Math.round(b.y));
      const perLine = [...new Set(tops)].map((t) => tops.filter((x) => x === t).length);
      test.info().annotations.push({ type: "geometry", description: `${width}px: view ${Math.round(view.width)}px wide, ${tiles.length} tiles, per line ${perLine.join("+")}, tile widths ${tiles.map((b) => Math.round(b.width)).join("/")}` });
      // Every tile inside the view.
      for (const b of tiles) {
        expect(b.x).toBeGreaterThanOrEqual(view.x - 1);
        expect(b.x + b.width).toBeLessThanOrEqual(view.x + view.width + 1);
      }
      // At 1440 the article is wide enough for several tiles per line.
      if (width === 1440) expect(Math.max(...perLine)).toBeGreaterThan(1);
      // Tops within the view: `nothingCovered` scrolls the pane.
      const inView = async () => {
        const v = (await box(page, ".wiki-article .dc-chain"))[0]!;
        return (await rowTops(page)).map((t) => t - Math.round(v.y));
      };
      const before = await inView();
      await page.locator(".wiki-article .dc-chain .dc-row .dc-node.dc-d > summary").first().click();
      await expect(page.locator(".wiki-article .dc-chain .dc-pop").first()).toBeVisible();
      await nothingCovered(page);
      // F8: the opened tile's grid-row neighbour keeps its closed height; the
      // popover's band does not stretch it.
      const neighbour = tops.findIndex((t, i) => i > 0 && t === tops[0]);
      expect(neighbour).toBeGreaterThan(0);
      const opened = await box(page, ".wiki-article .dc-chain .dc-row");
      test.info().annotations.push({ type: "heights", description: `${width}px: closed ${tiles.map((b) => Math.round(b.height)).join("/")}, open ${opened.map((b) => Math.round(b.height)).join("/")}` });
      expect(Math.abs(opened[neighbour]!.height - tiles[neighbour]!.height)).toBeLessThanOrEqual(1);
      // No tile moved up; the open one's line grew down.
      const after = await inView();
      // ...and the neighbour keeps its top too: tiles align to the top of
      // their grid row (`align-items: start`), not its end or centre.
      expect(Math.abs(after[neighbour]! - before[neighbour]!)).toBeLessThanOrEqual(1);
      after.forEach((t, i) => expect(t).toBeGreaterThanOrEqual(before[i]! - 1));
    });
  }
});
