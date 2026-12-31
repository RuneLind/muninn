/**
 * Overview as a page made for reading (`wiki-reading-styles.ts`): how many
 * letters a line holds, that everything on the page ends at one right edge but
 * a table that needs more, that such a table slides in its own box and never
 * the page, and that All, the chat's source panel and web pages the rules do
 * not name stay as they were. Only a browser that lays the page out can answer these.
 *
 * One muninn on its own port over an invented wiki. Safari's engine is not
 * installed on the runner, so this runs in Chromium alone.
 * ENV PREREQUISITE: `bun run db:setup:test`.
 */
import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("wiki-larger-letters");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-larger-letters";

const LONG = "The stage follows the river from the bridge in the centre and out to the old sawmill, where it meets the forest path. ";
const LANG = "Etappen følger elva fra brua i sentrum og ut til det gamle sagbruket, der reguleringsplanen møter turveien i skogen. ";
const WIDE = ["| Stage by the gauge | " + Array.from({ length: 8 }, (_, i) => `Measurement ${i + 1}`).join(" | ") + " |", "|---|" + "---|".repeat(8), ...[1, 2, 3].map((n) => `| Stage ${n} | ` + Array.from({ length: 8 }, () => `\`riverbed_measurement_${n}\``).join(" | ") + " |")];
/** Wider than the text, and narrower than a wide window's middle column. */
const MIDDLE = ["| " + [1, 2, 3, 4, 5, 6].map((i) => `Month ${i}`).join(" | ") + " |", "|" + "---|".repeat(6), "| " + [1, 2, 3, 4, 5, 6].map((i) => `\`river_level_${i}xx\``).join(" | ") + " |"];
const front = (title: string) => ["---", `title: ${title}`, "type: plan", "plan_status: in-flight", "---", ""];

const plan = (title: string, long: string) => [
  ...front(title),
  "<Tldr>", "", "The city builds a cycle path along the river in three stages. " + long, "", "</Tldr>", "",
  "This page holds the stages, the choices and what is left. " + long.repeat(4), "",
  "## Summary", "",
  "| Stage | Length |", "|---|---:|", "| Stage 1 | 800 |", "", "### The three stages", "", "#### The first", "", "##### The bridge", "", 
  "<StatusRows>", "", "- **Status:** under way, stage 1 is done", "- **Budget:** within the limit", "", "</StatusRows>", "",
  `<Query id="Q1" question="How often is ${"riverbed/".repeat(14)} read?">`, "", "Each day.", "", "</Query>", "",
  '<FileRef path="src/river/level.ts">`river_file` in the river folder</FileRef>', "",
  '<Chart kind="bars" value="Metres">', "", "| Stage | Metres |", "|---|---:|", "| Stage 1 | 800 |", "| Stage 2 | 1200 |", "", "</Chart>", "",
  "<NextMoves>", "", '<Lane kind="you">', "", "1. Order the signs for stage 2.", "2. Measure the width at the bridge.", "", "</Lane>", "", "</NextMoves>", "",
  '<PageChain title="The path, oldest first">', "", ...["Preparations", "Neighbours", "Construction", "Environment", "Signs", "Lights", "Opening"].map((n, i) => `${i + 1}. [[plans/${i ? "short" : "path"}|${n}, 0${i + 1}.10]]`), "", "</PageChain>", "",
  "- A point about the signs. " + long.repeat(2), "- A short point.", "- The log is `river_log` in " + "riverbed/measurements/".repeat(6) + "log.", "- The limit stands in `src/river/bridge-level.ts:123`.", "",
  "The level is read by `river_level` each hour.", "",
  ...WIDE, "", "By month:", "", ...MIDDLE, "",
  '<Fold title="The measurements">', "", "In the fold. " + long.repeat(3), "", ...WIDE, "", "</Fold>", "",
  '<Fold title="Decisions">', "", "<DecisionLog>", "", "- **D1** — The path gets asphalt all the way. Kari Nordmann, 01.03.", "- **D2** — The railing is painted green. Kari Nordmann, 05.03.", "", "</DecisionLog>", "", "</Fold>", "",
  "<ComparisonTable>", "", ...WIDE, "", "</ComparisonTable>", "",
  "<DeltaTable>", "", "| Measure | `riverbed_level_before_1` | `riverbed_level_after_22` |", "|---|---:|---:|", "| Water at the old sawmill | 6 | 7 |", "", "</DeltaTable>", "",
  "<Glossary>", "", "- **the gauge** — The rod in the river that shows the level.", "", "</Glossary>", "",
  '<Callout tone="info">', "", "A notice. " + long, "", "</Callout>", "",
  "```", "riverbed_measurement ".repeat(12), "level", "width", "depth", "```", "",
].join("\n");

const PAGES: Record<string, string> = {
  "plans/path.mdx": plan("A new cycle path along the river", LONG),
  "plans/sti.mdx": plan("Reguleringsplanbehandlingen for sykkelstien langs elva", LANG),
  "plans/short.md": [...front("A short page"), "One paragraph, and nothing more. " + LONG.repeat(2), ""].join("\n"),
};
const RELS = Object.keys(PAGES);

const NARROW = ["| Pier | Opens |", "|---|---|", "| North | six |"];
/** Every box a table slides in, with one table in it and with more. */
const BOXES = [
  ...front("Boxes with tables"), "First text.", "",
  ...WIDE, "", "Between.", "", ...NARROW, "",
  "<ComparisonTable>", "", ...WIDE, "", "</ComparisonTable>", "",
  "<ComparisonTable>", "", ...NARROW, "", ...WIDE, "", "</ComparisonTable>", "",
  '<Figure caption="One table">', "", ...WIDE, "", "</Figure>", "",
  '<Figure caption="Two tables">', "", ...NARROW, "", ...WIDE, "", "</Figure>", "",
  "<DeltaTable>", "", "| Measure | `riverbed_level_before_1` | `riverbed_level_after_22` |", "|---|---:|---:|", "| Water at the old sawmill | 6 | 7 |", "", "</DeltaTable>", "",
  '<Chart kind="bars" value="Metres">', "", "| Stage | Metres |", "|---|---:|", `| \`${"riverbed_".repeat(6)}\` | 800 |`, "| Stage 2 | 1200 |", "", "</Chart>", "",
  '<Story title="A flood">', "", "| Step | Who | What happens |", "|---|---|---|", "| Rise | The river | The water rises over `src/river/riverbed/measurement-and-levels.ts:123`. |", "| Close | The city | The city closes the path. |", "", "| Case | Path | In short |", "|---|---|---|", "| A wet spring | Rise → Close | The path is closed. |", "| A dry spring | Rise | The path stays open. |", "", "</Story>", "",
  '<StatusRows view="tiles">', "", "- **Length:** 800", "- **Width:** 3", "- **Bridges:** two, and one more that opens in the spring", "- **Cost:** 4 million", "", "</StatusRows>", "",
  "<StatusRows>", "", "- **What the city still has to decide:** the railing", "- **Budget:** within the limit", "", "</StatusRows>", "",
  '<Callout tone="info">', "", "### In a box", "", ...WIDE, "", "</Callout>", "",
  '<Fold title="Headings">', "", "First.", "", "### Level four", "", "Text.", "", "#### Level five", "", "Text.", "", "##### Level six", "", "Text, **the end**.", "", "</Fold>", "",
  '<Callout tone="info">', "", "#### First in its box", "", "Text.", "", "</Callout>", "",
  '<Fold title="Outer">', "", '<Fold title="Inner">', "", ...WIDE, "", "</Fold>", "", "</Fold>", "",
  "<Glossary>", "", "- **the gauge** — The rod in the river that shows the level.", "", "</Glossary>", "",
  "A notice.", "",
].join("\n");

let server: ChildProcess | undefined;
let root = "";
test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-larger-letters-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  for (const [rel, text] of Object.entries({ ...PAGES, "plans/boxes.mdx": BOXES })) await writeFile(path.join(root, rel), text);
  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...e2eEnv(), DATABASE_URL: TEST_DB, DASHBOARD_PORT: String(PORT), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false", WIKI_DIR: "", WIKI_EXTRA: `${WIKI}=${root}` },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${WIKI}`);
});
test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
});

const address = (rel: string, lens: string) => `/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}&lens=${lens}`;
async function open(p: Page, rel: string, width: number, lens = "overview"): Promise<void> {
  await p.setViewportSize({ width, height: 900 });
  await p.goto(BASE + address(rel, lens));
  await expect(p.locator(`.wiki-article.lens-${lens}`)).toContainText(rel.includes("short") ? "nothing more" : "A notice.");
}

/** Letters per line, the edges and what slides, folds open. */
const measure = (p: Page) =>
  p.evaluate(() => {
    const article = document.querySelector<HTMLElement>(".wiki-article")!;
    const wrap = document.querySelector<HTMLElement>(".wiki-article-wrap")!;
    const head = document.querySelector<HTMLElement>(".wiki-article-head")!;
    article.querySelectorAll("details").forEach((d) => (d.open = true));
    const right = (e: Element) => e.getBoundingClientRect().right;
    const letters: number[] = [];
    const walk = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
      if (n.parentElement !== article || n.data.trim().length < 200) continue;
      const [range, lines] = [document.createRange(), new Map<number, number>()];
      for (let i = 0; i < n.data.length; i++) {
        range.setStart(n, i);
        range.setEnd(n, i + 1);
        const top = Math.round(range.getBoundingClientRect().top);
        lines.set(top, (lines.get(top) ?? 0) + 1);
      }
      letters.push(...[...lines.values()].slice(0, -1)); // the last line is not full
    }
    return {
      letters: Math.round(letters.reduce((a, b) => a + b, 0) / letters.length),
      size: getComputedStyle(article).fontSize,
      otherEdge: [...article.children].filter((e) => !e.matches(".table-box") && (e as HTMLElement).offsetHeight && getComputedStyle(e).display !== "inline" && Math.abs(right(e) - right(head)) > 1).map((e) => `${e.className || e.tagName} ${right(e) - right(head)}`),
      centred: Math.abs(head.getBoundingClientRect().left - wrap.getBoundingClientRect().left - (wrap.getBoundingClientRect().right - right(head))) <= wrap.offsetWidth - wrap.clientWidth + 1,
      sideways: Math.max(wrap.scrollWidth - wrap.clientWidth, document.documentElement.scrollWidth - innerWidth),
      width: article.getBoundingClientRect().width,
    };
  });

/** The table's mask: how far from its right end the fade starts, how wide it is, and how much of the table is hidden to the right. */
const fade = (box: Locator) =>
  box.evaluate((e) => new Promise<{ from: number; wide: number; hidden: number }>((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const mask = /^linear-gradient\(to left, rgba\(0, 0, 0, 0\) ([\d.]+)px, rgb\(0, 0, 0\) ([\d.]+)px\)$/.exec(getComputedStyle(e.querySelector("table")!).maskImage);
    const [from, to] = [Number(mask?.[1] ?? NaN), Number(mask?.[2] ?? NaN)];
    done({ from: Math.round(from), wide: Math.round(to - from), hidden: e.scrollWidth - e.clientWidth - Math.round(e.scrollLeft) });
  }))));
/** It starts where the table is cut off, and is 40 px wide, or as wide as what is hidden. */
const fadesAtTheCut = (f: { from: number; wide: number; hidden: number }) => Math.abs(f.from - f.hidden) <= 1 && Math.abs(f.wide - Math.min(40, f.hidden)) <= 1;

for (const width of [390, 768, 1000, 1440, 1900])
  test(`${width} px: lines of a length that can be read, one right edge, and only a table slides`, async ({ page: p }) => {
    for (const rel of RELS) {
      await open(p, rel, width);
      const m = await measure(p);
      expect(m.otherEdge, rel).toEqual([]);
      expect(m.centred, rel).toBe(true);
      expect(m.sideways, rel).toBeLessThanOrEqual(0);
      expect(m.size, rel).toBe(width === 390 ? "17px" : "17.5px");
      // About 80 on real pages; these texts have many narrow letters, and the runner another font. It was 157.
      expect(m.letters, rel).toBeLessThanOrEqual(92);
      if (width > 390) expect(m.letters, rel).toBeGreaterThanOrEqual(60);
      if (rel.includes("short")) continue;
      const [narrow, box] = [0, 1].map((i) => p.locator(".wiki-article > .table-box").nth(i)) as [Locator, Locator];
      expect(await fade(narrow), rel).toEqual({ from: 0, wide: 0, hidden: 0 });
      const whole = await fade(box);
      expect(whole.hidden, rel).toBeGreaterThan(100);
      expect(fadesAtTheCut(whole), JSON.stringify(whole)).toBe(true);
      expect(await box.locator("td").first().evaluate((e) => getComputedStyle(e).fontSize)).toBe(width === 390 ? "13px" : "14.5px");
      expect(await box.locator("td code").first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeCloseTo(width === 390 ? 11.7 : 13.05, 1);
      const [own, slid] = await box.evaluate((e) => { const wide = e.scrollWidth - e.clientWidth; e.scrollLeft = wide; return [wide, e.scrollLeft]; });
      expect(own, rel).toBeGreaterThan(100);
      expect(slid, rel).toBe(own);
      expect(await fade(box), rel).toEqual({ from: 0, wide: 0, hidden: 0 });
      await expect(box.getByRole("columnheader")).toHaveCount(9);
    }
  });

test("a table that does not fit takes the empty space beside the text, as far as the column goes, and no other table moves", async ({ page: p }) => {
  const at = async (width: number) => {
    await open(p, "plans/path.mdx", width);
    return p.evaluate(() => {
      document.querySelectorAll("details").forEach((d) => (d.open = true));
      const wrap = document.querySelector<HTMLElement>(".wiki-article-wrap")!;
      const [pad, w, text] = [parseFloat(getComputedStyle(wrap).paddingLeft), wrap.getBoundingClientRect(), document.querySelector(".wiki-article")!.getBoundingClientRect()];
      const of = (e: Element) => { const r = e.getBoundingClientRect(); return { left: Math.round(text.left - r.left), right: Math.round(r.right - text.right), cut: e.scrollWidth > e.clientWidth }; };
      const [narrow, wide, middle] = [...document.querySelectorAll(".wiki-article > .table-box")].map(of);
      const room = Math.round(text.left - w.left - pad);
      return { room, narrow, wide, middle, fold: of(document.querySelector(".fold .table-box")!) };
    });
  };
  const big = await at(1900);
  expect(big.room).toBeGreaterThan(150);
  expect(big.narrow).toEqual({ left: 0, right: 0, cut: false });
  expect(big.wide).toMatchObject({ left: big.room, cut: true });
  expect(big.middle!.cut).toBe(false);
  expect(big.middle!.left).toBeGreaterThan(5);
  expect(Math.abs(big.middle!.left - big.middle!.right)).toBeLessThanOrEqual(1);
  expect(big.fold.left).toBeLessThan(0);
  for (const width of [390, 1000]) {
    const small = await at(width);
    expect(small.middle, String(width)).toEqual({ left: 0, right: 0, cut: true });
  }
});

test("the fade is no wider than what is hidden, on every kind of box a table slides in", async ({ page: p }) => {
  await open(p, "plans/path.mdx", 390);
  const boxes = p.locator(".wiki-article > .tablewrap, .wiki-article .dt-wrap");
  await expect(boxes).toHaveCount(2);
  for (const box of await boxes.all()) {
    const f = await fade(box);
    expect(f.hidden).toBeGreaterThan(40);
    expect(fadesAtTheCut(f), JSON.stringify(f)).toBe(true);
  }
  // A table 5 px too wide, as «nearly fits» is on real pages; and one slid to its last 5 px.
  const middle = p.locator(".wiki-article > .table-box").nth(2);
  await middle.evaluate((e) => (e.scrollLeft = e.scrollWidth - e.clientWidth - 5));
  expect(await fade(middle)).toEqual({ from: 5, wide: 5, hidden: 5 });
  await middle.evaluate((e) => ((e.scrollLeft = 0), (e.querySelector("table")!.style.cssText = `display:block;width:${e.clientWidth + 5}px;overflow:hidden`)));
  expect(await fade(middle)).toEqual({ from: 5, wide: 5, hidden: 5 });
});

test("a table is never see-through where it shows, and one that is alone in its box fades at the cut", async ({ page: p }) => {
  for (const width of [390, 1440]) {
    await open(p, "plans/boxes.mdx", width);
    const read = (slide: number) =>
      p.locator(".wiki-article").evaluate(async (article, slide) => {
        article.querySelectorAll("details").forEach((d) => (d.open = true));
        article.querySelectorAll<HTMLElement>(".vc-mode[data-vc-mode=table], .vc-modes button:last-child").forEach((b) => b.click());
        const scrollerOf = (t: Element) => { let e = t.parentElement!; while (e !== article && !(getComputedStyle(e).overflowX === "auto" && getComputedStyle(e).display !== "contents")) e = e.parentElement!; return e; };
        const tables = [...article.querySelectorAll("table")];
        tables.forEach((t) => { const s = scrollerOf(t); if (s !== article) s.scrollLeft = (s.scrollWidth - s.clientWidth) * slide; });
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        return tables.map((t) => {
          const box = scrollerOf(t);
          const mask = getComputedStyle(t).maskImage;
          const [from, to] = [...mask.matchAll(/([\d.]+)px/g)].map((m) => Number(m[1]));
          const [r, b] = [t.getBoundingClientRect(), box.getBoundingClientRect()];
          return { box: box.className, alone: box.querySelectorAll("table").length === 1, from: mask === "none" ? null : from!, wide: mask === "none" ? null : to! - from!, past: Math.max(0, r.right - b.right) };
        });
      }, slide);
    for (const slide of [0, 0.5, 1]) {
      const tables = await read(slide);
      const at = `${width} px, slid ${slide}`;
      expect(tables.length, at).toBe(14);
      for (const t of tables) {
        expect(t.from ?? 0, `${at}: ${JSON.stringify(t)}`).toBeLessThanOrEqual(t.past + 1.5);
        if (t.alone) expect(Math.abs((t.wide ?? 0) - Math.min(40, t.past)), `${at}: ${JSON.stringify(t)}`).toBeLessThanOrEqual(1.5);
      }
      if (slide === 0) expect(tables.filter((t) => t.alone && t.past > 40).length, at).toBeGreaterThanOrEqual(width === 390 ? 7 : 5);
    }
  }
});

test("an open definition in a table does not fade, and nothing cuts the focus ring of the box", async ({ page: p }) => {
  await open(p, "plans/path.mdx", 390);
  const table = p.locator(".wiki-article > .table-box").nth(1).locator("table");
  await table.locator(".gl-term").first().focus();
  await expect(table.locator(".gl-tip").first()).toBeVisible();
  await expect(table).toHaveCSS("mask-image", "none");
  await table.locator(".gl-term").first().blur();
  await expect(table).not.toHaveCSS("mask-image", "none");
  await table.locator(".gl-term").first().hover();
  await expect(table).toHaveCSS("mask-image", "none");
  expect(await table.evaluate((t) => { const on: string[] = []; for (let e = t.parentElement; e; e = e.parentElement) if (getComputedStyle(e).maskImage !== "none") on.push(e.className); return on; })).toEqual([]);
});

test("status rows keep their columns: tiles of one width, and a label over its value on a phone", async ({ page: p }) => {
  const columns = (sel: string) => p.locator(sel).evaluate((g) => getComputedStyle(g).gridTemplateColumns.split(" ").map((c) => Math.round(parseFloat(c))));
  await open(p, "plans/boxes.mdx", 1440);
  const tiles = await columns(".sr-tiles .sr-grid");
  expect(tiles.length).toBeGreaterThan(2);
  expect(new Set(tiles).size).toBe(1);
  expect(await columns(".status-rows:not(.sr-tiles) .sr-grid")).toHaveLength(2);
  await open(p, "plans/boxes.mdx", 390);
  expect(await columns(".status-rows:not(.sr-tiles) .sr-grid")).toHaveLength(1);
});

test("the first task stands right under the summary box, and no name on the path breaks inside a word", async ({ page: p }) => {
  await open(p, "plans/path.mdx", 1440);
  const gap = await p.evaluate(() => document.querySelector(".next-moves .nm-lane")!.getBoundingClientRect().top - document.querySelector(".tldr")!.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThan(0);
  expect(gap).toBeLessThanOrEqual(60);
  const lines = await p.locator(".page-chain .pc-label").evaluateAll((es) => es.map((e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; }));
  expect(lines).toEqual([1, 1, 1, 1, 1, 1, 1]);
});

test("code has one size in every paragraph and list, a line reference is smaller, and a block of code keeps its lines close", async ({ page: p }) => {
  await open(p, "plans/path.mdx", 1440);
  const size = (text: string) => p.locator(".wiki-article code", { hasText: text }).first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  expect(await size("river_level")).toBeCloseTo(14.7, 1);
  expect(await size("river_log")).toBeCloseTo(14.7, 1);
  expect(await size("bridge-level.ts")).toBe(11);
  expect(await p.locator(".wiki-article code.fileref code").evaluate((e) => getComputedStyle(e).fontSize === getComputedStyle(e.parentElement!).fontSize)).toBe(true);
  const inTable = await p.locator(".wiki-article td").first().evaluate((td) => { td.innerHTML = "<code>one <code>two</code></code>"; return [...td.querySelectorAll("code")].map((e) => getComputedStyle(e).fontSize); });
  expect(new Set(inTable).size).toBe(1);
  const lines = await p.locator(".wiki-article pre code").first().evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return [...new Set([...r.getClientRects()].map((x) => Math.round(x.top)))]; });
  expect(lines.length).toBeGreaterThanOrEqual(4);
  expect(lines[1]! - lines[0]!).toBeLessThanOrEqual(24);
});

test("a heading is larger than the ones under it, and none is smaller than the text", async ({ page: p }) => {
  for (const width of [390, 1440]) {
    await open(p, "plans/path.mdx", width);
    const sizes = await p.locator(".wiki-article").evaluate((a) => [...["h3", "h4", "h5", "h6"].map((h) => a.querySelector(`:scope > ${h}`)!), a].map((e) => parseFloat(getComputedStyle(e).fontSize)));
    expect(sizes, String(width)).toEqual([...sizes].sort((x, y) => y - x));
    expect(new Set(sizes.slice(0, 3)).size, String(width)).toBe(3);
  }
  // A box has its own space above a heading that comes first in it.
  await open(p, "plans/boxes.mdx", 1440);
  await expect(p.locator(".wiki-article .callout h4")).toHaveCSS("margin-top", "0px");
  await expect(p.locator(".wiki-article .callout h5")).toHaveCSS("margin-top", "0px");
  // One further down has the space a «###» has there.
  const space = (h: string) => p.locator(`.wiki-article .fold ${h}`).evaluate((e) => [getComputedStyle(e).marginTop, getComputedStyle(e).marginBottom]);
  expect(await space("h5")).toEqual(["20px", "8px"]);
  expect(await space("h6")).toEqual(["20px", "8px"]);
});

test("All keeps its letters and its width, and so does the chat's source panel", async ({ page: p }) => {
  const as = async (where: { evaluate: Page["evaluate"] }) =>
    where.evaluate(() => {
      const [article, wrap] = [".wiki-article", ".wiki-article-wrap"].map((s) => document.querySelector<HTMLElement>(s)!) as [HTMLElement, HTMLElement];
      const pad = getComputedStyle(wrap);
      return [getComputedStyle(article).fontSize, getComputedStyle(document.querySelector(".wiki-article-head h1")!).fontSize, Math.round(article.getBoundingClientRect().width - (wrap.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight)))];
    });
  await open(p, "plans/path.mdx", 1900, "all");
  expect(await as(p)).toEqual(["14px", "22px", 0]);
  await p.evaluate((src) => document.body.insertAdjacentHTML("beforeend", `<iframe name="panel" src="${src}" style="position:fixed;inset:0;width:1200px;height:800px;z-index:9999"></iframe>`), `${address("plans/path.mdx", "overview")}&panel=1`);
  await expect(p.frameLocator("iframe[name=panel]").locator(".wiki-article.lens-overview")).toContainText("A notice.");
  expect(await as(p.frame({ name: "panel" })!)).toEqual(["14px", "22px", 0]);
});

/** At places from the top of the page to its end: how far a letter near the pane's top moves when the lens is switched, how far
 *  the pane is from where it was after the way back, and where ten switches with a pixel's scroll between end. Folds are open,
 *  and one part has a bar that stays at the top. */
const switches = (p: Page) =>
  p.evaluate(async () => {
    const pane = document.getElementById("articleWrap")!;
    for (const d of document.querySelectorAll<HTMLDetailsElement>(".wiki-article details.fold")) d.open = true;
    document.querySelector(".wiki-article > h4")!.insertAdjacentHTML("beforebegin", `<div id="stays"><div style="position:sticky;top:0;text-align:center">A bar that stays</div>${"<div>A line under the bar that stays.</div>".repeat(40)}</div>`);
    // The last screen is text alone, which is shorter in All: there the pane can't go as far down.
    document.querySelector(".wiki-article")!.insertAdjacentHTML("beforeend", `<div>${"The path ends at the old mill by the river. ".repeat(120)}</div>`);
    const settled = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 20)));
    const press = async () => (document.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true })), settled());
    const below = (r: Range) => r.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    const letter = () => {
      const { top, left, width } = pane.getBoundingClientRect();
      for (let y = top + 6; y < top + 90; y += 6) {
        const r = document.caretRangeFromPoint(left + width / 2 - 100, y);
        const node = r?.startContainer;
        if (!r || node?.nodeType !== 3 || !node.parentElement!.closest(".wiki-article") || node.nodeValue === "A bar that stays" || r.startOffset >= node.nodeValue!.length) continue;
        r.setEnd(node, r.startOffset + 1);
        if (r.getBoundingClientRect().height && below(r) > -30 && below(r) < 100) return r;
      }
      return null;
    };
    const places: { at: number; moved: number; back: number }[] = [];
    const max = pane.scrollHeight - pane.clientHeight;
    for (let i = 1; i <= 40; i++) {
      pane.scrollTop = Math.round((max * i) / 40);
      await settled();
      const at = pane.scrollTop;
      const held = letter();
      const before = held && below(held);
      await press();
      const end = pane.scrollTop >= pane.scrollHeight - pane.clientHeight - 1;
      const moved = held && !end && held.getBoundingClientRect().height ? Math.round(below(held) - before!) : null;
      await press();
      if (moved !== null) places.push({ at, moved, back: Math.round(pane.scrollTop - at) });
      else places.push({ at, moved: 0, back: Math.round(pane.scrollTop - at) });
    }
    pane.scrollTop = Math.round(max / 2);
    const start = pane.scrollTop;
    for (let i = 0; i < 10; i++) {
      await press();
      pane.scrollTop += i % 2 ? 1 : -1;
      await settled();
    }
    const drift = Math.round(pane.scrollTop - start);
    pane.scrollTop = 0;
    await settled();
    await press();
    return { far: places.filter((x) => Math.abs(x.moved) > 32), notBack: places.filter((x) => Math.abs(x.back) > 1), drift, top: pane.scrollTop };
  });

for (const width of [1440, 390]) {
  // The lines break elsewhere, so a letter can end up one line off.
  test(`a switch of lens keeps the text you read where it is, and back again, at ${width} px`, async ({ browser }) => {
    const p = await browser.newPage();
    await open(p, "plans/path.mdx", width);
    expect(await switches(p)).toEqual({ far: [], notBack: [], drift: 0, top: 0 });
    await p.close();
  });
}

/** A part only All shows, `lines` tall, and a text after it that both lenses show. Its first line is at the pane's top. */
const hiddenPart = (p: Page, lines: number) =>
  p.evaluate((lines) => {
    const pane = document.getElementById("articleWrap")!;
    document.querySelector(".wiki-article > h4")!.insertAdjacentHTML("afterend", `<div class="code-ref-group" style="display:block">${"<div>A line reference.</div>".repeat(lines)}</div><div id="next">The text after it.</div>`);
    pane.scrollTop += document.querySelector(".code-ref-group")!.getBoundingClientRect().top - pane.getBoundingClientRect().top + 2;
  }, lines);

const press = (p: Page) => p.evaluate(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true })));

for (const lines of [4, 22]) {
  test(`when the lens hides ${lines} lines at the top, the next text on the screen stays where it is`, async ({ browser }) => {
    const p = await browser.newPage();
    await open(p, "plans/path.mdx", 1440, "all");
    await hiddenPart(p, lines);
    const next = () => p.locator("#next").evaluate((e) => e.getBoundingClientRect().top - document.getElementById("articleWrap")!.getBoundingClientRect().top);
    const before = await next();
    expect(before).toBeLessThan(700);
    await press(p);
    await expect(p.locator(".code-ref-group").first()).toBeHidden();
    expect(Math.abs((await next()) - before)).toBeLessThanOrEqual(1);
    // And back again, also when the reader scrolled a little in between.
    for (const by of [1, -1, 1]) {
      await p.locator("#articleWrap").evaluate((e, by) => void (e.scrollTop += by), by);
      await press(p);
    }
    expect(Math.abs((await next()) - before)).toBeLessThanOrEqual(3);
    await p.close();
  });
}

test("when the lens hides all that is on the screen, the way back finds the place", async ({ browser }) => {
  const p = await browser.newPage();
  await open(p, "plans/path.mdx", 1440, "all");
  await hiddenPart(p, 80);
  const place = () => p.locator("#articleWrap").evaluate((e) => e.scrollTop);
  const before = await place();
  await press(p);
  await expect(p.locator(".code-ref-group").first()).toBeHidden();
  await press(p);
  expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
  await p.close();
});

test("a switch of lens in a long code block does not look at every letter", async ({ browser }) => {
  const p = await browser.newPage();
  await open(p, "plans/path.mdx", 1440);
  const looks = await p.evaluate(() => {
    const pane = document.getElementById("articleWrap")!;
    document.querySelector(".wiki-article > h4")!.insertAdjacentHTML("beforebegin", `<pre id="long">${"a line of forty letters, no more, no less\n".repeat(500)}</pre>`);
    const pre = document.getElementById("long")!.getBoundingClientRect();
    pane.scrollTop += pre.top + pre.height * 0.8;
    let looks = 0;
    const real = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = function () {
      looks++;
      return real.call(this);
    };
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true }));
    Range.prototype.getBoundingClientRect = real;
    return looks;
  });
  expect(looks).toBeGreaterThan(0);
  expect(looks).toBeLessThan(1200);
  await p.close();
});

test("a switch of lens holds what is at the top now, after many small scrolls", async ({ browser }) => {
  const p = await browser.newPage();
  await open(p, "plans/path.mdx", 390);
  const moved = await p.evaluate(async () => {
    const pane = document.getElementById("articleWrap")!;
    const long = "A long text that breaks its lines in other places when the letters are larger. ".repeat(12);
    document.querySelector(".wiki-article > h4")!.insertAdjacentHTML("beforebegin", `<div id="long">${`<div>${long}</div>`.repeat(6)}</div>`);
    const text = document.getElementById("long")!;
    const press = () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true }));
    const below = (r: Range) => r.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    pane.scrollTop += text.getBoundingClientRect().top - pane.getBoundingClientRect().top + 20;
    for (let i = 0; i < 40; i++) {
      press();
      pane.scrollTop += 40;
    }
    const { top, left, width } = pane.getBoundingClientRect();
    const r = document.caretRangeFromPoint(left + width / 2, top + 12)!;
    r.setEnd(r.startContainer, r.startOffset + 1);
    const before = below(r);
    press();
    return Math.abs(Math.round(below(r) - before));
  });
  expect(moved).toBeLessThanOrEqual(62);
  await p.close();
});

test("a switch of lens on the way to the top does not stop it there", async ({ browser }) => {
  const p = await browser.newPage();
  await open(p, "plans/path.mdx", 1440);
  const pane = p.locator("#articleWrap");
  await pane.evaluate((e) => (e.scrollTop = e.scrollHeight));
  await expect(p.locator(".wiki-bc-cur")).toHaveAttribute("role", "button");
  await p.evaluate(async () => {
    document.querySelector<HTMLElement>(".wiki-bc-cur")!.click();
    await new Promise((done) => setTimeout(done, 120));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true }));
  });
  await expect.poll(() => pane.evaluate((e) => e.scrollTop)).toBe(0);
  await p.close();
});

test("a press on the lens that is on the screen does not lose the way back", async ({ browser }) => {
  const p = await browser.newPage();
  await open(p, "plans/path.mdx", 1440);
  const pane = p.locator("#articleWrap");
  await pane.evaluate((e) => (e.scrollTop = e.scrollHeight));
  const end = await pane.evaluate((e) => e.scrollTop);
  for (const lens of ["all", "all", "overview"]) await p.locator(`.wiki-lens-switch button[data-lens="${lens}"]`).click();
  expect(Math.abs((await pane.evaluate((e) => e.scrollTop)) - end)).toBeLessThanOrEqual(1);
  await p.close();
});

const exported = (out: string, lens: string) =>
  new Promise<number | null>((done) => {
    spawn("bun", ["scripts/wiki-export-html.ts", WIKI, "plans/path.mdx", out, "--base", BASE, "--lens", lens], { cwd: REPO_ROOT, stdio: "ignore" }).on("exit", done);
  });

test("an exported page has the same letters and edge", async ({ browser }) => {
  test.setTimeout(90_000);
  const out = test.info().outputPath("path.html");
  const code = await exported(out, "overview");
  expect(code).toBe(0);
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await p.goto(pathToFileURL(out).href);
  const m = await measure(p);
  expect(m).toMatchObject({ size: "17.5px", otherEdge: [], sideways: 0, width: 694 });
  await p.setViewportSize({ width: 390, height: 844 });
  expect(fadesAtTheCut(await fade(p.locator(".wiki-article > .table-box").nth(1)))).toBe(true);
  expect(await p.locator(".wiki-article > h3").first().evaluate((e) => getComputedStyle(e).fontFamily)).toMatch(/^ui-serif, "New York", "Wiki title digits", Georgia/);
  const face = await p.evaluate(() => [...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSFontFaceRule).map((r) => r.cssText).find((c) => c.includes("Wiki title digits")));
  expect(face).toMatch(/local\("?Charter Bold"?\).*U\+30-39/s);
  await p.close();
});

test("in an exported page shown in All, a wide table can be slid to its last column", async ({ browser }) => {
  test.setTimeout(90_000);
  const out = test.info().outputPath("all.html");
  expect(await exported(out, "all")).toBe(0);
  const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await p.goto(pathToFileURL(out).href);
  const box = p.locator(".wiki-article.lens-all > .table-box").nth(1);
  expect(await box.evaluate((e) => ((e.scrollLeft = 9999), Math.round(e.querySelector("th:last-child")!.getBoundingClientRect().right - e.getBoundingClientRect().right)))).toBeLessThanOrEqual(0);
  await p.close();
});
