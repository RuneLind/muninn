/**
 * The Your work card's Status tab (mimir plan `muninn-wiki-status-loop`, PR 3).
 * The verdicts, the row builder, the markup and the routes are unit-tested
 * (`src/wiki/status-sweep/verdicts.test.ts`, `routes/wiki-plan-status.test.ts`,
 * `wiki-status-tab.test.ts`); what only a real server and page hold: the tab
 * between Overview and Sync, the rows from a stored sweep result and the page
 * files, Why, Still right and Set status through the real route (a real commit
 * in the temp wiki's own repo, the warning on a wiki with a remote, a 409 after
 * the page changed on disk), and Copy Jira comment through the clipboard.
 *
 * Its own muninn with a temp `HOME`, whose `~/.muninn/status-sweep/<wiki>.json`
 * is seeded with a sweep result built here (made-up keys, days relative to
 * today, content hashes from the seeded pages). No status run starts: the
 * variables are unset. No test reaches GitHub or Jira.
 * Set `E2E_SHOTS_DIR` to save light and dark screenshots of the tab.
 * ENV PREREQUISITE: `bun run db:setup:test`.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { createHash } from "node:crypto";
import { contentHashText, pageText } from "../src/wiki/status-sweep/page-hash.ts";
import { commitAll, mapJson, stubBootLine } from "./wiki-work-card-fixture.ts";
import { STATUS_REQUEST_TIMEOUT_MS } from "../src/dashboard/views/components/wiki-status-tab.ts";

const PORT = e2ePort("wiki-work-card-status");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const A = "e2e-status-a";
const B = "e2e-status-remote";
const HOUR = 3_600_000;
/** The sweep's content hash, with node's sha256: Playwright runs this file under node, not Bun. */
const contentHash = (text: string) => createHash("sha256").update(contentHashText(pageText(text))).digest("hex");
const DAY = 86_400_000;

let server: ChildProcess | undefined;
let tmp = "";
const roots: Record<string, string> = {};

/** YYYY-MM-DD `n` days before now, in Oslo (the route's today). */
const daysAgo = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo" }).format(new Date(Date.now() - n * DAY));

const page = (title: string, fm: string, body = "Body.") => `---\ntitle: ${title}\n${fm}\n---\n\n# ${title}\n\n${body}\n`;

interface Seed {
  rel: string;
  text: string;
  /** The swept row, without `page` and `contentHash`; null: not swept. */
  row: Record<string, unknown> | null;
}

const jira = (key: string, status: string, changed: number, source = "strong") => ({ key, mentions: 9, primary: true, own: source !== "mention", source, status, updated: `${daysAgo(changed)}T10:00:00` });
const pr = (n: number, merged: number, inProd: boolean, release: string | null = null) => ({
  repo: "example/app",
  number: n,
  state: "MERGED",
  mergedAt: `${daysAgo(merged)}T10:00:00Z`,
  url: `https://github.com/example/app/pull/${n}`,
  inProd,
  firstProd: release ? { tag: release, publishedAt: `${daysAgo(merged - 1)}T08:00:00Z` } : null,
});
const flag = (kind: string, o: Record<string, unknown> = {}) => ({ kind, text: "made-up text muninn never reads", line: null, key: null, pr: null, says: null, ...o });

function seedsFor(): Seed[] {
  return [
    {
      rel: "plans/behind.mdx",
      text: page("Behind plan", `plan_status: in-flight\nstatus_date: ${daysAgo(10)}\nowns: [TEST-11]`, "app #21 er åpen."),
      row: { jira: [jira("TEST-11", "Under utvikling", 20)], prs: [pr(21, 3, false)], untracked: [], flags: [flag("line-says", { line: 10, pr: "example/app#21", says: "open" })] },
    },
    {
      rel: "plans/done.mdx",
      text: page("Done in Jira", `plan_status: in-flight\nstatus_date: ${daysAgo(2)}\nowns: [TEST-12]`),
      row: { jira: [jira("TEST-12", "Ferdig", 4)], prs: [], untracked: [], flags: [] },
    },
    {
      rel: "plans/claim.mdx",
      text: page("Prod claim plan", `plan_status: in-flight\nstatus_date: ${daysAgo(2)}\nstatus_note: \"app #22 er i prod\"\nowns: [TEST-13]`),
      row: { status_note: "app #22 er i prod", jira: [jira("TEST-13", "Under utvikling", 2)], prs: [pr(22, 4, false)], untracked: [], flags: [flag("prod-claim", { pr: "example/app#22", says: "i prod" })] },
    },
    {
      rel: "plans/calm.mdx",
      text: page("Calm plan", `plan_status: blocked\nstatus_date: ${daysAgo(1)}\nowns: [TEST-14]`),
      row: { jira: [jira("TEST-14", "Under utvikling", 3)], prs: [], untracked: [], flags: [] },
    },
    { rel: "plans/fresh.mdx", text: page("Fresh plan", `plan_status: proposed\nstatus_date: ${daysAgo(0)}`), row: null },
  ];
}

async function seed(name: string, remote: boolean): Promise<string> {
  const root = path.join(tmp, name);
  await mkdir(path.join(root, "plans"), { recursive: true });
  const seeds = seedsFor();
  for (const s of seeds) await writeFile(path.join(root, s.rel), s.text, "utf8");
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ trackers: [{ id: "jira", projects: ["TEST"] }] }), "utf8");
  await writeFile(path.join(root, ".work-map.json"), mapJson(name, Date.now() - 2 * HOUR, []), "utf8");
  commitAll(root, Date.now() - 3 * HOUR);
  if (remote) execFileSync("git", ["-C", root, "remote", "add", "origin", "https://example.invalid/wiki.git"], { stdio: "ignore" });
  const result = {
    version: 1,
    meta: { checkedAt: `${daysAgo(0)} 05:00`, wiki: root, jiraSnapshot: `${daysAgo(1)}T10:00:00`, missingPages: [], unreadablePages: [], releases: {}, pages: seeds.length },
    // As the sweep writes a row: `plan_status`, and `status_date` ("" when the page has none).
    report: seeds.filter((s) => s.row).map((s) => ({ page: s.rel, title: s.text.match(/title: (.*)/)![1], plan_status: s.text.match(/plan_status: (.*)/)![1], status_date: s.text.match(/status_date: (.*)/)?.[1] ?? "", contentHash: contentHash(s.text), drafts: [], code: null, answers: [], stale: { row: null, flags: [] }, ...s.row })),
  };
  await writeFile(path.join(tmp, "home", ".muninn", "status-sweep", `${name}.json`), JSON.stringify(result), "utf8");
  roots[name] = root;
  return root;
}

test.beforeAll(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), "muninn-e2e-status-"));
  const home = path.join(tmp, "home");
  await mkdir(path.join(home, ".muninn", "status-sweep"), { recursive: true });
  await seed(A, false);
  await seed(B, true);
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
      WIKI_DIR: "",
      WORK_MAP_WIKIS: "",
      WIKI_EXTRA: Object.entries(roots).map(([n, r]) => `${n}=${r}`).join(","),
      STATUS_PROD_CLAIM_WIKIS: A,
      STATUS_LINE_BEHIND_WIKIS: A,
      // Commits in the temp repos need an identity; HOME is a temp dir with no git config.
      GIT_AUTHOR_NAME: "e2e",
      GIT_AUTHOR_EMAIL: "e2e@example.invalid",
      GIT_COMMITTER_NAME: "e2e",
      GIT_COMMITTER_EMAIL: "e2e@example.invalid",
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${A}`);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const card = (p: Page) => p.locator("#wikiWorkCard");
const tab = (p: Page, name: string) => card(p).getByRole("tab", { name });
const row = (p: Page, rel: string) => card(p).locator(`[data-st-row="${rel}"]`);

async function openStatus(p: Page, wiki: string): Promise<void> {
  await p.goto(`${BASE}/wiki?wiki=${wiki}`);
  await expect(p.locator(".wiki-start")).toBeVisible();
  await expect(card(p).locator(".wiki-wn-title").first()).toBeVisible();
  await tab(p, "Status").click();
  await expect(tab(p, "Status")).toHaveAttribute("aria-selected", "true");
  await expect(card(p).locator(".wiki-st-row").first()).toBeVisible();
}

test("Status sits between Respond and Sync; rows with a verdict first, «not swept yet» last; Why opens the reasons", async ({ page }) => {
  await openStatus(page, A);
  await expect(card(page).getByRole("tab")).toHaveText(["Overview", "Respond", "Status", "Sync"]);
  for (const name of ["Overview", "Respond", "Status", "Sync"]) {
    const id = await tab(page, name).getAttribute("aria-controls");
    await expect(card(page).locator(`#${id}[role="tabpanel"]`)).toHaveCount(1);
  }
  const rels = await card(page).locator(".wiki-st-row").evaluateAll((els) => els.map((e) => e.getAttribute("data-st-row")));
  expect(rels).toEqual(["plans/behind.mdx", "plans/done.mdx", "plans/claim.mdx", "plans/calm.mdx", "plans/fresh.mdx"]);
  const behind = row(page, "plans/behind.mdx");
  await expect(behind.locator(".wiki-st-chip")).toHaveText(["A line is behind", "Jira is behind", "Facts moved"]);
  await expect(behind.locator(".wiki-st-facts")).toContainText("app#21");
  await expect(behind.locator(".wiki-st-facts")).toContainText("TEST-11");
  await expect(row(page, "plans/done.mdx").locator(".wiki-st-chip")).toHaveText(["Close the plan?"]);
  await expect(row(page, "plans/claim.mdx").locator(".wiki-st-chip")).toHaveText(["Prod claim to check"]);
  await expect(row(page, "plans/calm.mdx").locator(".wiki-st-chip")).toHaveText(["nothing behind"]);
  await expect(row(page, "plans/fresh.mdx").locator(".wiki-st-chip")).toHaveText(["not swept yet"]);
  await expect(behind.locator(".wiki-st-reasons")).toHaveCount(0);
  await behind.getByRole("button", { name: "Why" }).click();
  await expect(behind.locator(".wiki-st-reasons li")).toHaveCount(3);
  await expect(behind.locator(".wiki-st-reasons")).toContainText("L10 of the page as swept says app#21 is «open»");
  await expect(behind.getByRole("button", { name: "Hide why" })).toBeFocused();
  // The title opens the page.
  await expect(behind.locator(".wiki-st-title")).toHaveAttribute("href", /relPath=plans%2Fbehind\.mdx/);
  // The choice is kept for this wiki across a reload.
  await page.reload();
  await expect(tab(page, "Status")).toHaveAttribute("aria-selected", "true");
  await expect(card(page).locator(".wiki-st-row").first()).toBeVisible();
  await shots(page);
});

test("Still right commits in the wiki's own repo: «Facts moved» goes, «A line is behind» stays", async ({ page }) => {
  await openStatus(page, A);
  const behind = row(page, "plans/behind.mdx");
  const posted = page.waitForRequest((r) => r.url().includes("/api/wiki/plan-status") && r.method() === "POST");
  await behind.getByRole("button", { name: "Still right" }).click();
  const req = await posted;
  expect(req.postDataJSON()).toMatchObject({ relPath: "plans/behind.mdx", action: "still-right" });
  await expect(behind.locator(".wiki-st-msg")).toHaveText("Saved and committed.");
  await expect(behind.locator(".wiki-st-chip")).toHaveText(["A line is behind", "Jira is behind"]);
  expect(await readFile(path.join(roots[A]!, "plans/behind.mdx"), "utf8")).toContain(`status_date: ${daysAgo(0)}\n`);
  expect(execFileSync("git", ["-C", roots[A]!, "log", "-1", "--format=%s"], { encoding: "utf8" }).trim()).toBe("[status] still-right: plans/behind.mdx");
});

test("a page changed on disk after the list was read answers 409 in the row; Set status closes the plan after ↻", async ({ page }) => {
  await openStatus(page, A);
  const done = row(page, "plans/done.mdx");
  await expect(done).toBeVisible();
  const file = path.join(roots[A]!, "plans/done.mdx");
  await writeFile(file, (await readFile(file, "utf8")) + "\nA line added by hand.\n", "utf8");
  await done.getByRole("button", { name: "Still right" }).click();
  await expect(done.locator(".wiki-st-msg")).toHaveText("The page changed since this row was drawn: reload (↻) and try again.");
  await card(page).locator("#wikiStatusReload").click();
  await expect(done.locator(".wiki-st-chip")).toContainText(["Close the plan?"]);
  await done.getByRole("combobox", { name: "Set status" }).selectOption("shipped");
  await expect(done.locator(".wiki-st-msg")).toContainText("The plan is shipped now and leaves this list at the next read");
  expect(await readFile(file, "utf8")).toContain(`plan_status: shipped\nstatus_date: ${daysAgo(0)}\n`);
  await card(page).locator("#wikiStatusReload").click();
  await expect(row(page, "plans/done.mdx")).toHaveCount(0);
});

test("on a wiki with a remote the route does not commit, and the row says so", async ({ page }) => {
  await openStatus(page, B);
  const calm = row(page, "plans/calm.mdx");
  await calm.getByRole("button", { name: "Still right" }).click();
  await expect(calm.locator(".wiki-st-msg")).toHaveText("Saved, not committed (the repo has a remote): no sync loop or sweeper commits this wiki, so commit it by hand.");
  expect(execFileSync("git", ["-C", roots[B]!, "status", "--porcelain"], { encoding: "utf8" })).toContain("plans/calm.mdx");
  // No prod claim here: the wiki is not opted in, and the row shows nothing for it.
  await expect(row(page, "plans/claim.mdx").locator(".wiki-st-chip")).toHaveText(["nothing behind"]);
  // Nor «A line is behind»: the wiki is not in STATUS_LINE_BEHIND_WIKIS.
  await expect(row(page, "plans/behind.mdx").locator(".wiki-st-chip")).toHaveText(["Jira is behind", "Facts moved"]);
});

test("Copy Jira comment puts the row's fixed text on the clipboard", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
  await openStatus(page, B);
  const behind = row(page, "plans/behind.mdx");
  await behind.getByRole("button", { name: "Copy Jira comment" }).click();
  await expect(behind.locator(".wiki-st-msg")).toHaveText("Copied the Jira comment.");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  const nor = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
  expect(text).toBe(`Behind plan\n\nTEST-11: merget siden saken sist ble endret (${nor(daysAgo(20))}):\n- app #21, merget ${nor(daysAgo(3))}, ikke i en publisert release ennå`);
});

/** A gate a held route waits on. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open = () => {};
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}
const isList = (url: string) => new URL(url).pathname === "/api/wiki/status";

test("↻ during a write keeps the row's «Saving…» and its buttons off until the write answers", async ({ page }) => {
  const held = gate();
  let posts = 0;
  await page.route((u) => u.pathname === "/api/wiki/plan-status", async (route) => {
    posts++;
    await held.wait;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ written: true, committed: true, planStatus: "in-flight", statusDate: daysAgo(0), hash: "h-late" }) });
  });
  await openStatus(page, A);
  const claim = row(page, "plans/claim.mdx");
  await claim.getByRole("button", { name: "Still right" }).click();
  await expect(claim.locator(".wiki-st-msg")).toHaveText("Saving…");
  const reread = page.waitForResponse((r) => isList(r.url()));
  await card(page).locator("#wikiStatusReload").click();
  await reread;
  // The read has landed: the write is still out, so the row says so and a second write cannot start.
  await expect(card(page).locator("#wikiStatusReload")).toBeEnabled();
  await expect(claim.locator(".wiki-st-msg")).toHaveText("Saving…");
  await expect(claim.getByRole("button", { name: "Still right" })).toBeDisabled();
  await expect(claim.getByRole("combobox", { name: "Set status" })).toBeDisabled();
  // Its late answer is the row's: the message, then a read of the list again.
  const after = page.waitForResponse((r) => isList(r.url()));
  held.open();
  await expect(claim.locator(".wiki-st-msg")).toHaveText("Saved and committed.");
  await after;
  await expect(claim.getByRole("button", { name: "Still right" })).toBeEnabled();
  expect(posts).toBe(1);
});

test("a failed re-read over a shown list says so, turns the writes off, and ↻ reads again", async ({ page }) => {
  let fail = false;
  await page.route((u) => isList(u.href), async (route) => (fail ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.continue()));
  await openStatus(page, A);
  const calm = row(page, "plans/calm.mdx");
  await expect(calm.getByRole("button", { name: "Still right" })).toBeEnabled();
  fail = true;
  await card(page).locator("#wikiStatusReload").click();
  const notice = card(page).locator(".wiki-st-stale");
  await expect(notice).toHaveText("Couldn’t read the plans’ status again: the rows below are from the last read. ↻ reads them again.");
  await expect(calm).toBeVisible();
  await expect(calm.getByRole("button", { name: "Still right" })).toBeDisabled();
  await expect(calm.getByRole("combobox", { name: "Set status" })).toBeDisabled();
  fail = false;
  await card(page).locator("#wikiStatusReload").click();
  await expect(notice).toHaveCount(0);
  await expect(calm.getByRole("button", { name: "Still right" })).toBeEnabled();
});

test("a retry after a failed first read shows «Reading…», by ↻ and by opening the tab again", async ({ page }) => {
  let held: ReturnType<typeof gate> | null = null;
  let fail = true;
  await page.route((u) => isList(u.href), async (route) => {
    if (held) await held.wait;
    return fail ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.continue();
  });
  await page.goto(`${BASE}/wiki?wiki=${A}`);
  await expect(card(page).locator(".wiki-wn-title").first()).toBeVisible();
  await tab(page, "Status").click();
  const empty = card(page).locator(".wiki-wm-empty");
  await expect(empty).toHaveText("Couldn’t read the plans’ status.");
  // ↻: the read in flight shows, then its failure again.
  held = gate();
  await card(page).locator("#wikiStatusReload").click();
  await expect(empty).toHaveText("Reading the plans’ status…");
  held.open();
  await expect(empty).toHaveText("Couldn’t read the plans’ status.");
  // Opening the tab again reads again.
  held = gate();
  fail = false;
  await tab(page, "Overview").click();
  await tab(page, "Status").click();
  await expect(empty).toHaveText("Reading the plans’ status…");
  held.open();
  await expect(card(page).locator(".wiki-st-row").first()).toBeVisible();
});

const PAST_BOUND_MS = STATUS_REQUEST_TIMEOUT_MS + 1_000;
const closedAnswer = JSON.stringify({ relPath: "plans/calm.mdx", written: true, committed: true, planStatus: "superseded", statusDate: daysAgo(0), hash: "h-closed" });

test("a Set status that closes the plan turns its row's writes off", async ({ page }) => {
  await page.route((u) => u.pathname === "/api/wiki/plan-status", (route) => route.fulfill({ status: 200, contentType: "application/json", body: closedAnswer }));
  await openStatus(page, A);
  const calm = row(page, "plans/calm.mdx");
  await calm.getByRole("combobox", { name: "Set status" }).selectOption("superseded");
  await expect(calm.locator(".wiki-st-msg")).toContainText("The plan is superseded now");
  await expect(calm.getByRole("button", { name: "Still right" })).toBeDisabled();
  await expect(calm.getByRole("combobox", { name: "Set status" })).toBeDisabled();
});

test("a ↻ read sent before a closing write answers does not bring the open row back", async ({ page }) => {
  const post = gate();
  const read = gate();
  let holdRead = false;
  await page.route((u) => u.pathname === "/api/wiki/plan-status", async (route) => {
    await post.wait;
    await route.fulfill({ status: 200, contentType: "application/json", body: closedAnswer });
  });
  await page.route((u) => isList(u.href), async (route) => {
    if (holdRead) await read.wait;
    await route.continue();
  });
  await openStatus(page, A);
  const calm = row(page, "plans/calm.mdx");
  await calm.getByRole("combobox", { name: "Set status" }).selectOption("superseded");
  await expect(calm.locator(".wiki-st-msg")).toHaveText("Saving…");
  holdRead = true;
  const sent = page.waitForRequest((r) => isList(r.url()));
  await card(page).locator("#wikiStatusReload").click();
  await sent;
  post.open();
  await expect(calm.locator(".wiki-st-msg")).toContainText("The plan is superseded now");
  // The read was sent before the write answered: it still says blocked, with the old hash.
  const landed = page.waitForResponse((r) => isList(r.url()));
  read.open();
  await landed;
  await expect(card(page).locator("#wikiStatusReload")).toBeEnabled();
  await expect(calm.locator(".wiki-st-head .wiki-st-dim")).toContainText("superseded");
  await expect(calm.getByRole("button", { name: "Still right" })).toBeDisabled();
  await expect(calm.locator(".wiki-st-msg")).toContainText("The plan is superseded now");
});

test("a write a deferred paint left live is refused by the controller too", async ({ page }) => {
  let fail = false;
  let posts = 0;
  await page.route((u) => isList(u.href), async (route) => (fail ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.continue()));
  await page.route((u) => u.pathname === "/api/wiki/plan-status", async (route) => {
    posts++;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ written: true, planStatus: "blocked", statusDate: daysAgo(0), hash: "h" }) });
  });
  await openStatus(page, A);
  const still = row(page, "plans/calm.mdx").getByRole("button", { name: "Still right" });
  await expect(still).toBeEnabled();
  fail = true;
  // A selection on the card holds the card's paints, so the failed read's «writes off» is not drawn yet.
  await page.evaluate(() => {
    const r = document.createRange();
    r.selectNodeContents(document.querySelector("#wikiWorkCard .wiki-st-title")!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  });
  const failed = page.waitForResponse((r) => isList(r.url()) && r.status() === 500);
  await page.evaluate(() => (document.getElementById("wikiStatusReload") as HTMLElement).click());
  await failed;
  await page.waitForTimeout(200);
  await expect(still).toBeEnabled();
  await page.evaluate(() => (document.querySelector('#wikiWorkCard [data-st-still="plans/calm.mdx"]') as HTMLElement).click());
  await page.waitForTimeout(500);
  expect(posts).toBe(0);
});

test("a list read with no answer within the bound fails like a failed read", async ({ page }) => {
  await page.clock.install();
  const never = gate();
  let hold = false;
  await page.route((u) => isList(u.href), async (route) => {
    if (hold) await never.wait;
    await route.continue().catch(() => {});
  });
  await openStatus(page, A);
  hold = true;
  const sent = page.waitForRequest((r) => isList(r.url()));
  await card(page).locator("#wikiStatusReload").click();
  await sent;
  await page.clock.fastForward(PAST_BOUND_MS);
  await expect(card(page).locator(".wiki-st-stale")).toHaveText("Couldn’t read the plans’ status again: the rows below are from the last read. ↻ reads them again.");
  await expect(row(page, "plans/calm.mdx").getByRole("button", { name: "Still right" })).toBeDisabled();
  hold = false;
  await card(page).locator("#wikiStatusReload").click();
  await expect(row(page, "plans/calm.mdx").getByRole("button", { name: "Still right" })).toBeEnabled();
  never.open();
});

test("a write with no answer within the bound says its outcome is unknown; the row waits for a fresh read", async ({ page }) => {
  await page.clock.install();
  const never = gate();
  await page.route((u) => u.pathname === "/api/wiki/plan-status", async (route) => {
    await never.wait;
    await route.abort().catch(() => {});
  });
  await openStatus(page, A);
  const calm = row(page, "plans/calm.mdx");
  await calm.getByRole("button", { name: "Still right" }).click();
  await expect(calm.locator(".wiki-st-msg")).toHaveText("Saving…");
  await page.clock.fastForward(PAST_BOUND_MS);
  await expect(calm.locator(".wiki-st-msg")).toHaveText("No answer within 30 s: whether the page was saved is unknown, and the server may still be writing it. ↻ shows the page as it is when you press it.");
  await expect(calm.getByRole("button", { name: "Still right" })).toBeDisabled();
  await expect(calm.getByRole("combobox", { name: "Set status" })).toBeDisabled();
  await card(page).locator("#wikiStatusReload").click();
  await expect(calm.getByRole("button", { name: "Still right" })).toBeEnabled();
  never.open();
});

async function shots(p: Page): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  if (!dir) return;
  await p.setViewportSize({ width: 1280, height: 2000 });
  for (const scheme of ["light", "dark"] as const) {
    await p.evaluate((s) => localStorage.setItem("muninn-theme", s), scheme);
    await p.reload();
    await expect(card(p).locator(".wiki-st-row").first()).toBeVisible();
    await card(p).screenshot({ path: path.join(dir, `card-status-${scheme}.png`) });
  }
  await p.evaluate(() => localStorage.removeItem("muninn-theme"));
}
