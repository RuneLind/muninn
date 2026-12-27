/**
 * The Your work card's Respond tab (mimir plan `muninn-wiki-status-loop`, PR 4).
 * The score, the queue and the batch runner are unit-tested
 * (`src/wiki/work-map/score-rules.test.ts`, `respond-queue.test.ts`,
 * `wiki-inbox-answer.test.ts`, `wiki-respond-tab.test.ts`); what only a real
 * server and page hold: the tab between Overview and Status, one queue built in
 * the browser from the map, the GitHub check, the real decision inbox and the
 * Status list over a stored sweep, a score opening its parts, Done on a
 * Needs you row (overtaken or ranked) taking it off Overview too, the stored
 * sweep's release line on a row, and «Take the default» answering
 * through the real `POST /api/wiki/answers` with one card refused, said per card.
 *
 * Its own muninn: a temp `HOME` holding the stored sweep result
 * (`~/.muninn/status-sweep/<wiki>.json`), the answer config, and the test
 * database for the answers (deleted by wiki before and after). The GitHub check's
 * GET is stubbed, since a spec server never spawns `gh`. Made-up pages and PRs.
 * No model call, no status run (its variables are unset).
 * ENV PREREQUISITE: `bun run db:setup:test`.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { commitAll, stubBootLine } from "./wiki-work-card-fixture.ts";
import type { WorkMapChecksBody } from "../src/wiki/work-map/gh-check.ts";

const PORT = e2ePort("wiki-work-card-respond");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-respond";
const OWNER = "Test Owner (T000001)";
const HOUR = 3_600_000;
const DAY = 86_400_000;
const daysAgo = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo" }).format(new Date(Date.now() - n * DAY));

const q = (id: string, attrs: string, text: string) => `<Question id="${id}"${attrs}>\n\n${text}\n\n</Question>\n`;
const CARDS = [
  `---\ntitle: Respond cards\nplan_status: in-flight\nstatus_date: ${daysAgo(10)}\n---\n`,
  q("O1", ' choices="A|B"', "**First default?**\n\n**Recommendation:** A"),
  q("O2", ' choices="A|B"', "**Second default?**\n\n**Recommendation:** B"),
  q("O3", ' choices="A|B"', "**Third default?**\n\n**Recommendation:** A"),
  q("O4", ' to="Someone Else (X999999)"', "For someone else?"),
].join("\n");

const MERGE = "Merge app #4";
const NEEDS = [
  { title: MERGE, kind: "decision", why: "The PR is reviewed.", action: "Merge #4.", pages: ["plans/other.mdx"] },
  { title: "Answer fag on ⟦plans/cards.mdx⟧", kind: "followup", why: "Fag asked.", action: "Reply.", pages: ["plans/cards.mdx"], effort: "respond", due: daysAgo(-1), waits: "fag" },
  { title: "Resume other", kind: "resume", why: "", action: "", pages: ["plans/other.mdx"] },
];

function mapJson(runAtMs: number): string {
  return JSON.stringify({
    version: 1, wiki: WIKI, runAtMs, model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * 24 * HOUR, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 2, threads: 1, logEntries: 1, logEntriesInWindow: 1, digestChars: 100, metadataFilter: { degraded: false }, warnings: [] },
    summary: "", needsYou: NEEDS, themes: [],
    efforts: [{ id: "respond", name: "Respond work", aliases: [], oneLine: "", state: "active", pages: [{ id: "plans/cards.mdx", role: "plan" }], why: "", confidence: 1, next: "", related: [], daily: [] }],
    loose: ["plans/other.mdx"],
  });
}

const RUN_AT = Date.now() - 2 * HOUR;
/** The Status row's «Facts moved» reason for the cards page, from the stored sweep below. */
const MOVED = `Facts moved on Respond cards: app#9 merged ${daysAgo(2)}, after status_date ${daysAgo(10)}`;
const CHECKS: WorkMapChecksBody = {
  at: Date.now(), checked: 1, compared: 0, unchecked: 0, unlinked: 0, skipped: 0, contradictions: [], prs: {},
  needs: [{ kind: "decision", title: MERGE, pr: 4, state: "MERGED", mergedAt: new Date(Date.now() - DAY).toISOString(), asksForIt: true, repo: "o/r" }],
  uncheckedRows: [], unlinkedRows: [],
};

let server: ChildProcess | undefined;
let sql: postgres.Sql | undefined;
let tmp = "";
const deleteRows = async () => {
  await sql!`DELETE FROM wiki_answers WHERE wiki = ${WIKI}`;
};

test.beforeAll(async () => {
  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await deleteRows();
  tmp = await mkdtemp(path.join(tmpdir(), "muninn-e2e-respond-"));
  const home = path.join(tmp, "home");
  const root = path.join(tmp, WIKI);
  await mkdir(path.join(home, ".muninn", "status-sweep"), { recursive: true });
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, "plans/cards.mdx"), CARDS, "utf8");
  await writeFile(path.join(root, "plans/other.mdx"), "---\ntitle: Other plan\n---\n\nBody.\n", "utf8");
  await writeFile(path.join(root, ".work-map.json"), mapJson(RUN_AT), "utf8");
  commitAll(root, Date.now() - 3 * HOUR);
  // The stored sweep: a PR merged after the cards page's status date, so its Status row says «Facts moved».
  const sweep = {
    version: 1,
    meta: { checkedAt: `${daysAgo(0)} 05:00`, wiki: root, jiraSnapshot: null, missingPages: [], unreadablePages: [], releases: {}, pages: 1 },
    report: [{
      page: "plans/cards.mdx", title: "Respond cards", plan_status: "in-flight", status_date: daysAgo(10), contentHash: null, drafts: [], code: null, answers: [], stale: { row: null, flags: [] },
      jira: [], untracked: [], flags: [],
      prs: [{ repo: "example/app", number: 9, state: "MERGED", mergedAt: `${daysAgo(2)}T10:00:00Z`, url: "https://github.com/example/app/pull/9", inProd: true, firstProd: { tag: "26.340.1", publishedAt: `${daysAgo(1)}T09:00:00Z` } },
        // A repo the wiki lists as publishing no release: the sweep reads none for it. Merged before the status date, so it adds no «Facts moved».
        { repo: "example/tests", number: 12, state: "MERGED", mergedAt: `${daysAgo(12)}T10:00:00Z`, url: "https://github.com/example/tests/pull/12", inProd: null, firstProd: null, noProd: true }],
    }],
  };
  await writeFile(path.join(home, ".muninn", "status-sweep", `${WIKI}.json`), JSON.stringify(sweep), "utf8");
  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      HOME: home,
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_DIR: "",
      WIKI_EXTRA: `${WIKI}=${root}`,
      WORK_MAP_WIKIS: WIKI,
      WIKI_ANSWER_WIKIS: WIKI,
      WIKI_ANSWER_OWNER: OWNER,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${WIKI}`);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (sql) await deleteRows();
  await sql?.end();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
  await page.route("**/api/wiki/work-map/checks*", (route) => route.fulfill({ json: CHECKS }));
});

const card = (p: Page) => p.locator("#wikiWorkCard");
const tab = (p: Page, name: string) => card(p).getByRole("tab", { name });
const group = (p: Page, id: string) => card(p).locator(`[data-rs-group="${id}"]`);
const item = (p: Page, key: string) => card(p).locator(`[data-rs-item="${key}"]`);

async function openRespond(p: Page): Promise<void> {
  await p.goto(`${BASE}/wiki?wiki=${WIKI}`);
  await expect(card(p).locator(".wiki-wn-title").first()).toBeVisible();
  await tab(p, "Respond").click();
  await expect(tab(p, "Respond")).toHaveAttribute("aria-selected", "true");
  // The queue is whole once the inbox, the check and the Status list have answered.
  await expect(card(p).locator(".wiki-rs-notes")).toHaveCount(0);
}

const answerPosts = (page: Page): string[] => {
  const ids: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/wiki/answers") && r.method() === "POST") ids.push((r.postDataJSON() as { questionId: string }).questionId);
  });
  return ids;
};

// The day-shift case below needs a zone east of UTC; a runner is in UTC.
test.use({ timezoneId: "Europe/Oslo" });

test.describe.serial("the Respond tab", () => {
  test("Respond sits between Overview and Status; one queue in groups; a score opens its parts", async ({ page }) => {
    await openRespond(page);
    await expect(card(page).getByRole("tab")).toHaveText(["Overview", "Respond", "Status", "Sync"]);
    await expect(card(page).locator(".wiki-rs-group")).toHaveCount(4);
    await expect(card(page).locator(".wiki-rs-group .wiki-rs-cap")).toContainText(["The facts overtook these 1", "This week 1", "When there is room 2", "Take the default 3"]);
    // Overtaken by the check's merge, with the fact.
    await expect(group(page, "overtaken")).toContainText(MERGE);
    await expect(group(page, "overtaken").locator(".wiki-rs-fact")).toContainText("GitHub: #4 merged");
    // The followup, in This week: waits 15 + active effort 15 + facts moved from the sweep 15; due shown unscored.
    const followup = group(page, "week").locator('[data-rs-item="need:followup|Answer fag on ⟦plans/cards.mdx⟧"]');
    await expect(followup.locator(".wiki-rs-score")).toHaveText("45");
    await expect(followup.locator(".wiki-rs-title a")).toHaveText("Respond cards");
    await followup.locator(".wiki-rs-score").click();
    await expect(followup.locator(".wiki-rs-breakdown")).toContainText("not scored yet +0");
    await expect(followup.locator(".wiki-rs-breakdown")).toContainText("waits: fag +15");
    await expect(followup.locator(".wiki-rs-breakdown")).toContainText("active effort +15");
    await expect(followup.locator(".wiki-rs-breakdown")).toContainText("the facts moved: a merge or Jira change after the status date of Respond cards +15");
    await expect(followup.locator(".wiki-rs-score")).toBeFocused();
    // The pass-on card is in a band; the three default cards are in their own group.
    await expect(item(page, "card:plans/cards.mdx#O4")).toBeVisible();
    await expect(group(page, "default").locator(".wiki-rs-row")).toHaveCount(3);
    // The choice is kept across a reload.
    await page.reload();
    await expect(tab(page, "Respond")).toHaveAttribute("aria-selected", "true");
  });

  // The row says what it asks (the stored action) and what GitHub says, as Overview's card does.
  test("a Needs you row prints its action and GitHub's note; a card row and an item with no action print none", async ({ page }) => {
    // Late on a one-digit UTC day: the next day in Oslo.
    const unasked = { kind: "resume", title: "Resume other", pr: 7, state: "MERGED" as const, mergedAt: "2026-12-09T23:30:00Z", asksForIt: false, repo: "o/r" };
    await page.route((u) => u.pathname === "/api/wiki/work-map/checks", (route) => route.fulfill({ json: { ...CHECKS, needs: [...CHECKS.needs, unasked] } }));
    await openRespond(page);
    const followup = item(page, "need:followup|Answer fag on ⟦plans/cards.mdx⟧");
    await expect(followup.locator(".wiki-rs-action")).toHaveText("Reply.");
    await expect(followup.locator(".wiki-rs-ghnote")).toHaveCount(0);
    // A merge the item does not ask for is said on the row; the item is not overtaken.
    const resume = item(page, "need:resume|Resume other");
    await expect(resume.locator(".wiki-rs-action")).toHaveCount(0);
    // One row, one day: the note and the score's reason name the merge with the same words.
    await expect(resume.locator(".wiki-rs-ghnote")).toHaveText("GitHub: #7 merged 09.12");
    await resume.locator(".wiki-rs-score").click();
    await expect(resume.locator(".wiki-rs-breakdown")).toContainText("the facts moved: GitHub: #7 merged 09.12 +15");
    // Overtaken: the ask shows, and the merge once, as its fact.
    const over = group(page, "overtaken").locator(".wiki-rs-row");
    await expect(over.locator(".wiki-rs-action")).toHaveText("Merge #4.");
    await expect(over.locator(".wiki-rs-ghnote")).toHaveCount(0);
    await expect(item(page, "card:plans/cards.mdx#O1").locator(".wiki-rs-action, .wiki-rs-ghnote")).toHaveCount(0);
    // Overview says the same of the same item, with the viewer's day: the next one in Oslo.
    await tab(page, "Overview").click();
    await expect(card(page).locator(".wiki-wm-need", { hasText: "Resume other" }).locator(".wiki-wm-ghnote")).toHaveText("GitHub: #7 merged 10.12");
  });

  test("a ranked Needs you row says its merged PR is finished when the repo has no release", async ({ page }) => {
    const swept = { kind: "resume", title: "Resume other", pr: 12, state: "MERGED" as const, mergedAt: `${daysAgo(12)}T10:00:00Z`, asksForIt: false, repo: "example/tests" };
    await page.route((u) => u.pathname === "/api/wiki/work-map/checks", (route) => route.fulfill({ json: { ...CHECKS, needs: [...CHECKS.needs, swept] } }));
    await openRespond(page);
    const d = daysAgo(12);
    await expect(item(page, "need:resume|Resume other").locator(".wiki-rs-swept")).toHaveText(`Merged ${d.slice(8, 10)}.${d.slice(5, 7)}: #12, this repo has no release`);
    await expect(item(page, "need:resume|Resume other").locator(".wiki-rs-swept")).toHaveClass(/\bdone\b/);
  });

  // The stored sweep's release fact for a PR GitHub reports merged, and Done on a ranked row.
  test("a ranked Needs you row says its merged PR is in prod, from the stored sweep, and its Done takes it off both tabs", async ({ page }) => {
    const swept = { kind: "resume", title: "Resume other", pr: 9, state: "MERGED" as const, mergedAt: `${daysAgo(2)}T10:00:00Z`, asksForIt: false, repo: "example/app" };
    await page.route((u) => u.pathname === "/api/wiki/work-map/checks", (route) => route.fulfill({ json: { ...CHECKS, needs: [...CHECKS.needs, swept] } }));
    await openRespond(page);
    const resume = item(page, "need:resume|Resume other");
    const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
    await expect(resume.locator(".wiki-rs-swept")).toHaveText(`In prod: #9 since ${dm(daysAgo(1))} (release 26.340.1)`);
    await expect(resume.locator(".wiki-rs-swept")).toHaveAttribute("title", `From the status sweep of ${daysAgo(0)} 05:00: Status has the row, Sync its age`);
    // The item is not overtaken: the merge is not its whole ask.
    await expect(group(page, "overtaken").locator(".wiki-rs-row")).toHaveCount(1);
    await resume.getByRole("button", { name: "Done" }).click();
    await expect(item(page, "need:resume|Resume other")).toHaveCount(0);
    await tab(page, "Overview").click();
    await expect(card(page).locator(".wiki-wm-need")).toHaveCount(2);
    await expect(card(page).locator(".wiki-wm-needs")).not.toContainText("Resume other");
  });

  // Fix round 1 batch 1: a Done removes its row, so the next row's Done lands under the pointer.
  test("a double click on a row's Done drops that row only: the second press does not reach the row that moved up", async ({ page }) => {
    // Two Needs you rows next to each other in one band.
    await page.route((u) => u.pathname === "/api/wiki/work-map", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { map: { needsYou: unknown[] } };
      body.map.needsYou.push({ title: "Resume more", kind: "resume", why: "", action: "", pages: ["plans/other.mdx"] });
      await route.fulfill({ response: res, json: body });
    });
    await openRespond(page);
    const rows = group(page, "later").locator(".wiki-rs-row");
    await expect(rows.nth(1)).toHaveAttribute("data-rs-item", "need:resume|Resume more");
    await expect(rows.nth(2)).toHaveAttribute("data-rs-item", "need:resume|Resume other");
    await item(page, "need:resume|Resume more").getByRole("button", { name: "Done" }).dblclick();
    await expect(item(page, "need:resume|Resume more")).toHaveCount(0);
    await expect(item(page, "need:resume|Resume other")).toBeVisible();
    // A single click after it still works.
    await item(page, "need:resume|Resume other").getByRole("button", { name: "Done" }).click();
    await expect(item(page, "need:resume|Resume other")).toHaveCount(0);
  });

  // Fix round 2 batch 1: Overview's ✓ is the same store and the same move, so the same later press.
  test("a double click on Overview's ✓ marks that item only", async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
    await expect(card(page).locator(".wiki-wm-need")).toHaveCount(3);
    await expect(card(page).locator(".wiki-wm-need").nth(1)).toHaveAttribute("data-wm-need", "1");
    await card(page).locator(".wiki-wm-need").first().getByRole("button", { name: "Mark done" }).dblclick();
    await expect(card(page).locator(".wiki-wm-need")).toHaveCount(2);
    await expect(card(page).locator(".wiki-wm-need").first()).toHaveAttribute("data-wm-need", "1");
    // A single click after it still works.
    await card(page).locator(".wiki-wm-need").first().getByRole("button", { name: "Mark done" }).click();
    await expect(card(page).locator(".wiki-wm-need")).toHaveCount(1);
  });

  // Fix round 2 batch 1: the path round 1's status rule serves, driven through the real tabs.
  test("a plan closed from the Status tab no longer asks to be closed on its Respond row", async ({ page }) => {
    await page.route((u) => u.pathname === "/api/wiki/status", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { rows: { relPath: string; verdicts: { id: string; label: string; reason: string }[] }[] };
      for (const r of body.rows) if (r.relPath === "plans/cards.mdx") r.verdicts.push({ id: "close-plan", label: "Close the plan?", reason: "TEST-1 «Ferdig» in Jira, and the plan is in-flight" });
      return route.fulfill({ response: res, json: body });
    });
    // The write is answered here, in the real route's 200 shape: the spec's wiki keeps its page, and the row's own answer is what the card patches in.
    await page.route((u) => u.pathname === "/api/wiki/plan-status", (route) => route.fulfill({ json: { relPath: "plans/cards.mdx", written: true, planStatus: "shipped", statusDate: daysAgo(0), hash: "0".repeat(64) } }));
    await openRespond(page);
    const followup = item(page, "need:followup|Answer fag on ⟦plans/cards.mdx⟧");
    await expect(followup.locator(".wiki-rs-swept")).toHaveText(["Close the plan? TEST-1 «Ferdig» in Jira, and the plan is in-flight"]);
    await tab(page, "Status").click();
    const row = card(page).locator('[data-st-row="plans/cards.mdx"]');
    await row.getByRole("combobox", { name: "Set status" }).selectOption("shipped");
    await expect(row.locator(".wiki-st-msg")).toContainText("The plan is shipped now");
    await tab(page, "Respond").click();
    await expect(followup).toBeVisible();
    await expect(followup.locator(".wiki-rs-swept")).toHaveCount(0);
  });

  test("Done on an overtaken item takes it off Respond and off Overview's Needs you", async ({ page }) => {
    await openRespond(page);
    await group(page, "overtaken").getByRole("button", { name: "Done" }).click();
    await expect(group(page, "overtaken")).toHaveCount(0);
    await tab(page, "Overview").click();
    await expect(card(page).locator(".wiki-wm-need")).toHaveCount(2);
    await expect(card(page).locator(".wiki-wm-needs")).not.toContainText(MERGE);
  });

  // Fix round 1 batch 2 (D): a failed inbox read is said, with its reason, and never reads as an empty queue.
  test("a failed inbox load says the decision cards couldn't load; a failed reload keeps the cards and says they are from the last good read", async ({ page }) => {
    let inboxStatus = 500;
    await page.route((u) => u.pathname === "/api/wiki/decision-inbox", (route) => (inboxStatus === 200 ? route.fallback() : route.fulfill({ status: inboxStatus, json: { error: "down" } })));
    await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
    await tab(page, "Respond").click();
    const notes = card(page).locator(".wiki-rs-notes");
    await expect(notes).toContainText("The decision cards couldn’t load: HTTP 500.");
    await expect(card(page).locator('[data-rs-group="default"]')).toHaveCount(0);
    await expect(card(page)).not.toContainText("Nothing waits on you.");
    // A good read, then a failed one over the shown cards.
    inboxStatus = 200;
    await card(page).locator("#wikiRespondReload").click();
    await expect(group(page, "default").locator(".wiki-rs-row")).toHaveCount(3);
    await expect(notes).toHaveCount(0);
    inboxStatus = 500;
    await card(page).locator("#wikiRespondReload").click();
    await expect(notes).toContainText("Reading the decision cards again failed (HTTP 500): the cards below are from the last good read.");
    await expect(group(page, "default").locator(".wiki-rs-row")).toHaveCount(3);
  });

  // Fix round 1 batch 2 (E): a failed GitHub check is said as failed, and Respond's ↻ asks again inside the check's TTL.
  test("a failed GitHub check says so, and ↻ asks GitHub again", async ({ page }) => {
    let checksOk = false;
    let gets = 0;
    await page.route((u) => u.pathname === "/api/wiki/work-map/checks", (route) => {
      gets++;
      return checksOk ? route.fulfill({ json: CHECKS }) : route.fulfill({ status: 500, json: { error: "down" } });
    });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
    // Overview after the failure: the GitHub cell reads «not checked», as before this fix.
    await expect(card(page).locator('[data-wm-cell="github"]')).toContainText("not checked");
    await tab(page, "Respond").click();
    const notes = card(page).locator(".wiki-rs-notes");
    await expect(notes).toContainText("The GitHub check failed: no item is grouped as overtaken and no row shows GitHub’s merges.");
    await expect(notes).not.toContainText("has not answered yet");
    await expect(group(page, "overtaken")).toHaveCount(0);
    expect(gets).toBe(1);
    checksOk = true;
    await card(page).locator("#wikiRespondReload").click();
    await expect(group(page, "overtaken")).toContainText(MERGE);
    expect(gets).toBe(2);
    await expect(notes).toHaveCount(0);
  });

  // Fix round 1 batch 2 (H): a long score reason wraps inside the card, and its points stay visible.
  for (const theme of ["light", "dark"] as const) {
    test(`a long score reason wraps inside the card at 1265 px (${theme})`, async ({ page }) => {
      const LONG = "Respond cards with a much longer plan title that names the whole effort and then some more words";
      await page.route((u) => u.pathname === "/api/wiki/status", async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as { rows: { relPath: string; title: string }[] };
        for (const r of body.rows) if (r.relPath === "plans/cards.mdx") r.title = LONG;
        return route.fulfill({ response: res, json: body });
      });
      await page.setViewportSize({ width: 1265, height: 1400 });
      await openRespond(page);
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      const followup = group(page, "week").locator('[data-rs-item="need:followup|Answer fag on ⟦plans/cards.mdx⟧"]');
      await followup.locator(".wiki-rs-score").click();
      await expect(followup.locator(".wiki-rs-breakdown")).toContainText(`the status date of ${LONG} +15`);
      const cardRight = await card(page).evaluate((el) => el.getBoundingClientRect().right);
      const parts = await followup.locator(".wiki-rs-part").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right));
      expect(parts.length).toBeGreaterThan(0);
      for (const right of parts) expect(right).toBeLessThanOrEqual(cardRight);
      // Every part's points sit whole inside the card.
      const pts = await followup.locator(".wiki-rs-pts").evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, w: r.width }; }));
      for (const p of pts) {
        expect(p.w).toBeGreaterThan(0);
        expect(p.right).toBeLessThanOrEqual(cardRight);
      }
      await expect(followup.locator(".wiki-rs-pts").last()).toBeVisible();
    });
  }

  // Fix round 2 batch 2 (1): at every width a reason wraps at, its +N stays on the reason's last line,
  // and the separator after it stays with it; swept on the breakdown's own width, since the card's is fixed.
  for (const theme of ["light", "dark"] as const) {
    test(`a part's +N never starts a line of its own (${theme})`, async ({ page }) => {
      await openRespond(page);
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      const followup = group(page, "week").locator('[data-rs-item="need:followup|Answer fag on ⟦plans/cards.mdx⟧"]');
      await followup.locator(".wiki-rs-score").click();
      const r = await followup.locator(".wiki-rs-breakdown").evaluate((box: HTMLElement) => {
        const bad: string[] = [];
        let wrapped = 0;
        const check = (w: number | null) => {
          box.style.width = w === null ? "" : `${w}px`;
          for (const part of box.querySelectorAll<HTMLElement>(".wiki-rs-part")) {
            const pts = part.querySelector(".wiki-rs-pts")!;
            const range = document.createRange();
            range.setStart(part, 0);
            range.setEndBefore(pts);
            const rects = [...range.getClientRects()].filter((x) => x.width > 0);
            const ptsTop = pts.getClientRects()[0]!.top;
            if (new Set(rects.map((x) => Math.round(x.top))).size > 1) wrapped++;
            if (Math.abs(rects[rects.length - 1]!.top - ptsTop) > 2) bad.push(`${w}: «${part.textContent}»`);
            const sep = part.nextElementSibling;
            if (sep?.classList.contains("wiki-wm-sep") && Math.abs(sep.getClientRects()[0]!.top - ptsTop) > 2) bad.push(`${w}: separator after «${part.textContent}»`);
          }
        };
        check(null);
        for (let w = 120; w <= 700; w++) check(w);
        box.style.width = "";
        return { bad, wrapped };
      });
      expect(r.wrapped).toBeGreaterThan(0);
      expect(r.bad.slice(0, 5)).toEqual([]);
    });
  }

  test("Take the default lists the cards, says there is no bulk undo, and reports each card; one refused card is named", async ({ page }) => {
    await openRespond(page);
    await group(page, "default").getByRole("button", { name: "Take the default…" }).click();
    const batch = group(page, "default").locator(".wiki-rs-batch");
    await expect(batch.locator(".wiki-rs-batchlist li")).toContainText(["O1 First default? → A", "O2 Second default? → B", "O3 Third default? → A"]);
    // Fix round 1 batch 3 (I): the cards page's Status row says «Facts moved»; each card shows that verdict's fact.
    await expect(batch.locator(".wiki-rs-batchlist li .wiki-rs-moved")).toHaveText(Array(3).fill(MOVED));
    await expect(batch).toContainText("There is no bulk undo.");
    // O2's POST is refused by a stub: the run goes on and says which card was not answered.
    await page.route("**/api/wiki/answers", async (route) => {
      const body = route.request().postDataJSON() as { questionId: string };
      if (route.request().method() === "POST" && body.questionId === "O2") return route.fulfill({ status: 500, json: { error: "refused by the test" } });
      return route.fallback();
    });
    const posts: unknown[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/wiki/answers") && r.method() === "POST") posts.push(r.postDataJSON());
    });
    await batch.getByRole("button", { name: "Answer 3 with the recommendation" }).click();
    await expect(batch).toContainText("2 answered, 1 not answered, 0 not sent.");
    await expect(batch.locator(".wiki-rs-batchlist li")).toHaveText(["O1: answered A", "O2: not answered, refused by the test", "O3: answered A"]);
    expect(posts).toMatchObject([
      { wiki: WIKI, relPath: "plans/cards.mdx", questionId: "O1", choice: "A", body: "" },
      { questionId: "O2", choice: "B" },
      { questionId: "O3", choice: "A" },
    ]);
    // The inbox reloads: the two answered cards move to «close?» in a band, O2 stays a default.
    await expect(group(page, "default").locator(".wiki-rs-row")).toHaveCount(1);
    await expect(item(page, "card:plans/cards.mdx#O1").locator(".wiki-rs-kind")).toHaveText("close?");
    // The answers are in the database.
    const rows = await sql!`SELECT question_id, choice FROM wiki_answers WHERE wiki = ${WIKI} ORDER BY question_id`;
    expect(rows.map((r) => [r.question_id, r.choice])).toEqual([["O1", "A"], ["O3", "A"]]);
    await group(page, "default").getByRole("button", { name: "Close" }).click();
    await expect(group(page, "default").locator(".wiki-rs-batch")).toHaveCount(0);
  });

  // Fix round 1 batch 3 (F): the Enter that opens the confirm step cannot also confirm it.
  test("Enter, Enter on «Take the default…» opens the confirm step and sends nothing; Tab to the send button, Enter sends", async ({ page }) => {
    await deleteRows();
    await openRespond(page);
    const posts = answerPosts(page);
    await group(page, "default").getByRole("button", { name: "Take the default…" }).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    const batch = group(page, "default").locator(".wiki-rs-batch");
    const send = batch.getByRole("button", { name: "Answer 3 with the recommendation" });
    await expect(send).toBeVisible();
    await expect(send).not.toBeFocused();
    await expect(batch).toBeFocused();
    await expect(batch).toHaveAccessibleDescription(/These 3 cards get their recommended choice.*There is no bulk undo\./);
    await page.waitForTimeout(500);
    expect(posts).toEqual([]);
    // A deliberate Tab reaches the send button, and Enter there sends.
    await page.keyboard.press("Tab");
    await expect(send).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(batch).toContainText("3 answered, 0 not answered, 0 not sent.");
    expect(posts).toEqual(["O1", "O2", "O3"]);
  });

  // Fix round 1 batch 3 (G): a double click on the send button sends once, and the progress paints to its summary unaided.
  test("a double click on «Answer 3 with the recommendation» sends each card once and paints the summary with no further click", async ({ page }) => {
    await deleteRows();
    await openRespond(page);
    const posts = answerPosts(page);
    await group(page, "default").getByRole("button", { name: "Take the default…" }).click();
    const batch = group(page, "default").locator(".wiki-rs-batch");
    await batch.getByRole("button", { name: "Answer 3 with the recommendation" }).dblclick();
    await expect(batch).toContainText("3 answered, 0 not answered, 0 not sent.");
    await expect(batch.locator(".wiki-rs-batchlist li")).toHaveText(["O1: answered A", "O2: answered B", "O3: answered A"]);
    expect(posts).toEqual(["O1", "O2", "O3"]);
    const rows = await sql!`SELECT question_id FROM wiki_answers WHERE wiki = ${WIKI} ORDER BY question_id`;
    expect(rows.map((r) => r.question_id)).toEqual(["O1", "O2", "O3"]);
    // MD: the guard swallows only a sequence a step change crossed; a double click begun after the summary selects a word again.
    await batch.getByRole("button", { name: "Close" }).click();
    await card(page).locator(".wiki-src-intro").dblclick({ position: { x: 30, y: 8 } });
    expect(await page.evaluate(() => getSelection()!.toString().trim())).not.toBe("");
  });

  test("a card with an unsent note is left out of the batch, by name, and keeps its note", async ({ page }) => {
    await deleteRows();
    await openRespond(page);
    const posts = answerPosts(page);
    await tab(page, "Overview").click();
    const o2 = card(page).locator('[data-wi-key="plans/cards.mdx#O2"]');
    await card(page).locator('details[data-wi-lane="default"] > summary').click();
    await o2.locator(".wiki-wi-row").click();
    await o2.locator("[data-wi-note]").fill("Not this week.");
    await tab(page, "Respond").click();
    await group(page, "default").getByRole("button", { name: "Take the default…" }).click();
    const batch = group(page, "default").locator(".wiki-rs-batch");
    await expect(batch.locator("#wikiRsBatchHeld")).toContainText("1 card is left out: it has a note you have not sent.");
    await expect(batch.locator("#wikiRsBatchHeld li")).toHaveText(["O2 Second default?"]);
    await batch.getByRole("button", { name: "Answer 2 with the recommendation" }).click();
    await expect(batch).toContainText("2 answered, 0 not answered, 0 not sent.");
    expect(posts).toEqual(["O1", "O3"]);
    await expect(group(page, "default").locator(".wiki-rs-row")).toHaveCount(1);
    await tab(page, "Overview").click();
    await expect(o2.locator("[data-wi-note]")).toHaveValue("Not this week.");
  });

  test("the rail, the effort page and the head card drop a step the GitHub check found done, as Overview does", async ({ page }) => {
    // The merged step belongs to an effort here; the check's answer is held.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/wiki/work-map?*", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { map: { needsYou: { title: string; effort?: string }[] } };
      for (const n of body.map.needsYou) if (n.title === MERGE) n.effort = "respond";
      await route.fulfill({ response: res, json: body });
    });
    await page.route("**/api/wiki/work-map/checks*", async (route) => {
      await held;
      await route.fulfill({ json: CHECKS });
    });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
    const moves = page.locator('#wikiList [data-effort="respond"] .wiki-effort-moves');
    await expect(moves).toHaveText("✋ 2");
    release();
    await expect(card(page).locator(".wiki-wm-need.gh-done")).toHaveCount(1);
    await expect(moves).toHaveText("✋ 1");
    await card(page).locator('a[data-effort-link="respond"]').first().click();
    await expect(page.locator(".wiki-ef-need")).toHaveCount(1);
    await expect(page.locator(".wiki-ef-note")).toContainText(["1 item done: GitHub merged the PRs it asks for."]);
    await page.locator('#articleWrap a[data-relpath="plans/cards.mdx"]').first().click();
    await expect(page.locator(".wiki-article-head [data-need]")).toHaveCount(1);
  });

  // Fix round 2 (2), class check: a keyboard send keeps focus on the batch box through the progress and the summary.
  test("a keyboard send keeps focus on the batch box while it sends and when the summary paints", async ({ page }) => {
    await deleteRows();
    await openRespond(page);
    await page.route("**/api/wiki/answers", async (route) => {
      if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 400));
      return route.fallback();
    });
    await group(page, "default").getByRole("button", { name: "Take the default…" }).focus();
    await page.keyboard.press("Enter");
    const batch = group(page, "default").locator(".wiki-rs-batch");
    await expect(batch).toBeFocused();
    // Focus after each paint of the card, while the box says «Answering…».
    await card(page).evaluate((el) => {
      const log: string[] = ((window as unknown as { focusLog: string[] }).focusLog = []);
      new MutationObserver(() => {
        const box = el.querySelector(".wiki-rs-batch");
        if (box?.textContent?.startsWith("Answering")) log.push(document.activeElement === box ? "box" : document.activeElement?.tagName ?? "none");
      }).observe(el, { childList: true });
    });
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(batch).toContainText("3 answered, 0 not answered, 0 not sent.");
    // The first paint and one per answered card.
    expect(await page.evaluate(() => (window as unknown as { focusLog: string[] }).focusLog)).toEqual(["box", "box", "box", "box"]);
    await expect(batch).toBeFocused();
    // Close is one Tab away.
    await page.keyboard.press("Tab");
    await expect(batch.getByRole("button", { name: "Close" })).toBeFocused();
  });

  // Fix round 2 (ME): once the summary has painted, a selection inside the done box holds a later paint like any other.
  test("a selection in the done box holds the inbox reload's paint until it ends", async ({ page }) => {
    await deleteRows();
    await openRespond(page);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let hold = false;
    // The reload's triage status line too: its answer repaints the card unchanged, which would also end the batch's due paint.
    await page.route((u) => u.pathname === "/api/wiki/decision-inbox" || u.pathname === "/api/wiki/decision-triage/status", async (route) => {
      if (hold) await gate;
      return route.fallback();
    });
    await group(page, "default").getByRole("button", { name: "Take the default…" }).click();
    const batch = group(page, "default").locator(".wiki-rs-batch");
    hold = true;
    await batch.getByRole("button", { name: "Answer 3 with the recommendation" }).click();
    await expect(batch).toContainText("3 answered, 0 not answered, 0 not sent.");
    await batch.evaluate((box) => getSelection()!.selectAllChildren(box.querySelector("p")!));
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/wiki/decision-inbox");
    release();
    await answered;
    // Time for the answer's paint to find the selection and wait.
    await page.waitForTimeout(500);
    // A selectionchange retries the waiting paint: the selection inside the done box still holds it.
    await batch.evaluate((box) => getSelection()!.selectAllChildren(box.querySelector("ul")!));
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => getSelection()!.toString())).toContain("O1: answered A");
    await expect(group(page, "default").locator(".wiki-rs-row")).toHaveCount(3);
    // The selection ends: the reload paints (the answered cards leave the default lane).
    await page.evaluate(() => getSelection()!.removeAllRanges());
    await expect(group(page, "default").locator(".wiki-rs-row")).toHaveCount(0);
  });

  // Fix round 1 batch 3 (G): a selection inside the batch box does not hold the batch's progress or summary.
  test("text selected in the batch box while it sends does not hold the progress or the summary", async ({ page }) => {
    await deleteRows();
    await openRespond(page);
    await page.route("**/api/wiki/answers", async (route) => {
      if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 400));
      return route.fallback();
    });
    await group(page, "default").getByRole("button", { name: "Take the default…" }).click();
    const batch = group(page, "default").locator(".wiki-rs-batch");
    await batch.getByRole("button", { name: "Answer 3 with the recommendation" }).click();
    await expect(batch).toContainText("Answering 1 of 3…");
    await batch.evaluate((box) => getSelection()!.selectAllChildren(box.querySelector("p")!));
    await expect(batch).toContainText("3 answered, 0 not answered, 0 not sent.");
  });
});

// Class check (fix round 3): every step change of «Take the default» × every input. After a step change focus sits on
// the new step's own group or box, never on a control that activates, and no later press of a click sequence begun
// in an earlier step reaches the page. Not serial: a red cell must not skip the others.
test.describe("«Take the default»: every step change × every input", () => {
  type Step = "open" | "send" | "done" | "close" | "cancel";
  type Input = "Enter" | "held Enter" | "Space" | "double click" | "triple click";
  const STEPS: readonly Step[] = ["open", "send", "done", "close", "cancel"];
  const INPUTS: readonly Input[] = ["Enter", "held Enter", "Space", "double click", "triple click"];
  const SUMMARY = "2 answered, 1 not answered, 0 not sent.";
  const SENT = ["O1", "O2", "O3"];
  /** The control each step change starts from, and where focus must be once it has happened. */
  const FROM: Record<Step, string> = { open: '[data-rs-batch="open"]', send: '[data-rs-batch="send"]', done: "#wikiRsBatchBox", close: "#wikiRsBatchClose", cancel: '[data-rs-batch="cancel"]' };
  const FOCUS: Record<Step, string> = { open: "#wikiRsBatchConfirm", send: "#wikiRsBatchBox", done: "#wikiRsBatchBox", close: '[data-rs-group="default"] > .wiki-rs-cap', cancel: '[data-rs-group="default"] > .wiki-rs-cap' };

  type Probe = { later: string[]; dblclicks: number; multiClicks: number; injectedClicks: number };
  /** Every later press of a click sequence (`detail` > 1) as the browser hit-tested it, recorded on `window` in capture,
   *  ahead of the card's listeners; a `dblclick` or a multi-press `click` that reaches `document`'s bubble phase. */
  const installProbe = (p: Page) =>
    p.evaluate(() => {
      const w = window as unknown as { rsProbe: Probe };
      w.rsProbe = { later: [], dblclicks: 0, multiClicks: 0, injectedClicks: 0 };
      const kind = (t: Element | null) => (!t ? "none" : t.closest("a") ? "link" : t.closest("button") ? "button" : t.tagName);
      window.addEventListener("mousedown", (e) => { if (e.detail > 1) w.rsProbe.later.push(kind(e.target as Element)); }, true);
      document.addEventListener("dblclick", () => { w.rsProbe.dblclicks++; });
      document.addEventListener("click", (e) => { if (e.detail > 1) w.rsProbe.multiClicks++; });
    });
  const probe = (p: Page) => p.evaluate(() => (window as unknown as { rsProbe: Probe }).rsProbe);

  /** A press of a click sequence at (x, y): `n` is its `detail`. */
  async function press(p: Page, x: number, y: number, n: number): Promise<void> {
    await p.mouse.move(x, y);
    await p.mouse.down({ clickCount: n });
    await p.mouse.up({ clickCount: n });
  }
  const center = async (p: Page, selector: string) => {
    await card(p).locator(selector).scrollIntoViewIfNeeded();
    const b = (await card(p).locator(selector).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };

  for (const step of STEPS) {
    for (const input of INPUTS) {
      const mouse = input.endsWith("click");
      test(`${step} × ${input}`, async ({ page }) => {
        await deleteRows();
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        // O2 is refused, so the default lane keeps a card (and its «Take the default…») after the batch; O3 waits when
        // the step change under test is the summary's.
        await page.route("**/api/wiki/answers", async (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          const id = (route.request().postDataJSON() as { questionId: string }).questionId;
          if (id === "O2") return route.fulfill({ status: 500, json: { error: "refused by the test" } });
          if (id === "O3" && step === "done") await gate;
          return route.fallback();
        });
        await openRespond(page);
        const posts = answerPosts(page);
        const batch = group(page, "default").locator(".wiki-rs-batch");
        if (step !== "open") await card(page).locator(FROM.open).click();
        if (step === "done") {
          // A keyboard input starts on the box the keyboard send focused; a mouse input's first press lands on the box.
          if (mouse) await card(page).locator(FROM.send).click();
          else {
            await card(page).locator(FROM.send).focus();
            await page.keyboard.press("Enter");
          }
          await expect(batch).toContainText("Answering 3 of 3…");
          if (!mouse) await expect(card(page).locator(FROM.done)).toBeFocused();
        }
        if (step === "close") {
          await card(page).locator(FROM.send).click();
          await expect(batch).toContainText(SUMMARY);
          // The inbox reload has painted: the answered cards left the lane.
          await expect(group(page, "default").locator(".wiki-rs-row")).toHaveCount(1);
        }
        await installProbe(page);
        const url = page.url();
        const at = await center(page, FROM[step]);

        // The input's first part: it makes the step change, except at «done», whose change comes with the last answer.
        if (!mouse) await card(page).locator(FROM[step]).focus();
        if (input === "Enter") await page.keyboard.press("Enter");
        else if (input === "held Enter") await page.keyboard.down("Enter");
        else if (input === "Space") await page.keyboard.press("Space");
        else await press(page, at.x, at.y, 1);

        let second = at;
        if (step === "done") {
          release();
          await expect(batch).toContainText(SUMMARY);
          // The inbox reload repaints the card and moves Close: measure it after that, as «close» does above.
          await expect(group(page, "default").locator(".wiki-rs-row")).toHaveCount(1);
          // The summary's Close is the next step's control: the later presses land on it.
          second = await center(page, "#wikiRsBatchClose");
        } else if (mouse) {
          // By construction, whatever the fonts: if the step change left no control under the press, a link goes there.
          await page.evaluate(({ x, y }) => {
            const t = document.elementFromPoint(x, y);
            if (t?.closest("a, button")) return;
            const a = document.createElement("a");
            a.href = "#rs-injected";
            a.textContent = "injected";
            a.style.cssText = `position:fixed;left:${x - 12}px;top:${y - 12}px;width:24px;height:24px;z-index:2147483647;background:red`;
            a.addEventListener("click", () => (window as unknown as { rsProbe: Probe }).rsProbe.injectedClicks++);
            document.body.appendChild(a);
          }, at);
        }

        // The rest of the input, after the step change.
        if (input === "Enter") await page.keyboard.press("Enter");
        else if (input === "held Enter") {
          for (let k = 0; k < 3; k++) await page.keyboard.down("Enter");
          await page.keyboard.up("Enter");
        } else if (input === "Space") await page.keyboard.press("Space");
        else {
          await press(page, second.x, second.y, 2);
          if (input === "triple click") await press(page, second.x, second.y, 3);
        }
        await page.waitForTimeout(400);

        // Exactly the one step change happened.
        if (step === "open") await expect.soft(card(page).locator("#wikiRsBatchConfirm")).toBeVisible();
        else if (step === "send" || step === "done") await expect.soft(batch).toContainText(SUMMARY);
        else {
          await expect.soft(batch).toHaveCount(0);
          await expect.soft(card(page).locator("#wikiRsBatchConfirm")).toHaveCount(0);
          await expect.soft(group(page, "default").locator(".wiki-rs-row")).toHaveCount(step === "close" ? 1 : 3);
        }
        // One POST per card, and only from the send.
        expect.soft(posts).toEqual(step === "open" || step === "cancel" ? [] : SENT);
        // Focus is on the new step's own target, which activates nothing.
        const focused = await page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName}${a.id ? "#" + a.id : ""} «${(a.textContent ?? "").slice(0, 30)}»` : "none"; });
        await expect.soft(card(page).locator(FOCUS[step]), `focus is on ${focused}`).toBeFocused();
        expect.soft(await page.evaluate(() => !document.activeElement?.matches("a, button, input, [data-rs-batch]"))).toBe(true);
        // No link was followed, and nothing of a later press reached the page.
        expect.soft(page.url()).toBe(url);
        const pr = await probe(page);
        expect.soft({ dblclicks: pr.dblclicks, multiClicks: pr.multiClicks, injectedClicks: pr.injectedClicks }).toEqual({ dblclicks: 0, multiClicks: 0, injectedClicks: 0 });
        if (mouse) {
          // The later presses really landed on a control or a link, so the cell reaches the case it pins.
          expect.soft(pr.later).toEqual(Array(input === "triple click" ? 2 : 1).fill(step === "done" ? "button" : pr.later[0]));
          expect.soft(["button", "link"]).toContain(pr.later[0]);
          expect.soft(await page.evaluate(() => getSelection()!.toString())).toBe("");
        }
      });
    }
  }

  // Mutant E: a reader who moved focus out of the batch while it sends keeps it when the summary paints.
  test("focus moved out of the batch while it sends stays there when the summary paints", async ({ page }) => {
    await deleteRows();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await page.route("**/api/wiki/answers", async (route) => {
      if (route.request().method() === "POST" && (route.request().postDataJSON() as { questionId: string }).questionId === "O3") await gate;
      return route.fallback();
    });
    await openRespond(page);
    await card(page).locator(FROM.open).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    const batch = group(page, "default").locator(".wiki-rs-batch");
    await expect(batch).toContainText("Answering 3 of 3…");
    await expect(batch).toBeFocused();
    await card(page).locator("#wikiRespondReload").focus();
    release();
    await expect(batch).toContainText("3 answered, 0 not answered, 0 not sent.");
    await page.waitForTimeout(200);
    await expect(card(page).locator("#wikiRespondReload")).toBeFocused();
  });
});
