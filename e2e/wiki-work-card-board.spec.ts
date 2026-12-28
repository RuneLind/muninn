/**
 * The Your work card (plan `muninn-wiki-work-map`, P2) as wired into the /wiki
 * start view.
 *
 * The rendering rules are unit-tested (`wiki-work-card.test.ts`); what only a
 * real page can hold:
 *
 *  1. **Legible in every theme** — each explicit pick (Light, Dark, Reading,
 *     Light reading) and System under both OS schemes: every element that
 *     paints text, in every state (map, refusal, running, all done, error),
 *     clears 4.5:1 against what is painted behind it.
 *  2. **The board (your-work board P3)**: the columns' tracks at each window, the
 *     folds that stop folding when all five fit, live under F with no repaint, no
 *     horizontal overflow, an effort moving between columns when the check or a ✓
 *     or an adopt says so, focus following it, the sparkline under forced colors,
 *     and from that width heads that take no focus or key, with each column named.
 *     Beside a tall Waiting on you the other columns land right under each other,
 *     and a compact row is two lines, all measured.
 *
 * One muninn on its own port over the temp wikis `wiki-work-card-fixture.ts`
 * seeds. `SCHEDULER_ENABLED=false` keeps the work-map loop off and every wiki
 * not organizable. No model calls.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { e2ePort } from "./ports.ts";
import { paintedMeasure, token } from "./contrast.ts";
import { WIKI_REFETCH_MIN_INTERVAL_MS } from "../src/dashboard/views/components/wiki-refresh.ts";
import {
  SWEEP,
  STRIP_OFF,
  BOARD,
  BOARD_ADOPT,
  BOARD_QUIET,
  BOARD_TALL,
  BOARD_NO_WAIT,
  HOUR,
  waitPage,
  roots,
  openSettled,
  forceAdopt,
  boardCard,
  boardNeeds,
  holdChecks,
  GH_MERGED_AT,
  checksBody,
  stubChecks,
  GH_UNLINKED,
  GH_UNCHECKED,
  organizable,
  THEMES,
  sweepThemesMap,
  useWorkCardServer,
} from "./wiki-work-card-fixture.ts";

const PORT = e2ePort("wiki-work-card-board");
const BASE = `http://127.0.0.1:${PORT}`;
useWorkCardServer(PORT);

// ── The board (your-work board P3) ────────────────────────────────────
const COLUMN_IDS = ["you", "moving", "cooling", "quiet", "shipped"];

async function trackCount(page: Page): Promise<number> {
  return boardCard(page).locator(".wiki-wm-cols").evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
}

/** The column ids whose content the reader can see, by the browser's own answer. */
async function columnsShown(page: Page): Promise<string[]> {
  return boardCard(page).locator("details.wiki-wm-col").evaluateAll((cols) =>
    cols.flatMap((c) => {
      const content = c.querySelector(".wiki-wm-efforts, .wiki-wm-col-none");
      return content?.checkVisibility({ contentVisibilityAuto: true }) ? [c.getAttribute("data-wm-lane")!] : [];
    }),
  );
}

/** Nothing in the card reaches past it, and the page does not scroll sideways. */
async function expectNoOverflow(page: Page, label: string): Promise<void> {
  const r = await boardCard(page).evaluate((card) => {
    const right = card.getBoundingClientRect().right;
    const past = Array.from(card.querySelectorAll("*")).filter((el) => el.getClientRects().length > 0 && el.getBoundingClientRect().right > right + 0.5);
    return {
      scroll: card.scrollWidth - card.clientWidth,
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      past: past.map((el) => el.getAttribute("class")).slice(0, 5),
    };
  });
  expect(r, label).toEqual({ scroll: 0, doc: 0, past: [] });
}

async function boardInnerWidth(page: Page): Promise<number> {
  return boardCard(page).locator(".wiki-wm-board").evaluate((el) => el.getBoundingClientRect().width);
}

test("the column heads count every effort in the column, nested included, in the table's order", async ({ page }) => {
  await openSettled(page, BOARD);
  const heads = async () => (await boardCard(page).locator("details.wiki-wm-col > summary").allInnerTexts()).map((h) => h.replace(/\s+/g, " ").trim().toLowerCase());
  await expect.poll(heads).toEqual(["waiting on you 3", "moving 3", "cooling 1", "quiet 1", "shipped 1"]);
  const moves = boardCard(page).locator('[data-wm-lane="moving"] .wiki-wm-tile[data-effort-id="moves"]');
  await expect(moves.locator('.wiki-wm-kid[data-effort-id="sub"]')).toHaveCount(1);
  // A sub-effort in another column stands on its own, naming its parent.
  await expect(boardCard(page).locator('[data-wm-lane="cooling"] .wiki-wm-tile[data-effort-id="away"] .wiki-wm-partof')).toHaveText("part of moves work");
  await expect(boardCard(page).locator('[data-wm-lane="you"] .wiki-wm-tile[data-effort-id="waiting"] .wiki-wm-pill.warn')).toHaveText(/^1 decision · [45] d$/); // 5 when midnight passed since the seed
});

// Fix round 1 batch 3: where the columns land beside a tall Waiting on you.
const COL_GAP = 10;

/** Each column's box against the board's top-left, and where its own content ends. */
async function boardGeometry(page: Page) {
  return boardCard(page).locator(".wiki-wm-board").evaluate((board) => {
    const b = board.getBoundingClientRect();
    const cols = Array.from(board.querySelectorAll("details.wiki-wm-col")).map((c) => {
      const r = c.getBoundingClientRect();
      const kids = Array.from(c.children).filter((k) => k.tagName === "SUMMARY" || k.checkVisibility());
      return { id: c.getAttribute("data-wm-lane")!, left: r.left - b.left, top: r.top - b.top, bottom: r.bottom - b.top, slack: r.bottom - Math.max(...kids.map((k) => k.getBoundingClientRect().bottom)) };
    });
    return { height: b.height, cols: Object.fromEntries(cols.map((c) => [c.id, c])) };
  });
}

/** Waiting on you alone in the first track (tracks > 1), from 3 tracks Moving alone in
 *  the second, the rest row by row in the others, each row a gap below the tallest box
 *  above it, and nothing under the last. */
async function expectBoardLayout(page: Page, tracks: number, label: string): Promise<void> {
  const g = await boardGeometry(page);
  const at = (id: string) => g.cols[id]!;
  console.log(`${label}: ${COLUMN_IDS.map((id) => `${id} ${Math.round(at(id).top)}`).join(", ")}; board ${Math.round(g.height)}`);
  expect(at("you").left, `${label}: you left`).toBeCloseTo(0, 0);
  expect(at("you").top, `${label}: you top`).toBeCloseTo(0, 0);
  const spans = tracks >= 3 ? 2 : tracks > 1 ? 1 : 0;
  if (spans === 2) {
    expect(at("moving").top, `${label}: moving top`).toBeCloseTo(0, 0);
    expect(at("moving").left, `${label}: moving beside Waiting on you`).toBeGreaterThan(0);
  }
  const flowing = COLUMN_IDS.slice(spans);
  const inRows = tracks === 1 ? COLUMN_IDS.map((id) => [id]) : chunk(flowing, tracks - spans);
  let top = 0;
  for (const row of inRows) {
    for (const id of row) expect(Math.abs(at(id).top - top), `${label}: ${id} top ${at(id).top}, wanted ${top}`).toBeLessThanOrEqual(1);
    if (spans) for (const id of row) expect(at(id).left, `${label}: ${id} beside the spanning columns`).toBeGreaterThan(at(COLUMN_IDS[spans - 1]!).left);
    top = Math.max(...row.map((id) => at(id).bottom)) + COL_GAP;
  }
  const lowest = Math.max(...COLUMN_IDS.map((id) => at(id).bottom));
  expect(Math.abs(g.height - lowest), `${label}: board ${g.height}, lowest column ${lowest}`).toBeLessThanOrEqual(1);
  // A column ends where its content does (a tile's own bottom margin is inside it).
  for (const id of COLUMN_IDS) expect(at(id).slack, `${label}: ${id} is stretched`).toBeLessThanOrEqual(9);
}

function chunk<T>(xs: readonly T[], n: number): T[][] {
  return Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));
}

/** The tall map's Moving emptied: every effort that lands there is gone from the GET. */
async function dropMovingEfforts(page: Page): Promise<void> {
  await page.route("**/api/wiki/work-map?*", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { map: { efforts: { id: string }[] } } & Record<string, unknown>;
    const out = new Set(["kids", "kid-two", "kid-long", "kid-idle", "moving-a", "moving-b"]);
    await route.fulfill({ json: { ...body, map: { ...body.map, efforts: body.map.efforts.filter((e) => !out.has(e.id)) } } });
  });
}

// Fix round 1 batch 2: the wide board's rules and its heads.
test("the wide board's rules all sit behind @supports selector(::details-content), and without them the folds work at 1920", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  await openSettled(page, BOARD);
  const card = boardCard(page);
  await expect(card.locator(".wiki-wm-tile").first()).toBeAttached();
  await expect.poll(() => columnsShown(page)).toEqual(COLUMN_IDS);
  // Chromium supports the selector, so no run here is a browser without it. This
  // is the stylesheet's structure, then what such a browser does: it drops the block.
  const shape = await page.evaluate(() => {
    const out = { supported: CSS.supports("selector(::details-content)"), guarded: [] as string[], bare: [] as string[] };
    const walk = (rules: CSSRuleList, guarded: boolean, wide: boolean) => {
      for (const r of Array.from(rules)) {
        if (r instanceof CSSSupportsRule) walk(r.cssRules, guarded || r.conditionText === "selector(::details-content)", wide);
        else if (r instanceof CSSContainerRule) walk(r.cssRules, guarded, wide || (r.containerName === "wmboard" && r.containerQuery === "(min-width: 1040px)"));
        else if (r instanceof CSSMediaRule) walk(r.cssRules, guarded, wide);
        else if (wide && r instanceof CSSStyleRule) (guarded ? out.guarded : out.bare).push(r.selectorText);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList | null = null;
      try { rules = sheet.cssRules; } catch { /* a cross-origin sheet */ }
      if (rules) walk(rules, false, false);
    }
    return out;
  });
  expect(shape.supported).toBe(true);
  expect(shape.bare).toEqual([]);
  expect(shape.guarded.sort()).toEqual([".wiki-wm-col > summary", ".wiki-wm-col::details-content"]);
  await page.evaluate(() => {
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList | null = null;
      try { rules = sheet.cssRules; } catch { /* a cross-origin sheet */ }
      if (!rules) continue;
      for (let i = rules.length - 1; i >= 0; i--) {
        const r = rules[i];
        if (r instanceof CSSSupportsRule && r.conditionText === "selector(::details-content)") sheet.deleteRule(i);
      }
    }
  });
  await expect.poll(() => columnsShown(page)).toEqual(["you", "moving"]);
  await card.locator('[data-wm-lane="cooling"] > summary').click();
  await expect(card.locator('[data-wm-lane="cooling"]')).toHaveAttribute("open", "");
  await expect.poll(() => columnsShown(page)).toEqual(["you", "moving", "cooling"]);
});

/** What Chromium's accessibility tree says of the board's columns. */
async function columnsInAxTree(page: Page): Promise<{ groups: string[]; triangles: string[] }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Accessibility.enable");
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  await cdp.detach();
  const named = (role: string) =>
    nodes
      .filter((n) => !n.ignored && n.role?.value === role)
      .map((n) => String(n.name?.value ?? ""))
      .filter((name) => /^(waiting on you|moving|cooling|quiet|shipped) \d+$/i.test(name));
  return { groups: named("group"), triangles: named("DisclosureTriangle") };
}

const COLUMN_NAMES = ["Waiting on you 3", "Moving 3", "Cooling 1", "Quiet 1", "Shipped 1"];

/** Every element in the card that paints its own text, measured where it sits
 *  (no `.first()`: one class can sit on two boxes). Returns the ratios and the
 *  classes of every visible element, for the coverage check. */
async function sweepCard(page: Page, label: string): Promise<{ low: string[]; min: number; classes: string[] }> {
  const card = page.locator("#wikiWorkCard");
  const measure = await paintedMeasure(page);
  const { what, ratios, classes } = await card.evaluate((root, measure) => {
    const what: string[] = [];
    const ratios: number[] = [];
    const classes: string[] = [];
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      classes.push(...Array.from(el.classList));
      if (!Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim())) continue;
      what.push(`${el.tagName.toLowerCase()}.${Array.from(el.classList).join(".")} "${el.textContent!.trim().slice(0, 30)}"`);
      ratios.push(measure(el, false, false));
    }
    return { what, ratios, classes };
  }, measure);
  expect(what.length, `${label}: nothing to measure`).toBeGreaterThan(0);
  const low = ratios.flatMap((r, i) => (r < 4.5 ? [`${label}: ${what[i]} ${r.toFixed(2)}`] : []));
  const min = Math.min(...ratios);
  return { low, min, classes };
}

/** The `.wiki-wm-*` / `.wm-state-*` classes the stylesheet styles, and the
 *  shared `.wiki-wn-*` ones it restyles inside the card: each must be painted
 *  in some swept state, or the sweep never measured it. */
async function styledCardClasses(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out = new Set<string>();
    for (const sheet of Array.from(document.styleSheets)) {
      for (const rule of Array.from(sheet.cssRules)) {
        const sel = (rule as CSSStyleRule).selectorText;
        if (!sel) continue;
        for (const m of sel.matchAll(/\.((?:wiki-wm|wm-state)-[\w-]+)/g)) out.add(m[1]!);
        for (const part of sel.split(",")) if (part.includes(".wiki-workcard")) for (const m of part.matchAll(/\.(wiki-wn-[\w-]+)/g)) out.add(m[1]!);
      }
    }
    return [...out].sort();
  });
}

// Non-text marks need 3:1 (WCAG 1.4.11), a zero bar included: it is the row's baseline.
// A computed fill says nothing about a bar thinner than its pixels, so this reads paint.
function contrastOfRgb(a: number[], b: number[]): number {
  const lum = (c: number[]) => {
    const [r, g, bl] = c.map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** A locator's device pixels as painted, decoded on a blank page. */
async function paintedPixels(l: Locator): Promise<{ w: number; h: number; px: number[] }> {
  const png = (await l.screenshot()).toString("base64");
  const blank = await l.page().context().newPage();
  try {
    return await blank.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      return { w: c.width, h: c.height, px: Array.from(ctx.getImageData(0, 0, c.width, c.height).data) };
    }, png);
  } finally {
    await blank.close();
  }
}

/** The pixel row holding the most runs clearing 3:1 against the commonest colour, the
 *  background. A day's bar is a run, so 28 runs is 28 bars each read as its own day. */
async function sparkRuns(l: Locator): Promise<{ runs: number; peak: number; lowest: number; inked: number }> {
  const { w, h, px } = await paintedPixels(l);
  const at = (x: number, y: number) => px.slice((y * w + x) * 4, (y * w + x) * 4 + 3);
  const tally = new Map<string, number>();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) tally.set(at(x, y).join(), (tally.get(at(x, y).join()) ?? 0) + 1);
  const bg = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]![0].split(",").map(Number);
  let best = { runs: 0, peak: 0, lowest: 0, inked: 0 };
  for (let y = 0; y < h; y++) {
    const ratios = Array.from({ length: w }, (_, x) => contrastOfRgb(at(x, y), bg));
    const inRun = ratios.flatMap((r, x) => (r >= 3 ? [x] : []));
    const runs = inRun.filter((x, i) => i === 0 || inRun[i - 1] !== x - 1).length;
    const peak = Math.max(...ratios);
    if (runs > best.runs || (runs === best.runs && peak > best.peak)) best = { runs, peak, lowest: inRun.length ? Math.min(...inRun.map((x) => ratios[x]!)) : 0, inked: ratios.filter((r) => r >= 1.2).length / w };
  }
  return best;
}
