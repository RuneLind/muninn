import { test, expect } from "@playwright/test";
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
  await run("scheduler_tick", "ok", 3 * HOUR, {}, [watcher("Haiku timed out after 60012ms (budget 60000ms)", { sleptMs: HOUR })]);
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

test("the number of failed runs opens a list of exactly those runs", async ({ page }) => {
  await page.addInitScript((bot) => localStorage.setItem("muninn-selected-bot", bot), BOT);
  await page.goto(`${BASE}/traces`);
  const rows = page.locator("#traceList tr[data-trace]");
  const states = page.locator("#traceList tr[data-trace] td:nth-child(7)");
  await expect(rows).toHaveCount(6);
  await expect(page.locator("#statErrors")).toHaveText("4");
  await expect(page.locator("#statSlept")).toHaveText("2 because the machine slept");

  // A type picked before must not hide a counted run.
  await page.selectOption("#filterName", "watcher:news");
  await expect(rows).toHaveCount(1);
  await page.getByRole("button", { name: /Failed runs/ }).click();
  await expect(rows).toHaveCount(4);
  await expect(page.locator("#filterName")).toHaveValue("");
  await expect(page.locator("#filterFailed")).toBeChecked();
  await expect(states).toHaveText(["error", "ok failed step", "ok slept", "ok slept"]);
  await expect(states.nth(1).getByText("failed step")).toHaveAttribute("title", /^Failed: watcher:(email, watcher:x|x, watcher:email)$/);

  await page.uncheck("#filterFailed");
  await expect(rows).toHaveCount(6);
});
