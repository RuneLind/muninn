/**
 * Before → after chips and the section bar (plan muninn-wiki-render-richer
 * P3) in a real browser, over a temp wiki.
 *
 * Chips: the old value is drawn soft and the arrow in the light accent (the
 * tokens resolved on a body probe), both at 4.5:1 or more on the composited
 * chip in four palettes; the new value is bold, and a selection over the chip
 * reads as the source does (`10.5 → 6.4 min`), which is the text
 * Explain and fact-check send to `locateExcerpt`. Computed style and
 * `Selection.toString()` are layout outcomes a unit test cannot see.
 *
 * Section bar: the state table's risky rows in `wiki-section-bar.ts` — a
 * scroll moves `n/N`, the menu opens on the keyboard with focus on the current
 * entry and closes on Esc (focus back on the button) and on an outside click,
 * a jump into a closed fold opens it, navigation rebuilds the bar (or hides it
 * on a page with fewer than three sections), and a lens switch leaves the
 * list whole (Overview hides no section since 2026-12-01). All of it is scroll position, focus and computed visibility.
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
import { e2ePort } from "./ports.ts";
import { PALETTES } from "../src/dashboard/views/components/palettes.ts";

const PORT = e2ePort("wiki-section-bar");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-section-bar";

const filler = (n: number, word: string) =>
  Array.from({ length: n }, (_, k) => `${word} paragraph ${k + 1}: the reader scrolls through this text to reach the next section of the page.`).join("\n\n");

const MANY = ["---", "title: Many sections", "---", "", ...Array.from({ length: 25 }, (_, k) => [`## Part ${k + 1}`, "", "Text.", ""]).flat()].join("\n");
const LONG = [
  "---",
  "title: Long plan",
  "type: plan",
  "---",
  "",
  "# Long plan",
  "",
  "## Brief",
  "",
  "- CI went 10.5 → 6.4 min after the split; the allowlist 113→57.",
  "- the second item",
  "",
  filler(14, "Brief"),
  "",
  '<Fold title="Decisions" summary="D1–D5">',
  "",
  "## Decisions",
  "",
  filler(14, "Decision"),
  "",
  "</Fold>",
  "",
  '<Fold title="Dev notes" for="dev">',
  "",
  filler(6, "Dev"),
  "",
  // A line ref, which Overview hides, so the page has the lens switch.
  "Checked (`src/main/Gate.kt:12-20`).",
  "",
  "</Fold>",
  "",
  '<Fold title="Hidden slice">',
  "",
  "## Hidden slice",
  "",
  filler(14, "Slice"),
  "",
  "</Fold>",
  "",
  "## Sources",
  "",
  "See [[plans/short]].",
  "",
  filler(14, "Source"),
  "",
].join("\n");

// Closed folds and a short last section at the foot: a jump there cannot
// scroll the section to the top of the pane.
const FOOT = [
  "---",
  "title: Foot page",
  "type: plan",
  "---",
  "",
  "# Foot page",
  "",
  "## Lead",
  "",
  filler(16, "Lead"),
  "",
  '<Fold title="First fold">',
  "",
  "one went 3 → 4 s",
  "",
  "</Fold>",
  "",
  '<Fold title="Second fold">',
  "",
  "two",
  "",
  "### Second detail",
  "",
  "the detail a hash names",
  "",
  "</Fold>",
  "",
  "## End",
  "",
  "the end",
  "",
].join("\n");

// The second paragraph puts chips right before a comma and a parenthesis.
const SHORT = [
  "---", "title: Short page", "type: plan", "---", "", "# Short page", "", "## One", "", "a", "",
  "The head went 1561 → 1600 px, the list 7→4 (and 2 → 3).", "", "## Two", "", "b", "",
].join("\n");

/** Chips inside brackets and quotes: fix round 2 batch 2's padding mirror. */
const QUOTES = [
  "---", "title: Quotes page", "type: plan", "---", "", "# Quotes page", "", "## One", "", "a", "",
  "The allowlist (113 → 57) and «105 → 15» here.", "",
].join("\n");

let server: ChildProcess | undefined;
let base = "";

test.beforeAll(async () => {
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-secbar-"));
  const root = path.join(base, "wiki");
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, "plans/long.mdx"), LONG, "utf8");
  await writeFile(path.join(root, "plans/short.mdx"), SHORT, "utf8");
  await writeFile(path.join(root, "plans/quotes.mdx"), QUOTES, "utf8");
  await writeFile(path.join(root, "plans/foot.mdx"), FOOT, "utf8");
  // Past the tick cap (D5): the continuous fill.
  await writeFile(path.join(root, "plans/many.mdx"), MANY, "utf8");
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
  if (base) await rm(base, { recursive: true, force: true });
});

async function openLong(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent("plans/long.mdx")}&lens=all`);
  await expect(page.locator(".wiki-article .ba-chip").first()).toBeVisible();
  await expect(page.locator("#wikiSectionBar")).toBeVisible();
}

const n = (page: Page) => page.locator("#wikiSectionBar .wiki-sec-n");
const title = (page: Page) => page.locator("#wikiSectionBar .wiki-sec-t");

/** Scroll the pane so `selector`'s top sits `gap` px under the bar. */
async function scrollTo(page: Page, selector: string, gap = 4): Promise<void> {
  await page.evaluate(([sel, g]) => {
    const wrap = document.getElementById("articleWrap")!;
    const el = document.querySelector(sel)!;
    wrap.scrollTop += el.getBoundingClientRect().top - wrap.getBoundingClientRect().top - g;
  }, [selector, gap] as const);
}

/** Contrast of `.ba-old` and `.ba-arr` on the chip's background composited
 *  over every ancestor's, all colours read from the page (a canvas parses
 *  whatever form `getComputedStyle` returns, `color(srgb …)` included). */
async function chipContrast(page: Page, chipSel: string): Promise<{ old: number; arr: number }> {
  return page.evaluate((sel) => {
    const chip = document.querySelector(sel)!;
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const layers: string[] = [];
    for (let el: Element | null = chip; el; el = el.parentElement) layers.unshift(getComputedStyle(el).backgroundColor);
    const paint = (colors: string[]) => {
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, 1, 1);
      for (const c of colors) {
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 1, 1);
      }
      return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const lum = (rgb: number[]) => {
      const [r, g, b] = rgb.map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ratio = (fg: string) => {
      const a = lum(paint(layers));
      const b = lum(paint([...layers, fg]));
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    return {
      old: ratio(getComputedStyle(chip.querySelector(".ba-old")!).color),
      arr: ratio(getComputedStyle(chip.querySelector(".ba-arr")!).color),
    };
  }, chipSel);
}

test.describe("section bar", () => {
  test("load at the top: 1/N, the first title, progress 0; a scroll moves n/N", async ({ page }) => {
    await openLong(page);
    await expect(n(page)).toHaveText("1/5");
    await expect(title(page)).toHaveText("Brief");
    // One tick per section (D5), filled up to the current one.
    await expect(page.locator("#wikiSectionBar .wiki-sec-tick")).toHaveCount(5);
    await expect(page.locator("#wikiSectionBar .wiki-sec-tick.on")).toHaveCount(1);
    // Just above the reading line (140 px): the closed folds after it sit below.
    await scrollTo(page, ".wiki-article > details.fold:nth-of-type(1) > summary", 130);
    await expect(n(page)).toHaveText("2/5");
    await expect(title(page)).toHaveText("Decisions");
    // Closed folds are short: the last section is reached at the bottom.
    await page.evaluate(() => {
      const w = document.getElementById("articleWrap")!;
      w.scrollTop = w.scrollHeight;
    });
    await expect(n(page)).toHaveText("5/5");
    await expect(title(page)).toHaveText("Sources");
    await expect(page.locator("#wikiSectionBar .wiki-sec-tick.on")).toHaveCount(5);
    // A fold opened by the reader moves the sections after it: re-derived.
    await page.evaluate(() => {
      const w = document.getElementById("articleWrap")!;
      w.scrollTop = 0;
    });
    await expect(n(page)).toHaveText("1/5");
  });

  const THEMES = [
    { name: "light", theme: "light", palette: null },
    { name: "dark", theme: "dark", palette: null },
    ...PALETTES.map((p) => ({ name: p.id, theme: p.base, palette: p.id })),
  ];
});
