/**
 * `<Diagram src="./x.architecture.json" />` on the /wiki reader: the
 * sanitized SVG of the archify HTML sibling (`src/wiki/diagram-svg.ts`), its
 * views (`wiki-visuals.ts`), the text form (`src/format/diagram-block.ts`) and
 * the reader-token colours (`diagram-styles.ts`).
 *
 * What only a laid-out page can answer: two diagrams on one page keep every id
 * unique and every arrowhead's `marker-end` resolves to a drawn marker; the
 * archify classes take the reader's tokens in both themes; a view dims the
 * nodes out of focus and every edge whose ends are not both in focus
 * (archify's guided-view rule), and never the lifecycle's main rail; the text form is visually hidden beside the picture
 * and is what a peek shows; the «Open interactive» link points at the html;
 * the picture fills the column down to its legibility floor, scrolls only
 * below it, and is a tab stop only while it scrolls.
 *
 * No model calls, no DB rows: one muninn over a temp wiki holding one
 * synthetic page and two hand-written archify-shaped files (no live corpus).
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";

// Playwright's headless Chromium passes --hide-scrollbars, which would hide the
// cue a wide drawing's region gives that it scrolls.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const PORT = e2ePort("wiki-diagram");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-diagram";
const REL = "flows/system.mdx";

/** The defs every archify file carries, under the same ids in each. */
const DEFS =
  '<title id="archify-diagram-title">T</title><desc id="archify-diagram-description">D</desc>' +
  '<defs><marker id="arrowhead" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" class="m-default"/></marker>' +
  '<pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M 20 0 L 0 0 0 20" class="c-grid"/></pattern></defs>' +
  // archify indents and separates blocks with blank lines; a <br> there would end the <svg>.
  "\n\n        \n" +
  '<rect width="600" height="200" fill="url(#grid)"/>\n\n';

const node = (id: string, x: number, cls: string) =>
  `<g data-node-id="${id}" role="button" tabindex="0" aria-label="${id}"><rect x="${x}" y="60" width="100" height="50" rx="6" class="${cls}"/>` +
  `<text x="${x + 50}" y="90" text-anchor="middle" class="t-primary">${id}</text></g>`;
const edge = (from: string, to: string, x1: number, x2: number) =>
  `<path d="M ${x1} 85 L ${x2} 85" class="a-default" marker-end="url(#arrowhead)" data-edge-from="${from}" data-edge-to="${to}"/>`;
const page = (svg: string) =>
  `<!doctype html><html><head><title>x</title><script>/* viewer */</script></head><body>` +
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 200" role="img" lang="en" data-preset="dark" aria-labelledby="archify-diagram-title archify-diagram-description">${svg}</svg></body></html>`;

const ARCH_HTML = page(
  DEFS + node("web", 20, "c-frontend") + node("api", 240, "c-backend") + node("db", 460, "c-database") + edge("web", "api", 120, 238) + edge("api", "db", 340, 458),
);
const ARCH_JSON = {
  meta: {
    title: "System map",
    views: [
      { id: "back", label: "Back end", focus: ["api", "db"], note: "The server side." },
      { id: "front", label: "Front end", focus: ["web"] },
    ],
  },
  components: [
    { id: "web", label: "Web", type: "frontend" },
    { id: "api", label: "API", type: "backend" },
    { id: "db", label: "Store", type: "database" },
  ],
  connections: [
    { from: "web", to: "api", label: "HTTPS" },
    { from: "api", to: "db" },
  ],
};

// The lifecycle's main rail carries no data-edge-* (archify's renderLifecycleRail
// draws one bare <path>); two bare paths here stand in for it.
const LIFE_HTML = page(
  DEFS + node("new", 20, "c-frontend") + node("paid", 240, "c-backend") + node("sent", 460, "c-backend") +
    '<path d="M 120 85 L 238 85" class="a-default" marker-end="url(#arrowhead)"/><path d="M 340 85 L 458 85" class="a-default" marker-end="url(#arrowhead)"/>',
);
const LIFE_JSON = {
  meta: { title: "Order life", views: [{ id: "start", label: "Start", focus: ["new"] }] },
  lanes: [{ id: "main", label: "Main" }],
  states: [
    { id: "new", label: "New", lane: "main", col: 1 },
    { id: "paid", label: "Paid", lane: "main", col: 2 },
    { id: "sent", label: "Sent", lane: "main", col: 3 },
  ],
};

const PAGE = [
  "---",
  "title: System",
  "---",
  "",
  "# System",
  "",
  "See «Order life» for how an order moves.",
  "",
  "## System map",
  "",
  '<Diagram src="./system.architecture.json" />',
  "",
  "## Order life",
  "",
  '<Diagram src="./order.lifecycle.json" />',
  "",
  "The line after the lifecycle.",
  "",
].join("\n");

/**
 * As wide as the real archify files (viewBox 816–1160) and with their label
 * classes and sizes: 7 px «fine» labels, 8 px edge labels on a mask, 11 px
 * names, every coloured `t-` class on its own `c-` fill and on the bare panel.
 */
const WIDE_W = 1160;
const KINDS = ["frontend", "backend", "database", "cloud", "security", "messagebus", "external"] as const;
const wideNode = (k: string, i: number) => {
  const x = 20 + i * 165;
  return (
    `<g data-node-id="${k}"><rect x="${x}" y="40" width="150" height="70" rx="6" class="c-${k}"/>` +
    `<text x="${x + 75}" y="66" text-anchor="middle" font-size="11" class="t-primary">${k}-service-name</text>` +
    `<text x="${x + 75}" y="82" text-anchor="middle" font-size="8" class="t-muted">sub ${k}</text>` +
    `<text x="${x + 75}" y="98" text-anchor="middle" font-size="7" class="t-${k}">fine ${k}</text></g>`
  );
};
const edgeLabel = (k: string, i: number) => {
  const x = 20 + i * 165;
  return `<g><rect x="${x + 20}" y="150" width="110" height="14" class="c-mask"/><text x="${x + 75}" y="160" text-anchor="middle" font-size="8" class="t-${k}">edge ${k}</text></g>`;
};
const bare = (cls: string, i: number) => `<g><text x="${20 + i * 125}" y="220" font-size="7" class="${cls}">bare ${cls}</text></g>`;
const WIDE_HTML = page(
  DEFS.replace('width="600" height="200"', `width="${WIDE_W}" height="260"`) +
    KINDS.map(wideNode).join("") +
    KINDS.map(edgeLabel).join("") +
    ["t-dim", "t-muted", ...KINDS.map((k) => `t-${k}`)].map(bare).join(""),
).replace('viewBox="0 0 600 200"', `viewBox="0 0 ${WIDE_W} 260"`);
const WIDE_JSON = { meta: { title: "Wide map" }, components: KINDS.map((k) => ({ id: k, label: k, type: k })), connections: [] };

const WIDE_REL = "flows/wide.mdx";
const WIDE_PAGE = [
  "---",
  "title: Wide",
  "---",
  "",
  "# Wide",
  "",
  '<Diagram src="./wide.architecture.json" />',
  "",
  "## No html",
  "",
  '<Diagram src="./nohtml.architecture.json" />',
  "",
].join("\n");

/**
 * A drawing whose legibility floor (`ceil(600 × 8.5 / 12)` = 425 px) sits
 * between the 780 px window's column and the 1280 px one's (~508 px): it
 * fills the wide column and scrolls in the narrow one. 780, not narrower: at
 * or under 768 px the rail has no column (issue #623) and the article is
 * wider than the floor again. Its views put
 * buttons before the picture, to Tab from.
 */
const FIT_FLOOR = 425;
const fitLabel = (id: string, x: number, size: number) =>
  `<g data-node-id="${id}"><rect x="${x}" y="60" width="160" height="60" rx="6" class="c-backend"/>` +
  `<text x="${x + 80}" y="96" text-anchor="middle" font-size="${size}" class="t-primary">${id} label</text></g>`;
const FIT_HTML = page(DEFS + fitLabel("one", 20, 14) + fitLabel("two", 220, 12) + fitLabel("three", 420, 12));
const FIT_JSON = {
  meta: { title: "Fit map", views: [{ id: "first", label: "First", focus: ["one"] }] },
  components: ["one", "two", "three"].map((id) => ({ id, label: id, type: "backend" })),
  connections: [],
};
const FIT_REL = "flows/fit.mdx";
const FIT_PAGE = ["---", "title: Fit", "---", "", "# Fit", "", '<Diagram src="./fit.architecture.json" />', "", "The line after.", ""].join("\n");

/** The fit drawing twice: once in the open and once in a closed `<Fold>`, with
 *  a link back to this page (a re-render) and one away (a navigation). */
const FOCUS_REL = "flows/focus.mdx";
const FOCUS_PAGE = [
  "---",
  "title: Focus",
  "---",
  "",
  "# Focus",
  "",
  '<Diagram src="./fit.architecture.json" />',
  "",
  "Read [[focus]] again, or go to [[wide]].",
  "",
  '<Fold title="Folded picture">',
  "",
  '<Diagram src="./fit.architecture.json" />',
  "",
  "</Fold>",
  "",
].join("\n");

// A hostile archify file: a stray </div> and an end tag whose quoted attribute
// value holds a `>` and a glossary term, then an inert onerror probe. Before the
// fix, the end tag passed through the sanitizer byte for byte, the glossary pass
// marked the term inside the attribute value, and the inserted span's `"` closed
// the value — turning the rest into a live <img onerror>. The probe records a
// window flag rather than fetching, so the fixture is inert by construction.
const HOSTILE_REL = "flows/hostile.mdx";
const HOSTILE_PAGE = [
  "---",
  "title: Hostile",
  "---",
  "",
  "# Hostile",
  "",
  "<Glossary>",
  "",
  "- **Hold:** a book kept back",
  "",
  "</Glossary>",
  "",
  '<Diagram src="./hostile.architecture.json" />',
  "",
].join("\n");
const HOSTILE_HTML =
  `<!doctype html><html><head><title>x</title></head><body>` +
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" role="img">` +
  `<title id="archify-diagram-title">T</title>` +
  `<g data-node-id="a"><rect x="1" y="2" width="30" height="20" class="c-frontend"/><text x="5" y="15" class="t-primary">a</text></g>` +
  `</div></g data-x="z>Hold<img src=x onerror='window.__dgmPwn=1'>y">` +
  `</svg></body></html>`;
const HOSTILE_JSON = { meta: { title: "Hostile map" }, components: [{ id: "a", label: "A", type: "frontend" }] };

/**
 * A dataflow and a sequence as archify draws them: `e2e/fixtures/archify/`
 * holds two synthetic JSON files and the one `<svg>` of the HTML archify
 * rendered from each (`archify render <type> x.json x.html`, the slice kept,
 * the 700 KB viewer dropped).
 */
const FIXTURES = path.join(REPO_ROOT, "e2e", "fixtures", "archify");
const FLAVORS_REL = "flows/flavors.mdx";
const FLAVORS_PAGE = [
  "---",
  "title: Flavors",
  "---",
  "",
  "# Flavors",
  "",
  '<Diagram src="./pipe.dataflow.json" />',
  "",
  '<Diagram src="./call.sequence.json" />',
  "",
].join("\n");

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-diagram-"));
  await mkdir(path.join(root, "flows"), { recursive: true });
  await writeFile(path.join(root, REL), PAGE, "utf8");
  await writeFile(path.join(root, "flows", "system.architecture.json"), JSON.stringify(ARCH_JSON), "utf8");
  await writeFile(path.join(root, "flows", "system.html"), ARCH_HTML, "utf8");
  await writeFile(path.join(root, "flows", "order.lifecycle.json"), JSON.stringify(LIFE_JSON), "utf8");
  await writeFile(path.join(root, "flows", "order.html"), LIFE_HTML, "utf8");
  await writeFile(path.join(root, WIDE_REL), WIDE_PAGE, "utf8");
  await writeFile(path.join(root, "flows", "wide.architecture.json"), JSON.stringify(WIDE_JSON), "utf8");
  await writeFile(path.join(root, "flows", "wide.html"), WIDE_HTML, "utf8");
  // A diagram whose html sibling does not exist.
  await writeFile(path.join(root, "flows", "nohtml.architecture.json"), JSON.stringify(WIDE_JSON), "utf8");
  await writeFile(path.join(root, FIT_REL), FIT_PAGE, "utf8");
  await writeFile(path.join(root, "flows", "fit.architecture.json"), JSON.stringify(FIT_JSON), "utf8");
  await writeFile(path.join(root, "flows", "fit.html"), FIT_HTML, "utf8");
  await writeFile(path.join(root, FOCUS_REL), FOCUS_PAGE, "utf8");
  await writeFile(path.join(root, HOSTILE_REL), HOSTILE_PAGE, "utf8");
  await writeFile(path.join(root, "flows", "hostile.architecture.json"), JSON.stringify(HOSTILE_JSON), "utf8");
  await writeFile(path.join(root, "flows", "hostile.html"), HOSTILE_HTML, "utf8");
  await writeFile(path.join(root, FLAVORS_REL), FLAVORS_PAGE, "utf8");
  for (const name of ["pipe", "call"]) {
    const json = name === "pipe" ? "pipe.dataflow.json" : "call.sequence.json";
    await copyFile(path.join(FIXTURES, json), path.join(root, "flows", json));
    const svg = await readFile(path.join(FIXTURES, `${name}.svg`), "utf8");
    await writeFile(path.join(root, "flows", `${name}.html`), `<!doctype html><html><head><title>x</title></head><body>${svg}</body></html>`, "utf8");
  }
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
  await expect(page.locator(".wiki-article figure.dgm .dgm-svg svg")).toHaveCount(2);
}

const arch = (page: Page) => page.locator(".wiki-article figure.dgm-architecture");
const life = (page: Page) => page.locator(".wiki-article figure.dgm-lifecycle");
const dimmed = (page: Page, fig: ReturnType<typeof arch>) =>
  fig.locator(".dgm-svg .dgm-dim").evaluateAll((els) => els.map((e) => e.getAttribute("data-node-id") ?? `${e.getAttribute("data-edge-from")}>${e.getAttribute("data-edge-to")}`).sort());

test.describe("Wiki reader: Diagram", () => {
  for (const scheme of ["dark", "light"] as const) {
    test(`${scheme}: two diagrams, unique ids, every arrowhead resolves, archify classes in reader tokens`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await open(page);
      const ids = await page.evaluate(() => Array.from(document.querySelectorAll(".wiki-article [id]")).map((e) => e.id));
      expect(ids.length).toBeGreaterThan(8);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toContain("dgm1-arrowhead");
      expect(ids).toContain("dgm2-arrowhead");
      const markers = await page.evaluate(() =>
        Array.from(document.querySelectorAll<SVGPathElement>(".wiki-article .dgm-svg path[marker-end]")).map((p) => {
          const m = /url\("?#([^")]+)"?\)/.exec(getComputedStyle(p).markerEnd);
          const target = m ? document.getElementById(m[1]!) : null;
          return { ok: target?.tagName.toLowerCase() === "marker", fig: p.closest("figure")?.className ?? "" };
        }),
      );
      expect(markers).toHaveLength(4);
      // Every drawn element is in the SVG namespace (nothing escaped the <svg>).
      expect(await page.locator(".wiki-article .dgm-svg br").count()).toBe(0);
      expect(markers.every((m) => m.ok)).toBe(true);
      // Each diagram's paths point into its own defs.
      const own = await page.evaluate(() =>
        Array.from(document.querySelectorAll<SVGPathElement>(".wiki-article .dgm-svg path[marker-end]")).every((p) => {
          const id = /url\(#([^)]+)\)/.exec(p.getAttribute("marker-end") ?? "")?.[1];
          return !!id && p.closest("svg")!.contains(document.getElementById(id));
        }),
      );
      expect(own).toBe(true);
      // SVG's camelCase attributes reach the DOM as SVG reads them.
      const camel = await page.evaluate(() => ({
        markerWidth: (document.getElementById("dgm1-arrowhead") as unknown as SVGMarkerElement).markerWidth.baseVal.value,
        viewBox: document.querySelector<SVGSVGElement>(".wiki-article .dgm-svg svg")!.viewBox.baseVal.width,
      }));
      expect(camel).toEqual({ markerWidth: 8, viewBox: 600 });
      // The archify class rules take the reader's tokens: a frontend rect is filled, not default black.
      const fill = await arch(page).locator(".dgm-svg rect.c-frontend").evaluate((e) => getComputedStyle(e).fill);
      expect(fill).not.toBe("rgb(0, 0, 0)");
      const cyan = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--status-cyan)";
        document.body.appendChild(probe);
        const v = getComputedStyle(probe).color;
        probe.remove();
        return v;
      });
      expect(await arch(page).locator(".dgm-svg rect.c-frontend").evaluate((e) => getComputedStyle(e).stroke)).toBe(cyan);
      // The text form sits beside the picture, visually hidden.
      const text = arch(page).locator(".dgm-text");
      await expect(text).toContainText("Web → API (HTTPS)");
      expect((await text.boundingBox())!.width).toBeLessThanOrEqual(1);
      await expect(arch(page).locator(".dgm-svg svg")).toBeVisible();
    });
  }
});

test.describe("Wiki reader: a dataflow and a sequence Diagram", () => {
  const flow = (page: Page) => page.locator(".wiki-article figure.dgm-dataflow");
  const seq = (page: Page) => page.locator(".wiki-article figure.dgm-sequence");
  for (const scheme of ["dark", "light"] as const) {
    test(`${scheme}: drawn inline in reader tokens, views as buttons, the text form per kind`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(FLAVORS_REL)}`);
      await expect(page.locator(".wiki-article figure.dgm .dgm-svg svg")).toHaveCount(2);
      expect(await page.locator(".wiki-article iframe").count()).toBe(0);
      for (const fig of [flow(page), seq(page)]) {
        await expect(fig.locator(".dgm-svg svg")).toBeVisible();
        // The archify classes take the reader's tokens: a node box is filled, not default black.
        expect(await fig.locator(".dgm-svg rect.c-backend").first().evaluate((e) => getComputedStyle(e).fill)).not.toBe("rgb(0, 0, 0)");
        expect(await fig.locator(".dgm-svg rect.c-backend").first().evaluate((e) => getComputedStyle(e).stroke)).toBe(await token(page, "--status-success"));
      }
      await expect(flow(page).locator(".dgm-views button")).toHaveText(["All", "Intake", "Reports"]);
      await expect(seq(page).locator(".dgm-views button")).toHaveText(["All", "Check", "Store"]);
      const sections = (fig: ReturnType<typeof flow>) =>
        fig.locator(".dgm-text").evaluate((t) => Array.from(t.querySelectorAll(".dgm-text-h")).map((h) => [h.textContent, Array.from(h.nextElementSibling!.querySelectorAll("li")).map((li) => li.textContent)]));
      expect(await sections(flow(page))).toEqual([
        ["Intake", ["Shop"]],
        ["Queue", ["Order queue"]],
        ["Store", ["Warehouse"]],
        ["Read", ["Reports"]],
        ["Flows", ["Shop → Order queue (order)", "Order queue → Warehouse (rows, PII)", "Warehouse → Reports (daily totals)"]],
        ["Views", ["Intake: Orders enter through the queue."]],
      ]);
      expect(await sections(seq(page))).toEqual([
        ["Participants", ["Web — browser", "Order API", "Orders DB"]],
        ["Check", ["Web → Order API (POST /orders)", "Order API → Web (400 if invalid)"]],
        ["Store", ["Order API → Orders DB (INSERT order) — one transaction", "Orders DB → Order API (id)"]],
        ["Messages", ["Order API → Web (201 Created)"]],
        ["Views", ["Check: The API rejects a bad order before it stores anything."]],
      ]);
    });
  }

  test("a view dims the participants and messages outside its focus in archify's own drawing", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(FLAVORS_REL)}`);
    await seq(page).locator(".dgm-views button", { hasText: "Store" }).click();
    const dims = await dimmed(page, seq(page));
    expect(dims).toContain("web");
    expect(dims).not.toContain("api");
    expect(dims).not.toContain("db");
    expect(dims).toContain("api>web");
    expect(dims).not.toContain("api>db");
    await flow(page).locator(".dgm-views button", { hasText: "Intake" }).click();
    const flowDims = await dimmed(page, flow(page));
    expect(flowDims).toEqual(expect.arrayContaining(["warehouse", "report"]));
    expect(flowDims).not.toContain("shop");
    await expect(flow(page).locator(".dgm-note:not([hidden])")).toHaveText("Orders enter through the queue.");
  });
});

/** WCAG contrast of every label against what is drawn behind it: the last
 *  rect of its group (a node box or an edge-label mask), else the figure. */
async function labelContrast(page: Page): Promise<{ text: string; ratio: number }[]> {
  return page.locator(".wiki-article figure.dgm").first().evaluate((fig) => {
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (css: string): number[] => {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = "#000";
      probe.fillStyle = css;
      probe.fillRect(0, 0, 1, 1);
      const d = probe.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const over = (fg: number[], bg: number[]) => [0, 1, 2].map((i) => fg[i]! * fg[3]! + bg[i]! * (1 - fg[3]!)).concat(1);
    const lum = (c: number[]) => {
      const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const panel = over(rgba(getComputedStyle(fig).backgroundColor), [255, 255, 255, 1]);
    return Array.from(fig.querySelectorAll(".dgm-svg text")).map((t) => {
      const rect = Array.from(t.closest("g")?.querySelectorAll(":scope > rect") ?? []).pop();
      const bg = rect ? over(rgba(getComputedStyle(rect).fill), panel) : panel;
      const [hi, lo] = [lum(over(rgba(getComputedStyle(t).fill), bg)), lum(bg)].sort((a, b) => b - a);
      return { text: t.textContent ?? "", ratio: Math.round(((hi! + 0.05) / (lo! + 0.05)) * 100) / 100 };
    });
  });
}

test.describe("Wiki reader: a hostile Diagram cannot break out of the picture", () => {
  test("no injected element, no on* handler, no glossary mark, no flag set", async ({ page }) => {
    const pwn: unknown[] = [];
    await page.exposeFunction("__dgmReport", (v: unknown) => pwn.push(v));
    await page.addInitScript(() => {
      Object.defineProperty(window, "__dgmPwn", { set: (v) => (window as unknown as { __dgmReport: (v: unknown) => void }).__dgmReport(v), configurable: true });
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(HOSTILE_REL)}`);
    await expect(page.locator(".wiki-article figure.dgm")).toHaveCount(1);
    await page.waitForTimeout(300); // let any injected onerror fire
    const fig = page.locator(".wiki-article figure.dgm");
    // The sanitizer keeps the one benign node; nothing hostile reaches the DOM.
    expect(await fig.locator("img, script").count()).toBe(0);
    expect(await fig.locator(".gl-mark, .gl-term").count()).toBe(0);
    // No on* attribute anywhere in the picture.
    const onAttrs = await fig.locator(".dgm-svg").evaluate((el) =>
      Array.from(el.querySelectorAll("*")).flatMap((n) => Array.from(n.attributes).map((a) => a.name)).filter((n) => n.toLowerCase().startsWith("on")),
    );
    expect(onAttrs).toEqual([]);
    expect(pwn).toEqual([]);
  });
});

/** A reader token resolved on a body probe, as the browser computes it. */
const token = (page: Page, name: string) =>
  page.evaluate((n) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${n})`;
    document.body.appendChild(probe);
    const v = getComputedStyle(probe).color;
    probe.remove();
    return v;
  }, name);

/** The first picture's box: its size, whether it scrolls and is a tab stop, and its labels' heights. */
const pictureBox = (page: Page) =>
  page.locator(".wiki-article figure.dgm .dgm-svg").first().evaluate((box: HTMLElement) => {
    const svg = box.querySelector("svg")!.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    const texts = Array.from(box.querySelectorAll("text")).map((t) => {
      const r = t.getBoundingClientRect();
      return { text: t.textContent ?? "", h: r.height, cut: r.left < b.left - 0.5 || r.right > b.right + 0.5 };
    });
    return {
      svgW: svg.width,
      svgH: svg.height,
      clientW: box.clientWidth,
      scrollW: box.scrollWidth,
      minHeight: Math.min(...texts.map((t) => t.h)),
      cut: texts.filter((t) => t.cut).map((t) => t.text),
      // A classic scrollbar takes layout height; an overlay one (no cue) takes none.
      scrollbar: box.offsetHeight - box.clientHeight,
      role: box.getAttribute("role"),
      name: box.getAttribute("aria-label") ?? "",
      tabindex: box.getAttribute("tabindex"),
      tabIndex: box.tabIndex,
      pageScroll: document.scrollingElement!.scrollWidth - document.scrollingElement!.clientWidth,
    };
  });

/** The focused picture's outline is the reader's own (2 px solid accent), which
 *  the browser default (`auto`, 1 px) does not match. */
async function expectFocusRing(page: Page, box: ReturnType<Page["locator"]>): Promise<void> {
  const ring = await box.evaluate((el) => {
    const s = getComputedStyle(el);
    return { style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor, offset: s.outlineOffset };
  });
  expect(ring).toEqual({ style: "solid", width: "2px", color: await token(page, "--accent-light"), offset: "2px" });
}
