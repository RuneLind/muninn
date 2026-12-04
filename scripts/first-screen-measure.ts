/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Measure a /wiki reader page's first screen: how many chips and controls sit
 * above the first sentence of the summary, where the summary box ends and
 * where the lanes start (and the gap between those two).
 *
 *   bun scripts/first-screen-measure.ts <reader url> [<reader url> …] [--width 1500] [--height 950] [--json]
 *
 * The counting rule (`countFirstScreen`) reads only what is on screen, so it
 * gives the same answer whatever markup builds the header:
 *  - a segmented group (`[role=group]`), the breadcrumb trail and the section
 *    bar count as ONE item each;
 *  - every other visible control (button, link, select, summary) counts as one;
 *  - every other visible element that holds text of its own counts as one;
 *  - the page title (h1) and the summary box are not counted, and nothing at
 *    or below the top of the first sentence is.
 */
import { chromium, type Page } from "playwright";

export interface FirstScreen {
  /** Items whose bottom edge is above the first sentence. */
  above: number;
  /** Items that start in the first `height` px. */
  inFirstScreen: number;
  /** Viewport y of the first sentence's top, at scroll 0. */
  firstSentenceY: number | null;
  /** Viewport y of the first lane's top, at scroll 0; null with no lane. */
  lanesY: number | null;
  /** Viewport y of the summary box's bottom edge, at scroll 0; null with no box. */
  summaryBottomY: number | null;
  /** From the summary box's bottom to the first lane's top; null without both. */
  summaryToLane: number | null;
  /** The counted items above the first sentence, as text, for a human to read. */
  items: string[];
}

/** Runs in the page. Keep it self-contained: Playwright serialises it. */
export function countFirstScreen(height: number): FirstScreen {
  const article = document.querySelector(".wiki-article");
  const visible = (e: Element) => {
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const s = getComputedStyle(e);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) !== 0;
  };
  // The summary box's body holds the lead as bare text, so its top is where
  // the first sentence starts; a page with no box starts at its first
  // visible paragraph.
  const first =
    article?.querySelector(".tldr .tldr-body") ?? [...(article?.querySelectorAll("p") ?? [])].find(visible) ?? null;
  const firstY = first ? first.getBoundingClientRect().top : null;
  // The reader's column: the nearest ancestor of the article that also holds
  // the breadcrumb, else the document.
  let pane: Element = document.body;
  for (let e = article?.parentElement ?? null; e; e = e.parentElement) {
    if (e.querySelector("#wikiBreadcrumb")) {
      pane = e;
      break;
    }
  }
  const GROUP = "[role=group], .wiki-bc-trail, #wikiSectionBar";
  const CONTROL = "button, a[href], select, summary, [role=button]";
  const counted: Element[] = [];
  const seen = new Set<Element>();
  const inside = (e: Element, sel: string) => e.parentElement?.closest(sel) ?? null;
  for (const e of pane.querySelectorAll("*")) {
    if (article?.contains(e) && firstY !== null && e.getBoundingClientRect().top >= firstY) continue;
    // The title and the summary box are the content, not chrome around it.
    if (e.closest("h1, .tldr") || !visible(e)) continue;
    if (e.matches(GROUP)) {
      if (!inside(e, GROUP)) counted.push(e);
      continue;
    }
    if (e.closest(GROUP)) continue;
    if (e.matches(CONTROL)) {
      if (!inside(e, CONTROL)) counted.push(e);
      continue;
    }
    if (e.closest(CONTROL)) continue;
    const ownText = [...e.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0);
    if (ownText && !seen.has(e)) counted.push(e);
    seen.add(e);
  }
  const top = (e: Element) => e.getBoundingClientRect().top;
  const bottom = (e: Element) => e.getBoundingClientRect().bottom;
  const aboveEls = firstY === null ? [] : counted.filter((e) => bottom(e) <= firstY + 1);
  const lane = article?.querySelector(".nm-lane") ?? null;
  const box = article?.querySelector(".tldr") ?? null;
  const boxBottom = box ? Math.round(bottom(box)) : null;
  const laneTop = lane ? Math.round(top(lane)) : null;
  return {
    above: aboveEls.length,
    inFirstScreen: counted.filter((e) => top(e) < height).length,
    firstSentenceY: firstY === null ? null : Math.round(firstY),
    lanesY: laneTop,
    summaryBottomY: boxBottom,
    summaryToLane: boxBottom === null || laneTop === null ? null : laneTop - boxBottom,
    items: aboveEls.map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || `<${e.tagName.toLowerCase()}>`),
  };
}

/** Wait until the reader has drawn the article and its late header parts. */
export async function settleReader(page: Page): Promise<void> {
  await page.waitForSelector(".wiki-article-head");
  await page.waitForSelector(".wiki-article .tldr, .wiki-article p", { timeout: 30_000 });
  await page.waitForFunction(() => !document.querySelector(".wiki-prov-pending"), undefined, { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(400);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string, fallback: number) => {
    const i = args.indexOf(name);
    return i >= 0 ? Number(args[i + 1]) : fallback;
  };
  const width = flag("--width", 1500);
  const height = flag("--height", 950);
  const json = args.includes("--json");
  const urls = args.filter((a) => /^https?:\/\//.test(a));
  if (!urls.length) {
    process.stderr.write("usage: bun scripts/first-screen-measure.ts <reader url> [...] [--width 1500] [--height 950] [--json]\n");
    process.exit(2);
  }
  const browser = await chromium.launch();
  try {
    for (const url of urls) {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.goto(url);
      await settleReader(page);
      const lens = await page.evaluate(() => [...(document.querySelector(".wiki-article")?.classList ?? [])].find((c) => c.startsWith("lens-")) ?? "lens-?");
      const r = await page.evaluate(countFirstScreen, height);
      if (json) process.stdout.write(JSON.stringify({ url, lens, ...r }) + "\n");
      else {
        process.stdout.write(`${url}\n  ${lens} · above first sentence: ${r.above} · in first ${height}px: ${r.inFirstScreen} · first sentence y=${r.firstSentenceY} · summary bottom y=${r.summaryBottomY} · lanes y=${r.lanesY} · summary→lane ${r.summaryToLane ?? "-"} px\n`);
        process.stdout.write(`  items: ${r.items.join(" | ")}\n`);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
