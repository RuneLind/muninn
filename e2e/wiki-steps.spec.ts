/**
 * `<Steps src="./x.lifecycle.json">` on the /wiki reader: the same archify
 * picture a `<Diagram>` draws, stepped through by an authored list (each item's
 * trailing code span names its focus ids) or, with no list, by the file's views
 * (`src/format/steps-block.ts`, client in `wiki-visuals.ts`).
 *
 * What only a laid-out page can answer: Prev, Next, Play and Show all dim the
 * right nodes and edges per step (archify's guided-view rule: a node outside
 * the focus dims, an edge dims unless both ends are in focus, the main rail
 * never dims), by mouse and by keyboard, in both themes; the current step is
 * marked; a Steps and a Diagram over one file keep every id unique.
 *
 * No model calls, no DB rows: one muninn over a temp wiki holding one
 * synthetic page and one hand-written archify-shaped lifecycle (no live corpus).
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("wiki-steps");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-steps";
const REL = "flows/case.mdx";

const node = (id: string, x: number) =>
  `<g data-node-id="${id}"><rect x="${x}" y="60" width="100" height="50" rx="6" class="c-backend"/>` +
  `<text x="${x + 50}" y="90" text-anchor="middle" class="t-primary">${id}</text></g>`;
const edge = (from: string, to: string, x1: number, x2: number) =>
  `<path d="M ${x1} 85 L ${x2} 85" class="a-default" marker-end="url(#arrowhead)" data-edge-from="${from}" data-edge-to="${to}"/>`;
// The main rail: one bare `a-emphasis` path, as archify draws it.
const HTML =
  `<!doctype html><html><head><title>x</title></head><body>` +
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 200" role="img">` +
  `<title id="archify-diagram-title">T</title><defs><marker id="arrowhead" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" class="m-default"/></marker></defs>` +
  `<path d="M 10 30 L 790 30" class="a-emphasis" marker-end="url(#arrowhead)"/>` +
  node("opened", 20) + node("basis", 220) + node("assessed", 420) + node("decided", 620) +
  edge("opened", "basis", 120, 218) + edge("basis", "assessed", 320, 418) + edge("assessed", "decided", 520, 618) +
  `</svg></body></html>`;
const JSON_FILE = {
  meta: {
    title: "Case life",
    views: [
      { id: "start", label: "Start", focus: ["opened"], note: "The case opens." },
      { id: "end", label: "End", focus: ["assessed", "decided"] },
      // A typo: no node has this id, so the view dims nothing.
      { id: "typo", label: "Typo", focus: ["nope"] },
    ],
  },
  lanes: [{ id: "main", label: "Main" }],
  states: ["opened", "basis", "assessed", "decided"].map((id, i) => ({ id, label: id, lane: "main", col: i + 1 })),
  transitions: [
    { from: "opened", to: "basis" },
    { from: "basis", to: "assessed" },
    { from: "assessed", to: "decided" },
  ],
};
/** A step long enough to wrap the caption over several lines at any width. */
const LONG_STEP =
  "The case is assessed against every rule that applies to the person's situation, which takes in the country of work, " +
  "the country of residence, the seat of the employer, the length of the posting, any agreement between the countries " +
  "involved, and whether an earlier decision still holds for the period the case covers";
const PAGE = [
  "---",
  "title: Case",
  "---",
  "",
  "# Case",
  "",
  "See «Authored» for the steps.",
  "",
  "## Authored",
  "",
  '<Steps src="./case.lifecycle.json">',
  "",
  "1. The case opens `opened`",
  "2. The basis is **fetched** `opened`, `basis`",
  "",
  "   - a nested point",
  "   - another point",
  "",
  "   ```",
  "   fetchBasis()",
  "   ```",
  "",
  `3. ${LONG_STEP} \`basis, assessed\``,
  "4. A step naming nothing drawn `missing`",
  "",
  "</Steps>",
  "",
  "## From views",
  "",
  '<Steps src="./case.lifecycle.json" />',
  "",
  "## Diagram",
  "",
  '<Diagram src="./case.lifecycle.json" />',
  "",
  "## One step",
  "",
  '<Steps src="./case.lifecycle.json">',
  "",
  "1. The only step",
  "",
  "   Its focus ends the second paragraph `decided`",
  "",
  "</Steps>",
  "",
].join("\n");

// A picture taller than the 1000 px viewport (an archify lifecycle renders
// ~850 px), one node near its top, one in the middle, one near its foot.
const TALL_REL = "flows/tall.mdx";
const TALL_HTML =
  `<!doctype html><html><head><title>x</title></head><body>` +
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 2900" role="img"><title>T</title>` +
  [["top", 100], ["mid", 1400], ["bot", 2700]]
    .map(([id, y]) => `<g data-node-id="${id}"><rect x="300" y="${y}" width="200" height="80" class="c-backend"/><text x="400" y="${Number(y) + 45}" text-anchor="middle" class="t-primary">${id}</text></g>`)
    .join("") +
  `</svg></body></html>`;
const TALL_JSON = {
  meta: { title: "Tall" },
  lanes: [{ id: "main", label: "Main" }],
  states: ["top", "mid", "bot"].map((id, i) => ({ id, label: id, lane: "main", col: i + 1 })),
  transitions: [],
};
const TALL_PAGE = [
  "---",
  "title: Tall",
  "---",
  "",
  "# Tall",
  "",
  '<Steps src="./tall.lifecycle.json">',
  "",
  "1. The top node `top`",
  "2. The middle node `mid`",
  "3. The bottom node `bot`",
  "4. The top and the bottom `top`, `bot`",
  "",
  "</Steps>",
  "",
  "## In a callout",
  "",
  '<Callout tone="warn" title="Steps in a callout">',
  "",
  '<Steps src="./case.lifecycle.json">',
  "",
  "1. Opens `opened`",
  "2. Basis `basis`",
  "",
  "</Steps>",
  "",
  "</Callout>",
  "",
  "## Folded",
  "",
  '<Fold title="Folded steps" open="true">',
  "",
  '<Steps src="./case.lifecycle.json">',
  "",
  "1. Opens `opened`",
  "2. Basis `basis`",
  "3. Assessed `assessed`",
  "",
  "</Steps>",
  "",
  "</Fold>",
  "",
].join("\n");

// A picture wider than the column: label size 8.5 px draws it at its viewBox
// width (2400 px), so it scrolls in its box at any reader width. `a` sits at
// the left end, `b` across the box's right edge at 1280 px, `c` at the far right.
const WIDE_REL = "flows/wide.mdx";
const wideNode = (id: string, x: number, w = 200) =>
  `<g data-node-id="${id}"><rect x="${x}" y="40" width="${w}" height="60" class="c-backend"/>` +
  `<text x="${x + w / 2}" y="75" font-size="8.5" text-anchor="middle" class="t-primary">${id}</text></g>`;
const WIDE_HTML =
  `<!doctype html><html><head><title>x</title></head><body>` +
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2400 140" role="img"><title>W</title>` +
  wideNode("a", 20) + wideNode("b", 420) + wideNode("c", 2150) +
  `</svg></body></html>`;
const WIDE_JSON = {
  meta: { title: "Wide", views: [{ id: "right", label: "Right", focus: ["c"] }, { id: "left", label: "Left", focus: ["a"] }] },
  lanes: [{ id: "main", label: "Main" }],
  states: ["a", "b", "c"].map((id, i) => ({ id, label: id, lane: "main", col: i + 1 })),
  transitions: [],
};
const WIDE_PAGE = [
  "---",
  "title: Wide",
  "---",
  "",
  "# Wide",
  "",
  '<Steps src="./wide.lifecycle.json">',
  "",
  "1. Left, in view at rest `a`",
  "2. Across the right edge `b`",
  "3. Far right `c`",
  "4. Back to the left `a`",
  "5. Both ends, wider than the box `a`, `c`",
  "6. Only an id the picture does not draw `nope`",
  "",
  "</Steps>",
  "",
  "## Diagram",
  "",
  '<Diagram src="./wide.lifecycle.json" />',
  "",
].join("\n");

// State space B: one Steps per caption row, then a views-derived one.
const CAP_REL = "flows/caption.mdx";
const CAP_ROWS: [string, string][] = [
  ["The case opens `opened`", "The case opens"],
  ["`opened`", "opened"],
  ["`opened`, `basis`", "opened, basis"],
  ["Run `make` then wait `basis`", "Run make then wait"],
  ['Say "hi" & a < b `opened`', 'Say "hi" & a < b'],
  ["Quote &quot;x&quot; &amp; y `opened`", 'Quote "x" & y'],
];
const CAP_PAGE = [
  "---",
  "title: Captions",
  "---",
  "",
  "# Captions",
  "",
  '<Steps src="./case.lifecycle.json">',
  "",
  ...CAP_ROWS.map(([item], k) => `${k + 1}. ${item}`),
  `${CAP_ROWS.length + 1}. Fetch the \`basis\``,
  "",
  "   It ends here `basis`",
  "",
  "</Steps>",
  "",
  "## Views",
  "",
  '<Steps src="./case.lifecycle.json" />',
  "",
].join("\n");
const CAP_WANT = [...CAP_ROWS.map(([, want]) => want), "Fetch the basis"];

// State space C: a Steps in every container that paints a fill and takes a body.
const BOX_REL = "flows/boxes.mdx";
const stepsIn = (open: string[], close: string[]) => [
  ...open.flatMap((o) => [o, ""]),
  '<Steps src="./case.lifecycle.json">',
  "",
  "1. Opens `opened`",
  "",
  "</Steps>",
  "",
  ...close.flatMap((c) => [c, ""]),
];
/** Each row: its label and the container wrapping it, innermost last. */
const BOX_ROWS: [string, string[], string[]][] = [
  ["article", [], []],
  ["Callout", ['<Callout tone="warn" title="c">'], ["</Callout>"]],
  ["Callout in Callout", ['<Callout tone="info" title="outer">', '<Callout tone="bad" title="inner">'], ["</Callout>", "</Callout>"]],
  ["Fold", ['<Fold title="f" open="true">'], ["</Fold>"]],
  ["Fold in Callout", ['<Callout tone="good" title="c">', '<Fold title="f" open="true">'], ["</Fold>", "</Callout>"]],
  ["Callout in Fold", ['<Fold title="f" open="true">', '<Callout tone="info" title="c">'], ["</Callout>", "</Fold>"]],
  ["Question", ['<Question id="Q1">'], ["</Question>"]],
  ["Tldr", ['<Tldr label="Short">'], ["</Tldr>"]],
  ["Callout in Tldr", ['<Tldr label="Short">', '<Callout tone="warn" title="c">'], ["</Callout>", "</Tldr>"]],
  ["Historic", ['<Historic since="2026-01-01" note="old">'], ["</Historic>"]],
  ["Figure", ['<Figure caption="fig">'], ["</Figure>"]],
  ["Tab", ['<Tab label="t">'], ["</Tab>"]],
];
const BOX_PAGE = [
  "---",
  "title: Boxes",
  "---",
  "",
  "# Boxes",
  "",
  ...BOX_ROWS.flatMap(([label, open, close]) => [`## ${label}`, "", ...stepsIn(open, close)]),
].join("\n");

const ALL_EDGES = ["opened>basis", "basis>assessed", "assessed>decided"];
/** The dim set each authored step must leave, in order. */
const STEP_DIMS = [
  ["assessed", "basis", "decided", ...ALL_EDGES].sort(),
  ["assessed", "decided", "basis>assessed", "assessed>decided"].sort(),
  ["decided", "opened", "opened>basis", "assessed>decided"].sort(),
  // Only an id the picture does not draw: the reader drops it, and the step dims nothing.
  [],
];

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-steps-"));
  await mkdir(path.join(root, "flows"), { recursive: true });
  await writeFile(path.join(root, REL), PAGE, "utf8");
  await writeFile(path.join(root, "flows", "case.lifecycle.json"), JSON.stringify(JSON_FILE), "utf8");
  await writeFile(path.join(root, "flows", "case.html"), HTML, "utf8");
  await writeFile(path.join(root, TALL_REL), TALL_PAGE, "utf8");
  await writeFile(path.join(root, "flows", "tall.lifecycle.json"), JSON.stringify(TALL_JSON), "utf8");
  await writeFile(path.join(root, "flows", "tall.html"), TALL_HTML, "utf8");
  await writeFile(path.join(root, WIDE_REL), WIDE_PAGE, "utf8");
  await writeFile(path.join(root, "flows", "wide.lifecycle.json"), JSON.stringify(WIDE_JSON), "utf8");
  await writeFile(path.join(root, "flows", "wide.html"), WIDE_HTML, "utf8");
  await writeFile(path.join(root, CAP_REL), CAP_PAGE, "utf8");
  await writeFile(path.join(root, BOX_REL), BOX_PAGE, "utf8");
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

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
  await expect(page.locator(".wiki-article section.stp")).toHaveCount(3);
  await expect(page.locator(".wiki-article .dgm-svg svg")).toHaveCount(4);
}

const steps = (page: Page, n: number) => page.locator(".wiki-article section.stp").nth(n);
const dimmed = (sec: Locator) =>
  sec.locator(".dgm-svg .dgm-dim").evaluateAll((els) => els.map((e) => e.getAttribute("data-node-id") ?? `${e.getAttribute("data-edge-from")}>${e.getAttribute("data-edge-to")}`).sort());
const current = (sec: Locator) => sec.locator('li.stp-step[aria-current="step"]').getAttribute("data-stp-i");
/** The block's one live region (the position line and the caption). */
const live = (sec: Locator) => sec.locator(".stp-ctrl [aria-live]");
/** Whether `loc` lies wholly inside the reader's scrolled pane and the window. */
const inView = (loc: Locator) =>
  loc.evaluate((e) => {
    const r = e.getBoundingClientRect();
    const w = document.querySelector("#articleWrap")!.getBoundingClientRect();
    const top = Math.max(0, w.top);
    const bottom = Math.min(window.innerHeight, w.bottom);
    return r.height > 0 && r.top >= top - 1 && r.bottom <= bottom + 1;
  });

test.describe("Wiki reader: Steps", () => {
  for (const scheme of ["dark", "light"] as const) {
    test(`${scheme}: Next/Prev/Show all by mouse dim each step's set; the rail never dims; ids stay unique`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await open(page);
      const sec = steps(page, 0);
      expect(await dimmed(sec)).toEqual([]);
      await expect(sec.locator(".stp-pos")).toHaveText("4 steps");
      // A named group of separate tab stops, not an ARIA toolbar (which promises arrow-key focus moves).
      await expect(sec.locator(".stp-ctrl")).toHaveAttribute("role", "group");
      await expect(sec.locator(".stp-ctrl")).toHaveAttribute("aria-label", "Steps: Case life");
      const prev = sec.locator('button[data-stp-act="prev"]');
      const next = sec.locator('button[data-stp-act="next"]');
      const cap = sec.locator(".stp-ctrl .stp-cap");
      // At rest both go somewhere (first/last step): neither is disabled.
      for (const b of [prev, next]) await expect(b).not.toHaveAttribute("aria-disabled", "true");
      await expect(cap).toHaveText("All steps shown.");
      // The step's own first paragraph as a reader sees it: no nested list, no
      // fence (nor its Copy label), no trailing focus ids.
      const capText = ["The case opens", "The basis is fetched", LONG_STEP, "A step naming nothing drawn"];
      for (let k = 0; k < STEP_DIMS.length; k++) {
        await next.click();
        expect(await dimmed(sec)).toEqual(STEP_DIMS[k]);
        expect(await current(sec)).toBe(String(k));
        await expect(sec.locator(".stp-pos")).toHaveText(`Step ${k + 1} of 4`);
        await expect.soft(cap).toHaveText(capText[k]!);
        await expect.soft(cap).toHaveAttribute("title", capText[k]!);
        await expect(prev).toHaveAttribute("aria-disabled", String(k === 0));
        await expect(next).toHaveAttribute("aria-disabled", String(k === 3));
        expect(await sec.locator(".dgm-svg path.a-emphasis.dgm-dim").count()).toBe(0);
      }
      // Next stops at the last step: disabled there, a press does nothing.
      await next.click({ force: true });
      expect(await current(sec)).toBe("3");
      await sec.locator('button[data-stp-act="prev"]').click();
      expect(await dimmed(sec)).toEqual(STEP_DIMS[2]);
      await sec.locator('button[data-stp-act="all"]').click();
      expect(await dimmed(sec)).toEqual([]);
      // Show all is a plain button: the caption says the state, no aria-pressed promises a toggle.
      await expect(sec.locator('button[data-stp-act="all"]')).not.toHaveAttribute("aria-pressed", /.*/);
      await expect(cap).toHaveText("All steps shown.");
      for (const b of [prev, next]) await expect(b).not.toHaveAttribute("aria-disabled", "true");
      expect(await sec.locator('li.stp-step[aria-current]').count()).toBe(0);
      // The current step is visibly marked, and a dimmed node really fades.
      await sec.locator('button[data-stp-act="next"]').click();
      const cur = sec.locator("li.stp-step.stp-cur");
      await expect(cur).toHaveCount(1);
      expect(await cur.evaluate((e) => getComputedStyle(e).boxShadow)).not.toBe("none");
      const basis = sec.locator('.dgm-svg [data-node-id="basis"]');
      await expect.poll(async () => Number(await basis.evaluate((e) => getComputedStyle(e).opacity))).toBeLessThan(0.5);
      // Two Steps and a Diagram over one file: every id unique.
      const ids = await page.evaluate(() => Array.from(document.querySelectorAll(".wiki-article [id]")).map((e) => e.id));
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(expect.arrayContaining(["dgm1-arrowhead", "dgm2-arrowhead", "dgm3-arrowhead"]));
    });
  }

  for (const width of [1280, 360]) {
  }

  for (const scheme of ["dark", "light"] as const) {
  }
});

/** The lit nodes of `sec`'s picture (or every node, with nothing dimmed) that
 *  are not wholly inside what the reader sees: the box's client area, cut to
 *  the window and to the article pane below a stuck Steps bar. With
 *  `touch`, a node only has to intersect it (a focus wider than the view). */
const litOutOfView = (sec: Locator, touch = false) =>
  sec.evaluate((s, touch) => {
    const box = s.querySelector<HTMLElement>(".dgm-svg")!;
    const b = box.getBoundingClientRect();
    const pane = document.querySelector("#articleWrap")!.getBoundingClientRect();
    const bar = s.querySelector(".stp-ctrl")?.getBoundingClientRect();
    const left = Math.max(b.left + box.clientLeft, 0);
    const right = Math.min(b.left + box.clientLeft + box.clientWidth, window.innerWidth);
    const top = Math.max(pane.top, 0, bar ? bar.bottom : 0);
    const bottom = Math.min(pane.bottom, window.innerHeight, b.bottom);
    return Array.from(box.querySelectorAll("[data-node-id]:not(.dgm-dim)"))
      .filter((n) => {
        const r = n.getBoundingClientRect();
        if (touch) return !(r.right > left && r.left < right && r.bottom > top && r.top < bottom);
        return !(r.left >= left - 1 && r.right <= right + 1 && r.top >= top - 1 && r.bottom <= bottom + 1);
      })
      .map((n) => n.getAttribute("data-node-id"));
  }, touch);
/** Where the picture box and the article pane are scrolled to. */
const scrolled = (sec: Locator) =>
  sec.evaluate((s) => ({ left: s.querySelector(".dgm-svg")!.scrollLeft, top: document.querySelector("#articleWrap")!.scrollTop }));
/** Record every scrollTo/scrollBy/scrollIntoView call the page makes. */
async function spyScrolls(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __scrolls: { on: string; behavior: string }[] };
    w.__scrolls = [];
    for (const name of ["scrollTo", "scrollBy", "scroll", "scrollIntoView"] as const) {
      const orig = Element.prototype[name] as (...a: unknown[]) => void;
      Element.prototype[name] = function (this: Element, ...a: unknown[]) {
        const o = a[0];
        w.__scrolls.push({ on: this.className || this.id || this.tagName, behavior: typeof o === "object" && o ? String((o as ScrollToOptions).behavior ?? "") : "" });
        return orig.apply(this, a);
      } as never;
    }
  });
}
const scrollCalls = (page: Page) => page.evaluate(() => (window as unknown as { __scrolls: { on: string; behavior: string }[] }).__scrolls.splice(0));
