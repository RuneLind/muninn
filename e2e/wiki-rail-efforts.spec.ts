/**
 * /wiki rail — `group by effort` (plan `muninn-wiki-work-map`, P4 + D14,
 * D2/D4/D8): Activity folds under the work map's efforts.
 *
 * What only a real page holds (the rule itself is `wiki-effort-rail.test.ts`):
 *  1. Activity shows one fold row per effort with a page in Activity, at its
 *     newest Activity page's slot; up to three of the moving efforts (active,
 *     blocked, proposed) start open, the most recent first; pages in no effort
 *     stay rows.
 *  2. D14: in the mode no Work threads section or label draws (Pick up stays);
 *     each fold lists every page of its effort in the listing, the newest
 *     eight shown and «+N more», with role chips; a derived page sits one
 *     level deeper than its source (plan `muninn-wiki-rail-effort-headings`,
 *     D4). Each page is ONE row. The summary is in the heading's ⓘ popover (D3).
 *  3. A click anywhere on the heading folds it without navigating (D2);
 *     «Open →» opens `?effort=<id>` (and clears the active row) without
 *     folding. Toggle, ⓘ and «Open →» are Tab stops in that order, Enter and
 *     Space on the toggle fold, and Enter on «Open →» keeps focus on it
 *     through the rail's repaint. The open page inside a closed fold forces
 *     it open (toggle disabled) until the reader leaves the page.
 *     «+N more» is a Tab stop, and focus stays on it (then «Show fewer»)
 *     through the repaint. The open page behind «+N more» forces its fold
 *     open and is shown. The ⓘ popover opens on click or Enter, closes on
 *     Escape with focus back on ⓘ (after a repaint too), and Tab and
 *     Shift+Tab leave it to the heading's «Open →» and to ⓘ.
 *     The state words (D8) measure 4.5:1 or more on the rail's ground in the
 *     four themes.
 *  4. Unchecking `group by effort` draws the pre-P4 rail — Work threads back,
 *     plain Activity — and stores `toggle:no-efforts`, through a reload;
 *     re-checking removes it.
 *     A failed map GET draws Work threads too (X1), and Pick up reads its card.
 *  5. A wiki with no map draws plain Activity, with no checkbox.
 *  6. Families still group the pages in no effort.
 *  7. One map cache: the start view's card, the rail and the effort page send
 *     one GET per run time, and a map the card's ↻ poll receives reaches the
 *     rail. Opening an effort from its own forced-open fold releases it.
 *  8. «Earlier work» PR 2 (plan `muninn-wiki-rail-earlier-work`, D8 as
 *     amended by D10), on a fourth wiki: a series one fold holds 40% of is a
 *     closed sub-fold at that fold's foot, off the shelf, keyed by the
 *     series' own fold key; a series two folds hold 30% + 20% of stays on the
 *     shelf with a line naming both; the open page in the moved series forces
 *     the fold and the sub-fold open. Both themes at the 300 px rail.
 *
 * One muninn over two temp wikis (one with a seeded `.work-map.json`, one
 * without) and one fake `node:http` claude-usage with one session, so Work
 * threads and Pick up are on screen. Synthetic names only. No model calls;
 * the only writes are the reader's localStorage.
 *
 * SPAWN ENV: `e2eEnv()` blanks `CLAUDE_USAGE_URL`, so it is set AFTER it.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { stubBootLine } from "./wiki-work-card-fixture.ts";
import { paintedContrast, token } from "./contrast.ts";
import { closedFoldKey } from "../src/dashboard/views/components/wiki-groups.ts";

// The Your work card asks for its boot line; answered with a fixed payload so no spec runs git here or reaches GitHub.
test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const PORT = e2ePort("wiki-rail-efforts");
const LEDGER_PORT = e2ePort("wiki-rail-efforts/ledger");
const BASE = `http://127.0.0.1:${PORT}`;
const LEDGER_BASE = `http://127.0.0.1:${LEDGER_PORT}`;
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const MAP = "e2e-rail-efforts";
const NOMAP = "e2e-rail-efforts-nomap";
/** The map wiki again, in Norwegian with Overview as its default lens
 *  (effort-headings D5, D7). */
const NOWIKI = "e2e-rail-efforts-no";
const LENS_KEY = "muninn.wiki.lens.v1";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const FOLDS = (wiki: string) => `muninn.wiki.folds.v1:${wiki}`;
/** The fourth wiki (PR 2 of `muninn-wiki-rail-earlier-work`): series overlapping efforts. */
const SER = "e2e-rail-efforts-series";
/** relPath, hours since its last change, effort, series. Effort pages at 1–3 h
 *  put each fold in Activity; the rest are 30 days old, out of Activity, so no
 *  series is ranked there (D9). Fag RAG: 2 of 5 in Prod (40%, moves). Shipping
 *  pipeline: 3 of 10 in Rev, 2 in Meth (30% + 20%, stays: D10). */
const SER_PAGES: [string, number, string | null, string | null][] = [
  ["plans/prod-1.md", 1, "prod", null],
  ["plans/rev-1.md", 2, "rev", null],
  ["plans/meth-1.md", 3, "meth", null],
  ...Array.from({ length: 5 }, (_, i): [string, number, string | null, string] => [`plans/fag-${i + 1}.md`, 30 * 24 + i, i < 2 ? "prod" : null, "fag"]),
  ...Array.from({ length: 10 }, (_, i): [string, number, string | null, string] => [`plans/ship-${i + 1}.md`, 30 * 24 + i, i < 3 ? "rev" : i < 5 ? "meth" : null, "ship"]),
];
const SER_LABEL: Record<string, string> = { fag: "Fag RAG", ship: "Shipping pipeline" };

function serMapJson(runAtMs: number): string {
  const e = (id: string, name: string) => ({
    id, name, aliases: [], oneLine: "", state: "active",
    pages: SER_PAGES.filter((p) => p[2] === id).map((p, i) => ({ id: p[0], role: i === 0 ? "plan" : "report" })),
    why: "", confidence: 0.9, next: "", related: [], daily: [],
  });
  return JSON.stringify({
    version: 1, wiki: SER, runAtMs, model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * DAY, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 3, threads: 0, logEntries: 0, digestChars: 1, warnings: [] },
    summary: "", themes: [], needsYou: [],
    // Meth's long name makes Shipping pipeline's shelf line wrap at 300 px.
    efforts: [e("prod", "Prod work"), e("rev", "Rev work"), e("meth", "Meth work across every pipeline review round")],
    loose: [],
  });
}

/** relPath, title, hours since its last change, effort, plan_status. */
const PAGES: [string, string, number, string | null, string?][] = [
  // Epsilon: one page in Activity, nine older ones (20 days, out of
  // Activity) that only its fold lists — ten in all, so «+2 more» past the
  // cut of eight. eps-5 is derived from eps-2 (EPS_DERIVED).
  ["plans/eps-1.md", "Epsilon one", 0.5, "epsilon", "in-flight"],
  ...Array.from({ length: 9 }, (_, i): [string, string, number, string] => [`plans/eps-${i + 2}.md`, `Epsilon ${i + 2}`, 20 * 24 + i + 1, "epsilon"]),
  ["plans/alpha-one.md", "Alpha one", 1, "alpha", "in-flight"],
  ["notes/plain-one.md", "Plain one", 1.5, null],
  ["plans/beta-one.md", "Beta one", 2, "beta"],
  ["plans/beta-thread.md", "Beta thread page", 2.5, "beta"],
  ["plans/gamma-one.md", "Gamma one", 3, "gamma"],
  ["plans/delta-one.md", "Delta one", 4, "delta"],
  ["plans/alpha-two.md", "Alpha two", 5, "alpha", "shipped"],
  ["plans/alpha-ui.md", "Alpha UI", 6, "alpha-ui"],
  // A stem family in no effort, old enough to stay out of Activity.
  ["notes/kit-tool-one.md", "Kit tool one", 20 * 24, null],
  ["notes/kit-tool-two.md", "Kit tool two", 20 * 24, null],
  ["notes/kit-tool-three.md", "Kit tool three", 20 * 24, null],
];
const THREAD_PAGE = "plans/beta-thread.md";
/** Efforts in Activity order, and which start open: the three newest among
 *  active, blocked and proposed (beta is cooling, delta quiet). */
const EFFORT_ORDER = ["epsilon", "alpha", "beta", "gamma", "delta", "alpha-ui"];
const OPEN_DEFAULT = ["epsilon", "alpha", "gamma"];
const EPS_ONELINE = "Ship ⟦plans/eps-1.md⟧ and then the long tail of every follow-up the effort has collected over a very long time";
/** Page → the page it was derived from, on the map (D4). */
const EPS_DERIVED: Record<string, string> = { "plans/eps-5.md": "plans/eps-2.md" };
/** Epsilon's shown rows in lineage order: eps-5 under eps-2. */
const EPS_SHOWN = ["plans/eps-1.md", "plans/eps-2.md", "plans/eps-5.md", "plans/eps-3.md", "plans/eps-4.md", "plans/eps-6.md", "plans/eps-7.md", "plans/eps-8.md"];

function mapJson(runAtMs: number, rename: Record<string, string> = {}, wiki = MAP): string {
  const e = (id: string, name: string, pages: string[], extra: Record<string, unknown> = {}) => ({
    id, name: rename[id] ?? name, aliases: [], oneLine: "", state: "active",
    pages: pages.map((p, i) => ({ id: p, role: i === 0 ? "plan" : "report", ...(EPS_DERIVED[p] ? { derivedFrom: EPS_DERIVED[p] } : {}) })),
    why: "", confidence: 0.9, next: "", related: [], daily: [], ...extra,
  });
  const of = (id: string) => PAGES.filter((p) => p[3] === id).map((p) => p[0]);
  return JSON.stringify({
    version: 1, wiki, runAtMs, model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * DAY, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 8, threads: 1, logEntries: 0, digestChars: 1, warnings: [] },
    summary: "", themes: [],
    needsYou: [{ title: "Pick a shape", kind: "decision", why: "", action: "", pages: [], effort: "alpha" }],
    efforts: [
      e("epsilon", "Epsilon work with a rather long name that has to ellipsize", of("epsilon"), { oneLine: EPS_ONELINE }),
      e("alpha", "Alpha work", of("alpha")),
      e("alpha-ui", "Alpha UI work", of("alpha-ui"), { parent: "alpha", state: "proposed" }),
      e("beta", "Beta work", of("beta"), { state: "cooling" }),
      e("gamma", "Gamma work", of("gamma")),
      e("delta", "Delta work", of("delta"), { state: "quiet" }),
    ],
    loose: [],
  });
}

const roots: Record<string, string> = {};
let server: ChildProcess | undefined;
let ledger: Server | undefined;

function startLedger(): Promise<Server> {
  const at = NOW - 2.5 * HOUR;
  const srv = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const json = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname !== "/api/files") {
      res.writeHead(404).end();
      return;
    }
    const root = roots[MAP]!;
    if (url.searchParams.get("sessions") === "1") {
      return json({
        form: "sessions", root, since: Number(url.searchParams.get("since")), until: Date.now(), limit: 200, truncated: false,
        sessions: [{
          id: "t1", provider: "claude", title: "session t1", first: at - 30 * 60_000, last: at, bulk: false,
          text: { from: "prompt", paths: [THREAD_PAGE], links: [], files: [] },
          files: [{ p: THREAD_PAGE, edits: 3, firstMs: at - 30 * 60_000, lastMs: at }],
        }],
      });
    }
    if (url.searchParams.get("until")) return json({ root, pages: [], pageCount: 0, bulk: 10, limit: 5000, truncated: false, until: Number(url.searchParams.get("until")) });
    json({ root, pages: [{ p: THREAD_PAGE, w: at, s: 1 }], pageCount: 1, bulk: 10, limit: 5000, truncated: false });
  });
  return new Promise((resolve) => srv.listen(LEDGER_PORT, "127.0.0.1", () => resolve(srv)));
}

test.beforeAll(async () => {
  for (const name of [MAP, NOMAP, NOWIKI]) {
    const root = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${name}-`));
    roots[name] = root;
    // Activity ranks by change recency alone, so the hours above are its order.
    const lang = name === NOWIKI ? { language: "no", defaultLens: "overview" } : {};
    await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ activity: { agePenalty: 0, hubPenalty: 0, planBoost: 0, rows: 12 }, ...lang }), "utf8");
    for (const [rel, title, hours, , status] of PAGES) {
      const abs = path.join(root, rel);
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, ["---", `title: ${title}`, "created: 2025-01-01", ...(status ? [`plan_status: ${status}`] : []), "---", "", `Body of ${title}.`, ""].join("\n"), "utf8");
      const stamp = new Date(NOW - hours * HOUR);
      await utimes(abs, stamp, stamp);
    }
  }
  await writeFile(path.join(roots[MAP]!, ".work-map.json"), mapJson(NOW - HOUR / 2), "utf8");
  await writeFile(path.join(roots[NOWIKI]!, ".work-map.json"), mapJson(NOW - HOUR / 2, {}, NOWIKI), "utf8");
  {
    const root = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${SER}-`));
    roots[SER] = root;
    await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ activity: { agePenalty: 0, hubPenalty: 0, planBoost: 0, rows: 12 } }), "utf8");
    for (const [rel, hours, , series] of SER_PAGES) {
      const abs = path.join(root, rel);
      await mkdir(path.dirname(abs), { recursive: true });
      // fag-1 and fag-2 (in Prod) are no plans, so the series' newest plan is
      // fag-3, a nested row with the latest dot.
      const plan = rel === "plans/fag-1.md" || rel === "plans/fag-2.md" ? [] : ["plan_status: shipped"];
      const fm = series ? [`series: ${series}`, `series_label: ${SER_LABEL[series]}`, ...plan] : ["plan_status: in-flight"];
      await writeFile(abs, ["---", `title: ${rel.slice(6, -3)}`, "created: 2025-01-01", ...fm, "---", "", "Body.", ""].join("\n"), "utf8");
      const stamp = new Date(NOW - hours * HOUR);
      await utimes(abs, stamp, stamp);
    }
    // fag-3's same-stem attachment: a child row under a nested member.
    await writeFile(path.join(root, "plans/fag-3.html"), "<!doctype html><title>fag-3 page</title><p>Body.</p>", "utf8");
    await utimes(path.join(root, "plans/fag-3.html"), new Date(NOW - 30 * DAY), new Date(NOW - 30 * DAY));
    await writeFile(path.join(root, ".work-map.json"), serMapJson(NOW - HOUR / 2), "utf8");
  }
  ledger = await startLedger();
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
      WIKI_EXTRA: `${MAP}=${roots[MAP]},${NOMAP}=${roots[NOMAP]},${NOWIKI}=${roots[NOWIKI]},${SER}=${roots[SER]}`,
      CLAUDE_USAGE_URL: LEDGER_BASE,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${MAP}`);
  const warm = Date.now() + 20_000;
  for (;;) {
    const b = (await (await fetch(`${BASE}/api/wiki/pages?wiki=${MAP}&refresh=1`)).json()) as { work?: { threads: unknown[] } };
    if (b.work?.threads.length === 1) break;
    if (Date.now() > warm) throw new Error("the work-sessions memo never warmed");
    await new Promise((r) => setTimeout(r, 300));
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  await new Promise<void>((resolve) => (ledger ? ledger.close(() => resolve()) : resolve()));
  for (const r of Object.values(roots)) await rm(r, { recursive: true, force: true });
});

const effortRows = (page: Page) => page.locator("#wikiList .wiki-list-group.effort");
const effortRow = (page: Page, id: string) => page.locator(`#wikiList .wiki-list-group.effort[data-effort="${id}"]`);
/** The heading's toggle: the chevron and the name, one button (D2). */
const toggle = (page: Page, id: string) => effortRow(page, id).locator("button.wiki-effort-toggle");
const headName = (page: Page, id: string) => toggle(page, id).locator(".wiki-effort-name");
const info = (page: Page, id: string) => effortRow(page, id).locator("button.wiki-effort-info");
const openLink = (page: Page, id: string) => effortRow(page, id).locator("a.wiki-effort-open");
const pop = (page: Page) => page.locator("#wikiEffortPop");
/** Click «Open →». It shows on the heading's hover, and hidden it takes no
 *  pointer (the click would land on the toggle's layer), so hover first. */
async function clickOpen(page: Page, id: string): Promise<void> {
  await effortRow(page, id).hover();
  await openLink(page, id).click();
}
/** Which element holds focus, as `tag:class:data-effort-link`. */
const focusedEffortLink = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement;
    return a ? `${a.tagName}:${a.className}:${a.getAttribute("data-effort-link")}` : null;
  });
const pageRow = (page: Page, rel: string) => page.locator(`#wikiList .wiki-list-item[data-relpath="${rel}"]`);

/** Open the wiki; `threads` says whether the Work threads section draws
 *  (off in `group by effort`, D14). */
async function open(page: Page, wiki = MAP, folds?: string[], threads = wiki !== MAP): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  if (folds) await page.addInitScript(([k, v]) => localStorage.setItem(k as string, v as string), [FOLDS(wiki), JSON.stringify(folds)] as const);
  await page.goto(`${BASE}/wiki?wiki=${wiki}`);
  await expect(page.locator('.wiki-list-sec[data-section="activity"]')).toHaveCount(1);
  if (wiki === MAP) await expect(effortRows(page).first()).toBeVisible();
  await expect(page.locator('.wiki-list-sec[data-section="threads"]')).toHaveCount(threads ? 1 : 0);
}

/** Tab forward until `target` holds focus, at most `max` presses. */
async function tabTo(page: Page, target: ReturnType<Page["locator"]>, max = 25): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

async function relPathsOnRail(page: Page): Promise<string[]> {
  return page.locator("#wikiList .wiki-list-item[data-relpath]").evaluateAll((els) => els.map((e) => e.getAttribute("data-relpath")!));
}

test.describe("Wiki rail: group by effort", () => {
  test("Activity folds by effort, three moving efforts open, no Work threads, one row per page across Pick up and Activity", async ({ page }) => {
    await open(page);
    await expect(effortRows(page)).toHaveCount(EFFORT_ORDER.length);
    expect(await effortRows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-effort")))).toEqual(EFFORT_ORDER);
    for (const id of EFFORT_ORDER) {
      await expect(toggle(page, id)).toHaveAttribute("aria-expanded", OPEN_DEFAULT.includes(id) ? "true" : "false");
    }
    // The heading: the name in the toggle, ✋ and the age on line one, the
    // state word, the page count and the roll-up on line two.
    await expect(headName(page, "alpha")).toHaveText("Alpha work");
    await expect(page.getByRole("button", { name: "Alpha work", exact: true })).toHaveCount(1);
    // ✋ counts the map's Needs-you items for the effort.
    await expect(effortRow(page, "alpha").locator(".wiki-effort-moves")).toHaveText("✋ 1");
    await expect(effortRow(page, "alpha").locator(".wiki-effort-meta")).toHaveText(/^active\s·\s2 pages\s·\s1 in-flight\s·\s1 shipped$/);
    await expect(effortRow(page, "beta").locator(".wiki-effort-meta")).toContainText("cooling");
    await expect(effortRow(page, "alpha").locator(".wiki-effort-age")).toHaveText("1h");
    // The toggle's title says what ✋ and the age, under its layer, mean.
    await expect(toggle(page, "alpha")).toHaveAttribute("title", "Open or close: Alpha work · ✋ 1 in Needs you · newest page drawn here 1h ago");
    // Open folds draw their pages as members; closed ones draw none.
    await expect(pageRow(page, "plans/alpha-one.md")).toHaveClass(/member/);
    await expect(pageRow(page, "plans/alpha-two.md")).toHaveClass(/member/);
    await expect(pageRow(page, "plans/delta-one.md")).toHaveCount(0);
    await expect(pageRow(page, "plans/alpha-ui.md")).toHaveCount(0);
    // A page in no effort stays an ordinary Activity row.
    await expect(pageRow(page, "notes/plain-one.md")).toHaveAttribute("data-section", "activity");
    await expect(pageRow(page, "notes/plain-one.md")).not.toHaveClass(/member/);
    // No Work threads section or label: the card that would claim beta's
    // thread page draws nowhere, so the (closed) beta fold holds it. Pick up stays.
    await expect(page.locator("#wikiList .wiki-thread-card")).toHaveCount(0);
    await expect(page.locator("#wikiList [data-work-group-menu]")).toHaveCount(0);
    await expect(pageRow(page, THREAD_PAGE)).toHaveCount(0);
    await toggle(page, "beta").click();
    await expect(pageRow(page, THREAD_PAGE)).toHaveAttribute("data-section", "activity");
    await expect(pageRow(page, THREAD_PAGE)).toHaveClass(/member/);
    await expect(page.locator(`#wikiList .wiki-pickup-row[data-pickup="${THREAD_PAGE}"]`)).toHaveCount(1);
    // One row per page over the whole rail (Pick up rows are pointers).
    const rels = await relPathsOnRail(page);
    expect(rels.length).toBe(new Set(rels).size);
    expect(rels.filter((r) => r === "plans/beta-one.md")).toHaveLength(1);
  });

  test("D14 + D4: an open fold lists its newest eight in lineage order, a derived page one level deeper, «+N more» that expands, role chips", async ({ page }) => {
    await open(page);
    const body = (id: string) =>
      page.locator(`#wikiList .wiki-list-item.member`).evaluateAll(
        (els, name) => els.filter((e) => (e.getAttribute("title") ?? "").includes(`In the ${name} effort`)).map((e) => e.getAttribute("data-relpath")),
        id,
      );
    const EPS_NAME = "Epsilon work with a rather long name that has to ellipsize";
    expect(await body(EPS_NAME)).toEqual(EPS_SHOWN);
    // The derived page hangs one level deeper than its source.
    await expect(pageRow(page, "plans/eps-2.md")).toHaveAttribute("data-tree-level", "0");
    await expect(pageRow(page, "plans/eps-5.md")).toHaveAttribute("data-tree-level", "1");
    const lvl = (rel: string) => pageRow(page, rel).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
    expect(await lvl("plans/eps-5.md")).toBeGreaterThan(await lvl("plans/eps-2.md"));
    const more = page.locator('#wikiList .wiki-effort-more[data-fold-key="effort-all:epsilon"]');
    await expect(more).toHaveText("+2 more");
    // The roll-up counts every page of the fold, hidden ones too.
    await expect(effortRow(page, "epsilon").locator(".wiki-effort-meta")).toContainText("10 pages");
    await expect(effortRow(page, "epsilon").locator(".wiki-effort-meta")).toContainText("1 in-flight");
    // No intro block in the rail (D3).
    await expect(page.locator("#wikiList .wiki-effort-intro")).toHaveCount(0);
    // Role chips on the fold's rows.
    await expect(pageRow(page, "plans/eps-1.md").locator(".wiki-effort-role")).toHaveText("plan");
    await expect(pageRow(page, "plans/eps-2.md").locator(".wiki-effort-role")).toHaveText("report");
    await expect(pageRow(page, "notes/plain-one.md").locator(".wiki-effort-role")).toHaveCount(0);
    // «+N more» expands in place and stays as «Show fewer».
    await more.click();
    expect(await body(EPS_NAME)).toEqual([...EPS_SHOWN, "plans/eps-9.md", "plans/eps-10.md"]);
    await expect(more).toHaveText("Show fewer");
    await more.click();
    await expect(more).toHaveText("+2 more");
    // Every page once across the rail.
    const rels = await relPathsOnRail(page);
    expect(rels.length).toBe(new Set(rels).size);
  });

  test("D3: ⓘ opens the summary on click, plain text, with «Open effort →»; Escape closes it with focus back on ⓘ", async ({ page }) => {
    await open(page);
    await expect(pop(page)).toHaveCount(0);
    await info(page, "epsilon").click();
    await expect(pop(page)).toBeVisible();
    await expect(pop(page)).toHaveAttribute("role", "dialog");
    await expect(info(page, "epsilon")).toHaveAttribute("aria-expanded", "true");
    // Summary as plain text, its page marker read as the page title, never raw.
    await expect(pop(page)).toContainText("Ship Epsilon one and then the long tail");
    await expect(pop(page)).not.toContainText("⟦");
    await expect(pop(page).locator("a")).toHaveCount(1);
    await expect(pop(page).locator("a.wiki-effort-pop-open")).toHaveText("Open effort →");
    // Focus moved into it; the reader's shortcuts pause while it is open.
    expect(await pop(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(pop(page)).toBeHidden();
    await expect(info(page, "epsilon")).toBeFocused();
    await expect(info(page, "epsilon")).toHaveAttribute("aria-expanded", "false");
    // A second click on the same ⓘ closes it; a click elsewhere closes it.
    await info(page, "epsilon").click();
    await expect(pop(page)).toBeVisible();
    await info(page, "epsilon").click();
    await expect(pop(page)).toBeHidden();
    await info(page, "alpha").click();
    await expect(pop(page)).toBeVisible();
    await page.locator("#articleWrap").click({ position: { x: 5, y: 5 } });
    await expect(pop(page)).toBeHidden();
    // A wheel over the rail list closes it.
    await info(page, "alpha").click();
    await expect(pop(page)).toBeVisible();
    await page.locator("#wikiList").hover();
    await page.mouse.wheel(0, 40);
    await expect(pop(page)).toBeHidden();
    // The popover's «Open effort →» opens the effort page and closes it.
    await info(page, "epsilon").click();
    await pop(page).locator("a.wiki-effort-pop-open").click();
    await expect(page.locator("#wikiEffortPage")).toHaveAttribute("data-effort", "epsilon");
    await expect(pop(page)).toBeHidden();
  });

  test("D3: Escape after a repaint puts focus on the ⓘ the repaint drew", async ({ page }) => {
    await open(page);
    await info(page, "alpha").click();
    await expect(pop(page)).toBeVisible();
    await info(page, "alpha").evaluate((el) => el.setAttribute("data-old", "1"));
    // Another tab pins a thread: this tab repaints the rail (cause storage).
    await page.evaluate((wiki) => {
      const key = `muninn.wiki.threadPin.v1:${wiki}`;
      localStorage.setItem(key, "plans/beta-thread.md");
      window.dispatchEvent(new StorageEvent("storage", { key }));
    }, MAP);
    await expect(info(page, "alpha")).not.toHaveAttribute("data-old", "1");
    await expect(pop(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(pop(page)).toBeHidden();
    await expect(info(page, "alpha")).toBeFocused();
  });

  test("D3 fix round 1 batch 2: an open popover follows a repaint that brings a new map — its words come from what the rail now draws", async ({ page }) => {
    let next = false;
    await page.route("**/api/wiki/work-map?*", async (route) => {
      if (next) return route.fulfill({ json: { map: JSON.parse(mapJson(Date.now(), { alpha: "Alpha renamed" })), organizable: true } });
      const res = await route.fetch();
      const body = (await res.json()) as Record<string, unknown>;
      await route.fulfill({ json: { ...body, organizable: true, lastSuccessAt: Date.now() - HOUR } });
    });
    await page.route("**/api/wiki/work-map/refresh*", (route) => {
      next = true;
      return route.fulfill({ status: 202, json: { state: "started", startedAt: Date.now() } });
    });
    await open(page);
    await info(page, "alpha").click();
    await expect(pop(page).locator(".wiki-effort-pop-name")).toHaveText("Alpha work");
    // A scripted click: no pointer or focus leaves the popover, so it stays open.
    await page.evaluate(() => document.getElementById("wikiWorkMapRefresh")!.click());
    await expect(headName(page, "alpha")).toHaveText("Alpha renamed", { timeout: 15_000 });
    await expect(pop(page)).toBeVisible();
    await expect(pop(page).locator(".wiki-effort-pop-name")).toHaveText("Alpha renamed");
  });

  test("D3 fix round 2: a refill keeps focus on the popover's «Open effort →», and Tab still leaves for the heading's «Open →»", async ({ page }) => {
    let next = false;
    await page.route("**/api/wiki/work-map?*", async (route) => {
      if (next) return route.fulfill({ json: { map: JSON.parse(mapJson(Date.now(), { alpha: "Alpha renamed" })), organizable: true } });
      const res = await route.fetch();
      const body = (await res.json()) as Record<string, unknown>;
      await route.fulfill({ json: { ...body, organizable: true, lastSuccessAt: Date.now() - HOUR } });
    });
    await page.route("**/api/wiki/work-map/refresh*", (route) => {
      next = true;
      return route.fulfill({ status: 202, json: { state: "started", startedAt: Date.now() } });
    });
    await open(page);
    await info(page, "alpha").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    const link = pop(page).locator("a.wiki-effort-pop-open");
    await expect(link).toBeFocused();
    await page.evaluate(() => document.getElementById("wikiWorkMapRefresh")!.click());
    await expect(pop(page).locator(".wiki-effort-pop-name")).toHaveText("Alpha renamed", { timeout: 15_000 });
    await expect(link).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(pop(page)).toBeHidden();
    await expect(openLink(page, "alpha")).toBeFocused();
  });

  test("D3 fix round 1 batch 2: Escape closes the popover and no later Escape owner (a graph card, a tip) sees the key", async ({ page }) => {
    await open(page);
    // Registered after the rail's, as the graph card's capture listener is.
    await page.evaluate(() => {
      (window as unknown as { laterEscape: number }).laterEscape = 0;
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") (window as unknown as { laterEscape: number }).laterEscape++;
      }, true);
    });
    await info(page, "alpha").click();
    await expect(pop(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(pop(page)).toBeHidden();
    await expect(info(page, "alpha")).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { laterEscape: number }).laterEscape)).toBe(0);
    // With no popover open, Escape reaches them as before.
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => (window as unknown as { laterEscape: number }).laterEscape)).toBe(1);
  });

  test("D3 fix round 1 batch 2: a window resize closes the popover when its ⓘ is hidden, and keeps it under its ⓘ otherwise", async ({ page }) => {
    await open(page);
    await info(page, "alpha").click();
    await expect(pop(page)).toBeVisible();
    // Narrower but as tall: ⓘ moves and stays inside the list's visible box.
    await page.setViewportSize({ width: 1000, height: 900 });
    // 4 px under ⓘ, or 4 px over it when the window has no room below.
    await expect.poll(async () => {
      const i = await info(page, "alpha").boundingBox();
      const p = await pop(page).boundingBox();
      if (!i || !p) return null;
      return Math.round(p.y - (i.y + i.height)) === 4 || Math.round(i.y - (p.y + p.height)) === 4;
    }).toBe(true);
    // Shorter: alpha's ⓘ falls outside the rail list's visible box, so it closes.
    await page.setViewportSize({ width: 1000, height: 700 });
    await expect(pop(page)).toBeHidden();
    await info(page, "epsilon").click();
    await expect(pop(page)).toBeVisible();
    // Below 768 px the rail pane is hidden behind «Pages»: the popover goes with it.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(pop(page)).toBeHidden();
  });

  test("D3 fix round 1 batch 3: a repaint that leaves the ⓘ outside the rail list's visible box closes the popover", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 500 });
    await page.goto(`${BASE}/wiki?wiki=${MAP}`);
    await expect(effortRows(page).first()).toBeVisible();
    await info(page, "epsilon").click();
    await expect(pop(page)).toBeVisible();
    // The list scrolls without a wheel, touch or key (as a reveal scrolls it),
    // just far enough that ⓘ sits above the list's box but still inside the
    // window, under the rail's search header; then the rail repaints.
    const list = page.locator("#wikiList");
    await list.evaluate((el) => {
      const info = el.querySelector('[data-effort-info="epsilon"]')!;
      el.scrollTop += info.getBoundingClientRect().bottom - (el.getBoundingClientRect().top - 10);
    });
    expect(await info(page, "epsilon").evaluate((el) => {
      const l = document.getElementById("wikiList")!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return r.bottom <= l.top && r.top > 0;
    })).toBe(true);
    await page.evaluate((wiki) => {
      const key = `muninn.wiki.threadPin.v1:${wiki}`;
      localStorage.setItem(key, "plans/beta-thread.md");
      window.dispatchEvent(new StorageEvent("storage", { key }));
    }, MAP);
    await expect(pop(page)).toBeHidden();
  });

  test("D3 fix round 2: an Escape owner registered before the rail (the glossary tip's place) does not see the popover's Escape either", async ({ page }) => {
    // At document start, so it is registered before the app's own listeners.
    await page.addInitScript(() => {
      (window as unknown as { earlyEscape: number }).earlyEscape = 0;
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") (window as unknown as { earlyEscape: number }).earlyEscape++;
      }, true);
    });
    await open(page);
    await info(page, "alpha").click();
    await expect(pop(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(pop(page)).toBeHidden();
    await expect(info(page, "alpha")).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { earlyEscape: number }).earlyEscape)).toBe(0);
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => (window as unknown as { earlyEscape: number }).earlyEscape)).toBe(1);
  });

  const pinRepaint = (page: Page) =>
    page.evaluate((wiki) => {
      const key = `muninn.wiki.threadPin.v1:${wiki}`;
      localStorage.setItem(key, localStorage.getItem(key) === "plans/beta-thread.md" ? "" : "plans/beta-thread.md");
      window.dispatchEvent(new StorageEvent("storage", { key }));
    }, MAP);

  test("D3 fix round 2: at 390 px the rail list runs past the window — an ⓘ below the window but inside the list closes the popover on a repaint", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/wiki?wiki=${MAP}`);
    await page.locator("#wikiRailToggle").click();
    await expect(effortRows(page).first()).toBeVisible();
    const last = await page.locator("#wikiList [data-effort-info]").last().getAttribute("data-effort-info");
    await page.evaluate(() => window.scrollTo(0, 100000));
    await page.evaluate((id) => {
      const el = document.getElementById("wikiList")!;
      const i = el.querySelector(`[data-effort-info="${id}"]`)!;
      el.scrollTop += i.getBoundingClientRect().bottom - (el.getBoundingClientRect().bottom - 20);
    }, last!);
    await info(page, last!).click();
    await expect(pop(page)).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    // ⓘ now sits below the window's bottom edge, still inside the list's box.
    expect(await info(page, last!).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const l = document.getElementById("wikiList")!.getBoundingClientRect();
      return r.top >= innerHeight && r.top < l.bottom;
    })).toBe(true);
    await pinRepaint(page);
    await expect(pop(page)).toBeHidden();
  });

  test("D3 fix round 2: an ⓘ just below the list's bottom edge, still inside the window, closes the popover on a repaint", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 500 });
    await page.goto(`${BASE}/wiki?wiki=${MAP}`);
    await expect(effortRows(page).first()).toBeVisible();
    const last = (await page.locator("#wikiList [data-effort-info]").last().getAttribute("data-effort-info"))!;
    await page.locator("#wikiList").evaluate((el) => (el.scrollTop = el.scrollHeight));
    await info(page, last).click();
    await expect(pop(page)).toBeVisible();
    await page.locator("#wikiList").evaluate((el, id) => {
      const info = el.querySelector(`[data-effort-info="${id}"]`)!;
      el.scrollTop -= el.getBoundingClientRect().bottom + 2 - info.getBoundingClientRect().top;
    }, last);
    expect(await info(page, last).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const l = document.getElementById("wikiList")!.getBoundingClientRect();
      return { below: r.top >= l.bottom, inWindow: r.top < innerHeight };
    })).toEqual({ below: true, inWindow: true });
    await pinRepaint(page);
    await expect(pop(page)).toBeHidden();
  });

  test("D3 fix round 2: a sync close with focus inside the popover puts focus on that effort's ⓘ, never on <body>", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 500 });
    await page.goto(`${BASE}/wiki?wiki=${MAP}`);
    await expect(effortRows(page).first()).toBeVisible();
    await info(page, "epsilon").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await expect(pop(page).locator("a.wiki-effort-pop-open")).toBeFocused();
    const before = await page.locator("#wikiList").evaluate((el) => {
      const info = el.querySelector('[data-effort-info="epsilon"]')!;
      el.scrollTop += info.getBoundingClientRect().bottom - (el.getBoundingClientRect().top - 10);
      return el.scrollTop;
    });
    await pinRepaint(page);
    await expect(pop(page)).toBeHidden();
    await expect(info(page, "epsilon")).toBeFocused();
    // The reader's place: the list did not scroll to bring ⓘ back.
    expect(await page.locator("#wikiList").evaluate((el) => el.scrollTop)).toBe(before);
  });

  // Class check (round 3 on the popover's close paths): every close that
  // happens with focus inside the popover puts focus on a control the reader
  // can see, never <body>; a close the reader caused elsewhere leaves focus
  // where they put it; and the popover never floats loose from its ⓘ.
  const kbOpen = async (page: Page, id: string) => {
    await info(page, id).focus();
    await page.keyboard.press("Enter");
    await expect(pop(page)).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(pop(page).locator("a.wiki-effort-pop-open")).toBeFocused();
  };
  const onBody = (page: Page) => page.evaluate(() => document.activeElement === document.body || document.activeElement === null);

  test("class check: a resize that hides the rail (390 px) closes the popover and puts focus on «Pages», not <body>", async ({ page }) => {
    await open(page);
    await kbOpen(page, "epsilon");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(pop(page)).toBeHidden();
    await expect(page.locator("#wikiRailToggle")).toBeFocused();
  });

  test("class check: a repaint that drops the open effort closes the popover and puts focus on a visible rail control, not <body>", async ({ page }) => {
    let next = false;
    await page.route("**/api/wiki/work-map?*", async (route) => {
      if (next) {
        const map = JSON.parse(mapJson(Date.now()));
        map.efforts = map.efforts.filter((e: { id: string }) => e.id !== "alpha" && e.id !== "alpha-ui");
        return route.fulfill({ json: { map, organizable: true } });
      }
      const res = await route.fetch();
      const body = (await res.json()) as Record<string, unknown>;
      await route.fulfill({ json: { ...body, organizable: true, lastSuccessAt: Date.now() - HOUR } });
    });
    await page.route("**/api/wiki/work-map/refresh*", (route) => {
      next = true;
      return route.fulfill({ status: 202, json: { state: "started", startedAt: Date.now() } });
    });
    await open(page);
    await kbOpen(page, "alpha");
    await page.evaluate(() => document.getElementById("wikiWorkMapRefresh")!.click());
    await expect(effortRow(page, "alpha")).toHaveCount(0, { timeout: 15_000 });
    await expect(pop(page)).toBeHidden();
    expect(await onBody(page)).toBe(false);
    expect(await page.evaluate(() => !!document.activeElement?.closest("#wikiList") && document.activeElement!.getClientRects().length > 0)).toBe(true);
  });

  test("class check: a wheel over the rail list closes the popover and puts focus back on its ⓘ, not <body>", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 500 });
    await page.goto(`${BASE}/wiki?wiki=${MAP}`);
    await expect(effortRows(page).first()).toBeVisible();
    await kbOpen(page, "epsilon");
    // Over a point of the list the popover does not cover (CI's fonts put the
    // popover over the list's lower edge, CI run 47498488943).
    const at = await page.evaluate(() => {
      const l = document.getElementById("wikiList")!.getBoundingClientRect();
      const p = document.getElementById("wikiEffortPop")!.getBoundingClientRect();
      for (let y = l.top + 4; y < l.bottom - 4; y += 8) if (y < p.top || y > p.bottom) return { x: l.left + 40, y };
      return null;
    });
    expect(at).not.toBeNull();
    await page.mouse.move(at!.x, at!.y);
    expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest("#wikiList"), at!)).toBe(true);
    await page.mouse.wheel(0, 30);
    await expect(pop(page)).toBeHidden();
    await expect(info(page, "epsilon")).toBeFocused();
  });

  test("class check: a document scroll at 390 px keeps the popover on its ⓘ", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/wiki?wiki=${MAP}`);
    await page.locator("#wikiRailToggle").click();
    await expect(effortRows(page).first()).toBeVisible();
    await info(page, "epsilon").focus();
    await page.keyboard.press("Enter");
    await expect(pop(page)).toBeVisible();
    await page.keyboard.press("PageDown");
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    await expect.poll(async () => {
      if (await pop(page).isHidden()) return true;
      const i = (await info(page, "epsilon").boundingBox())!;
      const p = (await pop(page).boundingBox())!;
      return Math.abs(p.y - (i.y + i.height) - 4) <= 1 || Math.abs(i.y - (p.y + p.height) - 4) <= 1;
    }).toBe(true);
  });

  test("class check: a pointer outside the popover leaves focus where the reader put it — not pulled back to ⓘ", async ({ page }) => {
    await open(page);
    await kbOpen(page, "epsilon");
    await page.locator("#articleWrap").click({ position: { x: 5, y: 5 } });
    await expect(pop(page)).toBeHidden();
    await expect(info(page, "epsilon")).not.toBeFocused();
  });

  test("D3 keyboard: Enter on ⓘ, Tab to «Open effort →», Tab again leaves for the heading's «Open →»; Shift+Tab returns to ⓘ", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=${MAP}&relPath=${encodeURIComponent("plans/alpha-one.md")}`);
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Alpha one");
    await info(page, "epsilon").focus();
    await page.keyboard.press("Enter");
    await expect(pop(page)).toBeVisible();
    // A dialog is open: the reader's single keys pause (`modalOpen`).
    expect(await page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].some((d) => d.getClientRects().length > 0))).toBe(true);
    await page.keyboard.press("Tab");
    await expect(pop(page).locator("a.wiki-effort-pop-open")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(pop(page)).toBeHidden();
    await expect(openLink(page, "epsilon")).toBeFocused();
    expect(await page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].some((d) => d.getClientRects().length > 0))).toBe(false);
    // Shift+Tab from the popover's first stop returns focus to ⓘ.
    await info(page, "epsilon").focus();
    await page.keyboard.press("Enter");
    await expect(pop(page)).toBeVisible();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(pop(page)).toBeHidden();
    await expect(info(page, "epsilon")).toBeFocused();
  });

  test("D14: the open page behind «+N more» forces its fold open and is shown", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=${MAP}&relPath=${encodeURIComponent("plans/eps-10.md")}`);
    await expect(toggle(page, "epsilon")).toBeDisabled();
    await expect(pageRow(page, "plans/eps-10.md")).toHaveClass(/active/);
    await expect(page.locator('#wikiList .wiki-effort-more[data-fold-key="effort-all:epsilon"]')).toHaveText("+1 more");
  });

  test("keyboard: toggle, ⓘ, «Open →» and «+N more» are Tab stops; focus stays through the repaint", async ({ page }) => {
    await open(page);
    await toggle(page, "epsilon").focus();
    await page.keyboard.press("Tab");
    await expect(info(page, "epsilon")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(openLink(page, "epsilon")).toBeFocused();
    // Focused, «Open →» shows (heading :focus-within).
    await expect(openLink(page, "epsilon")).toHaveCSS("opacity", "1");
    const more = page.locator('#wikiList .wiki-effort-more[data-fold-key="effort-all:epsilon"]');
    await tabTo(page, more);
    await page.keyboard.press("Enter");
    await expect(more).toHaveText("Show fewer");
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(more).toHaveText("+2 more");
    await expect(more).toBeFocused();
    // Enter on «Open →» opens the effort and keeps focus on that link.
    await openLink(page, "epsilon").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#wikiEffortPage")).toHaveAttribute("data-effort", "epsilon");
    expect(await focusedEffortLink(page)).toBe("A:wiki-effort-open:epsilon");
  });

  test("a click anywhere on the heading folds without navigating; «Open →» opens the effort page without folding and clears the active row", async ({ page }) => {
    await open(page);
    const before = page.url();
    await toggle(page, "delta").click();
    await expect(toggle(page, "delta")).toHaveAttribute("aria-expanded", "true");
    await expect(pageRow(page, "plans/delta-one.md")).toBeVisible();
    expect(page.url()).toBe(before);
    // A click on the age, under the toggle's stretched layer, folds too.
    const age = await effortRow(page, "delta").locator(".wiki-effort-age").boundingBox();
    await page.mouse.click(age!.x + age!.width / 2, age!.y + age!.height / 2);
    await expect(toggle(page, "delta")).toHaveAttribute("aria-expanded", "false");
    await expect(pageRow(page, "plans/delta-one.md")).toHaveCount(0);
    // So does a click on line two.
    await effortRow(page, "delta").locator(".wiki-effort-meta").click({ force: true });
    await expect(toggle(page, "delta")).toHaveAttribute("aria-expanded", "true");
    expect(page.url()).toBe(before);
    // Open a page, then the effort: the page's highlight goes, the fold stays.
    await pageRow(page, "plans/gamma-one.md").click();
    await expect(pageRow(page, "plans/gamma-one.md")).toHaveClass(/active/);
    await clickOpen(page, "alpha");
    await expect(page.locator("#wikiEffortPage")).toHaveAttribute("data-effort", "alpha");
    expect(new URL(page.url()).searchParams.get("effort")).toBe("alpha");
    await expect(page.locator("#wikiList .wiki-list-item.active")).toHaveCount(0);
    await expect(toggle(page, "alpha")).toHaveAttribute("aria-expanded", "true");
  });

  test("the open page inside a CLOSED fold forces it open, toggle disabled; leaving the page lets it close again", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    // delta is the 4th newest effort, so it starts closed.
    await page.goto(`${BASE}/wiki?wiki=${MAP}&relPath=${encodeURIComponent("plans/delta-one.md")}`);
    await expect(toggle(page, "delta")).toHaveAttribute("aria-expanded", "true");
    await expect(toggle(page, "delta")).toBeDisabled();
    await expect(toggle(page, "delta")).toHaveAttribute("title", /^the open page is in this group: Delta work · /);
    await expect(pageRow(page, "plans/delta-one.md")).toBeVisible();
    await expect(pageRow(page, "plans/delta-one.md")).toHaveClass(/active/);
    await expect(pageRow(page, "plans/delta-one.md")).toHaveClass(/member/);
    // ⓘ and «Open →» stay reachable while the toggle is disabled.
    await info(page, "delta").focus();
    await page.keyboard.press("Tab");
    await expect(openLink(page, "delta")).toBeFocused();
    // A fold the open page does not force keeps its own toggle.
    await expect(toggle(page, "alpha")).toBeEnabled();
    await pageRow(page, "plans/gamma-one.md").click();
    await expect(pageRow(page, "plans/gamma-one.md")).toHaveClass(/active/);
    await expect(toggle(page, "delta")).toHaveAttribute("aria-expanded", "false");
    await expect(toggle(page, "delta")).toBeEnabled();
    await expect(pageRow(page, "plans/delta-one.md")).toHaveCount(0);
  });

  test("keyboard: the toggle has a visible ring; Enter and Space fold it and keep focus on it", async ({ page }) => {
    await open(page);
    await toggle(page, "gamma").focus();
    expect(await toggle(page, "gamma").evaluate((el) => ({ style: getComputedStyle(el).outlineStyle, width: getComputedStyle(el).outlineWidth }))).toEqual({ style: "solid", width: "2px" });
    await page.keyboard.press("Enter");
    await expect(toggle(page, "gamma")).toHaveAttribute("aria-expanded", "false");
    await expect(toggle(page, "gamma")).toBeFocused();
    await page.keyboard.press("Space");
    await expect(toggle(page, "gamma")).toHaveAttribute("aria-expanded", "true");
    await expect(toggle(page, "gamma")).toBeFocused();
    expect(new URL(page.url()).searchParams.get("effort")).toBeNull();
  });

  test("D8: every state word measures 4.5:1 or more on the rail's ground in the four themes, in its token's colour", async ({ page }) => {
    const STATES: [string, string][] = [
      ["active", "--accent-light"], ["cooling", "--tone-info"], ["quiet", "--text-muted"], ["proposed", "--text-secondary"],
      ["blocked", "--tone-err"], ["shipped", "--tone-good"],
      ["new", "--tone-info"], ["rising", "--accent-light"], ["steady", "--text-secondary"], ["fading", "--text-muted"],
    ];
    const THEMES: [string, string, "light" | "dark"][] = [
      ["base dark", "dark", "dark"], ["base light", "light", "light"], ["Reading", "reading", "light"], ["Paper light", "paper-light", "dark"],
    ];
    const low: string[] = [];
    for (const [label, stored, scheme] of THEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.addInitScript((v) => localStorage.setItem("muninn-theme", v), stored);
      await open(page);
      for (const [state, tok] of STATES) {
        const probe = await page.evaluate((st) => {
          const el = document.createElement("small");
          el.className = `wiki-group-rollup wiki-effort-meta wiki-effort-state st-${st}`;
          el.id = "d8probe";
          el.textContent = st;
          document.getElementById("wikiList")!.appendChild(el);
          return getComputedStyle(el).color;
        }, state);
        expect(probe, `${label} ${state}`).toBe(await token(page, tok));
        const ratio = await paintedContrast(page.locator("#d8probe"));
        if (ratio < 4.5) low.push(`${label}: ${state} ${ratio.toFixed(2)}`);
        await page.evaluate(() => document.getElementById("d8probe")!.remove());
      }
    }
    expect(low).toEqual([]);
  });

  test("unchecking group by effort draws plain Activity and stores toggle:no-efforts through a reload; re-checking removes it", async ({ page }) => {
    await open(page);
    await page.locator("#wikiOptionsBtn").click();
    const box = page.locator("#wikiGroupEfforts");
    await expect(box).toBeVisible();
    await expect(box).toBeChecked();
    // A work map keeps its effort words (theme map P2 fix round 2 batch 1).
    await expect(page.locator("#wikiEffortsToggle")).toHaveText("group by effort");
    await expect(page.locator("#wikiEffortsToggle")).toHaveAttribute("title", "Fold Activity under the work map's efforts");
    await box.uncheck();
    await expect(effortRows(page)).toHaveCount(0);
    // The pre-P4 rail: Work threads back (its card claims its page), no fold furniture.
    await expect(page.locator('.wiki-list-sec[data-section="threads"]')).toHaveCount(1);
    await expect(pageRow(page, THREAD_PAGE)).toHaveAttribute("data-section", "threads");
    await expect(page.locator("#wikiList .wiki-effort-more, #wikiList .wiki-effort-role, #wikiList .wiki-list-item.tree")).toHaveCount(0);
    await expect(pageRow(page, "plans/delta-one.md")).toHaveAttribute("data-section", "activity");
    await expect(pageRow(page, "plans/alpha-one.md")).not.toHaveClass(/member/);
    const stored = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "[]") as string[], FOLDS(MAP));
    expect(await stored()).toContain("toggle:no-efforts");
    await page.reload();
    await expect(page.locator('.wiki-list-sec[data-section="activity"]')).toHaveCount(1);
    await expect(page.locator('.wiki-list-sec[data-section="threads"]')).toHaveCount(1);
    await expect(effortRows(page)).toHaveCount(0);
    await page.locator("#wikiOptionsBtn").click();
    await expect(page.locator("#wikiGroupEfforts")).not.toBeChecked();
    await page.locator("#wikiGroupEfforts").check();
    await expect(effortRows(page)).toHaveCount(EFFORT_ORDER.length);
    await expect(page.locator('.wiki-list-sec[data-section="threads"]')).toHaveCount(0);
    expect(await stored()).not.toContain("toggle:no-efforts");
  });

  test("X1: a failed map GET draws Work threads, and Pick up rows read their card again", async ({ page }) => {
    await page.route("**/api/wiki/work-map?*", (route) => route.fulfill({ status: 500, json: { error: "boom" } }));
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=${MAP}`);
    await expect(page.locator('.wiki-list-sec[data-section="threads"]')).toHaveCount(1);
    await expect(pageRow(page, THREAD_PAGE)).toHaveAttribute("data-section", "threads");
    await expect(effortRows(page)).toHaveCount(0);
    const pick = page.locator(`#wikiList .wiki-pickup-row[data-pickup="${THREAD_PAGE}"]`);
    await expect(pick).toHaveCount(1);
    await expect(pick).not.toContainText("not in Work threads");
    await expect(pick).toContainText(" in ");
  });

  test("a wiki with no map draws plain Activity, with no checkbox, whatever is stored", async ({ page }) => {
    for (const folds of [[], ["effort:alpha"]]) {
      await open(page, NOMAP, folds);
      await expect(pageRow(page, "plans/alpha-one.md")).toHaveAttribute("data-section", "activity");
      await expect(effortRows(page)).toHaveCount(0);
      // Open the options pane first: a closed pane hides the label whatever
      // the toggle's own `hidden` says.
      await page.locator("#wikiOptionsBtn").click();
      await expect(page.locator("#wikiGroupFamilies")).toBeVisible();
      await expect(page.locator("#wikiEffortsToggle")).toBeHidden();
      await page.locator("#wikiOptionsBtn").click();
      const rels = await relPathsOnRail(page);
      expect(rels.length).toBe(new Set(rels).size);
    }
  });

  test("pages in no effort stay plain rows, and families still group them", async ({ page }) => {
    await open(page, MAP, ["toggle:families"]);
    await expect(effortRows(page)).toHaveCount(EFFORT_ORDER.length);
    const fam = page.locator('#wikiList .wiki-list-group[data-section="all"][data-group^="family:"]');
    await expect(fam).toHaveCount(1);
    await expect(fam.locator(".wiki-group-name")).toHaveText("kit-tool-*");
    await expect(pageRow(page, "notes/plain-one.md")).toHaveAttribute("data-section", "activity");
  });

  test("one map GET serves the card, the rail and the effort page", async ({ page }) => {
    const gets: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "GET" && new URL(r.url()).pathname === "/api/wiki/work-map") gets.push(r.url());
    });
    await open(page);
    await expect(effortRows(page)).toHaveCount(EFFORT_ORDER.length);
    await expect(page.locator("#wikiWorkCard")).toBeVisible();
    await clickOpen(page, "alpha");
    await expect(page.locator("#wikiEffortPage")).toHaveAttribute("data-effort", "alpha");
    await expect(page.locator("#wikiEffortPage")).toContainText("Alpha one");
    expect(gets).toHaveLength(1);
  });

  test("opening an effort from its own forced-open fold releases the fold's toggle", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=${MAP}&relPath=${encodeURIComponent("plans/delta-one.md")}`);
    await expect(toggle(page, "delta")).toBeDisabled();
    await clickOpen(page, "delta");
    await expect(page.locator("#wikiEffortPage")).toHaveAttribute("data-effort", "delta");
    await expect(toggle(page, "delta")).toBeEnabled();
  });

  test("a new map the card's ↻ poll receives reaches the rail", async ({ page }) => {
    let next = false;
    await page.route("**/api/wiki/work-map?*", async (route) => {
      if (next) return route.fulfill({ json: { map: JSON.parse(mapJson(Date.now(), { alpha: "Alpha renamed" })), organizable: true } });
      const res = await route.fetch();
      const body = (await res.json()) as Record<string, unknown>;
      await route.fulfill({ json: { ...body, organizable: true, lastSuccessAt: Date.now() - HOUR } });
    });
    await page.route("**/api/wiki/work-map/refresh*", (route) => {
      next = true;
      return route.fulfill({ status: 202, json: { state: "started", startedAt: Date.now() } });
    });
    await open(page);
    await expect(headName(page, "alpha")).toHaveText("Alpha work");
    await page.locator("#wikiWorkMapRefresh").click();
    // The poll runs every 5 s.
    await expect(page.locator("#wikiWorkCard")).toContainText("Alpha renamed", { timeout: 15_000 });
    await expect(headName(page, "alpha")).toHaveText("Alpha renamed");
  });

  // ── PR 2: the lens drives the rail (effort-headings D5–D7, D11) ──────────
  const epsRows = (page: Page) =>
    page.locator("#wikiList .wiki-list-item.member").evaluateAll(
      (els) => els.filter((e) => (e.getAttribute("title") ?? "").includes("In the Epsilon work")).length,
    );
  const lensBtn = (page: Page, l: "overview" | "all") => page.locator(`#wikiList [data-rail-lens="${l}"]`);
  const articleLens = (page: Page) =>
    page.locator("#articleWrap .wiki-article").evaluate((el) => (el.classList.contains("lens-overview") ? "overview" : el.classList.contains("lens-all") ? "all" : null));
  async function openPage(page: Page, rel: string, wiki = MAP, query = ""): Promise<void> {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}${query}`);
    await expect(page.locator(".wiki-article-head h1")).toBeVisible();
    await expect(effortRows(page).first()).toBeVisible();
  }

  test("PR 2: the top-bar switch and v change the rail — All draws eight rows on the tree, Overview three, flat and calm", async ({ page }) => {
    await openPage(page, "plans/alpha-one.md");
    expect(await epsRows(page)).toBe(8);
    await expect(lensBtn(page, "all")).toHaveAttribute("aria-pressed", "true");
    await page.locator("#wikiBreadcrumb .wiki-lens-switch button[data-lens=\"overview\"]").click();
    await expect.poll(() => epsRows(page)).toBe(3);
    await expect(lensBtn(page, "overview")).toHaveAttribute("aria-pressed", "true");
    // D6: a calm row shows no role chip, no work bar, no tree; in-flight keeps its pill.
    await expect(pageRow(page, "plans/eps-1.md").locator(".wiki-effort-role")).toHaveCount(0);
    await expect(pageRow(page, "plans/eps-1.md").locator(".wiki-status")).toHaveText("in-flight");
    await expect(page.locator("#wikiList .wiki-list-item.tree")).toHaveCount(0);
    // D3: the heading's line two is the summary's first sentence.
    await expect(effortRow(page, "epsilon").locator(".wiki-effort-meta")).toContainText("Ship Epsilon one");
    await page.locator("body").click({ position: { x: 700, y: 5 } });
    await page.keyboard.press("v");
    await expect.poll(() => epsRows(page)).toBe(8);
    expect(await page.evaluate((k) => localStorage.getItem(k), LENS_KEY)).toBe("all");
  });

  test("PR 2: the rail's switch changes the open article's lens and stores it; focus stays on the pressed button", async ({ page }) => {
    await openPage(page, "plans/alpha-one.md");
    await lensBtn(page, "overview").click();
    await expect.poll(() => epsRows(page)).toBe(3);
    await expect.poll(() => articleLens(page)).toBe("overview");
    expect(await page.evaluate((k) => localStorage.getItem(k), LENS_KEY)).toBe("overview");
    await expect(lensBtn(page, "overview")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(lensBtn(page, "all")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => epsRows(page)).toBe(8);
    await expect(lensBtn(page, "all")).toBeFocused();
    await expect.poll(() => articleLens(page)).toBe("all");
  });

  test("PR 2: on the start view (no article) the rail's switch stores the lens and repaints the rail; the next page opens in it", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=${MAP}`);
    await expect.poll(() => epsRows(page)).toBe(8);
    await expect(page.locator("#articleWrap .wiki-article")).toHaveCount(0);
    await lensBtn(page, "overview").click();
    await expect.poll(() => epsRows(page)).toBe(3);
    expect(await page.evaluate((k) => localStorage.getItem(k), LENS_KEY)).toBe("overview");
    await expect(lensBtn(page, "overview")).toBeFocused();
    await pageRow(page, "plans/gamma-one.md").click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Gamma one");
    await expect.poll(() => articleLens(page)).toBe("overview");
  });

  test("PR 2: ?lens=overview is the article's alone — the rail stays in the stored lens", async ({ page }) => {
    await page.addInitScript((k) => localStorage.setItem(k, "all"), LENS_KEY);
    await openPage(page, "plans/alpha-one.md", MAP, "&lens=overview");
    await expect.poll(() => articleLens(page)).toBe("overview");
    await expect(lensBtn(page, "all")).toHaveAttribute("aria-pressed", "true");
    expect(await epsRows(page)).toBe(8);
  });

  test("PR 2: on a language: no wiki with defaultLens overview the start view's rail opens in Oversikt, and «?» explains it in Norwegian", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=${NOWIKI}`);
    await expect(effortRows(page).first()).toBeVisible();
    await expect(lensBtn(page, "overview")).toHaveText("Oversikt");
    await expect(lensBtn(page, "all")).toHaveText("Alt");
    await expect(lensBtn(page, "overview")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => epsRows(page)).toBe(3);
    const help = page.locator("#wikiList [data-rail-help]");
    await help.click();
    await expect(pop(page)).toBeVisible();
    await expect(pop(page)).toContainText("Om Activity"); // the heading reads Activity in every language
    await expect(pop(page)).toContainText("Oversikt er den roligere sidelisten");
    await expect(help).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(pop(page)).toBeHidden();
    await expect(help).toBeFocused();
  });

  test("PR 2: the switch and «?» show only while an effort fold draws", async ({ page }) => {
    await open(page, NOMAP);
    await expect(page.locator("#wikiList [data-rail-lens], #wikiList [data-rail-help]")).toHaveCount(0);
    await open(page);
    await expect(page.locator("#wikiList [data-rail-help]")).toHaveCount(1);
    await page.locator("#wikiOptionsBtn").click();
    await page.locator("#wikiGroupEfforts").uncheck();
    await expect(page.locator("#wikiList [data-rail-lens], #wikiList [data-rail-help]")).toHaveCount(0);
    await page.locator("#wikiGroupEfforts").check();
  });

  test("PR 2: a reveal and an Agent-free background repaint leave the rail's lens alone; the next navigation picks up another tab's choice", async ({ page }) => {
    await openPage(page, "plans/alpha-one.md");
    expect(await epsRows(page)).toBe(8);
    // Another tab stores Overview; this tab repaints the rail in the background.
    await page.evaluate((wiki) => {
      localStorage.setItem("muninn.wiki.lens.v1", "overview");
      const key = `muninn.wiki.threadPin.v1:${wiki}`;
      localStorage.setItem(key, "plans/beta-thread.md");
      window.dispatchEvent(new StorageEvent("storage", { key }));
    }, MAP);
    await page.waitForTimeout(300);
    expect(await epsRows(page)).toBe(8);
    await pageRow(page, "plans/gamma-one.md").click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Gamma one");
    await expect.poll(() => epsRows(page)).toBe(3);
  });

  test("PR 2: an in-place reload (a fact-check append) leaves the rail's lens alone; the next navigation picks up another tab's choice", async ({ page }) => {
    await page.route("**/api/wiki/factcheck?**", (route) =>
      route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `event: done\ndata: ${JSON.stringify({ answer: "Alt stemmer.", baseHash: "h1" })}\n\n`,
      }),
    );
    await page.route("**/api/wiki/factcheck/append", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ written: true }) }),
    );
    await openPage(page, "plans/alpha-one.md");
    expect(await epsRows(page)).toBe(8);
    // Another tab stores Overview, with no event here.
    await page.evaluate(() => localStorage.setItem("muninn.wiki.lens.v1", "overview"));
    let refetched = 0;
    page.on("request", (r) => {
      if (r.url().includes("/api/wiki/page?") && r.url().includes("alpha-one")) refetched++;
    });
    await page.locator("#wikiFactcheckArticleBtn").dispatchEvent("mousedown");
    await page.locator("#wikiFactcheckAppendBtn").click();
    await expect.poll(() => refetched).toBe(1);
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Alpha one");
    await page.waitForTimeout(300);
    expect(await epsRows(page)).toBe(8);
    await pageRow(page, "plans/gamma-one.md").click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Gamma one");
    await expect.poll(() => epsRows(page)).toBe(3);
  });
});

test.describe("Wiki rail: a series inside its effort («Earlier work» PR 2, D8/D10)", () => {
  const subFold = (page: Page, key: string) => page.locator(`#wikiList .wiki-list-group.series.in-effort[data-group="series:${key}"]`);
  const shelfSeries = (page: Page, key: string) => page.locator(`#wikiList .wiki-list-group.series.in-shelf[data-group="series:${key}"]`);
  /** The rail's entries in DOM order, as `effort:<id>`, `sub:<key>`, `shelf` or a row's relPath. */
  const railOrder = (page: Page) =>
    page.locator("#wikiList > *").evaluateAll((els) =>
      els.map((e) =>
        e.classList.contains("effort") ? `effort:${e.getAttribute("data-effort")}`
        : e.classList.contains("in-effort") ? `sub:${e.getAttribute("data-group")}`
        : e.classList.contains("wiki-list-shelf") ? "shelf"
        : e.getAttribute("data-relpath") ?? "",
      ).filter(Boolean),
    );

  async function openSer(page: Page, folds?: string[], rel?: string): Promise<void> {
    await page.setViewportSize({ width: 1400, height: 900 });
    if (folds) await page.addInitScript(([k, v]) => localStorage.setItem(k as string, v as string), [FOLDS(SER), JSON.stringify(folds)] as const);
    await page.goto(`${BASE}/wiki?wiki=${SER}${rel ? `&relPath=${encodeURIComponent(rel)}` : ""}`);
    await expect(effortRow(page, "prod")).toBeVisible();
  }

  test("a series one fold holds 40% of is a closed sub-fold at that fold's foot, off the shelf; opened, its other pages nested, through a reload", async ({ page }) => {
    await openSer(page);
    const sub = subFold(page, "fag");
    await expect(sub).toHaveCount(1);
    await expect(sub.locator(".wiki-group-name")).toHaveText("Earlier in the Fag RAG series");
    await expect(sub.locator(".wiki-shelf-count")).toHaveText("3 pages");
    await expect(sub.locator("button.wiki-group-fold")).toHaveAttribute("aria-expanded", "false");
    await expect(shelfSeries(page, "fag")).toHaveCount(0);
    // At Prod's foot: after its rows, before the next fold.
    const order = await railOrder(page);
    expect(order.slice(order.indexOf("effort:prod"), order.indexOf("effort:prod") + 5)).toEqual([
      "effort:prod", "plans/prod-1.md", "plans/fag-1.md", "plans/fag-2.md", "sub:series:fag",
    ]);
    await sub.locator("button.wiki-group-fold").click();
    await expect(sub.locator("button.wiki-group-fold")).toHaveAttribute("aria-expanded", "true");
    for (const rel of ["plans/fag-3.md", "plans/fag-4.md", "plans/fag-5.md"]) {
      await expect(pageRow(page, rel)).toHaveClass(/nested/);
      await expect(pageRow(page, rel)).toBeVisible();
    }
    expect(await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "[]"), FOLDS(SER))).toContain("series:fag");
    await page.reload();
    await expect(subFold(page, "fag").locator("button.wiki-group-fold")).toHaveAttribute("aria-expanded", "true");
    const rels = await relPathsOnRail(page);
    expect(new Set(rels).size).toBe(rels.length);
  });

  test("D10: a series two folds hold 30% + 20% of stays on the shelf, its line naming both folds, most first", async ({ page }) => {
    await openSer(page);
    await expect(subFold(page, "ship")).toHaveCount(0);
    await expect(shelfSeries(page, "ship")).toHaveCount(1);
    const line = shelfSeries(page, "ship").locator(".wiki-group-sub");
    await expect(line).toHaveText("3 pages in Rev work, 2 in Meth work across every pipeline review round");
    // Wrapped onto a second line, never clipped, at the 300 px rail.
    const box = await line.evaluate((el) => ({ fits: el.scrollWidth <= el.clientWidth, lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight || "14")) }));
    expect(box.fits).toBe(true);
    expect(box.lines).toBeGreaterThanOrEqual(2);
    await expect(page.locator("#wikiList .wiki-list-shelf")).toContainText("1 series");
  });

  test("the open page in the moved series forces the closed host fold and the sub-fold open", async ({ page }) => {
    await openSer(page, [closedFoldKey("effort:prod")], "plans/fag-4.md");
    await expect(toggle(page, "prod")).toHaveAttribute("aria-expanded", "true");
    await expect(toggle(page, "prod")).toBeDisabled();
    await expect(subFold(page, "fag").locator("button.wiki-group-fold")).toBeDisabled();
    await expect(pageRow(page, "plans/fag-4.md")).toHaveClass(/active/);
    // Leaving for a page outside the series lets the fold close again.
    await pageRow(page, "plans/rev-1.md").click();
    await expect(toggle(page, "prod")).toHaveAttribute("aria-expanded", "false");
    await expect(subFold(page, "fag")).toHaveCount(0);
  });

  test("fix round 1 batch 1: the open sub-fold's rail is one line — the latest dot on it, a member's child one step in, a pinned member's ghost on it, and the rail capped before the fold's ghosts", async ({ page }) => {
    await page.addInitScript(([k, v]) => localStorage.setItem(k as string, v as string), [`muninn.wiki.pins.v1:${SER}`, JSON.stringify(["plans/fag-5.md", "plans/fag-2.md"])] as const);
    await openSer(page, ["series:fag", "plans/fag-3.md"]);
    await expect(pageRow(page, "plans/fag-3.html")).toBeVisible();
    const geo = await page.evaluate(() => {
      const list = document.getElementById("wikiList")!;
      const x0 = list.getBoundingClientRect().left;
      const px = (el: Element, pseudo: string | null, prop: string) => parseFloat(getComputedStyle(el, pseudo)[prop as "left"]);
      const row = (rel: string) => list.querySelector(`.wiki-list-item[data-relpath="${rel}"]`)!;
      const ghost = (rel: string) => list.querySelector(`.wiki-list-ghost[data-ghost-relpath="${rel}"]`)!;
      const latest = row("plans/fag-3.md");
      const rel = (el: Element) => el.getBoundingClientRect().left - x0;
      return {
        latestIsLatest: latest.classList.contains("latest"),
        rail: px(latest, "::after", "left") + rel(latest),
        dotCentre: px(latest, "::before", "left") + px(latest, "::before", "width") / 2 + rel(latest),
        parentPad: px(latest, null, "paddingLeft"),
        childPad: px(row("plans/fag-3.html"), null, "paddingLeft"),
        childRule: px(row("plans/fag-3.html"), "::before", "left"),
        ghostRail: px(ghost("plans/fag-5.md"), "::after", "left") + rel(ghost("plans/fag-5.md")),
        ghostPad: px(ghost("plans/fag-5.md"), null, "paddingLeft"),
        memberPad: px(row("plans/fag-4.md"), null, "paddingLeft"),
        // The fold's own ghost (fag-2, pinned) comes after the series: the
        // series' last row must cap its rail rather than run into it.
        lastBottom: px(ghost("plans/fag-5.md"), "::after", "bottom"),
      };
    });
    expect(geo.latestIsLatest).toBe(true);
    expect.soft(Math.abs(geo.dotCentre - (geo.rail + 1))).toBeLessThanOrEqual(1.5);
    expect.soft(geo.childPad).toBeGreaterThan(geo.parentPad);
    // Batch 2: the child's grey rule keeps a member child's 10 px offset from its text (34/24).
    expect.soft(geo.childPad - geo.childRule).toBe(10);
    expect.soft(geo.ghostRail).toBe(geo.rail);
    expect.soft(geo.ghostPad).toBe(geo.memberPad);
    expect.soft(geo.lastBottom).toBe(4);
  });

  test("both themes at the 300 px rail: the sub-fold's name and count fit, and its text measures 4.5:1 or more", async ({ page }) => {
    const low: string[] = [];
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await openSer(page);
      const sub = subFold(page, "fag");
      const rail = await page.locator("#wikiList").boundingBox();
      const count = await sub.locator(".wiki-shelf-count").boundingBox();
      expect(count!.x + count!.width, scheme).toBeLessThanOrEqual(rail!.x + rail!.width);
      for (const sel of [".wiki-group-name", ".wiki-group-name b", ".wiki-shelf-count"]) {
        const ratio = await paintedContrast(sub.locator(sel));
        if (ratio < 4.5) low.push(`${scheme} ${sel} ${ratio.toFixed(2)}`);
      }
    }
    expect(low).toEqual([]);
  });
});
