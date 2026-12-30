/**
 * Overview as a page made for reading (`wiki-reading-styles.ts`): how many
 * letters a line holds, that everything on the page ends at one right edge,
 * that a wide table slides in its own box and never the page, and that All,
 * the chat's source panel and web pages the rules do not name stay as they
 * were. Only a browser that lays the page out can answer these.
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
const WIDE = ["| Stage | " + Array.from({ length: 8 }, (_, i) => `Measurement ${i + 1}`).join(" | ") + " |", "|---|" + "---|".repeat(8), ...[1, 2, 3].map((n) => `| Stage ${n} | ` + Array.from({ length: 8 }, () => `\`riverbed_measurement_${n}\``).join(" | ") + " |")];
const front = (title: string) => ["---", `title: ${title}`, "type: plan", "plan_status: in-flight", "---", ""];

const plan = (title: string, long: string) => [
  ...front(title),
  "<Tldr>", "", "The city builds a cycle path along the river in three stages. " + long, "", "</Tldr>", "",
  "This page holds the stages, the choices and what is left. " + long.repeat(4), "",
  "## Summary", "",
  "| Stage | Length |", "|---|---:|", "| Stage 1 | 800 |", "", "### The three stages", "", "#### The first", "",
  "<StatusRows>", "", "- **Status:** under way, stage 1 is done", "- **Budget:** within the limit", "", "</StatusRows>", "",
  '<Chart kind="bars" value="Metres">', "", "| Stage | Metres |", "|---|---:|", "| Stage 1 | 800 |", "| Stage 2 | 1200 |", "", "</Chart>", "",
  "<NextMoves>", "", '<Lane kind="you">', "", "1. Order the signs for stage 2.", "2. Measure the width at the bridge.", "", "</Lane>", "", "</NextMoves>", "",
  '<PageChain title="The path, oldest first">', "", ...["Preparations", "Neighbours", "Construction", "Environment", "Signs", "Lights", "Opening"].map((n, i) => `${i + 1}. [[plans/${i ? "short" : "path"}|${n}, 0${i + 1}.10]]`), "", "</PageChain>", "",
  "- A point about the signs. " + long.repeat(2), "- A short point.", "- The log is `river_log` in " + "riverbed/measurements/".repeat(6) + "log.", "- The limit stands in `src/river/bridge-level.ts:123`.", "",
  "The level is read by `river_level` each hour.", "",
  ...WIDE, "",
  '<Fold title="The measurements">', "", "In the fold. " + long.repeat(3), "", ...WIDE, "", "</Fold>", "",
  '<Fold title="Decisions">', "", "<DecisionLog>", "", "- **D1** — The path gets asphalt all the way. Kari Nordmann, 01.03.", "- **D2** — The railing is painted green. Kari Nordmann, 05.03.", "", "</DecisionLog>", "", "</Fold>", "",
  '<Callout tone="info">', "", "A notice. " + long, "", "</Callout>", "",
  "```", "riverbed_measurement ".repeat(12), "level", "width", "depth", "```", "",
].join("\n");

const PAGES: Record<string, string> = {
  "plans/path.mdx": plan("A new cycle path along the river", LONG),
  "plans/sti.mdx": plan("Reguleringsplanbehandlingen for sykkelstien langs elva", LANG),
  "plans/short.md": [...front("A short page"), "One paragraph, and nothing more. " + LONG.repeat(2), ""].join("\n"),
};
const RELS = Object.keys(PAGES);

let server: ChildProcess | undefined;
let root = "";
test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-larger-letters-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  for (const [rel, text] of Object.entries(PAGES)) await writeFile(path.join(root, rel), text);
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
      otherEdge: [...article.children].filter((e) => (e as HTMLElement).offsetHeight && getComputedStyle(e).display !== "inline" && Math.abs(right(e) - right(head)) > 1).map((e) => `${e.className || e.tagName} ${right(e) - right(head)}`),
      centred: Math.abs(head.getBoundingClientRect().left - wrap.getBoundingClientRect().left - (wrap.getBoundingClientRect().right - right(head))) <= wrap.offsetWidth - wrap.clientWidth + 1,
      sideways: Math.max(wrap.scrollWidth - wrap.clientWidth, document.documentElement.scrollWidth - innerWidth),
      width: article.getBoundingClientRect().width,
    };
  });

/** How wide a table's right edge fades: only while there is more of it to the right. */
const fade = (box: Locator) => box.evaluate((e) => new Promise<string>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(/[\d.]+px(?=\)$)/.exec(getComputedStyle(e).maskImage)?.[0] ?? "no fade")))));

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
      expect([await fade(narrow), await fade(box)], rel).toEqual(["0px", "40px"]);
      expect(await box.locator("td").first().evaluate((e) => getComputedStyle(e).fontSize)).toBe(width === 390 ? "13px" : "14.5px");
      expect(await box.locator("td code").first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeCloseTo(width === 390 ? 11.7 : 13.05, 1);
      const [own, slid] = await box.evaluate((e) => { const wide = e.scrollWidth - e.clientWidth; e.scrollLeft = wide; return [wide, e.scrollLeft]; });
      expect(own, rel).toBeGreaterThan(100);
      expect(slid, rel).toBe(own);
      expect(await fade(box), rel).toBe("0px");
      await expect(box.getByRole("columnheader")).toHaveCount(9);
    }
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
  const lines = await p.locator(".wiki-article pre code").first().evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return [...new Set([...r.getClientRects()].map((x) => Math.round(x.top)))]; });
  expect(lines.length).toBeGreaterThanOrEqual(4);
  expect(lines[1]! - lines[0]!).toBeLessThanOrEqual(24);
});

test("a heading is larger than the ones under it, and none is smaller than the text", async ({ page: p }) => {
  for (const width of [390, 1440]) {
    await open(p, "plans/path.mdx", width);
    const sizes = await p.locator(".wiki-article").evaluate((a) => [...["h3", "h4", "h5"].map((h) => a.querySelector(`:scope > ${h}`)!), a].map((e) => parseFloat(getComputedStyle(e).fontSize)));
    expect(sizes, String(width)).toEqual([...sizes].sort((x, y) => y - x));
    expect(new Set(sizes.slice(0, 3)).size, String(width)).toBe(3);
  }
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
  expect(await fade(p.locator(".wiki-article > .table-box").nth(1))).toBe("40px");
  expect(await p.locator(".wiki-article > h3").first().evaluate((e) => getComputedStyle(e).fontFamily)).toContain("Wiki title digits");
  expect(await p.evaluate(() => [...document.fonts].map((f) => `${f.family} ${f.unicodeRange}`).join())).toContain("U+30-39");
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
