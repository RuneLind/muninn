/**
 * What you're following (plan `muninn-wiki-theme-map`, P2): the start view's
 * card and the rail's folds over a `themes` map.
 *
 * The rendering rules are unit-tested (`wiki-work-card.test.ts`,
 * `wiki-effort-rail.test.ts`); what only a real page holds:
 *  1. A wiki whose `.work-map.json` is a themes map shows "What you're
 *     following" in What's new's slot, and asks for no digest.
 *  2. The card: Worth a look with a drift item's runner count, a Connected row
 *     `A ↔ B: why` in a closed fold, the moving themes, Fading (closed) and Life
 *     with a weekly strip per theme, the coverage line, and ✓ dismissing an
 *     item through a reload.
 *  3. The rail folds Activity by theme: a `rising` and a `new` theme start
 *     open, a `steady` and a `fading` one start closed.
 *  4. Focus on a theme name, in its lane or in Connected (the same
 *     `data-effort-link` more than once), stays on that link through a ↻ poll
 *     repaint, also on a theme's second Connected row; moved into a shut lane
 *     it parks on the heading and the next paint retries.
 *  5. The rail's fold says theme and Worth a look, not effort and Needs you,
 *     and View options says «group by theme», also with the fold turned off.
 *  6. The themes' pictures: where they stand at a desktop's width and a
 *     phone's, that nothing reaches past the card at four widths, and that an
 *     answer which gives room back leaves what the reader uses in its place on
 *     the screen (the focus, the middle, the page's end, a selection, a press).
 *
 * One muninn on its own port over two temp wikis whose `.wiki-reader.json`
 * declares `workMap: {"kind": "themes"}` and whose map is seeded, not run.
 * `SCHEDULER_ENABLED=false` keeps the loop off. Synthetic names only; no model
 * calls; the only writes are the reader's localStorage.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { stubBootLine } from "./wiki-work-card-fixture.ts";

// The Your work card asks for its boot line; answered with a fixed payload so no spec runs git here or reaches GitHub.
test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const PORT = e2ePort("wiki-theme-card");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const WIKI = "e2e-theme-card";
const HOUR = 3_600_000;
const NOW = Date.now();

/** relPath, title, hours since its last change. */
const PAGES: [string, string, number][] = [
  ["sources/rise-one.mdx", "Rise source one", 1],
  ["sources/rise-two.mdx", "Rise source two", 30],
  ["sources/new-one.mdx", "New source one", 2],
  ["sources/steady-one.mdx", "Steady source one", 3],
  ["sources/fade-one.mdx", "Fade source one", 4],
  ["life/sources/life-one.mdx", "Life source one", 5],
  ["concepts/Hub Kite.md", "Hub Kite", 24 * 40],
  ["concepts/Hub Lark.md", "Hub Lark", 24 * 40],
];

const week = (w: string, start: string, count: number, partial = false) => ({ week: w, start, count, ...(partial ? { partial } : {}) });
const WEEKLY = [week("2026-W41", "2026-10-05", 1, true), week("2026-W42", "2026-10-12", 0), week("2026-W43", "2026-10-19", 2), week("2026-W44", "2026-10-26", 3)];

function theme(id: string, name: string, state: string, pages: string[], extra: Record<string, unknown> = {}) {
  return {
    id, name, oneLine: `About ${name}.`, state, domain: "ai",
    pages: pages.map((p) => ({ id: p, role: "source" })),
    hubs: ["concepts/Hub Kite.md"], readFirst: [pages[0]], takeaway: "", disagreement: "", confidence: 0.8,
    related: [], weekly: WEEKLY, trend: { recent: 3, earlier: 1 }, ...extra,
  };
}

function mapJson(runAtMs: number): string {
  return JSON.stringify({
    version: 1, kind: "themes", wiki: WIKI, runAtMs, model: "test-model",
    coverage: { activeSources: 6, hubs: 2, driftHubs: 1, placed: 6, digestChars: 1000, windowDays: 28, warnings: [] },
    summary: "Mostly ⟦sources/rise-one.mdx⟧ this month.",
    needsYou: [
      { title: "Hub Kite is behind", kind: "drift", why: "Seven sources arrived since its update.", action: "Refresh Hub Kite.", pages: ["sources/rise-one.mdx"], effort: "rise", hubs: ["concepts/Hub Kite.md"], count: 7 },
      { title: "Instrumentation recommendations missing on fade's cost", kind: "gap", why: "", action: "", pages: ["sources/fade-one.mdx"], effort: "fade", hubs: [], count: 1 },
    ],
    themes: [{ name: "AI & tech", efforts: ["rise", "fresh", "steady", "fade"] }, { name: "Life", efforts: ["life"] }],
    efforts: [
      theme("rise", "Rising kites", "rising", ["sources/rise-one.mdx", "sources/rise-two.mdx"], { related: [{ id: "steady", why: "Both fly on Hub Kite." }], takeaway: "Kites rise on ⟦sources/rise-one.mdx⟧.", disagreement: "Some say they fall." }),
      theme("fresh", "Fresh larks", "new", ["sources/new-one.mdx"], { hubs: ["concepts/Hub Lark.md"] }),
      theme("steady", "Steady winds", "steady", ["sources/steady-one.mdx"], { related: [{ id: "rise", why: "The other end." }] }),
      theme("fade", "Fading tides", "fading", ["sources/fade-one.mdx"]),
      theme("life", "Morning walks", "steady", ["life/sources/life-one.mdx"], { domain: "life" }),
    ],
    retired: [], loose: [],
  });
}

/** A second wiki: themes of which most have a video with a slide. */
const PICTURED = "e2e-theme-card-pictures";
const videoOf = (n: number) => `kitevideo0${n}`;
/** Longer than a phone's line, with nowhere to break. */
const LONG = "Kiteflyingassociationsofnorthernharboursandsouthernislands";
/** Themes in the card's order, each with its video's number; theme 4 has none. */
const FLOCKS = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: `k${n}`, name: `${n === 5 ? LONG : "Kites"} of harbour number ${n}`, video: n === 4 ? null : n }));

function picturedMap(runAtMs: number): string {
  const efforts = FLOCKS.map(({ id, name }, i) =>
    theme(id, name, i === 6 ? "fading" : "steady", [`sources/${id}.mdx`], {
      oneLine: `What the people at harbour ${i + 1} found when they flew kites on every day of a windy month.`,
      trend: { recent: 9 - i, earlier: 1 }, domain: i === 7 ? "life" : "ai", related: i ? [{ id: "k1", why: "Both harbours have wind." }] : [],
    }),
  );
  return JSON.stringify({ ...JSON.parse(mapJson(runAtMs)), wiki: PICTURED, summary: "Kites.", efforts, themes: [{ name: "AI & tech", efforts: efforts.slice(0, 7).map((e) => e.id) }, { name: "Life", efforts: ["k8"] }], needsYou: [
    { title: "Kites of harbour one have no hub page", kind: "gap", why: "Nine sources name them.", action: "Write one.", pages: ["sources/k1.mdx"], effort: "k1", hubs: [], count: 9 },
    { title: `${LONG} is behind`, kind: "drift", why: "Seven sources arrived.", action: "", pages: [], effort: "k2", hubs: ["concepts/Hub Kite.md"], count: 7 },
  ] });
}

let root = "";
let pictured = "";
let home = "";
let server: ChildProcess | undefined;

test.beforeAll(async ({ browser }) => {
  home = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${WIKI}-home-`));
  pictured = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${PICTURED}-`));
  await writeFile(path.join(pictured, ".wiki-reader.json"), JSON.stringify({ workMap: { kind: "themes" } }), "utf8");
  const slide = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  for (const { id, name, video } of FLOCKS) {
    await mkdir(path.join(pictured, "sources"), { recursive: true });
    await writeFile(path.join(pictured, "sources", `${id}.mdx`), ["---", `title: Source on ${name}`, "type: source", "created: 2026-10-20", ...(video ? [`url: https://www.youtube.com/watch?v=${videoOf(video)}`] : []), "---", "", "Body.", ""].join("\n"), "utf8");
    if (!video) continue;
    const frames = path.join(home, ".muninn", "frames", "youtube", videoOf(video));
    await mkdir(frames, { recursive: true });
    await slide.setContent(`<body style="background:#123;color:#fff;font:80px sans-serif">Kite slide ${video}</body>`);
    const { byteLength } = await slide.screenshot({ path: path.join(frames, "30.jpg"), type: "jpeg" });
    await writeFile(path.join(frames, "text.json"), JSON.stringify({ v: 1, slides: { 30: { bytes: byteLength, lines: [["Kite slide with words", 10, 10, 600, 90]] } } }), "utf8");
  }
  await slide.close();
  await writeFile(path.join(pictured, ".work-map.json"), picturedMap(NOW - HOUR / 2), "utf8");
  root = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${WIKI}-`));
  await writeFile(
    path.join(root, ".wiki-reader.json"),
    JSON.stringify({ workMap: { kind: "themes" }, activity: { agePenalty: 0, hubPenalty: 0, planBoost: 0, rows: 12 } }),
    "utf8",
  );
  for (const [rel, title, hours] of PAGES) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, ["---", `title: ${title}`, "type: source", "created: 2025-01-01", "---", "", `Body of ${title}.`, ""].join("\n"), "utf8");
    const stamp = new Date(NOW - hours * HOUR);
    await utimes(abs, stamp, stamp);
  }
  await writeFile(path.join(root, ".work-map.json"), mapJson(NOW - HOUR / 2), "utf8");
  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      HOME: home,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WORK_MAP_WIKIS: "",
      WIKI_DIR: "",
      WIKI_EXTRA: `${WIKI}=${root},${PICTURED}=${pictured}`,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${WIKI}`);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  for (const dir of [root, pictured, home]) if (dir) await rm(dir, { recursive: true, force: true });
});

async function openStart(page: Page): Promise<string[]> {
  const digests: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/wiki/digest") digests.push(r.url());
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
  await expect(page.locator(".wiki-start")).toBeVisible();
  return digests;
}

test("the start view shows What you're following over a themes map, not What's new", async ({ page }) => {
  const digests = await openStart(page);
  const card = page.locator("#wikiWorkCard");
  await expect(card).toBeVisible();
  await expect(card.locator(".wiki-wn-title")).toHaveText("What you’re following");
  await expect(page.locator("#wikiWhatsNew")).toBeHidden();

  // Worth a look: the drift item carries the runner's count and its hub chip.
  await expect(card.locator(".wiki-wm-section-title")).toHaveText(["Moving most", "Worth a look"]);
  const drift = card.locator('.wiki-wm-need[data-wm-need="0"]');
  await expect(drift.locator(".wiki-wm-need-count")).toHaveText("7 new since update");
  const hub = drift.locator('.wiki-wm-hub a[data-relpath="concepts/Hub Kite.md"]');
  await expect(hub).toBeHidden();
  await drift.getByRole("button", { name: "Hub Kite is behind", expanded: false }).click();
  await expect(drift.getByRole("button", { name: "Hub Kite is behind", expanded: true })).toBeFocused();
  await expect(hub).toHaveText("Hub Kite");
  await expect(drift).toContainText("Seven sources arrived since its update.");

  // An item is one line; on a phone its title has a line of its own, the card's whole width. No word breaks across lines.
  const headsAt = async (width: number) => (await page.setViewportSize({ width, height: 900 }),  card.locator(".wiki-wm-need-head").evaluateAll((els) =>
    els.map((head) => {
      const title = head.querySelector(".wiki-wm-need-title")!;
      const box = title.getBoundingClientRect();
      const texts = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
      const broken: string[] = [];
      for (let n = texts.nextNode() as Text | null; n; n = texts.nextNode() as Text | null)
        for (const m of n.data.matchAll(/\S+/g)) {
          const r = document.createRange();
          r.setStart(n, m.index);
          r.setEnd(n, m.index + m[0].length);
          if (new Set([...r.getClientRects()].map((c) => Math.round(c.top))).size > 1) broken.push(m[0]);
        }
      const others = [...head.children].filter((c) => c !== title).map((c) => c.getBoundingClientRect().bottom);
      return { broken, whole: Math.round(head.getBoundingClientRect().width - box.width), below: box.top >= Math.max(...others) - 0.5 };
    }),
  ));
  expect(await headsAt(390)).toEqual([{ broken: [], whole: 0, below: true }, { broken: [], whole: 0, below: true }]);
  expect(await headsAt(1400)).toEqual([{ broken: [], whole: expect.any(Number), below: false }, { broken: [], whole: expect.any(Number), below: false }]);

  // Connected: one row for the pair stored on both ends, A ↔ B: why.
  const conns = card.locator(".wiki-wm-conn");
  await expect(conns).toBeHidden();
  await card.getByText("Connected 1").click();
  await expect(conns).toHaveCount(1);
  await expect(conns.first()).toHaveText("Rising kites ↔ Steady winds: Both fly on Hub Kite.");

  // The themes that move, then Fading closed, Life open, and Connected, which was opened above.
  expect(await card.locator(".wiki-th-lead > li").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.effortId))).toEqual(["fresh", "rise", "steady"]);
  const lanes = await card.locator("details.wiki-wm-lane").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-wm-lane")}${(e as HTMLDetailsElement).open ? "+" : ""}`));
  expect(lanes).toEqual(["fading", "life+", "connected+"]);
  await expect(card.locator('[data-wm-lane="life"] .wiki-wm-lane-title')).toContainText("Life");
  await expect(card.locator('[data-wm-lane="life"] .wiki-wm-theme[data-effort-id="life"]')).toHaveCount(1);
  // A weekly strip per theme, four bars each, the partial week marked.
  await expect(card.locator(".wiki-wm-theme")).toHaveCount(5);
  await expect(card.locator(".wiki-wm-theme .wiki-wm-weeks")).toHaveCount(5);
  const rise = card.locator('.wiki-wm-theme[data-effort-id="rise"]');
  await expect(rise.locator(".wiki-wm-week")).toHaveCount(4);
  await expect(rise.locator(".wiki-wm-slot.partial")).toHaveCount(1);
  // «this week so far» only while W44 holds the map's run (NOW).
  await expect(rise.locator(".wiki-wm-weeks")).toHaveAttribute("aria-label", /^6 sources over the last 4 weeks(, this week so far)?, 1 week may miss days$/);
  // The partial week (W41) is framed; the full empty week (W42) is not.
  const outline = (i: number) => rise.locator(".wiki-wm-slot").nth(i).evaluate((el) => { const cs = getComputedStyle(el); return `${cs.outlineStyle} ${cs.outlineWidth}`; });
  expect(await outline(0)).toBe("dotted 1px");
  expect(await outline(1)).toMatch(/^none /);
  // The bars have height: a busy week is taller than an empty one.
  const heights = await rise.locator(".wiki-wm-week").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(heights[3]!).toBeGreaterThan(heights[1]!);

  await expect(card.locator(".wiki-wm-coverage")).toHaveText("6 sources in 28 days · 2 hubs");

  // ✓ dismisses an item, and the dismissal lasts through a reload.
  await drift.locator(".wiki-wm-done").click();
  await expect(card.locator(".wiki-wm-need-count", { hasText: "7 new since update" })).toHaveCount(0);
  await expect(card.locator("#wikiWorkMapRestore")).toHaveText("1 done · show");
  await page.reload();
  await expect(page.locator("#wikiWorkCard .wiki-wn-title")).toHaveText("What you’re following");
  await expect(page.locator("#wikiWorkCard #wikiWorkMapRestore")).toHaveText("1 done · show");

  await page.waitForTimeout(500);
  expect(digests).toEqual([]);
});

const themeOf = (page: Page, n: number) => page.locator(`#wikiWorkCard .wiki-wm-theme[data-effort-id="k${n}"]`);
const nameOf = (page: Page, n: number) => themeOf(page, n).getByRole("link", { name: `Kites of harbour number ${n}`, exact: true });
const wrapOf = (page: Page) => page.locator("#articleWrap");
const boxOf = async (of: ReturnType<Page["locator"]>) => {
  const { x, y, width, height } = (await of.boundingBox())!;
  return { left: x, top: y, right: x + width, bottom: y + height, width };
};

test("the first theme that moves has a large picture beside its text, the next two have theirs on top, the rest a small one beside the name", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${PICTURED}`);
  const card = page.locator("#wikiWorkCard");
  await expect(card.locator(".wiki-th-pic img")).toHaveCount(7);
  await expect(nameOf(page, 1).locator("img")).toHaveAttribute("src", /\/youtube\/kitevideo01\/30\.jpg$/);
  await expect.poll(() => nameOf(page, 1).locator("img").evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(1280);
  const of = async (n: number) => ({ item: await boxOf(themeOf(page, n)), pic: await boxOf(themeOf(page, n).locator(".wiki-th-pic")), line: await boxOf(themeOf(page, n).locator(".wiki-wm-oneline")), meta: await boxOf(themeOf(page, n).locator(".wiki-th-meta")) });
  const [first, second, third, fifth, sixth] = [await of(1), await of(2), await of(3), await of(5), await of(6)];
  expect(first.pic.width).toBeGreaterThan(first.item.width / 2);
  expect(first.line.left).toBeGreaterThan(first.pic.right);
  expect(second.pic.width).toBeCloseTo(second.item.width, 0);
  expect(second.line.top).toBeGreaterThan(second.pic.bottom);
  expect([third.item.top, third.item.left > second.item.right]).toEqual([second.item.top, true]);
  // The fourth has no picture, and its words have its whole width.
  const fourth = await boxOf(themeOf(page, 4));
  await expect(themeOf(page, 4).locator(".wiki-th-pic")).toBeHidden();
  expect([(await boxOf(themeOf(page, 4).locator(".wiki-wm-oneline"))).width, fifth.item.top]).toEqual([fourth.width, fourth.top]);
  for (const small of [fifth, sixth]) {
    expect(small.pic.width).toBe(120);
    expect(small.meta.left).toBeGreaterThan(small.pic.right);
    expect(small.line.top).toBeGreaterThan(small.pic.bottom);
    expect(small.line.width).toBeCloseTo(small.item.width, 0);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const [one, two, six] = [await of(1), await of(2), await of(6)];
  expect(one.pic.width).toBeCloseTo(one.item.width, 0);
  expect(one.line.top).toBeGreaterThan(one.pic.bottom);
  for (const small of [two, six]) {
    expect(small.pic.width).toBe(120);
    expect(small.meta.left).toBeGreaterThan(small.pic.right);
    expect(small.line.width).toBeCloseTo(small.item.width, 0);
  }

  // The picture leads where the name does.
  await nameOf(page, 2).locator("img").click();
  await expect(page.locator('#wikiEffortPage[data-effort="k2"]')).toBeVisible();
});

test("nothing on the card reaches past its edge or scrolls sideways, with every fold open", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${PICTURED}`);
  await expect(page.locator("#wikiWorkCard .wiki-th-pic img")).toHaveCount(7);
  for (const shut of await page.locator("#wikiWorkCard .wiki-th-open").all()) await shut.click();
  await page.locator("#wikiWorkCard details").evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
  for (const width of [390, 700, 1024, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    const past = await page.locator("#wikiWorkCard").evaluate((card) => {
      const cs = getComputedStyle(card);
      const right = card.getBoundingClientRect().right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
      const wrap = document.getElementById("articleWrap")!;
      return {
        out: [...card.querySelectorAll(".wiki-th, .wiki-th *")].filter((el) => el.checkVisibility() && el.getBoundingClientRect().right > right + 0.5).map((el) => el.className || el.tagName),
        sideways: [wrap.scrollWidth - wrap.clientWidth, document.documentElement.scrollWidth - innerWidth],
      };
    });
    expect(past, `at ${width}`).toEqual({ out: [], sideways: [0, 0] });
  }
});

/** The card with its pictures' answer held until `land`, which gives none, so every theme gives its room back. */
async function openBeforePictures(page: Page): Promise<{ land: () => Promise<void> }> {
  let come = () => {};
  const held = new Promise<void>((done) => (come = done));
  await page.route("**/api/wiki/theme-facts**", async (route) => {
    await held;
    await route.fulfill({ json: { pictures: Object.fromEntries(FLOCKS.map((f) => [f.id, null])) } });
  });
  await page.setViewportSize({ width: 1400, height: 700 });
  await page.goto(`${BASE}/wiki?wiki=${PICTURED}`);
  const rooms = page.locator("#wikiWorkCard .wiki-th-pictured");
  await expect(rooms).toHaveCount(FLOCKS.length);
  return { land: async () => (come(), await expect(rooms).toHaveCount(0)) };
}
const topOf = async (of: ReturnType<Page["locator"]>) => (await of.boundingBox())!.y;

test("room that is given back leaves the focused name where it is", async ({ page }) => {
  const { land } = await openBeforePictures(page);
  await nameOf(page, 6).focus();
  const before = await topOf(nameOf(page, 6));
  await land();
  expect(Math.abs((await topOf(nameOf(page, 6))) - before)).toBeLessThan(1.01);
  await expect(nameOf(page, 6)).toBeFocused();
});

test("it leaves a reader in the middle of the card, and one at the page's end, where they are", async ({ page }) => {
  for (const [part, to] of [[".wiki-wm-needs", "middle"], [".wiki-wm-coverage", "end"]] as const) {
    const { land } = await openBeforePictures(page);
    // As in Safari, which keeps nothing in place by itself.
    await page.addStyleTag({ content: "#articleWrap { overflow-anchor: none; }" });
    const seen = page.locator(`#wikiWorkCard ${part}`);
    await seen.evaluate((el, end) => {
      const wrap = document.getElementById("articleWrap")!;
      wrap.scrollTop = end ? wrap.scrollHeight : wrap.scrollTop + el.getBoundingClientRect().top - wrap.getBoundingClientRect().top - 5;
    }, to === "end");
    const last = to === "end" ? page.locator(".wiki-start > *").last() : seen;
    const before = await topOf(last);
    expect(await wrapOf(page).evaluate((w) => w.scrollTop)).toBeGreaterThan(50);
    await land();
    expect(Math.abs((await topOf(last)) - before), to).toBeLessThan(1.01);
    await page.unroute("**/api/wiki/theme-facts**");
  }
});

test("it leaves selected words selected and in their place", async ({ page }) => {
  const { land } = await openBeforePictures(page);
  const line = themeOf(page, 5).locator(".wiki-wm-oneline");
  await line.scrollIntoViewIfNeeded();
  await line.selectText();
  const selected = () => page.evaluate(() => getSelection()!.toString());
  const [words, before] = [await selected(), await topOf(line)];
  expect(words).toContain("harbour 5");
  await land();
  expect(await selected()).toBe(words);
  expect(Math.abs((await topOf(line)) - before)).toBeLessThan(1.01);
});

test("a press on a name that began before the answer opens the theme", async ({ page }) => {
  const { land } = await openBeforePictures(page);
  // As in Safari, where a press gives a link no focus.
  await page.evaluate(() => addEventListener("mousedown", (e) => e.preventDefault()));
  const words = themeOf(page, 6).locator(".wiki-wm-effort-name");
  await words.scrollIntoViewIfNeeded();
  const box = (await words.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 8);
  await page.mouse.down();
  await land();
  await page.mouse.up();
  await expect(page.locator('#wikiEffortPage[data-effort="k6"]')).toBeVisible();
});

test("an item opens and closes from the keyboard, and ticking it off leaves the focus on the card", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${PICTURED}`);
  const item = page.locator('#wikiWorkCard .wiki-wm-need[data-wm-need="0"]');
  const title = item.getByRole("button", { name: "Kites of harbour one have no hub page" });
  await title.focus();
  await page.keyboard.press("Enter");
  await expect(title).toHaveAttribute("aria-expanded", "true");
  await expect(item.getByText("Nine sources name them.")).toBeVisible();
  await page.keyboard.press("Space");
  await expect(title).toHaveAttribute("aria-expanded", "false");
  await expect(item.getByText("Nine sources name them.")).toBeHidden();
  await expect(title).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(item.getByRole("button", { name: "Mark done" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#wikiWorkMapRestore")).toBeVisible();
  expect(await page.evaluate(() => document.activeElement!.closest("#wikiWorkCard") !== null)).toBe(true);
});
