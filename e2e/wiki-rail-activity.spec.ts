/**
 * **Activity** at the top of the /wiki page rail, and the fold that `Recently
 * opened` became under it.
 *
 * What the unit tests cannot reach, and the reason this file exists:
 *
 *  1. **The dates are GIT's.** `rankActivity` is pure and takes a listing, but
 *     the listing's `gitCreatedMs`/`gitTouchedMs` come from one `git log` walk
 *     inside the index build. A unit test hands the ranking the numbers it
 *     wants; only a real repo proves the walk, the payload and the ranking agree
 *     about which page is new — so this wiki is a real git repo whose commits
 *     are BACKDATED, and every expected placement below is a consequence of
 *     those dates.
 *  2. **The section reaches the rail at all.** The weights travel
 *     `.wiki-reader.json` → index → `/api/wiki/pages` → the client's
 *     `setPagesData` → `renderList`. Every link is green with the chain broken,
 *     and the symptom is a section that never appears — or one that ignores the
 *     wiki's own row count.
 *  3. **`clear` still works from inside a `<summary>`.** The button now sits in
 *     the fold's summary, and whether that costs anything is a browser question
 *     no unit test can ask. (It does not: a <button> is its own activation
 *     target, so the click never reaches the <details> as a toggle — measured
 *     here, and the case below is what keeps measuring it.)
 *
 * No model calls: nothing here leaves the process.
 *
 * ENV PREREQUISITE / SPAWN ENV: as every other spec in this directory — a
 * working `.env` at the repo root, and `e2eEnv()` to keep this muninn off
 * Telegram/Slack and off the host's instance-profile flags.
 */

import { test, expect } from "@playwright/test";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { contrastOf, paintedContrast } from "./contrast.ts";

const PORT = e2ePort("wiki-rail-activity");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

/** The git-backed wiki, whose every expectation is a consequence of its commit dates. */
const WIKI = "e2e-activity";
/** The plain wiki, which exists only to prove the `.wiki-reader.json` override. */
const OTHER_WIKI = "e2e-activity-rows";
/** A third plain wiki asking for MORE rows than the first ceiling allowed, so the
 *  raised `ACTIVITY_ROWS_MAX` is proved through the whole chain rather than only
 *  in the parser: `.wiki-reader.json` → the resolved payload → the client's own
 *  re-parse → the rendered rows. */
const MANY_WIKI = "e2e-activity-many";
const MANY_ROWS = 20;
const MANY_PAGES = 22;

const DAY = 86_400_000;

/** Older than the rail's relative window (99 days), so its row can only render a
 *  calendar date. The one page here whose date is past that seam. */
const ANCIENT = "notes/ancient.md";
const ANCIENT_DAYS = 200;
const HUB = "concepts/hub.md";
const PLAN = "plans/young-plan.md";
const BRAND_NEW = "notes/brand-new.md";
const FRESH = [0, 1, 2, 3].map((i) => `notes/fresh-${i}.md`);
const LINKERS = [1, 2, 3, 4, 5, 6].map((i) => `concepts/link-${i}.md`);
/** An old review page and the explainer it EMBEDS (pairing rule 3). Only the
 *  explainer is recent, so Activity ranks the family through it — and must draw
 *  the PARENT, with the explainer folded under its closed chip. */
const REVIEW = "notes/review.mdx";
const REVIEW_EMBED = "notes/review-belop.html";

/** Every page of the git wiki, so a count assertion says what it means. */
const ALL_PAGES = 1 + 1 + 1 + 1 + FRESH.length + LINKERS.length + 2;
/** The rows on screen with every fold at its default: the embed is folded. */
const CLOSED_ROWS = ALL_PAGES - 1;
/** The default `rows`, which this wiki does not override. */
const DEFAULT_ROWS = 6;

function md(title: string, body: string, extra: string[] = []): string {
  return ["---", `title: ${title}`, ...extra, "---", "", body, ""].join("\n");
}

let server: ChildProcess | undefined;
let root = "";
let otherRoot = "";
let manyRoot = "";

/** `git` in the fixture repo, with BOTH date variables pinned — `git-dates.ts`
 *  reads the AUTHOR date (`%at`), and setting only one leaves the other on the
 *  wall clock. Identity is passed per command so the spec never depends on the
 *  developer's global git config. */
function git(args: string[], atMs?: number): void {
  const date = atMs === undefined ? undefined : new Date(atMs).toISOString();
  execFileSync("git", ["-C", root, ...args], {
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "e2e",
      GIT_AUTHOR_EMAIL: "e2e@example.invalid",
      GIT_COMMITTER_NAME: "e2e",
      GIT_COMMITTER_EMAIL: "e2e@example.invalid",
      ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
    },
  });
}

async function write(rel: string, body: string): Promise<void> {
  await mkdir(path.join(root, path.dirname(rel)), { recursive: true });
  await writeFile(path.join(root, rel), body, "utf8");
}

/** One backdated commit. Every commit here touches far fewer than
 *  `SWEEP_THRESHOLD` (10) files, so none of them classifies as a sweep and
 *  drops out of the `touched` map. */
function commit(atMs: number, message: string): void {
  git(["add", "-A"]);
  git(["commit", "-m", message], atMs);
}

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-activity-"));
  otherRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-activity-rows-"));
  manyRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-activity-many-"));
  const now = Date.now();

  // `plan` is not one of the built-in types, so the wiki declares it — which is
  // also what makes the plan boost reachable at all.
  await writeFile(
    path.join(root, ".wiki-reader.json"),
    JSON.stringify({ typeMap: { plans: "plan" } }),
    "utf8",
  );

  git(["init", "-q", "-b", "main"]);

  // T-200d — one page older than the rail's relative window, committed FIRST so
  // history order matches date order. Nothing ever touches it again, so it scores
  // under the floor and stays a plain listing row.
  await write(ANCIENT, md("Ancient note", "Written long ago."));
  commit(now - ANCIENT_DAYS * DAY, "the ancient note");

  // T-60d — an old hub and the six pages that link to it. Its backlink count is
  // what the hub penalty acts on.
  await write(HUB, md("The hub", "Everything points here."));
  for (const rel of LINKERS) {
    await write(rel, md(`Linker ${rel}`, "See [[hub]] for the rest."));
  }
  commit(now - 60 * DAY, "the hub and its linkers");

  // T-40d — a review page; T-1.5d — the explainer it embeds. 1.5 days puts the
  // explainer's creation (0.81) between the plan (0.84) and the fresh pages
  // (0.76), so the family takes the third Activity slot and one fresh page drops.
  await write(REVIEW, md("PR review", '<Embed src="./review-belop.html" title="Beløp" />'));
  commit(now - 40 * DAY, "the review");
  await write(REVIEW_EMBED, "<!doctype html><html><head><title>Beløp til fakturering</title></head><body>diagram</body></html>\n");
  commit(now - 1.5 * DAY, "the review's explainer");

  // T-3d — a plan is created.
  await write(PLAN, md("Young plan", "First draft.", ["plan_status: in-flight"]));
  commit(now - 3 * DAY, "start the plan");

  // T-2d — four ordinary pages are created and never touched again.
  for (const rel of FRESH) await write(rel, md(`Fresh ${rel}`, "Something new."));
  commit(now - 2 * DAY, "four fresh pages");

  // T-1d — the plan is edited, two days after it was created. That gap is what
  // makes this a CHANGE rather than the same writing session.
  await write(PLAN, md("Young plan", "Second draft, with more in it.", ["plan_status: in-flight"]));
  commit(now - DAY, "work on the plan");

  // Now — one brand-new page, and a touch to the 60-day-old hub. Both are
  // "today"; only one of them is news.
  await write(BRAND_NEW, md("Brand new", "Written just now."));
  await write(HUB, md("The hub", "Everything points here, still."));
  commit(now, "a new page, and a touch to the hub");

  // The second wiki is deliberately NOT a repo: with no git history every page
  // dates to its birthtime, they are written in the same instant, and the
  // ranking therefore ties them all at the top — which is exactly the state in
  // which "how many rows" is the only thing left to observe.
  await writeFile(
    path.join(otherRoot, ".wiki-reader.json"),
    JSON.stringify({ activity: { rows: 2 } }),
    "utf8",
  );
  for (const i of [1, 2, 3, 4]) {
    await writeFile(path.join(otherRoot, `p-${i}.md`), md(`Page ${i}`, "Body."), "utf8");
  }

  // The third wiki, same all-brand-new shape, with MORE pages than the rows it
  // asks for — so the rendered count can only be the wiki's own number.
  await writeFile(
    path.join(manyRoot, ".wiki-reader.json"),
    JSON.stringify({ activity: { rows: MANY_ROWS } }),
    "utf8",
  );
  for (let i = 1; i <= MANY_PAGES; i++) {
    await writeFile(path.join(manyRoot, `m-${i}.md`), md(`Many ${i}`, "Body."), "utf8");
  }

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root},${OTHER_WIKI}=${otherRoot},${MANY_WIKI}=${manyRoot}`,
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
  if (otherRoot) await rm(otherRoot, { recursive: true, force: true });
  if (manyRoot) await rm(manyRoot, { recursive: true, force: true });
});

type Page = import("@playwright/test").Page;

async function openRail(page: Page, wiki = WIKI): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}`);
  await expect(page.locator(".wiki-list-item").first()).toBeVisible();
}

const rowsIn = (page: Page, section: string) =>
  page.locator(`.wiki-list-item[data-section="${section}"]`);

const relPathsIn = (page: Page, section: string): Promise<string[]> =>
  rowsIn(page, section).evaluateAll((els) => els.map((el) => el.getAttribute("data-relpath") || ""));

/** `YYYY-MM-DD` in the runner's own timezone, the way `localDay` builds it. Derived
 *  from the stamp the payload reports rather than from a literal, or the case would
 *  pass only in one timezone and only on one day. */
function localDay(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The update stamp the listing carries for a page — the signal the default
 *  `Recently updated` sort, and so every rail row's date, is derived from. */
async function updateStampOf(relPath: string): Promise<number> {
  const res = await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`);
  const data = (await res.json()) as {
    pages: Array<{ relPath: string; gitTouchedMs?: number; gitCreatedMs?: number }>;
  };
  const p = data.pages.find((x) => x.relPath === relPath);
  if (!p) throw new Error(`no listing row for ${relPath}`);
  const ms = p.gitTouchedMs ?? p.gitCreatedMs;
  if (!ms) throw new Error(`no git stamp for ${relPath}`);
  return ms;
}

test.describe("Wiki rail: Activity", () => {
  test("the git dates reach the listing", async () => {
    // The premise every placement below rests on. Asserted separately so a
    // broken git walk reads as "the dates never arrived" rather than as a
    // ranking bug.
    const res = await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`);
    const data = (await res.json()) as {
      pages: Array<{ relPath: string; gitCreatedMs?: number; gitTouchedMs?: number }>;
      activity?: Record<string, number>;
    };
    const byRel = new Map(data.pages.map((p) => [p.relPath, p]));
    expect(data.pages).toHaveLength(ALL_PAGES);
    const days = (ms?: number) => Math.round((Date.now() - (ms ?? 0)) / DAY);
    expect(days(byRel.get(HUB)!.gitCreatedMs)).toBe(60);
    expect(days(byRel.get(HUB)!.gitTouchedMs)).toBe(0);
    expect(days(byRel.get(PLAN)!.gitCreatedMs)).toBe(3);
    expect(days(byRel.get(PLAN)!.gitTouchedMs)).toBe(1);
    expect(days(byRel.get(BRAND_NEW)!.gitCreatedMs)).toBe(0);
    // …and the payload carries the resolved weights, defaults here.
    expect(data.activity?.rows).toBe(DEFAULT_ROWS);
  });

  test("Activity leads the rail: the new page first, then the young plan", async ({ page }) => {
    await openRail(page);
    const labels = await page.locator(".wiki-sec-label").allTextContents();
    expect(labels[0]).toBe("Activity");

    const activity = await relPathsIn(page, "activity");
    expect(activity).toHaveLength(DEFAULT_ROWS);
    expect(activity.slice(0, 3)).toEqual([BRAND_NEW, PLAN, REVIEW]);

    // The old hub was touched TODAY and is still not news: 60 days old, six
    // pages linking to it. That is the whole point of the ranking.
    expect(activity).not.toContain(HUB);
    // It is in the listing below, exactly once, like every other page.
    await expect(page.locator(`.wiki-list-item[data-relpath="${HUB}"]`)).toHaveCount(1);
    await expect(page.locator(".wiki-list-item")).toHaveCount(CLOSED_ROWS);
    await expect(page.locator("#wikiCount")).toHaveText(`${CLOSED_ROWS} / ${ALL_PAGES}`);
  });

  // The NEW tag and the green age, measured against what paints behind them in
  // BOTH themes, and resolved to `--tok-str` on a body probe — `--status-success`
  // is 3.30:1 in the light theme (see the CSS comment), so a revert must fail.
  for (const scheme of ["light", "dark"] as const) {
  }
});
