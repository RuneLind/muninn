/**
 * The theme page (plan `muninn-wiki-theme-map`, P3): `?effort=<id>` on a wiki
 * whose `.work-map.json` is a themes map.
 *
 * The rendering rules are unit-tested (`wiki-theme-page.test.ts`); what only a
 * real page holds:
 *  1. The theme holding the newest source the map places opens with In
 *     short, Read first, Where the sources disagree, every hub (more than the
 *     card's 4), its sources newest first, the weekly strip over every stored
 *     week and Worth a look with the drift item's runner count; the Connections
 *     pane lists every connected theme (more than the card's 6) and the Domain
 *     section, and the crumb, footer and confidence tooltip speak of themes.
 *  2. The strip reads the READER's clock (`page.clock`): the run's week is
 *     framed as running while the reader is in it and as partial once it has
 *     ended, on the same map.
 *  3. A retired theme id opens its retired page.
 *  4. A theme name on the What you're following card lands on its page with
 *     no console error.
 *  5. The theme page and its retired view clear 4.5:1 in every theme; the
 *     classes only the theme page paints are swept here, not in
 *     `wiki-effort-page.spec.ts`.
 *  6. The strip's footer labels sit under its first and last bars (one label
 *     for one week), and the loading and error panes say theme.
 *  7. What each source found fills in with a slide of its video, fits a phone,
 *     and opens the slide viewer. How far back, New since last time and a
 *     failed answer.
 *  8. While it fills in, what the reader uses stays in its place on the screen
 *     (the focus, the page's end, the first titles), and a press or a selection
 *     that has begun outlives it. The slide's button too, when a second answer
 *     brings another slide or takes it away, also with the viewer open.
 *  9. «Where the story turned» (`.theme-stories.json`) stands before the facts,
 *     and nothing moves when its slides come. A story saved while the page is
 *     open, New at the next visit, the older turns' fold, and a phone.
 *
 * One muninn on its own port over one temp wiki whose `.wiki-reader.json`
 * declares `workMap: {"kind": "themes"}` and whose map is seeded, not run.
 * `SCHEDULER_ENABLED=false` keeps the loop off. Synthetic names only; no model
 * calls; no writes.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { paintedMeasure } from "./contrast.ts";
import { stubBootLine } from "./wiki-work-card-fixture.ts";

// The Your work card asks for its boot line; answered with a fixed payload so no spec runs git here or reaches GitHub.
test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const PORT = e2ePort("wiki-theme-page");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const WIKI = "e2e-theme-page";

/** Friday of ISO week 2026-W44 (Mon 10-26 – Sun 11-01). */
const RUN_AT = Date.parse("2026-10-30T03:00:00Z");
const IN_RUN_WEEK = new Date("2026-10-30T12:00:00Z");
const AFTER_RUN_WEEK = new Date("2026-11-04T12:00:00Z");

const OTHERS = ["t1", "t2", "t3", "t4", "t5", "t6", "t7"];
const HUBS = ["Hub Kite", "Hub Lark", "Hub Wren", "Hub Owl", "Hub Finch", "Hub Crane"].map((h) => `concepts/${h}.md`);

/** A theme with more sources than a screen holds. */
const FLOCK = Array.from({ length: 14 }, (_, i) => `sources/gull-${i + 1}.mdx`);

/** relPath → [title, created]. Sources only; hubs are added below. */
const SOURCES: Record<string, [string, string]> = {
  "sources/kite-old.mdx": ["Kite source old", "2026-10-06"],
  "sources/kite-new.mdx": ["Kite source new", "2026-10-29"],
  "sources/kite-mid.mdx": ["Kite source mid", "2026-10-20"],
  "sources/wind-one.mdx": ["Wind source one", "2026-10-22"],
  "life/sources/walk-one.mdx": ["Walk source one", "2026-10-18"],
  "sources/row-one.mdx": ["Rowing source one", "2026-10-09"],
  "sources/row-two.mdx": ["Rowing source two", "2026-10-08"],
  "sources/retired-one.mdx": ["Retired source one", "2026-10-08"],
  ...Object.fromEntries(FLOCK.map((rel, i) => [rel, [`Gull source ${i + 1}`, `2026-10-${String(14 - i).padStart(2, "0")}`]])),
  ...Object.fromEntries(OTHERS.map((t, i) => [`sources/${t}-one.mdx`, [`Source of ${t}`, `2026-10-${String(10 + i).padStart(2, "0")}`]])),
};

/** What the kites found: long enough to wrap, and one with a video that has slides. */
const VIDEO = "aaaaaaaaaaa";
const FOUND: Record<string, string> = {
  "sources/kite-new.mdx": "A steady wind lifts a kite better than a strong one does. The long tail only helps when the wind comes and goes.",
  "sources/kite-mid.mdx": "Every tail in the test slowed its kite down. The six metre ones did it by about a third on the harbour wall.",
  ...Object.fromEntries(FLOCK.map((rel, i) => [rel, `Gull number ${i + 1} came back to the same post on the pier on every one of the forty mornings that we counted. It left when the first boat came in and the wind made no difference to that, but on the days without a boat it stayed until noon.`])),
};

/** The rowers' story: one more turn than stands open, one that was overtaken, and one with a source that is gone. */
const ROWERS = ["sources/row-one.mdx", "sources/row-two.mdx"];
const turnOf = (n: number, head: string, text: string, source: string, extra: Record<string, unknown> = {}) => ({ id: `turn-${n}`, day: `2026-10-${String(n).padStart(2, "0")}`, head, text, sources: [source], addedAt: RUN_AT, ...extra });
const TURNS = [
  turnOf(1, "The harbour race returns", "After nine years the harbour race was rowed again, and forty crews came to the start. Nobody had expected more than ten of them that morning.", ROWERS[0]!),
  turnOf(2, "Wooden oars lose", "A crew with light oars won every heat by four lengths. The club that rows with wooden ones said it was the wind and asked for a new race in the spring.", ROWERS[1]!, { overtaken: { why: "The light oars were banned a week later.", sources: [ROWERS[0]!], at: RUN_AT } }),
  turnOf(3, "Crews train on land", "Two clubs moved half of their training to the hall. Their times on the water fell by a second in each of the first three weeks.", "sources/row-gone.mdx"),
  turnOf(5, "A rower measures the tide", "Measured against the tide, half of the gain was gone.", ROWERS[1]!),
  turnOf(6, "The slide shows ninety strokes", "Ninety strokes in a minute is what the winning crew kept up.", ROWERS[1]!),
  turnOf(7, "The old course is too short", "A new measure of the old course found it eleven metres short.", ROWERS[0]!),
  turnOf(8, "The spring race is called off", "The club withdrew its question.", ROWERS[0]!),
];
const storyFile = (turns: unknown[], others: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, stories: { rowers: { turns, read: ROWERS, at: RUN_AT, model: "test-model" }, ...others } });
const CALM = { turns: [], none: "The two sources say the same.", read: [], at: RUN_AT, model: "test-model" };

const week = (w: string, start: string, count: number, partial = false) => ({ week: w, start, count, ...(partial ? { partial } : {}) });
/** Ten weeks, W35–W44: more than the card's eight. */
const WEEKLY = [
  week("2026-W35", "2026-08-24", 2, true),
  week("2026-W36", "2026-08-31", 0),
  week("2026-W37", "2026-09-07", 1),
  week("2026-W38", "2026-09-14", 3),
  week("2026-W39", "2026-09-21", 0),
  week("2026-W40", "2026-09-28", 1),
  week("2026-W41", "2026-10-05", 1),
  week("2026-W42", "2026-10-12", 0),
  week("2026-W43", "2026-10-19", 1),
  week("2026-W44", "2026-10-26", 1),
];

function theme(id: string, name: string, state: string, pages: string[], extra: Record<string, unknown> = {}) {
  return {
    id, name, oneLine: `About ${name}.`, state, domain: "ai",
    pages: pages.map((p) => ({ id: p, role: "source" })),
    hubs: [HUBS[0]], readFirst: [pages[0]], takeaway: "", disagreement: "", confidence: 0.7,
    related: [], weekly: WEEKLY.slice(-3), trend: { recent: 1, earlier: 1 }, ...extra,
  };
}

const MAP = {
  version: 1, kind: "themes", wiki: WIKI, runAtMs: RUN_AT, model: "test-model",
  coverage: { activeSources: 13, hubs: 6, driftHubs: 1, placed: 12, digestChars: 1000, windowDays: 28, warnings: [] },
  summary: "Mostly kites.",
  needsYou: [
    { title: "Hub Kite is behind", kind: "drift", why: "Nine sources arrived since its update.", action: "Refresh Hub Kite.", pages: ["sources/kite-new.mdx"], effort: "kites", hubs: [HUBS[0], HUBS[1]], count: 9 },
  ],
  themes: [{ name: "AI & tech", efforts: ["kites", "winds", ...OTHERS] }, { name: "Life", efforts: ["walks"] }, { name: "Coast", efforts: ["gulls", "rowers"] }],
  efforts: [
    theme("kites", "Rising kites", "rising", ["sources/kite-old.mdx", "sources/kite-new.mdx", "sources/kite-mid.mdx"], {
      readFirst: ["sources/kite-mid.mdx"],
      takeaway: "Kites fly best in steady wind, see ⟦sources/kite-new.mdx⟧.",
      disagreement: "⟦sources/kite-old.mdx⟧ says tails help; ⟦sources/kite-mid.mdx⟧ says they drag.",
      hubs: HUBS,
      weekly: WEEKLY,
      related: [{ id: "winds", why: "Both need wind." }, ...OTHERS.map((t) => ({ id: t, why: `Kites and ${t}.` }))],
    }),
    theme("winds", "Steady winds", "steady", ["sources/wind-one.mdx"], { related: [{ id: "kites", why: "The other end." }], weekly: WEEKLY.slice(-5) }),
    ...OTHERS.map((t) => theme(t, `Theme ${t}`, "steady", [`sources/${t}-one.mdx`], { related: [{ id: "kites", why: `${t} and kites.` }] })),
    theme("gulls", "Gulls on the pier", "steady", FLOCK, { readFirst: [] }),
    theme("rowers", "Rowers in the harbour", "steady", ROWERS, { readFirst: [] }),
    theme("walks", "Morning walks", "steady", ["life/sources/walk-one.mdx"], { domain: "life", weekly: WEEKLY.slice(-1) }),
  ],
  retired: [{ id: "old-tides", name: "Old tides", lastActive: Date.parse("2026-10-08T00:00:00Z"), weekly: WEEKLY.slice(0, 6), members: ["sources/retired-one.mdx"] }],
  loose: [],
};

let root = "";
let home = "";
let server: ChildProcess | undefined;

test.beforeAll(async ({ browser }) => {
  home = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${WIKI}-home-`));
  const frames = path.join(home, ".muninn", "frames", "youtube", VIDEO);
  await mkdir(frames, { recursive: true });
  const slide = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  for (const second of [30, 90]) {
    await slide.setContent(`<body style="background:#123;color:#fff;font:80px sans-serif">Kite slide at ${second}</body>`);
    await slide.screenshot({ path: path.join(frames, `${second}.jpg`), type: "jpeg" });
  }
  await writeFile(path.join(frames, "text.json"), JSON.stringify({ v: 1, slides: { 30: { bytes: 1, lines: [["Oars and the wind", 10, 10, 600, 40]] }, 90: { bytes: 1, lines: [["Ninety strokes", 10, 10, 600, 40]] } } }));
  await slide.close();
  root = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${WIKI}-`));
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ workMap: { kind: "themes" } }), "utf8");
  const write = async (rel: string, title: string, type: string, created: string) => {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, ["---", `title: ${title}`, `type: ${type}`, `created: ${created}`, ...(rel === "sources/kite-new.mdx" || rel === ROWERS[1] ? [`url: https://www.youtube.com/watch?v=${VIDEO}`] : []), "---", "", `Body of ${title}.`, "", ...(FOUND[rel] ? ["<Verdict>", FOUND[rel], "</Verdict>", ""] : [])].join("\n"), "utf8");
  };
  for (const [rel, [title, created]] of Object.entries(SOURCES)) await write(rel, title, "source", created);
  for (const rel of HUBS) await write(rel, path.basename(rel, ".md"), "concept", "2026-01-01");
  await writeFile(path.join(root, ".work-map.json"), JSON.stringify(MAP), "utf8");
  await writeFile(path.join(root, ".theme-stories.json"), storyFile(TURNS, { walks: CALM }), "utf8");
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
      WIKI_EXTRA: `${WIKI}=${root}`,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${WIKI}`);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  for (const dir of [root, home]) if (dir) await rm(dir, { recursive: true, force: true });
});

/** The theme holding the newest source the map places, computed from the fixture. */
function newestSourceTheme(): string {
  const placed = MAP.efforts.flatMap((e) => e.pages.map((p) => ({ theme: e.id, created: SOURCES[p.id]![1] })));
  placed.sort((a, b) => b.created.localeCompare(a.created));
  return placed[0]!.theme;
}

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

async function openTheme(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&effort=${id}`);
  await expect(page.locator(`#wikiEffortPage[data-effort="${id}"]`)).toBeVisible();
}

const slotMarks = (page: Page) =>
  page.locator("#wikiEffortPage .wiki-ef-weekly .wiki-wm-slot").evaluateAll((els) => els.map((e) => e.className.replace("wiki-wm-slot", "").trim()));

test("the theme holding the newest source opens with every section, all hubs and all connected themes", async ({ page }) => {
  const errors = trackErrors(page);
  await page.clock.setFixedTime(IN_RUN_WEEK);
  const id = newestSourceTheme();
  expect(id).toBe("kites");
  await openTheme(page, id);
  const ef = page.locator("#wikiEffortPage");
  await expect(ef).toHaveAttribute("data-kind", "themes");
  await expect(ef.locator("h1")).toHaveText("Rising kites");

  // The crumb names the domain group, not «Efforts».
  await expect(ef.locator(".wiki-ef-crumbs [data-effort-home]")).toHaveText("AI & tech");
  await expect(ef.locator(".wiki-ef-crumbs")).not.toContainText("Efforts");

  // In short: oneLine and takeaway.
  await expect(ef.locator(".wiki-ef-tldr .wiki-ef-oneline")).toHaveText("About Rising kites.");
  await expect(ef.locator(".wiki-ef-tldr .wiki-ef-takeaway")).toHaveText("Takeaway: Kites fly best in steady wind, see Kite source new.");

  // Read first, disagreement, hubs.
  await expect(ef.locator(".wiki-ef-readfirst a[data-relpath]")).toHaveText(["Kite source mid"]);
  await expect(ef.locator(".wiki-ef-disagree")).toContainText("Where the sources disagree");
  await expect(ef.locator(".wiki-ef-disagree")).toContainText("Kite source old says tails help; Kite source mid says they drag.");
  const hubs = await ef.locator(".wiki-ef-hubsec a[data-relpath]").evaluateAll((els) => els.map((e) => e.getAttribute("data-relpath")));
  expect(hubs).toEqual(HUBS);
  expect(hubs.length).toBeGreaterThan(4);

  // Sources, newest first.
  await expect(ef.locator(".wiki-ef-sources a[data-relpath]")).toHaveText(["Kite source new", "Kite source mid", "Kite source old"]);

  // Worth a look: the drift item's runner count and its hubs.
  const need = ef.locator(".wiki-ef-need");
  await expect(need.locator(".wiki-ef-kind")).toHaveText("drift");
  await expect(need.locator(".wiki-wm-need-count")).toHaveText("9 new since update");
  await expect(need.locator(".wiki-wm-hub a")).toHaveText(["Hub Kite", "Hub Lark"]);

  // The weekly strip: every stored week, the run's week running.
  await expect(ef.locator(".wiki-ef-weekly .wiki-wm-slot")).toHaveCount(WEEKLY.length);
  expect(await slotMarks(page)).toEqual(["partial", "", "", "", "", "", "", "", "", "current"]);
  await expect(ef.locator(".wiki-ef-weekly .wiki-wm-weeks-earlier")).toHaveCount(0);

  // Wording: footer and confidence tooltip.
  await expect(ef.locator(".wiki-ef-foot")).toContainText("From the theme map organized");
  await expect(ef.locator(".wiki-ef-meta", { hasText: "confidence" })).toHaveAttribute("title", "How sure the theme run was that these sources share one theme");

  // Connections: every connected theme, more than the card's six, and the Domain section.
  const conn = page.locator("#connBody");
  await expect(conn.locator(".wiki-ef-conn-title").first()).toHaveText(`Connected themes (${OTHERS.length + 1})`);
  const linked = await conn.locator(".wiki-conn-section").first().locator("[data-effort-link]").evaluateAll((els) => els.map((e) => e.getAttribute("data-effort-link")));
  expect(linked).toEqual(["winds", ...OTHERS]);
  expect(linked.length).toBeGreaterThan(6);
  await expect(conn.locator(".wiki-ef-conn-title").nth(1)).toHaveText("Domain");
  await expect(conn).not.toContainText("Related efforts");
  await expect(conn).not.toContainText("This effort is in no theme.");

  // A connected theme opens in the reader.
  await conn.locator('[data-effort-link="winds"]').click();
  await expect(page.locator('#wikiEffortPage[data-effort="winds"]')).toBeVisible();
  await expect(page).toHaveURL(/effort=winds/);
  expect(errors).toEqual([]);
});

/** The strip's last bar and its footer labels, in page coordinates. */
async function stripFoot(page: Page) {
  return page.locator("#wikiEffortPage .wiki-ef-weekly").evaluate((sec) => {
    const bars = Array.from(sec.querySelectorAll(".wiki-wm-slot")).map((b) => b.getBoundingClientRect());
    const labels = Array.from(sec.querySelectorAll(".wiki-ef-strip-foot > span")).map((l) => {
      const r = l.getBoundingClientRect();
      return { text: l.textContent, left: r.left, right: r.right, top: r.top };
    });
    return { firstLeft: bars[0]!.left, lastRight: bars.at(-1)!.right, labels };
  });
}

const THEMES: { label: string; stored: string | null; scheme: "light" | "dark" }[] = [
  { label: "Light", stored: "light", scheme: "dark" },
  { label: "Dark", stored: "dark", scheme: "light" },
  { label: "Reading mode", stored: "reading", scheme: "light" },
  { label: "Light reading mode", stored: "paper-light", scheme: "dark" },
  { label: "System light", stored: null, scheme: "light" },
  { label: "System dark", stored: null, scheme: "dark" },
];

/** Every text-painting element under `selector`, with its contrast; and every class painted. */
async function sweep(page: Page, selector: string, label: string): Promise<{ low: string[]; classes: string[] }> {
  const measure = await paintedMeasure(page);
  const { what, ratios, classes } = await page.locator(selector).evaluate((root, measure) => {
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
  return { low: ratios.flatMap((r, i) => (r < 4.5 ? [`${label}: ${what[i]} ${r.toFixed(2)}`] : [])), classes };
}

const sources = (page: Page) => page.locator("#wikiEffortPage .wiki-ef-sources");
const found = (page: Page) => sources(page).locator(".wiki-tf-found");
const back = (page: Page, label: string) => sources(page).getByRole("group", { name: "How far back" }).getByRole("button", { name: label, exact: true });
/** Every row, slide and line of text that ends elsewhere than the In short box does, and how far anything reaches past the pane. */
const edges = (page: Page) =>
  page.locator("#articleWrap").evaluate((wrap) => {
    const right = (el: Element) => Math.round(el.getBoundingClientRect().right);
    const edge = right(wrap.querySelector(".wiki-ef-tldr")!);
    const off = Array.from(wrap.querySelectorAll(".wiki-ef-sources, .wiki-tf-head, .wiki-tf-row, .wiki-tf-shot, .wiki-tf-row:not(:has(.wiki-tf-shot)) .wiki-tf-found")).filter((el) => Math.abs(right(el) - edge) > 1);
    return { off: off.map((el) => el.className), sideways: [wrap.scrollWidth - wrap.clientWidth, document.documentElement.scrollWidth - innerWidth] };
  });

test("what each source found stands under its title, and the slide beside it opens the viewer", async ({ page }) => {
  const errors = trackErrors(page);
  await page.clock.setFixedTime(IN_RUN_WEEK);
  let show = () => {};
  const held = new Promise<void>((done) => (show = done));
  await page.route("**/api/frames/**", async (route) => (await held, route.continue()));
  await openTheme(page, "kites");
  await expect(found(page)).toHaveText([FOUND["sources/kite-new.mdx"]!, FOUND["sources/kite-mid.mdx"]!, "Body of Kite source old."]);
  await expect(sources(page).locator("a[data-relpath]")).toHaveText(["Kite source new", "Kite source mid", "Kite source old"]);

  const shot = sources(page).getByRole("button", { name: "Slides from Kite source new" });
  await expect(sources(page).locator(".wiki-tf-shot")).toHaveCount(1);
  const before = [await shot.boundingBox(), await sources(page).boundingBox()];
  expect(before[0]!.width).toBe(160);
  expect(before[0]!.height).toBeGreaterThan(80);
  show();
  await expect(shot.locator("img")).toHaveJSProperty("naturalWidth", 1280);
  expect([await shot.boundingBox(), await sources(page).boundingBox()]).toEqual(before);
  expect(await edges(page)).toEqual({ off: [], sideways: [0, 0] });

  await shot.focus();
  await page.keyboard.press("Enter");
  const viewer = page.getByRole("dialog");
  await expect(viewer.locator(".sv-stage img")).toHaveAttribute("src", /\/youtube\/aaaaaaaaaaa\/30\.jpg$/);
  await expect(viewer.locator(".sv-thumbs button")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(shot).toBeFocused();
  expect(errors).toEqual([]);
});

test("on a phone the slide is small, all ends at the pane's edge, and every theme reads", async ({ page }) => {
  await page.clock.setFixedTime(IN_RUN_WEEK);
  await page.addInitScript((wiki) => {
    sessionStorage.setItem(`muninn.wiki.themeSourcesBefore.v1\n${wiki}\nkites`, JSON.stringify(["sources/kite-old.mdx"]));
  }, WIKI);
  await openTheme(page, "kites");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(found(page)).toHaveCount(3);
  await expect(sources(page).locator(".wiki-tf-new")).toHaveText(["New", "New"]);
  await expect(sources(page).getByRole("link", { name: "Kite source new", exact: true })).toHaveAccessibleDescription("New");
  await expect(sources(page).getByRole("link", { name: "Kite source old", exact: true })).toHaveAccessibleDescription("");
  await back(page, "2 weeks").click();
  await expect(found(page)).toHaveCount(2);
  expect((await sources(page).locator(".wiki-tf-shot").boundingBox())!.width).toBe(96);
  expect(await edges(page)).toEqual({ off: [], sideways: [0, 0] });
  for (const { label, stored, scheme } of THEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((v) => (v === null ? localStorage.removeItem("muninn-theme") : localStorage.setItem("muninn-theme", v)), stored);
    await page.reload();
    await expect(found(page)).toHaveCount(3);
    await back(page, "2 weeks").click();
    const { low, classes } = await sweep(page, "#wikiEffortPage .wiki-ef-sources", label);
    expect(low).toEqual([]);
    expect(classes).toEqual(expect.arrayContaining(["wiki-tf-found", "wiki-tf-new", "wiki-tf-hidden", "wiki-tf-weeks"]));
  }
});

test("facts that come late move nothing the reader looks at, and a chosen stretch stays", async ({ page }) => {
  await page.clock.setFixedTime(IN_RUN_WEEK);
  let come = () => {};
  const held = new Promise<void>((done) => (come = done));
  await page.route("**/api/wiki/theme-facts**", async (route) => (await held, route.continue()));
  await openTheme(page, "kites");
  await page.setViewportSize({ width: 1400, height: 320 });
  await back(page, "2 weeks").focus();
  await page.keyboard.press("Space");
  const heading = sources(page).locator("h2");
  await expect(heading).toHaveText("Sources 2");
  await expect(back(page, "2 weeks")).toBeFocused();
  await expect(back(page, "2 weeks")).toHaveAttribute("aria-pressed", "true");
  await expect(sources(page).locator(".wiki-tf-hidden")).toHaveText("1 older source not shown.");
  await expect(page.getByRole("status").filter({ hasText: "2 weeks. Sources 2. 1 older source not shown." })).toHaveCount(1);
  const wrap = page.locator("#articleWrap");
  // The second source is the first control in sight; the one above it is about to grow.
  const second = sources(page).locator("a[data-relpath]", { hasText: "Kite source mid" });
  await second.evaluate((el) => {
    const wrap = document.getElementById("articleWrap")!;
    wrap.scrollTop += el.getBoundingClientRect().top - wrap.getBoundingClientRect().top - 4;
  });
  const at = async () => (await second.boundingBox())!.y - (await wrap.boundingBox())!.y;
  const before = await at();
  expect(before).toBeLessThan(10);
  come();
  await expect(found(page)).toHaveCount(2);
  // The browser scrolls in whole pixels, and rows have parts of one.
  expect(Math.abs((await at()) - before)).toBeLessThan(1.01);
  await expect(heading).toHaveText("Sources 2");
  await expect(back(page, "2 weeks")).toBeFocused();
  await back(page, "All").click();
  await expect(found(page)).toHaveCount(3);
  await page.reload();
  await expect(back(page, "All")).toHaveAttribute("aria-pressed", "true");
  // One source, from the last week: nothing to choose.
  await page.clock.setFixedTime(Date.parse("2026-10-23T12:00:00Z"));
  await openTheme(page, "winds");
  await expect(sources(page).locator("h2")).toHaveText("Sources 1");
  await expect(sources(page).getByRole("group", { name: "How far back" })).toHaveCount(0);
});

test("a source that was not there last time says New, through a reload and not in the next tab", async ({ page, context }) => {
  await page.clock.setFixedTime(IN_RUN_WEEK);
  await openTheme(page, "kites");
  await expect(found(page)).toHaveCount(3);
  await expect(sources(page).locator(".wiki-tf-new")).toHaveCount(0);
  await page.evaluate((wiki) => localStorage.setItem("muninn.wiki.themeSources.v1", JSON.stringify({ [wiki]: { kites: ["sources/kite-mid.mdx", "sources/kite-old.mdx"] } })), WIKI);
  const later = await context.newPage();
  await stubBootLine(later);
  await later.clock.setFixedTime(IN_RUN_WEEK);
  await openTheme(later, "kites");
  const marked = later.locator(".wiki-tf-row", { has: later.locator(".wiki-tf-new") }).locator("a[data-relpath]");
  await expect(marked).toHaveText(["Kite source new"]);
  await later.reload();
  await expect(found(later)).toHaveCount(3);
  await expect(marked).toHaveText(["Kite source new"]);
  const next = await context.newPage();
  await stubBootLine(next);
  await openTheme(next, "kites");
  await expect(found(next)).toHaveCount(3);
  await expect(next.locator(".wiki-tf-new")).toHaveCount(0);
});

test("when what they found cannot be loaded, the list stands with one line that says so", async ({ page }) => {
  await page.route("**/api/wiki/theme-facts**", (route) => route.fulfill({ status: 500, body: "{}" }));
  await openTheme(page, "kites");
  const failed = "What each source found could not be loaded.";
  await expect(sources(page).getByText(failed)).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: failed })).toHaveCount(1);
  await expect(sources(page).locator("a[data-relpath]")).toHaveText(["Kite source new", "Kite source mid", "Kite source old"]);
  await expect(found(page)).toHaveCount(0);
  // An article beside it says nothing of the theme.
  await sources(page).getByRole("link", { name: "Kite source new", exact: true }).click();
  await expect(page.locator("#wikiEffortPage")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: failed })).toHaveCount(0);
});

/** The theme with many sources, its facts held until `land`, which also waits for them to stand there. */
async function openBeforeFacts(page: Page, allFound?: string): Promise<{ land: () => Promise<void> }> {
  await page.clock.setFixedTime(IN_RUN_WEEK);
  let come = () => {};
  const held = new Promise<void>((done) => (come = done));
  const answer = allFound && { sources: FLOCK.map((relPath) => ({ relPath, found: allFound, from: "verdict" })), standIns: 0 };
  await page.route("**/api/wiki/theme-facts**", async (route) => (await held, answer ? route.fulfill({ json: answer }) : route.continue()));
  await openTheme(page, "gulls");
  await expect(sources(page).locator("a[data-relpath]")).toHaveCount(FLOCK.length);
  await expect(found(page)).toHaveCount(0);
  return { land: async () => (come(), await expect(found(page)).toHaveCount(FLOCK.length)) };
}
const gull = (page: Page, n: number) => sources(page).getByRole("link", { name: `Gull source ${n}`, exact: true });
const top = async (of: ReturnType<Page["locator"]>) => (await of.boundingBox())!.y;

test("facts that land leave the focused row where it is, however many rows above it grow", async ({ page }) => {
  const { land } = await openBeforeFacts(page);
  await gull(page, 9).focus();
  const before = await top(gull(page, 9));
  await land();
  expect(Math.abs((await top(gull(page, 9))) - before)).toBeLessThan(1.01);
  await expect(gull(page, 9)).toBeFocused();
});

test("facts that land leave a reader at the end of the page there, whether they are long or short", async ({ page }) => {
  for (const allFound of [undefined, "Gulls stay."]) {
    const { land } = await openBeforeFacts(page, allFound);
    const weeks = page.locator("#wikiEffortPage .wiki-ef-weekbox");
    await page.locator("#articleWrap").evaluate((wrap) => (wrap.scrollTop = wrap.scrollHeight));
    await expect(weeks).toBeInViewport({ ratio: 1 });
    const before = await top(weeks);
    await land();
    expect(Math.abs((await top(weeks)) - before)).toBeLessThan(1.01);
    await expect(weeks).toBeInViewport({ ratio: 1 });
    await page.unroute("**/api/wiki/theme-facts**");
  }
});

test("facts shorter than their room leave the focused row in place too, at the page's top and at its end", async ({ page }) => {
  for (const [n, end] of [[5, false], [10, true]] as const) {
    const { land } = await openBeforeFacts(page, "Gulls stay.");
    await gull(page, n).focus();
    if (end) await page.locator("#articleWrap").evaluate((wrap) => (wrap.scrollTop = wrap.scrollHeight));
    await expect(gull(page, n)).toBeInViewport({ ratio: 1 });
    const before = await top(gull(page, n));
    await land();
    expect(Math.abs((await top(gull(page, n))) - before)).toBeLessThan(1.01);
    await page.unroute("**/api/wiki/theme-facts**");
  }
});

/** Lets the facts land, and tells how many lines of them a waiting row had room for. What the row grew by is taken away again, so how the words wrap does not matter. */
async function linesOfRoom(page: Page, land: () => Promise<void>): Promise<number> {
  const height = async () => (await sources(page).locator(".wiki-tf-row").nth(1).boundingBox())!.height;
  const waiting = await height();
  await land();
  const words = await found(page).nth(1).evaluate((p) => ({ height: p.getBoundingClientRect().height, line: parseFloat(getComputedStyle(p).lineHeight) }));
  return (waiting - ((await height()) - words.height)) / words.line;
}

test("with nothing scrolled a waiting row has room for three lines, and selected words stay selected", async ({ page }) => {
  const { land } = await openBeforeFacts(page);
  const selected = () => page.evaluate(() => getSelection()!.toString());
  await page.locator("#wikiEffortPage .wiki-ef-oneline").selectText();
  expect(await selected()).toBe("About Gulls on the pier.");
  expect(await linesOfRoom(page, land)).toBeCloseTo(3, 1);
  expect(await selected()).toBe("About Gulls on the pier.");
});

test("on a phone a waiting row has room for five lines", async ({ page }) => {
  const { land } = await openBeforeFacts(page);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await linesOfRoom(page, land)).toBeCloseTo(5, 1);
});

test("space that short facts left goes away when longer ones take their place", async ({ page }) => {
  await page.clock.install({ time: IN_RUN_WEEK });
  // The second is far over the room of three lines, in any font.
  const answers = [{ words: "Gulls stay.", standIns: 1 }, { words: `${FOUND[FLOCK[0]!]} ${FOUND[FLOCK[1]!]}`, standIns: 0 }];
  const came = answers.map(() => Promise.withResolvers<void>());
  let nth = 0;
  await page.route("**/api/wiki/theme-facts**", async (route) => {
    const { words, standIns } = answers[nth]!;
    await came[nth++]!.promise;
    await route.fulfill({ json: { sources: FLOCK.map((relPath) => ({ relPath, found: words, from: "verdict" })), standIns } });
  });
  await openTheme(page, "gulls");
  await gull(page, 10).focus();
  await page.locator("#articleWrap").evaluate((wrap) => (wrap.scrollTop = wrap.scrollHeight));
  const before = await top(gull(page, 10));
  const left = () => page.locator("#wikiEffortPage").evaluate((el) => [el, el.querySelector(".wiki-tf")!].map((part) => parseFloat((part as HTMLElement).style.paddingBottom || (part as HTMLElement).style.paddingTop || "0")));
  came[0]!.resolve();
  await expect(found(page).first()).toHaveText(answers[0]!.words);
  expect(Math.max(...(await left()))).toBeGreaterThan(20);
  await page.clock.runFor(36_000);
  came[1]!.resolve();
  await expect(found(page).first()).toHaveText(answers[1]!.words);
  expect(await left()).toEqual([0, 0]);
  expect(Math.abs((await top(gull(page, 10))) - before)).toBeLessThan(1.01);
});

test("a press on a title that began before the facts landed opens its page", async ({ page }) => {
  const { land } = await openBeforeFacts(page, "Gulls stay.");
  // As in Safari, where a press gives a link no focus.
  await page.evaluate(() => addEventListener("mousedown", (e) => e.preventDefault()));
  await gull(page, 9).scrollIntoViewIfNeeded();
  await gull(page, 9).hover();
  await page.mouse.down();
  await land();
  await page.mouse.up();
  await expect(page).toHaveURL(/gull-9\.mdx/);
});

/** The gulls with a slide each from the first answer; `next` lets the second one land, with another slide or with none. */
async function openWithSlides(page: Page): Promise<{ next: (best?: number) => Promise<void> }> {
  await page.clock.install({ time: IN_RUN_WEEK });
  let nth = 0;
  let best: number | undefined = 30;
  await page.route("**/api/wiki/theme-facts**", async (route) => {
    const slides = best && { src: "youtube", id: VIDEO, seconds: [30, 90], best };
    await route.fulfill({ json: { sources: FLOCK.map((relPath) => ({ relPath, found: "Gulls stay.", from: "verdict", ...(slides ? { slides } : {}) })), standIns: nth++ ? 0 : 1 } });
  });
  await openTheme(page, "gulls");
  const shots = sources(page).locator(".wiki-tf-shot");
  await expect(shots).toHaveCount(FLOCK.length);
  return {
    next: async (second) => {
      best = second;
      await page.clock.runFor(36_000);
      await expect(sources(page).getByText("did not answer")).toHaveCount(0);
      await expect(sources(page).locator(`.wiki-tf-shot[data-second="${second}"]`)).toHaveCount(second ? FLOCK.length : 0);
    },
  };
}
const slideOf = (page: Page, n: number) => sources(page).getByRole("button", { name: `Slides from Gull source ${n}`, exact: true });
const spaceLeft = (page: Page) =>
  page.locator("#wikiEffortPage").evaluate((el) => [el, el.querySelector(".wiki-tf")!].flatMap((part) => [(part as HTMLElement).style.paddingTop, (part as HTMLElement).style.paddingBottom]));

test("another slide for the row whose slide has the focus leaves the row in place and the focus on it", async ({ page }) => {
  const { next } = await openWithSlides(page);
  await slideOf(page, 5).focus();
  const before = await top(gull(page, 5));
  await next(90);
  await expect(slideOf(page, 5)).toBeFocused();
  expect(Math.abs((await top(gull(page, 5))) - before)).toBeLessThan(1.01);
  expect(await spaceLeft(page)).toEqual(["", "", "", ""]);
  await expect(slideOf(page, 5).locator("img")).toHaveAttribute("src", /\/90\.jpg$/);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog").locator(".sv-stage img")).toHaveAttribute("src", /\/90\.jpg$/);
});

test("a slide that is taken away under the focus leaves its row in place, with the focus on the title", async ({ page }) => {
  const { next } = await openWithSlides(page);
  await slideOf(page, 5).focus();
  const before = await top(gull(page, 5));
  await next();
  await expect(gull(page, 5)).toBeFocused();
  expect(Math.abs((await top(gull(page, 5))) - before)).toBeLessThan(1.01);
});

// A test each, as the viewer's step in the history goes a moment after it closes.
for (const [what, second] of [["another slide that lands", 90], ["a slide that is taken away", undefined]] as const) {
  test(`${what} while the viewer is open leaves the focus on the row's ${second ? "slide" : "title"} when it closes`, async ({ page }) => {
    const { next } = await openWithSlides(page);
    await slideOf(page, 5).focus();
    await page.keyboard.press("Enter");
    const viewer = page.getByRole("dialog");
    await expect(viewer).toBeVisible();
    await next(second);
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(second ? slideOf(page, 5) : gull(page, 5)).toBeFocused();
  });
}

test("a press on a slide that began before another one landed opens the viewer", async ({ page }) => {
  const { next } = await openWithSlides(page);
  // As in Safari, where a press gives a button no focus.
  await page.evaluate(() => addEventListener("mousedown", (e) => e.preventDefault()));
  await slideOf(page, 5).scrollIntoViewIfNeeded();
  await slideOf(page, 5).hover();
  await page.mouse.down();
  await next(90);
  await page.mouse.up();
  await expect(page.getByRole("dialog").locator(".sv-stage img")).toHaveAttribute("src", /\/90\.jpg$/);
});

const story = (page: Page) => page.locator("#wikiEffortPage .wiki-tt");
const turns = (page: Page) => story(page).locator(".wiki-tt-turn:visible");
const slideOfTurn = (page: Page, head: string) => story(page).locator(".wiki-tt-turn", { hasText: head }).locator(".wiki-tf-shot");
/** Where each part of the page down to the Sources heading stands, and where each line of the story's text does. The sources' own words come with the facts. */
const places = (page: Page) =>
  page.locator("#wikiEffortPage").evaluate((el) =>
    [...el.querySelectorAll(".wiki-tt, .wiki-tt *:not(.wiki-tf-shot, .wiki-tf-shot *), .wiki-ef-tldr, .wiki-tf .wiki-ef-h")].map((part) => {
      const lines = document.createRange();
      lines.selectNodeContents(part);
      const at = [part.getBoundingClientRect(), ...(part.matches("p, h3") ? lines.getClientRects() : [])];
      return `${part.className} ${at.map((r) => [r.x, r.y, r.width, r.height].map(Math.round).join(" ")).join(" | ")}`;
    }),
  );
/** What of the story ends past the In short box, and how far anything reaches past the pane. */
const storyEdges = (page: Page) =>
  page.locator("#articleWrap").evaluate((wrap) => {
    const right = (el: Element) => el.getBoundingClientRect().right;
    const edge = right(wrap.querySelector(".wiki-ef-tldr")!);
    const all = [...wrap.querySelectorAll(".wiki-tt, .wiki-tt *")].filter((el) => el.checkVisibility());
    return {
      past: all.filter((el) => right(el) > edge + 1).map((el) => el.className),
      short: all.filter((el) => el.matches(".wiki-tt-turn, .wiki-tt-pic, .wiki-tf-shot") && right(el) < edge - 1).map((el) => el.className),
      sideways: [wrap.scrollWidth - wrap.clientWidth, document.documentElement.scrollWidth - innerWidth],
    };
  });
/** How much the air between the fold's words and the line of text above them differs from that down to what stands below: a turn's line, the reason, or the next section's heading. */
const unevenAir = (page: Page) =>
  story(page).evaluate((el) => {
    const wordsOf = (part: Element) => {
      const range = document.createRange();
      range.selectNodeContents(part);
      return [...range.getClientRects()];
    };
    const fold = el.querySelector(".wiki-tt-fold")!;
    const words = wordsOf(fold).at(-1)!;
    const next = el.querySelector(".wiki-tt-turn:not([hidden]), #wiki-tt-why:not([hidden])") ?? el.nextElementSibling!.querySelector("h2")!;
    const below = next.matches(".wiki-tt-turn") ? next.getBoundingClientRect().top : wordsOf(next)[0]!.top;
    const air = [words.top - wordsOf(fold.previousElementSibling!).at(-1)!.bottom, below - words.bottom];
    return Math.abs(air[0]! - air[1]!);
  });
/** The run saves these turns, and the tab comes to the front again half a minute later. */
async function saveStory(page: Page, list: unknown[]) {
  await writeFile(path.join(root, ".theme-stories.json"), storyFile(list, { walks: CALM }), "utf8");
  const listed = page.waitForResponse((r) => r.url().includes("/api/wiki/pages"));
  await page.clock.setFixedTime(IN_RUN_WEEK.getTime() + 31_000);
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await listed;
}

test.describe("where the story turned", () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(IN_RUN_WEEK);
    await writeFile(path.join(root, ".theme-stories.json"), storyFile(TURNS, { walks: CALM }), "utf8");
  });

  for (const width of [1400, 390]) {
    test(`at ${width} wide it stands before the facts, and nothing moves when its slides come`, async ({ page }) => {
      const errors = trackErrors(page);
      let come = () => {};
      const held = new Promise<void>((done) => (come = done));
      await page.route("**/api/wiki/theme-facts**", async (route) => (await held, route.continue()));
      await openTheme(page, "rowers");
      await page.setViewportSize({ width, height: 900 });
      await expect(turns(page).locator("h3")).toHaveText(TURNS.slice(1).map((turn) => turn.head));
      await expect(turns(page).first()).toContainText("2 October");
      await expect(turns(page).first().locator(".wiki-tt-later")).toContainText("Later: The light oars were banned a week later.");
      await expect(turns(page).nth(1).locator(".wiki-tt-from")).toHaveText("row-gone no longer in the wiki");
      const before = await places(page);
      come();
      await expect(slideOfTurn(page, "Ninety strokes").locator("img")).toHaveJSProperty("naturalWidth", 1280);
      expect(await places(page)).toEqual(before);
      expect(await storyEdges(page)).toEqual({ past: [], short: [], sideways: [0, 0] });
      expect((await slideOfTurn(page, "Ninety strokes").boundingBox())!.width).toBe(width === 390 ? 96 : 176);
      expect(errors).toEqual([]);
    });
  }

  test("a slide opens the viewer where it is, a source opens its page", async ({ page }) => {
    await openTheme(page, "rowers");
    await expect(slideOfTurn(page, "Wooden oars lose").locator("img")).toHaveAttribute("src", /\/30\.jpg$/);
    const slide = slideOfTurn(page, "Ninety strokes");
    await slide.click();
    const viewer = page.getByRole("dialog");
    await expect(viewer.locator(".sv-stage img")).toHaveAttribute("src", /\/90\.jpg$/);
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(slide).toBeFocused();
    await turns(page).first().getByRole("link", { name: "Rowing source two" }).click();
    await expect(page.locator("#articleWrap")).toContainText("Body of Rowing source two.");
  });

  test("a turn that is saved while the page is open comes without a reload, and what the reader looks at stays", async ({ page }) => {
    await openTheme(page, "rowers");
    await expect(story(page).locator(".wiki-tf-shot:visible")).not.toHaveCount(0);
    await page.setViewportSize({ width: 1400, height: 500 });
    const later = page.locator("#wikiEffortPage .wiki-ef-sources a[data-relpath]").first();
    await later.evaluate((el) => el.scrollIntoView({ block: "start" }));
    const before = await top(later);
    await saveStory(page, [...TURNS, turnOf(9, "A bridge closes the course", "The new bridge stands in the middle of it.", ROWERS[0]!)]);
    await expect(turns(page).locator("h3").last()).toHaveText("A bridge closes the course New");
    await expect(story(page).locator("h2")).toHaveText("Where the story turned 1 new");
    expect(Math.abs((await top(later)) - before)).toBeLessThan(1.01);
    // The first one that stood open still does.
    await expect(turns(page).first().locator("h3")).toHaveText("Wooden oars lose");
  });

  test("a turn's slide that is taken away while the viewer is open leaves the focus on the turn's source", async ({ page }) => {
    await openTheme(page, "rowers");
    await slideOfTurn(page, "Ninety strokes").click();
    const viewer = page.getByRole("dialog");
    await expect(viewer).toBeVisible();
    await page.route("**/api/wiki/theme-facts**", (route) => route.fulfill({ json: { sources: [], standIns: 0 } }));
    await saveStory(page, [...TURNS, turnOf(9, "A bridge closes the course", "It stands.", ROWERS[0]!)]);
    await expect(story(page).locator(".wiki-tf-shot")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(turns(page).filter({ hasText: "Ninety strokes" }).getByRole("link")).toBeFocused();
  });

  test("New marks what was not there at the last visit, and nothing at the first", async ({ page, context }) => {
    await openTheme(page, "rowers");
    await expect(turns(page)).toHaveCount(6);
    await expect(story(page).locator(".wiki-tf-new")).toHaveCount(0);
    const sold = { overtaken: { why: "The club closed the hall.", sources: [], at: RUN_AT } };
    await writeFile(path.join(root, ".theme-stories.json"), storyFile([...TURNS.map((turn) => (turn.id === "turn-1" ? { ...turn, ...sold } : turn)), turnOf(9, "A bridge closes the course", "It stands.", ROWERS[0]!)]), "utf8");
    const next = await context.newPage();
    await stubBootLine(next);
    await openTheme(next, "rowers");
    await expect(story(next).locator("h2 .wiki-tf-new")).toHaveText("2 new");
    // The older turns with something new are not folded away, so none is.
    await expect(story(next).locator("li .wiki-tf-new")).toHaveCount(2);
    await expect(turns(next).first().locator(".wiki-tt-later")).toHaveText("Later: The club closed the hall. New");
    await expect(turns(next)).toHaveCount(8);
    await next.reload();
    await expect(story(next).locator("li .wiki-tf-new")).toHaveCount(2);
  });

  test("the fold opens with the keyboard and holds the rest of one list", async ({ page }) => {
    await openTheme(page, "rowers");
    const fold = story(page).getByRole("button", { name: "1 earlier turn" });
    await fold.focus();
    await page.keyboard.press("Enter");
    await expect(turns(page)).toHaveCount(7);
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await expect(fold).toBeFocused();
    await expect(story(page).getByRole("list")).toHaveCount(1);
    await expect(story(page).getByRole("listitem")).toHaveCount(7);
  });

  for (const width of [1400, 390]) {
    test(`at ${width} wide a fold has as much air above its words as below them, and stays where it is when it is pressed`, async ({ page }) => {
      for (const id of ["rowers", "walks"]) {
        await openTheme(page, id);
        await page.setViewportSize({ width, height: 900 });
        const fold = story(page).locator(".wiki-tt-fold");
        const before = await top(fold);
        expect(await unevenAir(page)).toBeLessThan(3);
        await fold.click();
        await expect(fold).toHaveAttribute("aria-expanded", "true");
        expect(await unevenAir(page)).toBeLessThan(3);
        expect(await top(fold)).toBe(before);
      }
    });
  }

  test("a theme that did not turn says so, with the reason in a fold, and one without a story says nothing", async ({ page }) => {
    await openTheme(page, "walks");
    await expect(story(page)).toContainText("No turning points found in the sources read so far.");
    await expect(story(page).getByText(CALM.none)).toBeHidden();
    await story(page).getByRole("button", { name: "Why, in the model’s words" }).click();
    await expect(story(page).getByText(CALM.none)).toBeVisible();
    await openTheme(page, "winds");
    await expect(page.locator("#wikiEffortPage .wiki-ef-sources")).toBeVisible();
    await expect(story(page)).toHaveCount(0);
  });

  test("on a phone the text is as wide as the page under heading and slide, and every theme reads", async ({ page }) => {
    await page.addInitScript((wiki) => {
      sessionStorage.setItem(`muninn.wiki.themeTurnsBefore.v1\n${wiki}\nrowers`, JSON.stringify(["turn-1", "turn-2"]));
    }, WIKI);
    await openTheme(page, "rowers");
    await page.setViewportSize({ width: 390, height: 844 });
    const first = turns(page).nth(1);
    const [head, slide, text, box] = await Promise.all([first.locator("h3"), first.locator(".wiki-tt-pic"), first.locator(".wiki-tt-text"), page.locator(".wiki-ef-tldr")].map((part) => part.boundingBox()));
    expect(slide!.x).toBeGreaterThan(head!.x + head!.width);
    expect(text!.y).toBeGreaterThanOrEqual(Math.max(head!.y + head!.height, slide!.y + slide!.height));
    expect(Math.abs(text!.width - box!.width)).toBeLessThan(1.01);
    for (const { label, stored, scheme } of THEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate((v) => (v === null ? localStorage.removeItem("muninn-theme") : localStorage.setItem("muninn-theme", v)), stored);
      await page.reload();
      await expect(turns(page)).toHaveCount(6);
      const { low, classes } = await sweep(page, "#wikiEffortPage .wiki-tt", label);
      expect(low).toEqual([]);
      expect(classes).toEqual(expect.arrayContaining(["wiki-tt-by", "wiki-tt-fold", "wiki-tf-new", "wiki-tt-later", "wiki-ef-conn-gone"]));
    }
  });
});
