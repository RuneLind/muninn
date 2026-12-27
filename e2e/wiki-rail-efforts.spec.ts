/**
 * /wiki rail — `group by effort` (plan `muninn-wiki-work-map`, P4 + D14,
 * D2/D4/D8): Activity folds under the work map's efforts.
 *
 * What only a real page holds (the rule itself is `wiki-effort-rail.test.ts`):
 *  1. The Efforts tab (plan `muninn-wiki-rail-tabs`, PR 1) shows one fold row
 *     per effort, by last work, a sub-effort under its parent; up to three of
 *     the moving efforts (active, blocked, proposed) start open, the most
 *     recent first; pages in no effort are rows of the Latest tab.
 *  2. D14: in the mode no Work threads section or label draws (and no Pick up);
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
/** Efforts in the Efforts tab's order (plan `muninn-wiki-rail-tabs`, PR 1):
 *  by last work, the sub-effort alpha-ui right under its parent alpha; and
 *  which start open: the three newest among active, blocked and proposed
 *  (beta is cooling, delta quiet). */
const EFFORT_ORDER = ["epsilon", "alpha", "alpha-ui", "beta", "gamma", "delta"];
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
  // The map wiki is in effort mode: the Efforts tab, no Activity (rail tabs PR 1).
  await expect(page.locator('.wiki-list-sec[data-section="activity"]')).toHaveCount(wiki === MAP ? 0 : 1);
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
  test("the Efforts tab folds by effort, three moving efforts open, no Work threads, no Pick up, one row per page", async ({ page }) => {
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
    // A page in no effort is no row of the Efforts tab; Latest draws it as an
    // ordinary row (rail tabs PR 1).
    await expect(pageRow(page, "notes/plain-one.md")).toHaveCount(0);
    // No Work threads section or label: the card that would claim beta's
    // thread page draws nowhere, so the (closed) beta fold holds it. No Pick
    // up in effort mode either (rail tabs D13).
    await expect(page.locator("#wikiList .wiki-thread-card")).toHaveCount(0);
    await expect(page.locator("#wikiList [data-work-group-menu]")).toHaveCount(0);
    await expect(page.locator("#wikiList .wiki-pickup-row")).toHaveCount(0);
    await expect(pageRow(page, THREAD_PAGE)).toHaveCount(0);
    await toggle(page, "beta").click();
    await expect(pageRow(page, THREAD_PAGE)).toHaveAttribute("data-section", "efforts");
    await expect(pageRow(page, THREAD_PAGE)).toHaveClass(/member/);
    // One row per page over the whole tab.
    const rels = await relPathsOnRail(page);
    expect(rels.length).toBe(new Set(rels).size);
    expect(rels.filter((r) => r === "plans/beta-one.md")).toHaveLength(1);
    await page.locator('#wikiRailTabs [data-rail-tab="latest"]').click();
    await expect(pageRow(page, "notes/plain-one.md")).toHaveAttribute("data-section", "latest");
    await expect(pageRow(page, "notes/plain-one.md")).not.toHaveClass(/member/);
    const latest = await relPathsOnRail(page);
    expect(latest.length).toBe(new Set(latest).size);
  });

  const pinRepaint = (page: Page) =>
    page.evaluate((wiki) => {
      const key = `muninn.wiki.threadPin.v1:${wiki}`;
      localStorage.setItem(key, localStorage.getItem(key) === "plans/beta-thread.md" ? "" : "plans/beta-thread.md");
      window.dispatchEvent(new StorageEvent("storage", { key }));
    }, MAP);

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

  /** The shelf is the Earlier tab's in effort mode (rail tabs PR 1). */
  async function earlierTab(page: Page): Promise<void> {
    await page.locator('#wikiRailTabs [data-rail-tab="earlier"]').click();
    await expect(page.locator('#wikiRailTabs [data-rail-tab="earlier"]')).toHaveAttribute("aria-selected", "true");
  }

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
    // Off the shelf, which is the Earlier tab's in effort mode (rail tabs PR 1).
    await earlierTab(page);
    await expect(page.locator("#wikiList .wiki-list-shelf")).toHaveCount(1);
    await expect(shelfSeries(page, "fag")).toHaveCount(0);
    await page.locator('#wikiRailTabs [data-rail-tab="efforts"]').click();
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
    await earlierTab(page);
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
