/**
 * Effort line PR 2 (D5 and D7 in mimir `plans/muninn-wiki-effort-line-and-page-chain`),
 * on a synthetic `no` wiki:
 *
 *  - D5, the `<PageChain>` path: a chain of four with mixed `plan_status`, each
 *    dot the series bar's token for its state (resolved on a body probe), the
 *    open page marked «denne siden», «siden er nr. K av N · neste: …» without
 *    the date, the last page, a page carrying the block outside it, a link to a
 *    missing page grey with no link, and a repaint when the listing refreshes
 *    after the article (a series write's forced refetch, `repaintHeadCard`).
 *  - D7, «Hva som er bestemt»: shown in Overview, hidden in All.
 *
 * SPAWN ENV: `e2eEnv()` blanks the platform tokens and the instance-profile
 * flags; the server reads only the throwaway root below.
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { SETTLED_CREATED_LINE, settleWikiMtimes } from "./settled-wiki.ts";

const PORT = e2ePort("wiki-page-chain");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-pc-no";

const CHAIN = [
  '<PageChain title="Turen, eldst først">',
  "",
  "1. [[plans/p1|Kartet, 22.09]]",
  "2. [[plans/p2|Ruta, 29.09]]",
  "3. [Teltet, 02.10](p3.mdx)", // relative to the page, as the graph reads it
  "4. [[plans/p4|Hjemturen, 13.10]]",
  "",
  "</PageChain>",
  "",
];
const plan = (title: string, extra: string[], body: string[] = CHAIN) =>
  ["---", `title: ${title}`, "type: plan", SETTLED_CREATED_LINE, ...extra, "---", "", `${title} er en side i en syntetisk prøve.`, "", ...body].join("\n");

const DECISIONS = [
  "<StatusRows>",
  "",
  "- **Status:** i gang",
  "",
  "</StatusRows>",
  "",
  "<DecisionLog>",
  "",
  ...[1, 2, 3, 4, 5, 6].map((n) => `- **D${n}** — Valg nummer ${n} er tatt. Mer om det. Ola, 0${n}.10.`),
  "- **D7** — ~~Teltet skal stå i skogen.~~ Snudd i runde 2: Teltet skal stå ved vannet, ikke i skogen. Fag, 07.10 (runde 2).",
  "",
  "</DecisionLog>",
  "",
];

const PAGES: Record<string, string> = {
  "plans/p1.mdx": plan("Kartet", ["series: tur", "series_label: Turen", "plan_status: shipped"]),
  "plans/p2.mdx": plan("Ruta", ["series: tur", "plan_status: in-flight"]),
  "plans/p3.mdx": plan("Teltet", ["series: tur", "plan_status: blocked"]),
  "plans/p4.mdx": plan("Hjemturen", ["series: tur"]),
  // Carries the block but is not in it, with three items more: a link to a page
  // that does not exist, a link out of the wiki, and an item with text and two links.
  "plans/utenfor.mdx": plan("Utenfor", ["plan_status: proposed"], [
    ...CHAIN.slice(0, 6),
    "5. [[plans/borte|Borte, 20.10]]",
    "6. [Kartboka, 21.10](https://kart.example/bok)",
    "7. Se [[plans/p1|Kartet]] og [kartboka](https://kart.example/bok)",
    ...CHAIN.slice(6),
  ]),
  "plans/beslutninger.mdx": plan("Beslutninger", ["plan_status: in-flight"], DECISIONS),
};

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-pc-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ language: "no" }), "utf8");
  for (const [rel, text] of Object.entries(PAGES)) await writeFile(path.join(root, rel), text, "utf8");
  await settleWikiMtimes(root);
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
    detached: true,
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
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      /* gone */
    }
  }
  if (root) await rm(root, { recursive: true, force: true });
});

async function open(page: Page, rel: string, lens: "all" | "overview" = "all"): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}&lens=${lens}`);
  await expect(page.locator(".wiki-article")).toBeVisible();
}

const chain = (page: Page) => page.locator(".wiki-article section.page-chain");
const stops = (page: Page) => chain(page).locator(".pc-stop");

/** A token's colour as the page resolves it, on a body probe. */
async function token(page: Page, name: string): Promise<string> {
  return page.evaluate((n) => {
    const probe = document.createElement("span");
    probe.style.background = `var(${n})`;
    document.querySelector(".wiki-article")!.append(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  }, name);
}
const dotColour = (page: Page, i: number) => stops(page).nth(i).locator(".pc-dot").evaluate((el) => getComputedStyle(el).backgroundColor);

test.describe("<PageChain>: the path (D5)", () => {
  test("a chain of four: dots by plan_status in the series bar's tokens, the open page marked, «nr. K av N · neste» without the date", async ({ page }) => {
    await open(page, "plans/p2.mdx");
    await expect(chain(page).locator(".pc-head")).toHaveText("siden er nr. 2 av 4 · neste: Teltet");
    await expect(chain(page).locator(".pc-title")).toHaveText("Turen, eldst først");
    // The list it was painted from is hidden; the path stands in its place.
    await expect(chain(page).locator("ol.pc-list")).toBeHidden();
    await expect(stops(page)).toHaveCount(4);
    await expect(stops(page).locator(".pc-label")).toHaveText(["Kartet", "Ruta", "Teltet", "Hjemturen"]);
    await expect(stops(page).locator(".pc-date")).toHaveText(["22.09", "29.09", "02.10", "13.10"]);
    expect(await dotColour(page, 0)).toBe(await token(page, "--status-success"));
    expect(await dotColour(page, 1)).toBe(await token(page, "--accent"));
    expect(await dotColour(page, 2)).toBe(await token(page, "--status-warning"));
    expect(await dotColour(page, 3)).toBe(await token(page, "--text-muted"));
    // Only the dot takes the colour: no rail rule for a state class tints the stop (`.plan-shipped` does).
    for (let i = 0; i < 4; i++) expect(await stops(page).nth(i).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    // The open page: marked, no link to itself. The `[label](path)` item is a link like the wikilinks.
    await expect(stops(page).nth(1)).toHaveClass(/\bhere\b/);
    await expect(stops(page).nth(1).locator(".pc-here")).toHaveText("denne siden");
    await expect(stops(page).nth(1).locator("a")).toHaveCount(0);
    await expect(stops(page).nth(2).locator("a.pc-label")).toHaveAttribute("data-relpath", "plans/p3.mdx");
    // A stop's link opens its page.
    await stops(page).nth(2).locator("a.pc-label").click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Teltet");
    await expect(chain(page).locator(".pc-head")).toHaveText("siden er nr. 3 av 4 · neste: Hjemturen");
  });

  test("the last page reads «nr. 4 av 4»", async ({ page }) => {
    await open(page, "plans/p4.mdx");
    await expect(chain(page).locator(".pc-head")).toHaveText("nr. 4 av 4");
    await expect(stops(page).nth(3)).toHaveClass(/\bhere\b/);
  });

  test("a page carrying the block outside it reads «N sider»; a link to a missing page is a grey dot with no link", async ({ page }) => {
    await open(page, "plans/utenfor.mdx");
    await expect(chain(page).locator(".pc-head")).toHaveText("7 sider");
    await expect(chain(page).locator(".pc-stop.here")).toHaveCount(0);
    const missing = stops(page).nth(4);
    await expect(missing).toHaveClass(/\bpc-missing\b/);
    await expect(missing.locator(".pc-label")).toHaveText("Borte");
    await expect(missing.locator("a")).toHaveCount(0);
    expect(await dotColour(page, 4)).toBe(await token(page, "--text-muted"));
  });

  test("at 390 px the path turns vertical: each date under its dot's bottom, beside it; the connector unbroken and readable on the dark panel", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent("plans/p2.mdx")}&lens=all`);
    await expect(stops(page)).toHaveCount(4);
    const geo = await chain(page).evaluate((sec) =>
      Array.from(sec.querySelectorAll(".pc-stop"), (s) => {
        const r = s.getBoundingClientRect();
        const dot = s.querySelector(".pc-dot")!.getBoundingClientRect();
        const date = s.querySelector(".pc-date")!.getBoundingClientRect();
        const b = getComputedStyle(s, "::before");
        const top = r.top + parseFloat(b.top);
        const x = r.left + parseFloat(b.left) + parseFloat(b.width) / 2;
        return { dot: { top: dot.top, bottom: dot.bottom, right: dot.right, x: (dot.left + dot.right) / 2 }, date: { top: date.top, left: date.left }, seg: { top, bottom: top + parseFloat(b.height), x } };
      }),
    );
    // Vertical: the stops stack.
    expect(geo[1]!.dot.top).toBeGreaterThan(geo[0]!.dot.bottom);
    for (const g of geo) {
      expect.soft(g.date.top).toBeGreaterThanOrEqual(g.dot.bottom - 0.5);
      expect.soft(g.date.left).toBeGreaterThanOrEqual(g.dot.right);
    }
    // Each label is as wide as its text, not the grid column: its underline
    // and click target end where the text does.
    const labels = await chain(page).evaluate((sec) =>
      Array.from(sec.querySelectorAll(".pc-stop > .pc-label"), (l) => {
        const range = document.createRange();
        range.selectNodeContents(l);
        return { label: l.textContent, box: l.getBoundingClientRect().width, text: range.getBoundingClientRect().width };
      }),
    );
    expect(labels).toHaveLength(4);
    for (const l of labels) expect.soft(l.box, `${l.label}: box ${l.box} px, text ${l.text} px`).toBeLessThanOrEqual(l.text + 1);
    // One line through the dots' centres: each segment starts where the last ended.
    for (const g of geo) expect.soft(Math.abs(g.seg.x - g.dot.x)).toBeLessThanOrEqual(1);
    for (let i = 1; i < geo.length; i++) expect.soft(Math.abs(geo[i]!.seg.top - geo[i - 1]!.seg.bottom)).toBeLessThanOrEqual(0.5);
    // ≥ 3:1 against the panel (WCAG 1.4.11, a graphic).
    const [line, panel] = await chain(page).evaluate((sec) => [
      getComputedStyle(sec.querySelector(".pc-stop")!, "::before").backgroundColor,
      getComputedStyle(sec).backgroundColor,
    ]);
    const lum = (c: string) => {
      const [r, g, b] = c.match(/[\d.]+/g)!.slice(0, 3).map((v) => {
        const x = Number(v) / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const [hi, lo] = [lum(line), lum(panel)].sort((a, b) => b - a);
    expect.soft((hi! + 0.05) / (lo! + 0.05)).toBeGreaterThanOrEqual(3);
  });

  test("at 390 px a link out is as wide as its text, and an item with text and links keeps every link clickable", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent("plans/utenfor.mdx")}&lens=all`);
    await expect(stops(page)).toHaveCount(7);
    const ext = stops(page).nth(5);
    await expect(ext).toHaveClass(/\bpc-ext\b/);
    await expect(ext.locator("a.pc-label")).toHaveText("Kartboka");
    await expect(ext.locator("a.pc-label")).toHaveAttribute("href", "https://kart.example/bok");
    const box = await ext.locator(".pc-label").evaluate((l) => {
      const range = document.createRange();
      range.selectNodeContents(l);
      return { box: l.getBoundingClientRect().width, text: range.getBoundingClientRect().width };
    });
    expect(box.box, `box ${box.box} px, text ${box.text} px`).toBeLessThanOrEqual(box.text + 1);
    const mixed = stops(page).nth(6);
    await expect(mixed).toHaveClass(/\bpc-text\b/);
    await expect(mixed.locator(".pc-label")).toHaveText("Se Kartet og kartboka");
    await expect(mixed.locator(".pc-label a[href]")).toHaveCount(2);
    // Each link is the element a click at its centre lands on.
    const hits = await mixed.locator(".pc-label a[href]").evaluateAll((as) =>
      as.map((a) => {
        const r = a.getBoundingClientRect();
        return { href: a.getAttribute("href"), hit: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === a };
      }),
    );
    expect(hits).toEqual([
      { href: "/wiki?wiki=e2e-pc-no&relPath=plans%2Fp1.mdx", hit: true },
      { href: "https://kart.example/bok", hit: true },
    ]);
    // The page link inside opens its page in place.
    await mixed.locator(".pc-label a.wiki-link").click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Kartet");
  });

  test("Overview shows the path too", async ({ page }) => {
    await open(page, "plans/p2.mdx", "overview");
    await expect(page.locator(".wiki-article.lens-overview")).toBeAttached();
    await expect(chain(page).locator(".pc-path")).toBeVisible();
  });

  test("the path repaints when the listing refreshes after the article (a series write's refetch)", async ({ page }) => {
    await open(page, "plans/p2.mdx");
    await expect(stops(page).nth(2)).toHaveClass(/\bpc-s-blocked\b/);
    // Another writer ships p3 on disk; the open article does not move.
    const p3 = path.join(root, "plans/p3.mdx");
    await writeFile(p3, (await readFile(p3, "utf8")).replace("plan_status: blocked", "plan_status: shipped"), "utf8");
    // The reader's own series write refetches the listing and repaints the head.
    await page.locator("[data-series-edit]").click();
    await page.locator('#wikiSeriesMenu [data-series-form="label"] [data-series-input]').fill("Turen videre");
    await page.locator('#wikiSeriesMenu [data-series-form="label"] button[type="submit"]').click();
    await expect(page.locator(".wiki-series-head .wiki-series-name")).toHaveText("Turen videre");
    await expect(stops(page).nth(2)).toHaveClass(/\bpc-s-shipped\b/);
    expect(await dotColour(page, 2)).toBe(await token(page, "--status-success"));
    await expect(chain(page).locator(".pc-path")).toHaveCount(1);
  });
});

test.describe("«Hva som er bestemt» (D7)", () => {
  const view = (page: Page) => page.locator(".wiki-article .dw-view");

  test("shows in Overview, five newest first and «Vis alle», a reversed item left out (D13); All hides it", async ({ page }) => {
    await open(page, "plans/beslutninger.mdx", "overview");
    await expect(view(page)).toBeVisible();
    await expect(view(page).locator(".dc-title")).toHaveText("Hva som er bestemt");
    await expect(view(page).locator(":scope > .dw-rows > .dw-row .dw-id")).toHaveText(["D6", "D5", "D4", "D3", "D2"]);
    await expect(view(page).locator(".dw-row").first().locator(".dw-text")).toHaveText("Valg nummer 6 er tatt.");
    await expect(view(page).locator(".dw-row").first().locator(".dw-when")).toHaveText("Ola, 06.10");
    // The reversed D7 is no row, shown or folded.
    await expect(view(page).locator('.dw-id [data-dc-ref="D7"]')).toHaveCount(0);
    const more = view(page).locator("details.dw-more");
    await expect(more.locator("summary")).toHaveText("Vis alle 6 gjeldende beslutninger");
    await expect(more.locator(".dw-row")).toBeHidden();
    await more.locator("summary").click();
    await expect(more.locator(".dw-row .dw-id")).toHaveText(["D1"]);
    // All hides it; back in Overview it shows again.
    await page.locator('button[data-lens="all"]').click();
    await expect(page.locator(".wiki-article.lens-all")).toBeAttached();
    await expect(view(page)).toBeHidden();
    await expect(page.locator(".wiki-article section.decision-log")).toBeVisible();
    await page.locator('button[data-lens="overview"]').click();
    await expect(view(page)).toBeVisible();
  });

  test("a page opened in All does not show it", async ({ page }) => {
    await open(page, "plans/beslutninger.mdx", "all");
    await expect(page.locator(".wiki-article.lens-all")).toBeAttached();
    await expect(view(page)).toBeAttached();
    await expect(view(page)).toBeHidden();
  });
});
