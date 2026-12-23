import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

/**
 * `/agents`: the ledger at the bottom of the page.
 *
 * Its own server, on the `_test` database (`bun run db:setup:test`), and its own bot: the page's
 * bot filter keeps other specs' rows out of the table.
 */
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const PORT = e2ePort("agents-ledger");
const BASE = `http://127.0.0.1:${PORT}`;
const BOT = "e2eagentsledger";
const IDLE_BOT = "e2eagentsidle";
const HOUR = 3_600_000;

let server: ChildProcess | undefined;
let botsRoot: string | undefined;
let sql: ReturnType<typeof postgres> | undefined;
let lastTideTrace = "";

async function span(name: string, agoMs: number, attributes: Record<string, unknown>, { traceId = crypto.randomUUID(), parent = null as string | null, status = "ok", durationMs = 2_000 } = {}) {
  const id = crypto.randomUUID();
  await sql!`
    INSERT INTO traces (id, trace_id, parent_id, name, kind, status, bot_name, started_at, duration_ms, attributes)
    VALUES (${id}, ${traceId}, ${parent}, ${name}, ${parent ? "span" : "root"}, ${status}, ${BOT},
            ${new Date(Date.now() - agoMs)}, ${durationMs}, ${sql!.json(attributes as never)})`;
  return { id, traceId };
}
/** A watcher run in a scheduler round of its own. */
async function watcher(name: string, watcherName: string, agoMs: number, attributes: Record<string, unknown>, status = "ok") {
  const tick = await span("scheduler_tick", agoMs, {});
  await span(name, agoMs, { watcherName, ...attributes }, { traceId: tick.traceId, parent: tick.id, status });
  return tick.traceId;
}

test.beforeAll(async () => {
  await assertPortFree(PORT);
  botsRoot = mkdtempSync(path.join(tmpdir(), "muninn-e2e-agents-ledger-"));
  mkdirSync(path.join(botsRoot, BOT), { recursive: true });
  writeFileSync(path.join(botsRoot, BOT, "CLAUDE.md"), "# e2e ledger bot\n");
  sql = postgres(TEST_DB, { max: 2 });
  await sql`DELETE FROM traces WHERE bot_name = ${BOT}`;
  const mail = { modelCalls: 1, inputTokens: 900, outputTokens: 100, costUsd: 0.01 };
  await watcher("watcher:email", "Harbour mail", 9 * 24 * HOUR, { ...mail, alertsSent: 1, mailsFound: 2 });
  await watcher("watcher:email", "Harbour mail", 5 * HOUR, { ...mail, alertsSent: 2, alertsHeld: 0, mailsFound: 3 });
  await watcher("watcher:email", "Harbour mail", 4 * HOUR, { quietHoursSkipped: true });
  await watcher("watcher:email", "Harbour mail", 3 * HOUR, { error: "Haiku timed out after 4170ms (budget 60000ms)", sleptMs: HOUR }, "error");
  await watcher("watcher:email", "Harbour mail", 2 * HOUR, { error: "invented" }, "error");
  for (const ago of [5, 4, 3]) lastTideTrace = await watcher("watcher:x", "Tide digest", ago * HOUR, { alertsSent: 0, modelCalls: 0 });
  const draft = await span("draft:source", 2 * HOUR, { inputTokens: 5_000, outputTokens: 0, costUsd: 2 }, { durationMs: 90_000 });
  await span("claude", 2 * HOUR, { inputTokens: 5_000, outputTokens: 0, costUsd: 2 }, { traceId: draft.traceId, parent: draft.id });
  const tick = await span("scheduler_tick", 2 * HOUR, {});
  await span("alert_digests", 2 * HOUR, { digests: 1 }, { traceId: tick.traceId, parent: tick.id });

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...e2eEnv(), DATABASE_URL: TEST_DB, DASHBOARD_PORT: String(PORT), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false", MUNINN_BOTS_DIR: botsRoot },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/live`);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (sql) {
    await sql`DELETE FROM traces WHERE bot_name = ${BOT}`;
    await sql.end();
  }
  if (botsRoot) rmSync(botsRoot, { recursive: true, force: true });
});

const jobs = (page: Page) => page.locator("#agLedgerBody .lg-job");
const row = (page: Page, job: string) => page.locator("#agLedgerBody .lg-row", { has: page.getByText(job, { exact: true }) });
const strip = (page: Page, job: string) => page.getByRole("group", { name: `Runs of ${job}, oldest first` });
async function open(page: Page, bot = BOT): Promise<void> {
  await page.addInitScript((b) => localStorage.setItem("muninn-selected-bot", b), bot);
  await page.goto(`${BASE}/agents`);
  await page.locator("#agLedger > summary").click();
}

test("it is closed at first and read when it is opened, never by the page's poll", async ({ page }) => {
  const reads: string[] = [];
  page.on("request", (r) => void (r.url().includes("/api/agents/ledger") && reads.push(r.url())));
  await page.clock.install();
  await page.goto(`${BASE}/agents`);
  await expect(page.locator("#recentCard")).toBeVisible();
  await expect(page.locator("#agLedgerBody")).toBeHidden();
  await page.clock.fastForward(61_000);
  expect(reads).toEqual([]);
  await page.locator("#agLedger > summary").click();
  await expect(page.locator("#agLedgerBody table")).toBeVisible();
  await expect(page.locator("#agLedger")).toContainText("One from before muninn measured sleep counts as failed");
  await page.clock.fastForward(61_000);
  expect(reads).toEqual([`${BASE}/api/agents/ledger?days=14`]);
});

test("a row says how often the job ran, failed, slept, and what it cost", async ({ page }) => {
  await open(page);
  await expect(jobs(page)).toHaveText(["Harbour mail", "Tide digest", "alert_digests", "draft:source"]);
  await expect(row(page, "Harbour mail").locator("td")).toHaveText(["51 in quiet hours", "1", "1", "2.0s", "2.0s", "2.0k", "$0.022 of 4 runs", "3 sent"]);
  await expect(row(page, "draft:source").locator("td")).toHaveText(["1", "0", "0", "1m 30s", "1m 30s", "5.0k", "$2.00", "—"]);
  await expect(row(page, "alert_digests").locator("td")).toHaveText(["1", "0", "0", "2.0s", "2.0s", "—", "—no usage recorded", "1 digest"]);

  await page.getByRole("button", { name: "7 days" }).click();
  await expect(row(page, "Harbour mail").locator("td").first()).toHaveText("41 in quiet hours");
  await expect(page.getByRole("button", { name: "7 days" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "14 days" })).toHaveAttribute("aria-pressed", "false");
});

test("a press on a column sorts by it, a second one turns it round", async ({ page }) => {
  await open(page);
  const cost = page.getByRole("button", { name: "Cost" });
  await cost.click();
  await expect(jobs(page)).toHaveText(["draft:source", "Harbour mail", "Tide digest", "alert_digests"]);
  await expect(page.locator("#agLedgerBody th[aria-sort]")).toHaveAttribute("aria-sort", "descending");
  await expect(cost).toBeFocused();
  await cost.press("Enter");
  await expect(jobs(page)).toHaveText(["Harbour mail", "draft:source", "Tide digest", "alert_digests"]);
  // The strip goes with its row.
  await expect(page.locator("#agLedgerBody tbody tr").nth(1)).toHaveClass("lg-strip");
});

test("a watcher has a cell for each run, which opens its trace", async ({ page }) => {
  await open(page);
  const cells = strip(page, "Harbour mail").getByRole("link");
  await expect(cells).toHaveCount(5);
  for (const [i, state] of ["sent", "sent", "skipped", "slept", "failed"].entries()) await expect(cells.nth(i)).toHaveAccessibleName(new RegExp(`: ${state}$`));
  await expect(page.locator(".lg-strip", { has: strip(page, "Harbour mail") }).locator(".lg-legend span")).toHaveText(["2 sent", "1 skipped", "1 slept", "1 failed"]);

  // A quiet watcher shows that it found nothing to look at.
  const quiet = strip(page, "Tide digest").getByRole("link");
  await expect(quiet).toHaveCount(3);
  await expect(quiet.first()).toHaveAccessibleName(/: nothing came in$/);
  await quiet.first().focus();
  await page.keyboard.press("End");
  await expect(quiet.last()).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(quiet.last()).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(quiet.nth(1)).toBeFocused();
  await expect(strip(page, "Tide digest").locator('[tabindex="0"]')).toHaveCount(1);
  // With a modifier it is the browser's own key: Alt+ArrowLeft goes back a page.
  const taken = (init: Record<string, boolean>) => quiet.nth(1).evaluate((el, i) => !el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true, ...i })), init);
  for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) expect(await taken({ [modifier]: true })).toBe(false);
  await expect(quiet.nth(1)).toBeFocused();
  expect(await taken({})).toBe(true);
  await quiet.last().click();
  await expect(page).toHaveURL(`${BASE}/traces#${lastTideTrace}`);
});

test("the bot pills filter it, and a bot with no runs says so", async ({ page }) => {
  // The pills list only bots with a platform, and these have none.
  await page.route("**/api/bots", (route) => route.fulfill({ json: { bots: [BOT, IDLE_BOT] } }));
  await open(page, IDLE_BOT);
  await expect(page.locator("#agLedgerBody")).toContainText(`No runs for ${IDLE_BOT}.`);
  await page.locator(`.bot-pill[data-bot="${BOT}"]`).click();
  await expect(jobs(page)).toHaveCount(4);
});

test("a read that fails says so and can be tried again; the live lists do not notice", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/agents/ledger*", (route) => (++calls === 1 ? route.fulfill({ status: 500, json: { error: "invented" } }) : route.continue()));
  await open(page);
  await expect(page.locator("#agLedgerBody")).toContainText("could not be read");
  await expect(page.locator("#errBox")).toBeEmpty();
  await page.getByRole("button", { name: "Try again" }).press("Enter");
  await expect(jobs(page)).toHaveCount(4);
  // The pressed button is gone, so what replaced it has the focus, and Tab goes on from there.
  await expect(page.locator("#agLedgerBody")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#agLedgerBody :focus")).toHaveCount(1);
});

test("a late answer to an earlier question is not shown", async ({ page }) => {
  let release = () => {};
  const released = new Promise<void>((r) => (release = r));
  await page.route("**/api/agents/ledger?days=14", async (route) => {
    await released;
    await route.fulfill({ json: { days: 14, from: 0, countedAt: 0, failedRounds: 0, rows: [] } }).catch(() => {});
  });
  await open(page);
  await expect(page.locator("#agLedgerBody")).toHaveText("Counting…");
  await page.getByRole("button", { name: "7 days" }).click();
  await expect(jobs(page)).toHaveCount(4);
  release();
  await page.waitForTimeout(200);
  await expect(jobs(page)).toHaveCount(4);
});
