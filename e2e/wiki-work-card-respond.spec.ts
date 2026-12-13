/**
 * The Your work card's Respond tab (mimir plan `muninn-wiki-status-loop`, PR 4).
 * The score, the queue and the batch runner are unit-tested
 * (`src/wiki/work-map/score-rules.test.ts`, `respond-queue.test.ts`,
 * `wiki-inbox-answer.test.ts`, `wiki-respond-tab.test.ts`); what only a real
 * server and page hold: the tab between Overview and Status, one queue built in
 * the browser from the map, the GitHub check, the real decision inbox and the
 * Status list over a stored sweep, a score opening its parts, Done on an
 * overtaken item taking it off Overview too, and «Take the default» answering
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
      prs: [{ repo: "example/app", number: 9, state: "MERGED", mergedAt: `${daysAgo(2)}T10:00:00Z`, url: "https://github.com/example/app/pull/9", inProd: null, firstProd: null }],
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

  const answerPosts = (page: Page): string[] => {
    const ids: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/wiki/answers") && r.method() === "POST") ids.push((r.postDataJSON() as { questionId: string }).questionId);
    });
    return ids;
  };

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
    // Fix round 2 (MD): the guard is for the send's click sequence only; a double click on the card selects a word again.
    await batch.getByRole("button", { name: "Close" }).click();
    await card(page).locator(".wiki-src-intro").dblclick({ position: { x: 30, y: 8 } });
    expect(await page.evaluate(() => getSelection()!.toString().trim())).not.toBe("");
  });

  // Fix round 2 (1): the second click of a double click lands on a row the shrunk box uncovered and must not follow its link.
  test("a double click at the send button's right edge follows no link the shrunk box uncovers", async ({ page }) => {
    await deleteRows();
    await openRespond(page);
    const posts = answerPosts(page);
    await group(page, "default").getByRole("button", { name: "Take the default…" }).click();
    const batch = group(page, "default").locator(".wiki-rs-batch");
    const url = page.url();
    // Where the second press lands, so the test proves it reaches a link (measured: x 538–620 under the button).
    await page.evaluate(() => document.addEventListener("mousedown", (e) => {
      if (e.detail === 2) (window as unknown as { secondPress: string }).secondPress = (e.target as Element).closest("a") ? "link" : (e.target as Element).tagName;
    }, true));
    await batch.getByRole("button", { name: "Answer 3 with the recommendation" }).dblclick({ position: { x: 190, y: 12 } });
    await page.waitForTimeout(300);
    expect(page.url()).toBe(url);
    expect(await page.evaluate(() => (window as unknown as { secondPress?: string }).secondPress)).toBe("link");
    await expect(batch).toContainText("3 answered, 0 not answered, 0 not sent.");
    expect(posts).toEqual(["O1", "O2", "O3"]);
  });

  // Fix round 2 (2): a keyboard send keeps focus in the batch box through the progress, and lands on Close with the summary.
  test("a keyboard send keeps focus on the batch box while it sends and moves it to Close with the summary", async ({ page }) => {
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
