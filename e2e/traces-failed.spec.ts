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
 * `/traces`: the number of failed runs, and the list it leads to.
 *
 * Its own server, on the `_test` database (`bun run db:setup:test`), and its own bot: the page's
 * bot filter keeps other specs' rows out of the count.
 */
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const PORT = e2ePort("traces-failed");
const BASE = `http://127.0.0.1:${PORT}`;
const BOT = "e2etracesfailed";
const HOUR = 3_600_000;

let server: ChildProcess | undefined;
let botsRoot: string | undefined;
let sql: ReturnType<typeof postgres> | undefined;

type Step = { name: string; status: string; attributes?: Record<string, unknown> };
async function run(name: string, status: string, agoMs: number, attributes: Record<string, unknown> = {}, steps: Step[] = []): Promise<void> {
  const [traceId, rootId] = [crypto.randomUUID(), crypto.randomUUID()];
  const span = (id: string, parent: string | null, s: Step) => sql!`
    INSERT INTO traces (id, trace_id, parent_id, name, kind, status, bot_name, started_at, duration_ms, attributes)
    VALUES (${id}, ${traceId}, ${parent}, ${s.name}, ${parent ? "span" : "root"}, ${s.status}, ${BOT},
            ${new Date(Date.now() - agoMs)}, 42000, ${sql!.json((s.attributes ?? {}) as never)})`;
  await span(rootId, null, { name, status, attributes });
  for (const s of steps) await span(crypto.randomUUID(), rootId, s);
}

test.beforeAll(async () => {
  await assertPortFree(PORT);
  botsRoot = mkdtempSync(path.join(tmpdir(), "muninn-e2e-traces-failed-"));
  mkdirSync(path.join(botsRoot, BOT), { recursive: true });
  writeFileSync(path.join(botsRoot, BOT, "CLAUDE.md"), "# e2e traces bot\n");
  sql = postgres(TEST_DB, { max: 2 });
  await sql`DELETE FROM traces WHERE bot_name = ${BOT}`;
  const watcher = (error: string, more = {}): Step => ({ name: "watcher:email", status: "error", attributes: { error, ...more } });
  await run("work-map", "error", 1 * HOUR, { error: "invented" });
  await run("scheduler_tick", "ok", 2 * HOUR, {}, [watcher("invented"), { ...watcher("invented"), name: "watcher:x" }]);
  await run("scheduler_tick", "ok", 3 * HOUR, {}, [watcher("Haiku timed out after 4170ms (budget 60000ms)", { sleptMs: HOUR })]);
  await run("scheduler_tick", "ok", 4 * HOUR, { sleptBeforeMs: HOUR }, [
    { name: "alert_digests", status: "error", attributes: { failed: 1, error: "Network request for 'sendMessage' failed!" } },
  ]);
  await run("scheduler_tick", "ok", 5 * HOUR, {}, [{ name: "watcher:news", status: "ok" }]);
  await run("work-map", "error", 25 * HOUR, { error: "invented" });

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

async function open(page: Page): Promise<void> {
  await page.addInitScript((bot) => localStorage.setItem("muninn-selected-bot", bot), BOT);
  await page.goto(`${BASE}/traces`);
}
const failedButton = (page: Page) => page.getByRole("button", { name: /Failed runs/ });

test("the number of failed runs opens a list of exactly those runs", async ({ page }) => {
  await open(page);
  const rows = page.locator("#traceList tr[data-trace]");
  const states = page.locator("#traceList tr[data-trace] td:nth-child(7)");
  await expect(rows).toHaveCount(6);
  await expect(page.locator("#statErrors")).toHaveText("4");
  await expect(page.locator("#statSlept")).toHaveText("2 because the machine slept");

  // A type picked before must not hide a counted run.
  await page.selectOption("#filterName", "watcher:news");
  await expect(rows).toHaveCount(1);
  await expect(failedButton(page)).toHaveAccessibleName("4 2 because the machine slept Failed runs (24h)");
  await failedButton(page).click();
  await expect(rows).toHaveCount(4);
  await expect(page.locator("#filterName")).toHaveValue("");
  await expect(page.locator("#filterFailed")).toBeChecked();
  await expect(states).toHaveText(["error", "ok failed step", "ok slept", "ok slept"]);
  await expect(states.nth(1).getByText("failed step")).toHaveAttribute("title", /^Failed: watcher:(email, watcher:x|x, watcher:email)$/);

  await page.uncheck("#filterFailed");
  await expect(rows).toHaveCount(6);
});

test("the number is read again with the list, and the list starts on its first page", async ({ page }) => {
  const extra = "e2e-extra";
  for (let i = 0; i < 50; i++) await run(extra, "ok", 30 * HOUR);
  try {
    await open(page);
    await page.uncheck("#autoRefresh");
    const rows = page.locator("#traceList tr[data-trace]");
    await expect(page.locator("#statErrors")).toHaveText("4");
    await page.getByRole("button", { name: /Next/ }).click();
    await expect(page.locator("#pageInfo")).toHaveText("Page 2");

    await run(extra, "error", HOUR / 2, { error: "invented" });
    await failedButton(page).click();
    await expect(rows).toHaveCount(5);
    await expect(page.locator("#statErrors")).toHaveText("5");
    await expect(page.locator("#pageInfo")).toHaveText("Page 1");

    await page.uncheck("#filterFailed");
    await expect(rows).toHaveCount(50);
    await run(extra, "error", HOUR / 2, { error: "invented" });
    await page.check("#filterFailed");
    await expect(rows).toHaveCount(6);
    await expect(page.locator("#statErrors")).toHaveText("6");
  } finally {
    await sql!`DELETE FROM traces WHERE bot_name = ${BOT} AND name = ${extra}`;
  }
});

test("an answer that comes late does not replace a newer list or number", async ({ page }) => {
  await open(page);
  await page.uncheck("#autoRefresh");
  const rows = page.locator("#traceList tr[data-trace]");
  await expect(rows).toHaveCount(6);
  await expect(page.locator("#statErrors")).toHaveText("4");

  // The next request of each kind is held until the one after it has been answered. The route stays
  // on: Playwright lets a held request go when its last route is removed.
  let release = () => {};
  const released = new Promise<void>((r) => (release = r));
  const answered: Promise<void>[] = [];
  const holdNext = async (url: RegExp, json: object) => {
    let calls = 0;
    let done = () => {};
    answered.push(new Promise((r) => (done = r)));
    await page.route(url, async (route) => {
      if (++calls > 1) return route.continue();
      await released;
      await route.fulfill({ json });
      done();
    });
  };
  await holdNext(/\/api\/traces\?/, { traces: [] });
  await holdNext(/\/api\/trace-stats/, { totalTraces: 0, avgDurationMs: 0, errorCount: 99, sleptCount: 0, byName: {} });
  await page.evaluate("loadTraces(); loadStats(); 0");
  const newer = page.waitForResponse(/\/api\/trace-stats/);
  await failedButton(page).click();
  await expect(rows).toHaveCount(4);
  await newer;
  release();
  await Promise.all(answered);
  await page.evaluate("new Promise((r) => setTimeout(r, 100))");
  await expect(rows).toHaveCount(4);
  await expect(page.locator("#statErrors")).toHaveText("4");
});

test("an answer on its way is still shown when the next request fails", async ({ page }) => {
  let release = () => {};
  const released = new Promise<void>((r) => (release = r));
  const failed = [/\/api\/traces\?/, /\/api\/trace-stats/].map((url) => {
    let calls = 0;
    return new Promise<void>((done) => {
      void page.route(url, async (route) => {
        if (++calls === 1) return released.then(() => route.continue());
        await route.fulfill({ status: 500, json: { error: "invented" } });
        done();
      });
    });
  });
  await open(page);
  await page.uncheck("#autoRefresh");
  await page.evaluate("loadTraces(); loadStats(); 0");
  await Promise.all(failed);
  release();
  await expect(page.locator("#traceList tr[data-trace]")).toHaveCount(6);
  await expect(page.locator("#statErrors")).toHaveText("4");

  // One that fails later leaves both as they are.
  await page.evaluate("Promise.all([loadTraces(), loadStats()])");
  await expect(page.locator("#traceList tr[data-trace]")).toHaveCount(6);
  await expect(page.locator("#statErrors")).toHaveText("4");
});

// The first request is held and answered last, with something else than what is on the page.
for (const { name, url, first, then, newer, late } of [
  { name: "a late list for the same question", url: /\/api\/traces\?/, first: "loadTraces()", then: "loadTraces()", newer: "ok", late: { traces: [] } },
  { name: "a late list for another question", url: /\/api\/traces\?/, first: "loadTraces()", then: "document.getElementById('filterFailed').click()", newer: "fails", late: { traces: [] } },
  { name: "a late number for another bot", url: /\/api\/trace-stats/, first: "loadStats()", then: "selectedBot = 'other'; loadStats()", newer: "fails", late: { totalTraces: 0, errorCount: 99, byName: {} } },
]) {
  test(`${name} is not shown, when the newer request ${newer === "ok" ? "was answered" : "failed"}`, async ({ page }) => {
    await open(page);
    await page.uncheck("#autoRefresh");
    const rows = page.locator("#traceList tr[data-trace]");
    await expect(rows).toHaveCount(6);
    await expect(page.locator("#statErrors")).toHaveText("4");
    let release = () => {};
    const released = new Promise<void>((r) => (release = r));
    let done = () => {};
    const answered = new Promise<void>((r) => (done = r));
    let calls = 0;
    await page.route(url, async (route) => {
      if (++calls > 1) return newer === "ok" ? route.continue() : route.fulfill({ status: 500, json: { error: "invented" } });
      await released;
      await route.fulfill({ json: late });
      done();
    });
    await page.evaluate(`${first}; 0`);
    const second = page.waitForResponse(url);
    await page.evaluate(`${then}; 0`);
    await second;
    await page.evaluate("new Promise((r) => setTimeout(r, 100))");
    release();
    await answered;
    await page.evaluate("new Promise((r) => setTimeout(r, 100))");
    await expect(rows).toHaveCount(6);
    await expect(page.locator("#statErrors")).toHaveText("4");
  });
}
