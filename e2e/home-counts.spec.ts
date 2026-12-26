/**
 * The numbers and the Activity list of the dashboard's first page (`/`).
 *
 * The page is inline scripts over two sources that say the same thing twice:
 * its own reads (`/api/stats`, `/api/activity`) and the live stream's opening
 * burst. Only a browser shows what is on it once both have answered, in either
 * order, and once a real chat turn has come in between.
 *
 * Boots its own muninn with throwaway bots, so a bot's numbers are this file's
 * rows, and a model service in this process so a turn can finish. One test
 * restarts that muninn. The bots have no platform, so `/api/bots` is answered
 * here to give them a pill.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`. Ports come from `e2e/ports.ts`.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("home-counts");
const BASE = `http://127.0.0.1:${PORT}`;
const USER = "e2e-home-counts";
/** Talks, and has rows in the Activity list. */
const HARBOUR = "e2ehomeharbour";
const MEADOW = "e2ehomemeadow";
/** Only tokens; `QUIET` has nothing at all. */
const MILL = "e2ehomemill";
const QUIET = "e2ehomequiet";
const BOTS = [HARBOUR, MEADOW, MILL, QUIET];

let muninn: ChildProcess | undefined;
let model: Server | undefined;
let botsRoot = "";
let sql: ReturnType<typeof postgres> | undefined;
let answer = "";
let turns = 0;
/** What the list is to hold for each bot, newest first. */
let harbour = ["Harbour three", "Harbour two", "Harbour one"];
const meadow = ["Meadow two", "Meadow one"];

async function clean(): Promise<void> {
  for (const table of ["messages", "haiku_usage", "activity_log", "threads", "traces"]) {
    await sql!`DELETE FROM ${sql!(table)} WHERE bot_name = ANY(${BOTS})`;
  }
  await sql!`DELETE FROM users WHERE id = ${USER}`;
}

async function start(): Promise<void> {
  await assertPortFree(PORT);
  muninn = spawn("bun", ["run", "src/index.ts"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      MUNINN_BOTS_DIR: botsRoot,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(muninn, `${BASE}/api/live`);
}

test.beforeAll(async () => {
  model = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: answer }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => model!.listen(0, "127.0.0.1", resolve));

  botsRoot = mkdtempSync(path.join(tmpdir(), "muninn-e2e-home-counts-"));
  for (const bot of BOTS) {
    mkdirSync(path.join(botsRoot, bot));
    writeFileSync(path.join(botsRoot, bot, "CLAUDE.md"), "# e2e home counts bot\n");
    writeFileSync(
      path.join(botsRoot, bot, "config.json"),
      JSON.stringify({ connector: "openai-compat", model: "m", baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1` }),
    );
  }

  sql = postgres(TEST_DB, { max: 2 });
  await clean();
  await sql`INSERT INTO users (id, username, display_name, platform) VALUES (${USER}, 'e2e-home', 'E2E Home', 'web')`;
  // A thread puts the user on HARBOUR's Users tab.
  await sql`INSERT INTO threads (user_id, bot_name, name) VALUES (${USER}, ${HARBOUR}, 'harbour')`;
  await sql`INSERT INTO messages (user_id, bot_name, role, content, input_tokens, output_tokens, created_at) VALUES
    (${USER}, ${HARBOUR}, 'user', 'one', NULL, NULL, now()),
    (${USER}, ${HARBOUR}, 'assistant', 'two', NULL, NULL, now()),
    (${USER}, ${HARBOUR}, 'assistant', 'three', NULL, NULL, now()),
    (${USER}, ${MILL}, 'assistant', 'a long one', 1000000, 200000, now() - interval '1 day')`;
  await sql`INSERT INTO haiku_usage (source, bot_name, input_tokens, output_tokens, created_at) VALUES
    ('memory', ${MILL}, 100000, 100000, now()),
    ('watcher-email', ${MILL}, 900000, 100000, now())`;
  const event = (bot: string, type: string, text: string, secondsAgo: number) => sql!`
    INSERT INTO activity_log (type, bot_name, text, created_at) VALUES (${type}, ${bot}, ${text}, now() - make_interval(secs => ${secondsAgo}))`;
  await event(HARBOUR, "message_in", "Harbour one", 50);
  await event(MEADOW, "system", "Meadow one", 40);
  await event(HARBOUR, "message_out", "Harbour two", 30);
  await event(MEADOW, "message_in", "Meadow two", 20);
  await event(HARBOUR, "system", "Harbour three", 10);
  await start();
});

test.afterAll(async () => {
  muninn?.kill("SIGTERM");
  model?.close();
  try {
    if (sql) await clean();
  } finally {
    await sql?.end();
    if (botsRoot) rmSync(botsRoot, { recursive: true, force: true });
  }
});

const ALL = ["Harbour three", "Meadow two", "Harbour two", "Meadow one", "Harbour one"];
/** Every turn so far, then the rows from before the start. */
const all = () => [...harbour.slice(0, -3), ...ALL];

const pill = (page: Page, bot: string) => page.locator(`.bot-pill[data-bot="${bot}"]`);
const tile = (page: Page, label: string) => page.locator("#overviewTiles .s-tile", { has: page.getByText(label, { exact: true }) });
const value = (page: Page, label: string) => tile(page, label).locator(".s-tile-value");
/** This file's rows of the list, from the top: boot lines and other specs' rows are left out. */
const list = (page: Page) => page.locator("#feed .event-text").allTextContents().then((texts) => texts.filter((t) => /^(Harbour|Meadow) /.test(t)));

async function open(page: Page, bot = ""): Promise<void> {
  await page.route("**/api/bots", (route) => route.fulfill({ json: { bots: BOTS } }));
  await page.addInitScript((b) => localStorage.setItem("muninn-selected-bot", b), bot);
  await page.goto(`${BASE}/`);
}

/** Waits until the page has put its own answers on the page: it asks for `/api/attention` right after. */
async function drawn(page: Page, act: () => Promise<unknown>): Promise<void> {
  const asked = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/attention");
  await act();
  await asked;
}

/** A question to HARBOUR and its answer: two events, two messages. */
async function talk(page: Page): Promise<void> {
  const n = ++turns;
  answer = `Harbour answer ${n}`;
  const made = await page.request.post(`${BASE}/chat/conversations`, { data: { type: "web", botName: HARBOUR, userId: USER, username: "e2e-home" } });
  const { conversation } = (await made.json()) as { conversation: { id: string } };
  const sent = await page.request.post(`${BASE}/chat/conversations/${conversation.id}/messages`, { data: { text: `Harbour question ${n}`, skipExtractions: true } });
  expect(sent.ok()).toBe(true);
  harbour = [answer, `Harbour question ${n}`, ...harbour];
}

/** Today's messages as the database has them, sent and received. */
async function stored(bot: string): Promise<number> {
  const [row] = await sql!<{ n: number }[]>`SELECT count(*)::int AS n FROM messages WHERE created_at >= CURRENT_DATE AND bot_name = ${bot}`;
  return row!.n;
}

/** Holds the first call of `glob`. With `answered` it gets the answer the server had at `asked`. */
async function hold(page: Page, glob: string, answered = false): Promise<{ asked: Promise<void>; release: () => Promise<void> }> {
  let reached!: () => void;
  const asked = new Promise<void>((resolve) => (reached = resolve));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let done!: () => void;
  const finished = new Promise<void>((resolve) => (done = resolve));
  let first = true;
  await page.route(glob, async (route: Route) => {
    if (!first) return route.fallback();
    first = false;
    const response = answered ? await route.fetch() : undefined;
    reached();
    await gate;
    await (response ? route.fulfill({ response }) : route.continue());
    done();
  });
  return {
    asked,
    release: async () => {
      release();
      await finished;
    },
  };
}

test("tokens are main and Haiku, the watchers' share not added again, and a million is written as one", async ({ page }) => {
  await open(page, MILL);
  // 1.2M main and 1.2M Haiku, of which 1M is the watchers'.
  await expect(value(page, "Tokens · 7d")).toHaveText("2.4M");
  // The two days are equal, so both points of the small chart are at the top.
  const heights = await page.locator("#uchartSlim .uchart-line").evaluate((el) => el.getAttribute("points")!.split(" ").slice(-2).map((p) => p.split(",")[1]));
  expect(heights).toEqual(["8.0", "8.0"]);
});

test("the full chart's legend says the watchers are part of Haiku", async ({ page }) => {
  // The library comes from a CDN; its place is taken by one that keeps what it is given.
  await page.route("https://cdn.jsdelivr.net/**", (route) => route.abort());
  await page.addInitScript(() => {
    Object.assign(window, { Chart: class { constructor(_: unknown, config: unknown) { Object.assign(window, { chartConfig: config }); } destroy() {} } });
  });
  await open(page, MILL);
  await expect(value(page, "Tokens · 7d")).not.toBeEmpty();
  await page.getByRole("button", { name: "Full breakdown" }).click();
  const labels = await page.evaluate(() => (window as unknown as { chartConfig: { data: { datasets: { label: string }[] } } }).chartConfig.data.datasets.map((d) => d.label));
  expect(labels).toEqual(["Messages", "Claude Tokens", "Haiku Tokens", "Watcher Tokens (part of Haiku)"]);
});

test("nothing is written as 0", async ({ page }) => {
  await open(page, QUIET);
  for (const label of ["Messages today", "Running now", "Goals", "Tasks", "Memories", "Tokens · 7d"]) {
    await expect(value(page, label)).toHaveText("0");
  }
  await expect(tile(page, "Messages today").locator(".s-tile-sub")).toHaveText("sent and received · 0 total");
});

test("each event is in the list once, newest on top: the stream first, a turn while the page's own read is out", async ({ page }) => {
  const own = await hold(page, "**/api/activity", true);
  const before = all();
  await open(page);
  await expect.poll(() => list(page)).toEqual(before);
  await own.asked;
  await talk(page);
  await expect.poll(() => list(page)).toEqual(all());
  await drawn(page, own.release);
  expect(await list(page)).toEqual(all());
});

test("each event is in the list once, newest on top: the page's own read first, then the stream and a turn", async ({ page }) => {
  const stream = await hold(page, "**/api/events");
  await drawn(page, () => open(page));
  expect(await list(page)).toEqual(all());
  await stream.release();
  // The turn comes after the stream's opening burst, so the burst is in by then.
  await talk(page);
  await expect.poll(() => list(page)).toEqual(all());
});

test("choosing a bot fills the list again: its events, once, newest on top", async ({ page }) => {
  await drawn(page, () => open(page));
  for (const [bot, expected] of [[MEADOW, () => meadow], [HARBOUR, () => harbour], ["", all]] as const) {
    await drawn(page, () => pill(page, bot).click());
    expect(await list(page)).toEqual(expected());
    await talk(page);
    if (bot !== MEADOW) await expect.poll(() => list(page)).toEqual(expected());
  }
  // The type buttons and the watcher filter still take rows out of view.
  await page.locator('#actFilters [data-filter="system"]').click();
  await expect(page.locator("#feed .event:visible", { hasText: /Harbour|Meadow/ })).toHaveText([/Harbour three/, /Meadow one/]);
  await page.locator('#actFilters [data-filter="all"]').click();
  await page.evaluate(() => (window as unknown as { filterFeedByWatcher(n: string): void }).filterFeedByWatcher("Tide"));
  await talk(page);
  await expect(page.locator("#feed .event", { hasText: harbour[0] })).toHaveClass(/feed-dim/);
});

test("a turn while the list is being filled again stays on top of the older events", async ({ page }) => {
  await drawn(page, () => open(page, MEADOW));
  const own = await hold(page, "**/api/activity", true);
  const before = harbour;
  await pill(page, HARBOUR).click();
  await own.asked;
  await talk(page);
  await expect.poll(() => list(page)).toEqual(harbour.slice(0, 2));
  await drawn(page, own.release);
  expect(await list(page)).toEqual([...harbour.slice(0, 2), ...before]);
});

test("a bot that is no longer chosen puts nothing on the page", async ({ page }) => {
  await drawn(page, () => open(page, QUIET));
  const late = await hold(page, `**/api/stats?bot=${HARBOUR}`, true);
  const next = await hold(page, `**/api/stats?bot=${MEADOW}`);
  const users = page.waitForResponse((r) => r.url().endsWith(`/api/users?bot=${HARBOUR}`));
  await pill(page, HARBOUR).click();
  await late.asked;
  await (await users).finished();
  await pill(page, MEADOW).click();
  await next.asked;
  // HARBOUR's answer comes first, while MEADOW's is still out.
  const came = page.waitForResponse((r) => r.url().endsWith(`/api/stats?bot=${HARBOUR}`));
  await late.release();
  await (await came).finished();
  await page.evaluate(() => fetch("/api/live").then((r) => r.text()));
  // Read once, not waited for: the next live read would put it right again.
  expect(await value(page, "Messages today").textContent()).toBe("0");
  expect(await page.locator(`#usersMasterList [data-user-select="${USER}"]`).count()).toBe(0);
  await drawn(page, next.release);
  expect(await list(page)).toEqual(meadow);
  await expect(value(page, "Messages today")).toHaveText("0");
});

for (const [name, bot] of [["one bot", HARBOUR], ["all bots", ""]] as const) {
  test(`«Messages today» counts the same before and after a live update: ${name}`, async ({ page }) => {
    // What the database says, as the page is told it: another spec's rows can change the count of all bots.
    const told: number[] = [];
    page.on("response", async (r) => {
      if (r.url() === `${BASE}/api/stats${bot && `?bot=${bot}`}`) told.push(((await r.json()) as { messagesToday: number }).messagesToday);
    });
    await drawn(page, () => open(page, bot));
    await expect.poll(() => told.length).toBeGreaterThan(0);
    const before = told[0]!;
    if (bot) expect(before).toBe(await stored(bot));
    await expect.poll(async () => (await value(page, "Messages today").textContent()) === String(told.at(-1))).toBe(true);
    await talk(page);
    await expect.poll(() => told.at(-1), { timeout: 15_000 }).toBeGreaterThanOrEqual(before + 2);
    await expect.poll(async () => (await value(page, "Messages today").textContent()) === String(told.at(-1))).toBe(true);
    if (bot) expect(told.at(-1)).toBe(await stored(bot));
    await expect(tile(page, "Messages today").locator(".s-tile-sub")).toHaveText(/^sent and received · \S+ total$/);
  });
}

test("live updates are gathered into one read, and an older answer never replaces a newer one", async ({ page }) => {
  const reads: string[] = [];
  page.on("request", (r) => void (new URL(r.url()).pathname === "/api/stats" && reads.push(r.url())));
  // Counts the live `stats` events the page has been given.
  await page.addInitScript(() => {
    let real: (url: string, handlers: Record<string, (e: Event) => void>, opts: unknown) => unknown;
    Object.defineProperty(window, "sharedSseClient", {
      set: (fn) => (real = fn),
      get: () => (url: string, handlers: Record<string, (e: Event) => void>, opts: unknown) => {
        const { stats } = handlers;
        return real(url, { ...handlers, stats: (e) => (stats!(e), Object.assign(window, { live: live() + 1 })) }, opts);
      },
    });
    const live = () => (window as unknown as { live?: number }).live ?? 0;
  });
  const live = () => page.evaluate(() => (window as unknown as { live?: number }).live ?? 0);
  await page.clock.install();
  await drawn(page, () => open(page, HARBOUR));
  await expect.poll(live).toBe(1);
  // From here the page's time stands still. The opening burst's own read is behind it.
  await page.clock.pauseAt(new Date(Date.now() + 20_000));
  await expect.poll(() => reads.length).toBe(2);

  const count = await stored(HARBOUR);
  await expect(value(page, "Messages today")).toHaveText(String(count));
  await talk(page);
  await expect.poll(live).toBe(3);
  expect(reads).toHaveLength(2);
  const older = await hold(page, `**/api/stats?bot=${HARBOUR}`, true);
  await page.clock.runFor(5_000);
  await older.asked;
  expect(reads).toHaveLength(3);

  await talk(page);
  await expect.poll(live).toBe(5);
  await page.clock.runFor(5_000);
  await expect(value(page, "Messages today")).toHaveText(String(count + 4));
  expect(reads).toHaveLength(4);
  await older.release();
  await page.evaluate(() => fetch("/api/live").then((r) => r.text()));
  await expect(value(page, "Messages today")).toHaveText(String(count + 4));
});

test("a restart of muninn while the page is open adds no event again", async ({ page }) => {
  await open(page, HARBOUR);
  await expect.poll(() => list(page)).toEqual(harbour);
  await talk(page);
  await expect.poll(() => list(page)).toEqual(harbour);
  await expect.poll(async () => (await sql!`SELECT 1 FROM activity_log WHERE text = ${harbour[0]!}`).length).toBe(1);
  const stopped = once(muninn!, "exit");
  muninn!.kill("SIGTERM");
  await stopped;
  await start();
  await expect(page.locator("#statusText")).toHaveText("Connected", { timeout: 20_000 });
  await talk(page);
  await expect.poll(() => list(page), { timeout: 20_000 }).toEqual(harbour);
});
