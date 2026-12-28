/**
 * Mermaid in the reader's palette, at a readable size, with a full-window view
 * (`wiki-mermaid.ts` + `mermaid-theme.ts`). What a unit test over the pure half
 * cannot see:
 *
 *  1. **Palette.** A node is filled with the colour the reader's own tokens
 *     resolve to (accent 4.5% over panel, from a `color-mix()` probe in the
 *     page, never a literal hex), not mermaid's `#ECECFF` / `#1f2020`; a node
 *     with `class X warn` takes the warn tone; a page's own `classDef good`
 *     beats the predefined one, and a page's partial `classDef bad` (stroke
 *     only) stands alone instead of merging with ours.
 *  2. **Readable size.** A too-wide `LR` chain that reads larger top-down is
 *     drawn `TD`; one too tall top-down keeps `LR` at 11 px text and scrolls
 *     sideways as a named tab stop; a fence in a closed `<Fold>` is measured
 *     only once the fold opens.
 *     The floor is the smallest REAL text drawn (gantt 10 px ticks, sequence
 *     16 px messages, a page's 9 px init), measured here from computed
 *     font-size × screen transform: under 11 px only with a scrollbar, a gantt
 *     fills the column at 11 px with none, and a flip that would stand over
 *     900 px once widened stays LR. A widen width with float noise above a
 *     whole pixel is not rounded up to the next one.
 *  3. **⤢ full-window.** Opens by click and keyboard, closes by Esc, backdrop
 *     and button with focus back on ⤢, stays open on a click inside, redraws
 *     its copy in the new colours on a palette flip (its own svg id, so its
 *     node fill is the themed one), and closes on back navigation. Its copy
 *     reads at ≥ 11 px (a too-wide LR, a gantt) and never under the page's
 *     text, opens top-down when that spills less, a drag from a label out
 *     to the backdrop (or in from it) does not close it, and a label naming
 *     the svg id keeps its text in the copy.
 *  4. **Copies.** A ref-link peek's copy of a diagram is themed (it lost its
 *     ids, so it is redrawn) and re-themed on a flip, with no ⤢; a fact-check
 *     card's copy carries no ⤢ and no scroll stop.
 *  5. **Print.** A widened diagram scales back to the page width with no
 *     clipped overflow, and neither ⤢ nor an open dialog prints.
 *  6. **Ask answers.** An answer painted at `done` and again at `answer_html`
 *     draws its diagram once (counted on `mermaid.render`, the `EventSource`
 *     faked so the test sends each event), and an open ⤢ survives the repaint.
 *
 * Boots its own muninn with a temp `WIKI_EXTRA` wiki. The real script draws,
 * from either of two hosts (`cdn-outage.ts`). No model calls, no writes.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drawFromEitherHost } from "./cdn-outage.ts";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { formatWebHtml } from "../src/web/web-format.ts";

const PORT = e2ePort("wiki-mermaid-readable");
const BASE = `http://127.0.0.1:${PORT}`;
const WIKI = "e2e-mermaid-readable";
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const chain = (n: number, label: string) =>
  Array.from({ length: n - 1 }, (_, i) => `  N${i}[${label} ${i}] --> N${i + 1}[${label} ${i + 1}]`).join("\n");

/** Six long-label nodes: LR is too wide for the column, TD reads larger and stays short. */
const FLIPS = ["```mermaid", "flowchart LR", chain(6, "a fairly long node label number"), "```"].join("\n");
/** Sixteen nodes: TD would be far over 900 px tall, so LR stays and scrolls. */
const SCROLLS = ["```mermaid", "graph LR", chain(16, "step"), "```"].join("\n");
const MARKS = [
  "```mermaid",
  "flowchart TD",
  "  classDef good fill:#ff0000",
  "  classDef bad stroke:#00ff00",
  "  A[plain] --> W[warned] --> G[good] --> P[partial]",
  "  class W warn",
  "  class G good",
  "  class P bad",
  "```",
].join("\n");

const DIAGRAM_PAGE = [
  "---",
  "title: Diagram Page",
  "---",
  "",
  "# Diagram Page",
  "",
  "## Flips",
  "",
  FLIPS,
  "",
  "## Scrolls",
  "",
  SCROLLS,
  "",
  "## Marks",
  "",
  MARKS,
  "",
].join("\n");

const FOLD_PAGE = [
  "---",
  "title: Fold Page",
  "---",
  "",
  "# Fold Page",
  "",
  '<Fold title="Inside">',
  "",
  SCROLLS,
  "",
  "</Fold>",
  "",
].join("\n");

/** A gantt: its smallest text is a 10 px tick and its viewBox follows its box. */
const GANTT = [
  "```mermaid",
  "gantt",
  "  title Release plan",
  "  dateFormat YYYY-MM-DD",
  "  section Build",
  "  Design the parser :a1, 2026-01-01, 30d",
  "  Write the renderer :after a1, 25d",
  "  section Ship",
  "  Review and land :2026-02-20, 14d",
  "```",
].join("\n");
/** A sequence diagram (16 px messages) a little wider than the column. */
const SEQUENCE = [
  "```mermaid",
  "sequenceDiagram",
  ...Array.from({ length: 4 }, (_, i) => `  participant P${i} as Participant number ${i}`),
  ...Array.from({ length: 3 }, (_, i) => `  P${i}->>P${i + 1}: message ${i}`),
  "```",
].join("\n");
/** A small flowchart whose page init sets 9 px text. */
const NINE_PX = ["```mermaid", '%%{init:{"themeVariables":{"fontSize":"9px"}}}%%', "flowchart LR", "  A[small] --> B[text]", "```"].join("\n");
/** Eight parallel twelve-node chains: TD fits under 900 px scaled to the
 *  column, but widened to 11 px text it would stand far over 900 px. */
const TALL_FLIP = [
  "```mermaid",
  "flowchart LR",
  ...Array.from({ length: 8 }, (_, r) =>
    Array.from({ length: 11 }, (_, i) => `  R${r}N${i}[row ${r} step ${i} label] --> R${r}N${i + 1}[row ${r} step ${i + 1} label]`).join("\n"),
  ),
  "```",
].join("\n");

/** A node hidden by its own class, with 6 px text: hidden text is no floor. */
const HIDDEN = ["```mermaid", "flowchart TD", "  A[visible] --> B[gone]", "  classDef gone display:none,font-size:6px", "  class B gone", "```"].join("\n");

const TYPES_PAGE = [
  "---",
  "title: Types Page",
  "---",
  "",
  "# Types Page",
  "",
  GANTT,
  "",
  SEQUENCE,
  "",
  NINE_PX,
  "",
  TALL_FLIP,
  "",
  HIDDEN,
  "",
].join("\n");

const OTHER_PAGE = ["---", "title: Other Page", "---", "", "# Other Page", "", "See [[diagram-page|the diagrams]].", ""].join("\n");

/** One diagram, so its svg id is the first one drawn on a fresh load: `wm-0`. */
const ID_PAGE = ["---", "title: Id Page", "---", "", "# Id Page", "", "```mermaid", "flowchart TD", '  A["see wm-0 and wm-0x and dwm-0"] --> B[end]', "```", ""].join("\n");

/** A ref link to a heading whose section opens with a diagram (its peek copies it). */
const PEEK_PAGE = [
  "---",
  "title: Peek Page",
  "---",
  "",
  "# Peek Page",
  "",
  "See [the chart](#chart-section).",
  "",
  "## Chart section",
  "",
  "```mermaid",
  "flowchart TD",
  "  A[peek one] --> B[peek two]",
  "```",
  "",
].join("\n");

/** A fact-check card whose evidence holds a wide diagram (scrolls on the page). */
const FACT_PAGE = [
  "---",
  "title: Fact Page",
  "---",
  "",
  "# Fact Page",
  "",
  '<Fact n="1" v="bad">The chain is short.</Fact>',
  "",
  "<!-- factcheck:start -->",
  '<FactCheck date="2026-11-08" ok="0" warn="0" bad="1">',
  "",
  "### ❌ Claim 1/1 — The chain is short",
  "",
  "It is long:",
  "",
  SCROLLS,
  "",
  "Confidence: 90/100",
  "",
  "</FactCheck>",
  "<!-- factcheck:end -->",
  "",
].join("\n");

const BROKEN_PAGE = ["---", "title: Broken Page", "---", "", "# Broken Page", "", "```mermaid", "flowchart LR", "  A -->|unclosed B", "  ((((", "```", ""].join("\n");

/** A page classDef on a one-line `;` source, and a quadrant chart with a point in each quadrant. */
const EXTRA_PAGE = [
  "---",
  "title: Extra Page",
  "---",
  "",
  "# Extra Page",
  "",
  "```mermaid",
  "flowchart LR; A[plain] --> G[good]; class G good; classDef good fill:#ff0000",
  "```",
  "",
  "```mermaid",
  "quadrantChart",
  "  x-axis Low --> High",
  "  y-axis Low --> High",
  "  quadrant-1 Do",
  "  quadrant-2 Plan",
  "  quadrant-3 Drop",
  "  quadrant-4 Hand off",
  "  A: [0.8, 0.8]",
  "  B: [0.2, 0.8]",
  "  C: [0.2, 0.2]",
  "  D: [0.8, 0.2]",
  "```",
  "",
].join("\n");

/** A narrow top-down chain far taller than the window: the page shows it at
 *  14 px, the dialog's box would shrink it under that. */
const TALL_PAGE = ["---", "title: Tall Page", "---", "", "# Tall Page", "", "```mermaid", "flowchart TD", chain(20, "tall"), "```", ""].join("\n");
/** One top-down diagram whose viewBox width the test rewrites (see the widen test). */
const EPS_PAGE = ["---", "title: Eps Page", "---", "", "# Eps Page", "", "```mermaid", "flowchart TD", "  A[epsilon probe] --> B[end]", "```", ""].join("\n");

/** Two pages that link to each other, one diagram each (the reuse pool's bound). */
const poolPage = (own: string, other: string) =>
  ["---", `title: Pool ${own}`, "---", "", `# Pool ${own}`, "", `[[pool-${other}|to pool ${other}]]`, "", "```mermaid", "flowchart TD", `  A[pool ${own} one] --> B[pool ${own} two]`, "```", ""].join("\n");

let server: ChildProcess | undefined;
let root = "";

test.beforeEach(({ context }) => drawFromEitherHost(context));
test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-mermaid-readable-"));
  await writeFile(path.join(root, "diagram-page.md"), DIAGRAM_PAGE, "utf8");
  await writeFile(path.join(root, "fold-page.mdx"), FOLD_PAGE, "utf8");
  await writeFile(path.join(root, "other-page.md"), OTHER_PAGE, "utf8");
  await writeFile(path.join(root, "broken-page.md"), BROKEN_PAGE, "utf8");
  await writeFile(path.join(root, "types-page.md"), TYPES_PAGE, "utf8");
  await writeFile(path.join(root, "id-page.md"), ID_PAGE, "utf8");
  await writeFile(path.join(root, "peek-page.md"), PEEK_PAGE, "utf8");
  await writeFile(path.join(root, "fact-page.mdx"), FACT_PAGE, "utf8");
  await writeFile(path.join(root, "extra-page.md"), EXTRA_PAGE, "utf8");
  await writeFile(path.join(root, "tall-page.md"), TALL_PAGE, "utf8");
  await writeFile(path.join(root, "eps-page.md"), EPS_PAGE, "utf8");
  await writeFile(path.join(root, "pool-a.md"), poolPage("a", "b"), "utf8");
  await writeFile(path.join(root, "pool-b.md"), poolPage("b", "a"), "utf8");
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
});

test.use({ viewport: { width: 1440, height: 900 } });

async function setTheme(page: Page, theme: string, palette: string | null): Promise<void> {
  await page.evaluate(
    ([t, p]) => {
      document.documentElement.setAttribute("data-theme", t!);
      if (p) document.documentElement.setAttribute("data-palette", p);
      else document.documentElement.removeAttribute("data-palette");
    },
    [theme, palette] as const,
  );
}

/** A colour as `[r, g, b]` from a computed `rgb()` / `color(srgb …)` string. */
function channels(c: string): number[] {
  const rgb = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(c);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  const s = /color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)/.exec(c);
  if (s) return [Number(s[1]) * 255, Number(s[2]) * 255, Number(s[3]) * 255];
  throw new Error("unparsed colour " + c);
}

/** WCAG contrast of two computed colours. */
function contrastOf(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = channels(c).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

function expectSameColour(actual: string, expected: string, what: string): void {
  const a = channels(actual);
  const e = channels(expected);
  for (let i = 0; i < 3; i++) expect(Math.abs(a[i]! - e[i]!), `${what}: ${actual} vs ${expected}`).toBeLessThanOrEqual(1.5);
}

/** What `color-mix(in srgb, <tone> <pct>, var(--bg-panel))` computes at the article. */
async function probeMix(page: Page, tone: string, pct: number): Promise<string> {
  return page.evaluate(
    ([t, p]) => {
      const art = document.querySelector(".wiki-article")!;
      const el = document.createElement("span");
      el.style.color = `color-mix(in srgb, var(${t}) ${p}%, var(--bg-panel))`;
      art.appendChild(el);
      const c = getComputedStyle(el).color;
      el.remove();
      return c;
    },
    [tone, pct] as const,
  );
}

const diagrams = (page: Page) => page.locator("#articleWrap .diagram[data-mermaid-src]");
const plainNodeFill = (page: Page, nth: number) =>
  diagrams(page).nth(nth).locator("svg .node:not(.warn):not(.good) rect").first().evaluate((el) => getComputedStyle(el).fill);

async function openDiagramPage(page: Page): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=diagram-page.md`);
  await expect(diagrams(page)).toHaveCount(3, { timeout: 20_000 });
}

test.describe("⤢ full-window", () => {
  const dialog = (page: Page) => page.locator("dialog.diagram-dialog");

  test("opens by keyboard and click, closes by Esc, backdrop and button, focus back on ⤢", async ({ page }) => {
    await openDiagramPage(page);
    const btn = diagrams(page).nth(2).getByRole("button", { name: "Open diagram full-window" });
    // Keyboard: Enter, then Esc.
    await btn.focus();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Close full-window diagram" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    await expect(btn).toBeFocused();
    // Space opens; the close button closes.
    await page.keyboard.press(" ");
    await expect(dialog(page)).toBeVisible();
    await page.getByRole("button", { name: "Close full-window diagram" }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(btn).toBeFocused();
    // Click opens; a click inside the diagram keeps it; the backdrop closes it.
    await btn.click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).locator("svg .node").first().click();
    await expect(dialog(page)).toBeVisible();
    await page.mouse.click(3, 3);
    await expect(dialog(page)).toBeHidden();
    await expect(btn).toBeFocused();
  });
});

/** The smallest text inside `svg` as drawn on screen: computed font-size × the
 *  element's screen transform (independent of the code's own maths).
 *  Self-contained, so `evaluate` can ship its source to the page. */
function screenMinText(svg: Element): number {
  let min = Infinity;
  for (const el of Array.from(svg.querySelectorAll<Element>("*"))) {
    if (["style", "title", "desc"].includes(el.tagName.toLowerCase())) continue;
    if (!Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim())) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const g = (el instanceof SVGGraphicsElement ? el : el.closest("foreignObject")) as SVGGraphicsElement;
    const m = g.getScreenCTM()!;
    min = Math.min(min, parseFloat(getComputedStyle(el).fontSize) * Math.hypot(m.a, m.b));
  }
  return min;
}

test.describe("⤢ full-window size and copy", () => {
  const dialog = (page: Page) => page.locator("dialog.diagram-dialog");
  const dialogText = (page: Page) => dialog(page).locator("svg").first().evaluate(screenMinText);

  test("a label naming the svg id keeps its text in the copy; ids stay unique and resolve", async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=id-page.md`);
    await expect(diagrams(page)).toHaveCount(1, { timeout: 20_000 });
    const pageSvg = diagrams(page).locator(".diagram-body svg");
    expect(await pageSvg.getAttribute("id"), "precondition: the label names this svg's id").toBe("wm-0");
    await diagrams(page).getByRole("button", { name: "Open diagram full-window" }).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).locator("svg .node").first()).toContainText("see wm-0 and wm-0x and dwm-0");
    const audit = await page.evaluate(() => {
      const ids = Array.from(document.querySelectorAll("[id]")).map((e) => e.id);
      const dlgSvg = document.querySelector("dialog.diagram-dialog svg")!;
      const refs: string[] = [];
      for (const el of Array.from(dlgSvg.querySelectorAll("*"))) {
        for (const a of Array.from(el.attributes)) {
          for (const m of a.value.matchAll(/url\(['"]?#([^)'"]+)/g)) refs.push(m[1]!);
          if ((a.name === "href" || a.name === "xlink:href") && a.value.startsWith("#")) refs.push(a.value.slice(1));
        }
      }
      return { dup: ids.length - new Set(ids).size, refs, dangling: refs.filter((r) => !dlgSvg.querySelector(`[id="${r}"]`)) };
    });
    expect(audit.dup, "no duplicated ids").toBe(0);
    expect(audit.refs.length, "the copy has marker refs to audit").toBeGreaterThan(0);
    expect(audit.dangling).toEqual([]);
  });
});
