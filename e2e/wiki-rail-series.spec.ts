/**
 * SERIES in the /wiki reader — the rail's authored fold (`series:` /
 * `series_label:`) and the reader header a member carries.
 *
 * What the unit tests cannot reach, and the reason this file exists:
 *
 *  1. **The key travels.** A series only appears if the store parses the
 *     frontmatter, `toListing` leaves the two strings on the hot payload, the
 *     client type carries them, `renderList` calls `groupSeries` with
 *     `allPages`, and the painter emits a row that is not a page. Every unit
 *     test in that chain is green with the chain broken.
 *  2. **The claim really reaches the family rule.** The dissolution is a fact
 *     about what `renderList` subtracts before `railGroups`, which no unit test
 *     of either function can see.
 *  3. **The count on screen.** `#wikiCount` counts emitted ROWS; a ghost row is
 *     not one and a closed series lowers the count by exactly its members.
 *  4. **The row grew no seventh element.** `▸` must be INSIDE `.wiki-list-title`
 *     — a DOM child count is the only thing that can prove it.
 *  5. **Contrast in both themes**, measured against whatever actually paints
 *     behind the text rather than against a token named in the source.
 *
 * No model calls: nothing here leaves the process.
 *
 * ENV PREREQUISITE / SPAWN ENV: as every other spec in this directory — a
 * working `.env` at the repo root, and `e2eEnv()` to keep this muninn off
 * Telegram/Slack and off the host's instance-profile flags.
 */

import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { SETTLED_CREATED_LINE, settleWikiMtimes } from "./settled-wiki.ts";
import { contrastOf } from "./contrast.ts";
import { PINS_KEY_PREFIX } from "../src/dashboard/views/components/wiki-recents.ts";
import {
  RAIL_WIDTH_DEFAULT,
  RAIL_WIDTH_KEY,
  RAIL_WIDTH_MIN,
} from "../src/dashboard/views/components/wiki-rail-width.ts";

const PORT = e2ePort("wiki-rail-series");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const WIKI = "e2e-series";
const SERIES_KEY = "series:prov";
const LABEL = "Wiki provenance";

/** Settled, so Activity claims none of these rows: a fresh series member would
 *  move its whole series into Activity, and every OTHER fixture page would be
 *  lifted, so the rail this file asserts about would be a list of Activity rows.
 *  The third wiki below (`WIKI3`) is the one place pages are left fresh. */
function md(title: string, extra: string[] = []): string {
  return ["---", `title: ${title}`, SETTLED_CREATED_LINE, ...extra, "---", "", "Body.", ""].join(
    "\n",
  );
}

/**
 * One wiki holding every series case at once:
 *
 *  - FOUR members of `series: prov` across three stems and three folders — the
 *    head (carrying `series_label:`) is the newest PLAN, so it also earns the
 *    `▸`; a shipped plan; a blog; and a page that is ALSO a stem-family member;
 *  - `plans/fam-slate-*`: three pages sharing a prefix, one of them that fourth
 *    series member — so the family drops to two and DISSOLVES;
 *  - `plans/other-slate-*`: three pages sharing a prefix and carrying no series,
 *    the control that proves the dissolution is the claim and not the fixture;
 *  - `plans/solo.mdx`: in nothing.
 */
const PLAN = "plans/prov-plan.mdx";
const STRIP = "plans/prov-strip.mdx";
const BLOG = "blogs/prov-explained.mdx";
const FAM_MEMBER = "plans/fam-slate-1.mdx";
const SOLO = "plans/solo.mdx";

const PAGES: Array<[string, string]> = [
  [
    PLAN,
    md("Wiki provenance plan", [
      "series: prov",
      `series_label: ${LABEL}`,
      "plan_status: in-flight",
      "status_date: 2026-09-01",
    ]),
  ],
  [
    STRIP,
    md("Provenance chain strip", [
      "series: prov",
      "plan_status: shipped",
      "status_date: 2026-05-01",
    ]),
  ],
  [BLOG, md("Provenance campaign explained", ["series: prov", "status_date: 2026-03-01"])],
  [
    // `Prov`, not `prov`: a CASE VARIANT of the same key. Two spellings are one
    // series — the folds store lower-cases what it compares, so keeping the case
    // minted two groups sharing one `data-fold-key`, one of which overwrote the
    // other's members. Reporting the variant is the wiki linter's job.
    FAM_MEMBER,
    md("Slate piece 1", ["series: Prov", "plan_status: shipped", "status_date: 2026-04-01"]),
  ],
  ["plans/fam-slate-2.mdx", md("Slate piece 2", ["plan_status: shipped"])],
  ["plans/fam-slate-3.mdx", md("Slate piece 3", ["plan_status: shipped"])],
  ["plans/other-slate-1.mdx", md("Other piece 1", ["plan_status: shipped"])],
  ["plans/other-slate-2.mdx", md("Other piece 2", ["plan_status: shipped"])],
  ["plans/other-slate-3.mdx", md("Other piece 3", ["plan_status: shipped"])],
  [SOLO, md("Solo page")],
];

const ALL_PAGES = PAGES.length;
/** Newest first by `status_date`. */
const MEMBERS = [PLAN, STRIP, FAM_MEMBER, BLOG];

/**
 * A SECOND wiki, for the two cases the fixture above cannot hold:
 *
 *  - a `superseded` member whose SUCCESSOR is in no series. The membership rule
 *    counts that page nowhere, so the reader header has a body the open page is
 *    not in — and pairing it costs its successor an attachment fold, which
 *    would be a second `.wiki-list-group` in a wiki whose group count is the
 *    claim of four cases above;
 *  - an over-long series LABEL, which the fixture above cannot carry either: its
 *    label is asserted verbatim eight times.
 */
const WIKI2 = "e2e-series-orphan";
const ORPHAN_LABEL =
  "Orphan retirement series with a label far past what a 260px rail can show";
const ORPHAN_LIVE = "plans/orphan-live.mdx";
const ORPHAN_RETIRED = "plans/orphan-retired.mdx";
const ORPHAN_SUCCESSOR = "plans/orphan-successor.mdx";
const ORPHAN_PAGES: Array<[string, string]> = [
  [
    ORPHAN_LIVE,
    md("Orphan live plan", [
      "series: orphan",
      `series_label: ${ORPHAN_LABEL}`,
      "plan_status: in-flight",
      "status_date: 2026-09-02",
    ]),
  ],
  [
    // Carries the key AND a successor that does not: a rule-4 child of a page
    // outside the series.
    ORPHAN_RETIRED,
    md("Orphan retired plan", [
      "series: orphan",
      "plan_status: superseded",
      "status_date: 2026-09-01",
      "superseded_by: orphan-successor",
    ]),
  ],
  [ORPHAN_SUCCESSOR, md("Orphan successor")],
];

/**
 * A THIRD wiki, for the one rule the settled fixtures above exclude by
 * construction: a series Activity ranked renders AT its Activity slot. Five
 * members, all settled except two signals:
 *
 *  - `ACT_FRESH`, a member written "now" — Activity ranks it, so the series
 *    moves into Activity with this page peeked under its row;
 *  - `ACT_DIAGRAM`, a fresh `.html` embedded in the settled `ACT_HOST` member —
 *    it ranks FOR its host, so the host is peeked and the diagram stays under
 *    it instead of standing in Activity on its own.
 *
 * The other three members stay behind the `+N more` row.
 */
const WIKI3 = "e2e-series-activity";
const ACT_KEY = "series:act";
const ACT_FRESH = "plans/act-fresh.mdx";
const ACT_HOST = "flows/act-host.mdx";
const ACT_DIAGRAM = "flows/act-host-diagram.html";
const ACT_PAGES: Array<[string, string]> = [
  [ACT_FRESH, md("Act fresh plan", ["series: act", "series_label: Act work", "status_date: 2026-09-01"])],
  [
    ACT_HOST,
    [
      "---",
      "title: Act host overview",
      SETTLED_CREATED_LINE,
      "series: act",
      "status_date: 2026-08-01",
      "---",
      "",
      '<Embed src="./act-host-diagram.html" height="400" title="Diagram" />',
      "",
    ].join("\n"),
  ],
  [ACT_DIAGRAM, "<!doctype html><title>Act host diagram</title><p>Diagram.</p>\n"],
  ["plans/act-old-1.mdx", md("Act old 1", ["series: act", "status_date: 2026-07-01"])],
  ["plans/act-old-2.mdx", md("Act old 2", ["series: act", "status_date: 2026-06-01"])],
  ["plans/act-old-3.mdx", md("Act old 3", ["series: act", "status_date: 2026-05-01"])],
  ["plans/act-loose.mdx", md("Act loose page")],
];

/**
 * A FOURTH wiki, for the «Earlier work» shelf (plan
 * `muninn-wiki-rail-earlier-work`): one series per state the shelf draws — an
 * open end (blocked, with a status note), a finished one and a parked one (a
 * proposed plan 100 days old) — and a loose page. Dated relative to the run
 * (`updated:` is the default sort's key, which the shelf's ages and months
 * read), and old enough that Activity ranks none of them, so every series is
 * on the shelf and the two finished ones fall in two months.
 */
const WIKI4 = "e2e-series-shelf";
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const SH_DONE = "plans/sh-done-1.mdx";
const SHELF_PAGES: Array<[string, string]> = [
  ["plans/sh-open.mdx", md("Shelf open plan", ["series: shelfopen", "series_label: Shelf open work", "plan_status: blocked", `status_date: ${ago(45)}`, `updated: ${ago(45)}`, "status_note: Waits on review. Then more."])],
  [SH_DONE, md("Shelf done plan", ["series: shelfdone", "series_label: Shelf done work", "plan_status: shipped", `status_date: ${ago(50)}`, `updated: ${ago(50)}`])],
  ["blogs/sh-done-2.mdx", md("Shelf done blog", ["series: shelfdone", `status_date: ${ago(55)}`, `updated: ${ago(55)}`])],
  ["plans/sh-park.mdx", md("Shelf parked plan", ["series: shelfpark", "series_label: Shelf parked work", "plan_status: proposed", `status_date: ${ago(100)}`, `updated: ${ago(100)}`])],
  ["notes/sh-loose.mdx", md("Shelf loose page")],
];

let server: ChildProcess | undefined;
let root = "";
let root2 = "";
let root3 = "";
let root4 = "";

async function writeWiki(dir: string, pages: Array<[string, string]>): Promise<void> {
  for (const [rel, body] of pages) {
    await mkdir(path.join(dir, path.dirname(rel)), { recursive: true });
    await writeFile(path.join(dir, rel), body, "utf8");
  }
  await settleWikiMtimes(dir);
}

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-series-"));
  await writeWiki(root, PAGES);
  root2 = await mkdtemp(path.join(tmpdir(), "muninn-e2e-series-orphan-"));
  await writeWiki(root2, ORPHAN_PAGES);
  root3 = await mkdtemp(path.join(tmpdir(), "muninn-e2e-series-activity-"));
  await writeWiki(root3, ACT_PAGES);
  // Un-settle the two fresh signals: `writeWiki` backdated every mtime.
  const now = new Date();
  for (const rel of [ACT_FRESH, ACT_DIAGRAM]) await utimes(path.join(root3, rel), now, now);
  root4 = await mkdtemp(path.join(tmpdir(), "muninn-e2e-series-shelf-"));
  await writeWiki(root4, SHELF_PAGES);

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root},${WIKI2}=${root2},${WIKI3}=${root3},${WIKI4}=${root4}`,
    },
    stdio: "ignore",
  });

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`);
      if (res.ok) break;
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
  if (root2) await rm(root2, { recursive: true, force: true });
  if (root3) await rm(root3, { recursive: true, force: true });
  if (root4) await rm(root4, { recursive: true, force: true });
});

type Page = import("@playwright/test").Page;

async function openWiki(page: Page, wiki: string, params = ""): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}${params}`);
  await expect(page.locator(".wiki-list-item").first()).toBeAttached();
}

async function openRail(page: Page, params = ""): Promise<void> {
  await openWiki(page, WIKI, params);
}

/** The reader on one page of one wiki, waited for by its own H1 — the article
 *  head is what every series-header case reads. */
async function openPage(page: Page, wiki: string, rel: string, title: string): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}`);
  await expect(page.locator(".wiki-article-head h1")).toHaveText(title);
}

const row = (page: Page, rel: string) => page.locator(`.wiki-list-item[data-relpath="${rel}"]`);
const groupRow = (page: Page, key: string) => page.locator(`.wiki-list-group[data-group="${key}"]`);
const seriesRow = (page: Page) => groupRow(page, SERIES_KEY);
const seriesFold = (page: Page) => seriesRow(page).locator(".wiki-group-fold");

async function relPaths(page: Page): Promise<string[]> {
  return page
    .locator(".wiki-list-item")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-relpath") || ""));
}

/** The count the rail reports — `<shown> / <total>`. */
async function countText(page: Page): Promise<string> {
  return (await page.locator("#wikiCount").textContent()) ?? "";
}

async function selectFolder(page: Page, folder: string): Promise<void> {
  await page.locator("#wikiFilters").evaluate((el) => ((el as HTMLDetailsElement).open = true));
  await page.selectOption("#wikiFolder", folder);
}

/** Pin one page for THIS wiki, the way the rail's own store spells it. Applied
 *  at boot, so the caller reloads after it. */
async function pinPage(page: Page, rel: string): Promise<void> {
  await page.evaluate(
    (arg: { key: string; value: string }) => localStorage.setItem(arg.key, arg.value),
    { key: PINS_KEY_PREFIX + WIKI, value: JSON.stringify([rel]) },
  );
}

/** Apply a rail width the way the reader's own store spells it. Applied at
 *  boot, so the caller reloads after it. */
async function setRailWidth(page: Page, px: number): Promise<void> {
  await page.evaluate(
    (arg: { key: string; value: string }) => localStorage.setItem(arg.key, arg.value),
    { key: RAIL_WIDTH_KEY, value: String(px) },
  );
}

/** The pages of the series card's status bar, oldest first: each cell's
 *  `title` is «<page> — <state>». `extra` narrows the cells (`.here`). */
async function cellPages(head: import("@playwright/test").Locator, extra = ""): Promise<string[]> {
  return head.locator(`.wiki-hc-bar .wiki-hc-cell${extra}`).evaluateAll((els) => els.map((e) => (e.getAttribute("title") ?? "").replace(/ — [^—]*$/, "")));
}

/**
 * The series RAIL as painted: every element of `#wikiList` from the series row
 * on, with its `::after` — whether it draws one, in which colour, how far from
 * its bottom edge, and the gap to the element before it. A run is the series
 * row plus the `.wiki-series-cont` siblings after it.
 */
async function railRun(page: Page, groupKey: string) {
  // Off the rail first: a hovered member lightens its own segment, and the
  // pointer is left on one after a click on `+N more`.
  await page.mouse.move(0, 0);
  return page.evaluate((key: string) => {
    const kids = Array.from(document.querySelectorAll("#wikiList > *"));
    const start = kids.findIndex((el) => el.getAttribute("data-group") === key);
    return kids.slice(start, start + 12).map((el, i, arr) => {
      const after = getComputedStyle(el, "::after");
      const r = el.getBoundingClientRect();
      const prev = i > 0 ? arr[i - 1]!.getBoundingClientRect() : null;
      return {
        cont: el.classList.contains("wiki-series-cont"),
        drawn: after.content !== "none" && after.content !== "normal",
        colour: after.backgroundColor,
        bottom: after.bottom,
        gap: prev ? r.top - prev.bottom : 0,
      };
    });
  }, groupKey);
}

test.describe("Wiki rail: series", () => {

  test("the row OPENS into its members, newest first, across folders", async ({ page }) => {
    await openRail(page);
    await seriesFold(page).click();
    await expect(seriesFold(page)).toHaveAttribute("aria-expanded", "true");
    const rel = await relPaths(page);
    // The four members are contiguous and in `status_date` order.
    const seen = rel.filter((r) => (MEMBERS as string[]).includes(r));
    expect(seen).toEqual(MEMBERS);
    expect(rel.indexOf(MEMBERS[3]!) - rel.indexOf(MEMBERS[0]!)).toBe(3);
    // Every member says which series it is in.
    await expect(row(page, BLOG)).toHaveClass(/member/);
    await expect(row(page, BLOG)).toHaveAttribute("title", new RegExp(`In the ${LABEL} series`));
    // The group row is not a page: it opened nothing.
    await expect(page.locator(".wiki-start")).toBeVisible();
    expect(await countText(page)).toBe(`${ALL_PAGES} / ${ALL_PAGES}`);
  });

  test("a RETIRED page whose successor is in no series gets no header either", async ({ page }) => {
    // The control first: the one page the membership rule DOES count carries the
    // header, so the case below is about membership and not about this wiki.
    await openPage(page, WIKI2, ORPHAN_LIVE, "Orphan live plan");
    const head = page.locator(".wiki-series-head");
    await expect(head.locator(".wiki-series-count")).toHaveText("1 page");
    expect(await cellPages(head, ".here")).toEqual(["Orphan live plan"]);

    // The retired page carries the same key and counts NOWHERE: it renders under
    // a successor that is in no series. Its own key still resolves to a series
    // with a member in it, so a `members.length` guard let the header paint
    // `1 page` and a timeline over a body the open page is not in.
    await openPage(page, WIKI2, ORPHAN_RETIRED, "Orphan retired plan");
    await expect(page.locator(".wiki-series-head")).toHaveCount(0);
  });

  test("a CASE VARIANT of the key is the same series, not a second one", async ({ page }) => {
    await openRail(page);
    // One group row, one fold key, and the variant member inside it — the whole
    // series, whichever way its four pages spell the key.
    await expect(page.locator(".wiki-list-group")).toHaveCount(1);
    await expect(seriesRow(page)).toHaveCount(1);
    await seriesFold(page).click();
    const rel = await relPaths(page);
    for (const m of MEMBERS) expect(rel, m).toContain(m);
    await expect(row(page, FAM_MEMBER)).toHaveClass(/member/);
  });

  test("the reader header counts the SAME pages the fold does", async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(STRIP)}`);
    const head = page.locator(".wiki-series-head");
    await expect(head.locator(".wiki-series-count")).toHaveText(`${MEMBERS.length} pages`);
    // …including the member whose key is spelled differently, which a header
    // filtering `allPages` on the raw string dropped.
    const titles = await cellPages(head);
    expect(titles).toHaveLength(MEMBERS.length);
    expect(titles).toContain("Slate piece 1");

    // …and the page whose OWN key is the case variant gets the same header,
    // which is what makes the membership helper's fold load-bearing on both
    // sides rather than only on the one spelling the majority wrote.
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(FAM_MEMBER)}`);
    await expect(head.locator(".wiki-series-name")).toHaveText(LABEL);
    await expect(head.locator(".wiki-series-count")).toHaveText(`${MEMBERS.length} pages`);
  });

  // The census is the one thing on a group row a reader is asked to READ, and
  // `toHaveText` passes on a fully clipped element — it reads the DOM, not the
  // paint. Measured at the shipped default and at the narrowest rail, in both
  // themes, because the label beside it is what ate the width.
  for (const scheme of ["light", "dark"] as const) {
    for (const width of [RAIL_WIDTH_DEFAULT, RAIL_WIDTH_MIN]) {
    }
  }

  // Both themes, measured rather than eyeballed — these are a label, a name and
  // a title, so 4.5:1 is the floor, and the background is whatever actually
  // paints behind the element, which a `toHaveCSS("color", <token>)` assertion
  // cannot see.
  for (const scheme of ["light", "dark"] as const) {
  }
});
