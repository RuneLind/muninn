/**
 * The effort page (plan `muninn-wiki-work-map`, P3): `?effort=<id>` in the
 * /wiki article pane over a seeded `.work-map.json`.
 *
 * The rendering rules are unit-tested (`wiki-effort-page.test.ts`); what only a
 * real page can hold:
 *
 *  1. **Reached from the Your work card** — an effort name is a link that
 *     opens the page in the reader (pushState), with In short, the pages in
 *     lineage order and the 28-day strip.
 *  2. **URL state** — Back returns to the start view, Forward reopens the
 *     effort, a reload and a pasted URL open the same effort.
 *  3. **Sub-efforts and page links** navigate in the reader.
 *  4. **An id the map does not hold** shows «no longer in the map», linking the
 *     effort whose alias slugifies to it; a wiki with no map says so.
 *  5. **Declared efforts (P6)**: a page declared after the run lists first on
 *     its effort's page, one click from the board; a retired id opens
 *     its retired view with the pages that declare it.
 *  6. **Legible in every theme**: every element of the effort page and its
 *     Connections pane that paints text clears 4.5:1, the three state chips
 *     the card's board no longer draws included.
 *  7. **A name proposal (effort-names P1)** shows under the title with Rename
 *     and Keep both disabled, legible in every theme; an effort with none has
 *     no line.
 *
 * One muninn on its own port over two temp wikis. `SCHEDULER_ENABLED=false`
 * keeps the work-map loop off. No model calls.
 */

import { test, expect, type Page } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { paintedMeasure, token } from "./contrast.ts";
import { WIKI_REFETCH_MIN_INTERVAL_MS } from "../src/dashboard/views/components/wiki-refresh.ts";
import { activityStrip, sessionsFromDay } from "../src/dashboard/views/components/wiki-effort-page.ts";
import { stubBootLine } from "./wiki-work-card-fixture.ts";

// The Your work card asks for its boot line; answered with a fixed payload so no spec runs git here or reaches GitHub.
test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const PORT = e2ePort("wiki-effort-page");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const WIKI = "e2e-ef-map";
const NOMAP = "e2e-ef-nomap";
/** A third wiki whose map the listing-refresh tests rewrite mid-test. */
const LIVE = "e2e-ef-live";
/** P6: a wiki whose pages declare `effort:` after the run, and a retired id. */
const DECLARED = "e2e-ef-declared";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function md(title: string, status?: string): string {
  return `---\ntitle: ${title}\n${status ? `plan_status: ${status}\n` : ""}---\n\nBody of ${title}.\n`;
}

/** Commits everything in `root` at `atMs`, so a page written later is the one
 *  untracked (dirty) page: a declared page joins its effort only when dirty or
 *  dated after the run, never on a clean file's mtime. Identity and both dates
 *  are passed per command. */
function commitAll(root: string, atMs: number): void {
  const date = new Date(atMs).toISOString();
  const env = { ...process.env, GIT_AUTHOR_NAME: "e2e", GIT_AUTHOR_EMAIL: "e2e@example.invalid", GIT_COMMITTER_NAME: "e2e", GIT_COMMITTER_EMAIL: "e2e@example.invalid", GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "fixture"]]) execFileSync("git", ["-C", root, ...args], { stdio: "ignore", env });
}

function osloDay(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

/** The drift effort's stored days. */
function driftDaily(runAtMs: number) {
  return [
    // Sessions only, on the 8-day window's first (partial) Oslo day.
    { day: osloDay(runAtMs - 8 * DAY), commits: 0, sessions: 1 },
    { day: osloDay(runAtMs - 1 * DAY), commits: 3, sessions: 0 },
    { day: osloDay(runAtMs - 2 * DAY), commits: 1, sessions: 2 },
    { day: osloDay(runAtMs - 15 * DAY), commits: 2, sessions: 0 },
  ];
}

/** The seeded map's run time. The strip spans 28–30 Oslo days depending on it
 *  (DST), so every strip assertion derives its numbers from this value. */
let wikiRunAt = 0;

function mapJson(runAtMs: number, wiki = WIKI, driftName = "Drift check"): string {
  const e = (id: string, name: string, pages: { id: string; role: string; derivedFrom?: string }[], extra: Record<string, unknown> = {}) => ({
    id, name, aliases: [], oneLine: "", state: "active", pages, why: "", confidence: 0.9, next: "", related: [], daily: [], ...extra,
  });
  return JSON.stringify({
    version: 1,
    wiki,
    runAtMs,
    model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * DAY, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 5, threads: 1, logEntries: 1, digestChars: 1, warnings: [] },
    summary: "Drift work moves.",
    needsYou: [
      { title: "Decide on ⟦plans/drift.mdx⟧", kind: "decision", why: "Two drafts disagree.", action: "Pick one.", pages: [], effort: "drift" },
      { title: "Other item", kind: "followup", why: "", action: "", pages: [], effort: "grocery" },
    ],
    themes: [{ name: "Reader", efforts: ["drift", "grocery", "visuals"] }],
    efforts: [
      e("drift", driftName, [
        { id: "plans/drift.mdx", role: "plan" },
        { id: "archive/drift-report.mdx", role: "report", derivedFrom: "plans/drift.mdx" },
        { id: "plans/drift-followup.mdx", role: "followup", derivedFrom: "archive/drift-report.mdx" },
        { id: "plans/gone.mdx", role: "reference" },
      ], {
        aliases: ["Stale check"],
        oneLine: "Find what a page change made untrue, starting at ⟦plans/drift.mdx⟧.",
        next: "Land the follow-up ⟦plans/drift-followup.mdx⟧.",
        why: "The plan, its report and the follow-up grew from one another; ⟦plans/gone.mdx⟧ was removed.",
        related: [{ id: "visuals", why: "Shares the reader." }],
        daily: driftDaily(runAtMs),
        // Effort-names P1: the run's suggested name, shown read-only.
        proposedName: "Drift and stale checks",
        proposedWhy: "⟦plans/drift-followup.mdx⟧ widened the work.",
      }),
      e("drift-ui", "Drift UI", [{ id: "plans/drift-ui.mdx", role: "plan" }], { parent: "drift", state: "proposed" }),
      e("grocery", "Grocery bot", [{ id: "plans/grocery.mdx", role: "plan" }], { state: "cooling" }),
      e("visuals", "Visual components", [{ id: "plans/visuals.mdx", role: "plan" }], { state: "shipped" }),
      e("held", "Held work", [{ id: "plans/held.mdx", role: "plan" }], { state: "blocked" }),
      // Every page gone, and a related effort a later run dropped.
      e("ghost", "Ghost work", [{ id: "plans/gone.mdx", role: "plan" }], { state: "quiet", related: [{ id: "vanished", why: "" }] }),
    ],
    loose: [],
  });
}

/** One effort, one retired id (P6). */
function declaredMapJson(runAtMs: number): string {
  return JSON.stringify({
    version: 1,
    wiki: DECLARED,
    runAtMs,
    model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * DAY, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 1, threads: 0, logEntries: 0, digestChars: 1, warnings: [] },
    summary: "",
    needsYou: [],
    themes: [],
    efforts: [
      { id: "drift", name: "Drift check", aliases: [], oneLine: "", state: "active", pages: [{ id: "plans/drift.mdx", role: "plan" }], why: "", confidence: 0.9, next: "", related: [], daily: [] },
    ],
    retired: [{ id: "parked", name: "Parked work", lastActive: Date.parse("2026-09-14T10:00:00Z") }],
    loose: [],
  });
}

let server: ChildProcess | undefined;
const roots: Record<string, string> = {};

test.beforeAll(async () => {
  const now = Date.now();
  for (const name of [WIKI, NOMAP, LIVE]) {
    const root = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${name}-`));
    roots[name] = root;
    await mkdir(path.join(root, "plans"), { recursive: true });
    await mkdir(path.join(root, "archive"), { recursive: true });
    await writeFile(path.join(root, "plans/drift.mdx"), md("Drift plan", "in-flight"), "utf8");
    await writeFile(path.join(root, "archive/drift-report.mdx"), md("Drift report"), "utf8");
    await writeFile(path.join(root, "plans/drift-followup.mdx"), md("Drift follow-up", "proposed"), "utf8");
    await writeFile(path.join(root, "plans/drift-ui.mdx"), md("Drift UI plan"), "utf8");
    await writeFile(path.join(root, "plans/grocery.mdx"), md("Grocery plan"), "utf8");
    await writeFile(path.join(root, "plans/visuals.mdx"), md("Visuals plan", "shipped"), "utf8");
    await writeFile(path.join(root, "plans/held.mdx"), md("Held plan"), "utf8");
  }
  wikiRunAt = now - 2 * HOUR;
  await writeFile(path.join(roots[WIKI]!, ".work-map.json"), mapJson(wikiRunAt), "utf8");
  // A project facet on the map wiki, for the facet-change test: two pages name
  // the project in frontmatter.
  await writeFile(path.join(roots[WIKI]!, ".wiki-reader.json"), JSON.stringify({ project: { frontmatter: ["project"] } }), "utf8");
  for (const [rel, title] of [["plans/drift-ui.mdx", "Drift UI plan"], ["plans/grocery.mdx", "Grocery plan"]] as const) {
    await writeFile(path.join(roots[WIKI]!, rel), `---\ntitle: ${title}\nproject: reader\n---\n\nBody of ${title}.\n`, "utf8");
  }
  await writeFile(path.join(roots[LIVE]!, ".work-map.json"), mapJson(now - 2 * HOUR, LIVE), "utf8");
  roots[DECLARED] = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${DECLARED}-`));
  await mkdir(path.join(roots[DECLARED]!, "plans"), { recursive: true });
  await writeFile(path.join(roots[DECLARED]!, "plans/drift.mdx"), md("Drift plan", "in-flight"), "utf8");
  await writeFile(path.join(roots[DECLARED]!, "plans/parked.mdx"), `---\ntitle: Parked plan\neffort: parked\n---\n\nBody.\n`, "utf8");
  await writeFile(path.join(roots[DECLARED]!, ".work-map.json"), declaredMapJson(now - 2 * HOUR), "utf8");
  commitAll(roots[DECLARED]!, now - 3 * HOUR);
  // Written after the run, untracked: not in the map, but declares the drift effort.
  await writeFile(path.join(roots[DECLARED]!, "plans/drift-today.mdx"), `---\ntitle: Drift today\neffort: drift\n---\n\nBody.\n`, "utf8");
  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WORK_MAP_WIKIS: "",
      WIKI_DIR: "",
      WIKI_EXTRA: [WIKI, NOMAP, LIVE, DECLARED].map((n) => `${n}=${roots[n]}`).join(","),
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${NOMAP}`);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  for (const r of Object.values(roots)) await rm(r, { recursive: true, force: true });
});

const effortParam = (page: Page) => new URL(page.url()).searchParams.get("effort");

async function expectDriftPage(page: Page): Promise<void> {
  const ef = page.locator("#wikiEffortPage");
  await expect(ef).toHaveAttribute("data-effort", "drift");
  await expect(ef.locator("h1")).toHaveText("Drift check");
  await expect(ef.locator(".wiki-ef-tldr")).toContainText("Find what a page change made untrue");
  await expect(ef.locator(".wiki-ef-tldr")).toContainText("Next: Land the follow-up Drift follow-up.");
  // Lineage order, each page with its role; a gone page is counted, not listed.
  await expect(ef.locator(".wiki-ef-plink")).toHaveText(["Drift plan", "Drift report", "Drift follow-up"]);
  await expect(ef.locator(".wiki-ef-page").nth(2)).toHaveAttribute("data-depth", "2");
  await expect(ef.locator(".wiki-ef-page").first().locator(".wiki-ef-role")).toHaveText("plan");
  await expect(ef.locator(".wiki-ef-page").first().locator(".wiki-status")).toHaveText("in-flight");
  await expect(ef.locator(".wiki-ef-metarow")).toContainText("3 pages (1 no longer in the wiki)");
  await expect(ef.locator(".wiki-ef-crumbs")).toContainText("Efforts");
  await expect(ef.locator(".wiki-ef-crumb-theme")).toHaveText("Reader");
  await expect(ef.locator(".wiki-ef-need")).toHaveCount(1);
  const sessionsSince = wikiRunAt - 8 * DAY;
  await expect(ef.locator(".wiki-ef-day")).toHaveCount(activityStrip(driftDaily(wikiRunAt), wikiRunAt, sessionsSince).length);
  const from = sessionsFromDay(driftDaily(wikiRunAt), wikiRunAt, sessionsSince);
  await expect(ef.locator(".wiki-ef-strip-sum")).toHaveText(`6 commits on 4 days · 3 sessions since ${from}`);
  await expect(ef.locator(".wiki-ef-run:not(.old) .wiki-ef-day").first()).toHaveAttribute("title", new RegExp(`^${from}:`));
  await expect(ef.locator(".wiki-ef-sess")).toHaveCount(2);
  await expect(ef).not.toContainText("0 sessions");
  const conn = page.locator("#connBody");
  await expect(conn).toContainText("Related efforts (1)");
  await expect(conn.locator('[data-effort-link="visuals"]')).toBeVisible();
  await expect(conn).toContainText("Also in Reader (1)");
  await expect(conn.locator('[data-effort-link="grocery"]')).toBeVisible();
}

test("an effort opens from the Your work card; Back, Forward, reload and a pasted URL keep it", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
  const card = page.locator("#wikiWorkCard");
  await expect(card).toBeVisible();
  const link = card.locator('a.wiki-wm-effort-name[data-effort-link="drift"]');
  await expect(link).toHaveText("Drift check");
  await link.click();
  await expectDriftPage(page);
  expect(effortParam(page)).toBe("drift");
  expect(new URL(page.url()).searchParams.get("wiki")).toBe(WIKI);
  await expect(page.locator(".wiki-start")).toHaveCount(0);

  await page.goBack();
  await expect(page.locator(".wiki-start")).toBeVisible();
  await expect(page.locator("#wikiWorkCard")).toBeVisible();
  await expect(page.locator("#wikiEffortPage")).toHaveCount(0);
  expect(effortParam(page)).toBeNull();

  await page.goForward();
  await expectDriftPage(page);

  await page.reload();
  await expectDriftPage(page);

  const fresh = await page.context().newPage();
  await fresh.goto(`${BASE}/wiki?wiki=${WIKI}&effort=drift`);
  await expectDriftPage(fresh);
  await fresh.close();
});

/** Click the `reader` project chip and wait for the URL to carry it. */
async function pickReaderChip(page: Page): Promise<void> {
  await page.locator("#wikiFiltersBtn").click();
  await page.locator('#projectChips [data-project="reader"]').click();
  await expect.poll(() => new URL(page.url()).searchParams.get("project")).toBe("reader");
}

/** The strip's geometry at a viewport width: every session dot is painted
 *  (the topmost element at its centre), no run label is clipped, and the strip
 *  itself scrolls sideways or not. */
async function stripGeometry(page: Page) {
  return page.locator("#wikiEffortPage .wiki-ef-strip").evaluate((strip) => {
    // Scroll the page to the strip, never the strip itself: a dot's own
    // scrollIntoView scrolls the clipping strip to it and hides the clip.
    strip.scrollIntoView({ block: "center" });
    const dots = Array.from(strip.querySelectorAll<HTMLElement>(".wiki-ef-sess")).map((d) => {
      // Where the strip scrolls, bring the dot's CELL into view sideways.
      d.parentElement!.scrollIntoView({ block: "nearest", inline: "nearest" });
      const box = strip.getBoundingClientRect();
      const r = d.getBoundingClientRect();
      const inside = r.top >= box.top && r.bottom <= box.bottom && r.left >= box.left && r.right <= box.right;
      return inside && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === d;
    });
    const clippedLabels = Array.from(strip.querySelectorAll<HTMLElement>(".wiki-ef-run-label"))
      .filter((l) => l.scrollWidth > l.clientWidth)
      .map((l) => `${l.textContent} ${l.scrollWidth}>${l.clientWidth}`);
    return { dots, clippedLabels, scrolls: strip.scrollWidth > strip.clientWidth, tabindex: strip.getAttribute("tabindex"), name: strip.getAttribute("aria-label") };
  });
}

// ── The effort page against a background listing refresh ──────────────
// Each test starts the LIVE wiki from the base map, then rewrites the map
// and/or adds a page on disk and forces a listing refetch (throttle passed,
// tab focus), the way an organize run or a page edit lands under a reader.

let liveN = 0;
async function writeLiveMap(runAtMs: number, driftName = "Drift check"): Promise<void> {
  await writeFile(path.join(roots[LIVE]!, ".work-map.json"), mapJson(runAtMs, LIVE, driftName), "utf8");
}
async function addLivePage(): Promise<string> {
  const title = `Live page ${++liveN}`;
  await writeFile(path.join(roots[LIVE]!, `live-${liveN}.md`), md(title), "utf8");
  return title;
}
/** Pass the client throttle and focus the tab; resolves once the listing GET answered. */
async function refetchListing(page: Page): Promise<void> {
  const answered = page.waitForResponse((r) => r.url().includes("/api/wiki/pages"));
  await page.clock.fastForward(WIKI_REFETCH_MIN_INTERVAL_MS + 1_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await answered;
}
async function openLiveDrift(page: Page, name = "Drift check"): Promise<void> {
  await writeLiveMap(Date.now() - 2 * HOUR);
  await page.clock.install();
  await page.goto(`${BASE}/wiki?wiki=${LIVE}&effort=drift`);
  await expect(page.locator("#wikiEffortPage h1")).toHaveText(name);
}

const THEMES: { label: string; stored: string | null; scheme: "light" | "dark" }[] = [
  { label: "Light", stored: "light", scheme: "dark" },
  { label: "Dark", stored: "dark", scheme: "light" },
  { label: "Reading mode", stored: "reading", scheme: "light" },
  { label: "Light reading mode", stored: "paper-light", scheme: "dark" },
  { label: "System light", stored: null, scheme: "light" },
  { label: "System dark", stored: null, scheme: "dark" },
];

async function sweep(page: Page, selector: string, label: string): Promise<{ low: string[]; min: number; classes: string[] }> {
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
  return { low: ratios.flatMap((r, i) => (r < 4.5 ? [`${label}: ${what[i]} ${r.toFixed(2)}`] : [])), min: Math.min(...ratios), classes };
}

/** The `.wiki-ef-*` classes the stylesheet styles: each must be painted in a
 *  swept state, or the sweep never measured it. */
async function styledEffortClasses(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out = new Set<string>();
    for (const sheet of Array.from(document.styleSheets)) {
      for (const rule of Array.from(sheet.cssRules)) {
        const sel = (rule as CSSStyleRule).selectorText;
        if (sel) for (const m of sel.matchAll(/\.(wiki-ef-[\w-]+)/g)) out.add(m[1]!);
      }
    }
    return [...out].sort();
  });
}

/** Classes that paint no text of their own, or only in a state this sweep
 *  reaches through another test. */
const UNSWEPT = new Set([
  "wiki-ef-day",
  "wiki-ef-cells",
  "wiki-ef-run",
  "wiki-ef-strip",
  // The theme page's own classes (themes map P3): a work map never paints
  // them; `e2e/wiki-theme-page.spec.ts` sweeps them in every theme.
  "wiki-ef-hubs",
  "wiki-ef-weekly",
  "wiki-ef-weekbox",
  "wiki-ef-week-foot",
  "wiki-ef-week-first",
  "wiki-ef-week-last",
]);

/** The chips this sweep alone measures since the board dropped them: where each
 *  paints and the ink its rule gives it. `held` has no plan_status and shipped is
 *  read off drift's Related row, because a blocked or shipped plan pill on a page
 *  row is under 4.5:1 in the light themes, which is not this chip's measure. */
const STATE_CHIPS = [
  { cls: "wm-state-active", effort: "drift", pane: "#wikiEffortPage", ink: "--accent-light" },
  { cls: "wm-state-blocked", effort: "held", pane: "#wikiEffortPage", ink: "--tone-warn" },
  { cls: "wm-state-shipped", effort: "drift", pane: "#connBody", ink: "--tone-good" },
];

test("a name proposal shows under the title with Rename and Keep disabled, legible in every theme; none without one", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&effort=drift`);
  const ef = page.locator("#wikiEffortPage");
  await expect(ef.locator("h1")).toHaveText("Drift check");
  const line = ef.locator(".wiki-ef-proposal");
  await expect(line).toHaveText("Suggested name: «Drift and stale checks» — Drift follow-up widened the work. Rename · Keep");
  const buttons = line.locator("button");
  await expect(buttons).toHaveText(["Rename", "Keep"]);
  for (const b of await buttons.all()) {
    await expect(b).toBeDisabled();
    await expect(b).toHaveAttribute("title", /only suggests a name/);
  }
  // The why's page link opens the page.
  await expect(line.locator('a[href*="drift-followup"]')).toHaveText("Drift follow-up");
  // Directly under the title.
  expect(await ef.locator("h1 + .wiki-ef-proposal").count()).toBe(1);

  for (const t of THEMES) {
    await page.emulateMedia({ colorScheme: t.scheme });
    await page.evaluate((v) => (v === null ? localStorage.removeItem("muninn-theme") : localStorage.setItem("muninn-theme", v)), t.stored);
    await page.reload();
    await expect(line).toBeVisible();
    const { low } = await sweep(page, "#wikiEffortPage .wiki-ef-proposal", t.label);
    expect(low).toEqual([]);
  }

  await page.goto(`${BASE}/wiki?wiki=${WIKI}&effort=grocery`);
  await expect(ef.locator("h1")).toHaveText("Grocery bot");
  await expect(ef.locator(".wiki-ef-proposal")).toHaveCount(0);
});
