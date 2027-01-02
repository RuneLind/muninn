/**
 * The numbers and the Activity list of the status page (`/status`).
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
import type { Page, Route } from "@playwright/test";
import { test, expect } from "./page-scripts.ts";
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
      KNOWLEDGE_API_URL: "http://127.0.0.1:9",
      CLAUDE_USAGE_URL: "http://127.0.0.1:9",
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
  // The page shows the 50 newest events of all bots: were these older, the rows that the spec before this
  // one has just written would push them out. The time is this machine's, as for the server's own events.
  const written = Date.now();
  const event = (bot: string, type: string, text: string, msAgo: number) => sql!`
    INSERT INTO activity_log (type, bot_name, text, created_at) VALUES (${type}, ${bot}, ${text}, ${new Date(written - msAgo)})`;
  await event(HARBOUR, "message_in", "Harbour one", 5);
  await event(MEADOW, "system", "Meadow one", 4);
  await event(HARBOUR, "message_out", "Harbour two", 3);
  await event(MEADOW, "message_in", "Meadow two", 2);
  await event(HARBOUR, "system", "Harbour three", 1);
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
  await page.goto(`${BASE}/status`);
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

/** Until the page has worked through every answer it had before this. */
const settle = (page: Page) => page.evaluate(() => fetch("/api/live").then((r) => r.text()));

/** The page's reads of `/api/stats`, oldest first: each waits until the test answers it. */
async function statsReads(page: Page): Promise<Route[]> {
  const reads: Route[] = [];
  await page.route("**/api/stats*", (route) => void reads.push(route));
  return reads;
}

/** Holds the live stream: its first event makes the page read once more, 3 seconds later. Call before `open`. */
const withoutLive = (page: Page) => page.route("**/api/events", () => {});

const FAILED = { status: 500, json: { error: "Failed to fetch stats" } };
/** A good answer whose every number is `n`. */
const numbers = (n: number) => ({
  json: {
    messagesToday: n, totalMessages: n, activeGoalsCount: n, scheduledTasksCount: n, memoriesCount: n,
    messagesByDay: [{ date: "2026-01-05", count: n }], tokensByDay: [{ date: "2026-01-05", mainTokens: n, haikuTokens: 0, watcherTokens: 0 }],
  },
});
const FROM_STATS = ["Messages today", "Goals", "Tasks", "Memories", "Tokens · 7d"];
async function shows(page: Page, text: string): Promise<void> {
  for (const label of FROM_STATS) await expect(value(page, label)).toHaveText(text);
  await expect(page.locator("#uchartSlim svg")).toHaveCount(text === "–" ? 0 : 1);
  await expect(page.locator("#uchartSlim")).not.toContainText("No usage data yet");
}

/** The chart library comes from a CDN; this stands in for it: what each chart was given, and how many are there. */
async function charts(page: Page): Promise<{ drawn: () => Promise<number[]>; there: () => Promise<number> }> {
  await page.route("https://cdn.jsdelivr.net/**", (route) => route.abort());
  await page.addInitScript(() => {
    const chart = { drawn: [] as number[], there: 0 };
    Object.assign(window, {
      chart,
      Chart: class {
        constructor(_: unknown, config: { data: { datasets: { data: number[] }[] } }) {
          chart.drawn.push(config.data.datasets[0]!.data.at(-1)!);
          chart.there++;
        }
        destroy() {
          chart.there--;
        }
      },
    });
  });
  return { drawn: () => page.evaluate("chart.drawn"), there: () => page.evaluate("chart.there") };
}

/** The live `stats` events the page is given: how many so far, and one more. Call before `open`. */
async function liveEvents(page: Page): Promise<{ count: () => Promise<number>; send: () => Promise<void> }> {
  await page.addInitScript(() => {
    type Handlers = Record<string, (e?: Event) => void>;
    let real: (url: string, handlers: Handlers, opts: unknown) => unknown;
    const live = { count: 0, send: () => {} };
    Object.assign(window, { live });
    Object.defineProperty(window, "sharedSseClient", {
      set: (fn) => (real = fn),
      get: () => (url: string, handlers: Handlers, opts: unknown) => {
        live.send = () => (handlers.stats!(), void live.count++);
        return real(url, { ...handlers, stats: live.send }, opts);
      },
    });
  });
  type Live = { live: { count: number; send: () => void } };
  return {
    count: () => page.evaluate(() => (window as unknown as Live).live.count),
    send: () => page.evaluate(() => (window as unknown as Live).live.send()),
  };
}

/**
 * A page whose time stands still, with its first reads answered: `reads` holds what comes after.
 * A test has some 45 seconds of page time before the minute's refresh reads too.
 */
async function still(page: Page): Promise<{ reads: Route[]; send: () => Promise<void>; after: (ms: number, n: number) => Promise<void>; answerLast: (n: number) => Promise<void> }> {
  const live = await liveEvents(page);
  const reads = await statsReads(page);
  await page.clock.install();
  await open(page, HARBOUR);
  await expect.poll(live.count).toBe(1);
  await page.clock.pauseAt(new Date(Date.now() + 10_000));
  await expect.poll(() => reads.length).toBe(2);
  for (const read of reads.splice(0)) await read.fulfill(numbers(1));
  await shows(page, "1");
  return {
    reads,
    send: live.send,
    /** Lets `ms` pass; `n` reads have then been made since the first ones. */
    after: async (ms, n) => {
      await page.clock.runFor(ms);
      await settle(page);
      expect(reads).toHaveLength(n);
    },
    answerLast: async (n) => {
      await reads.at(-1)!.fulfill(numbers(n));
      await settle(page);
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
  await expect(value(page, "Tokens · 7d")).toHaveText("2.4M");
  await page.getByRole("button", { name: "Full breakdown" }).click();
  const labels = await page.evaluate(() => (window as unknown as { chartConfig: { data: { datasets: { label: string }[] } } }).chartConfig.data.datasets.map((d) => d.label));
  expect(labels).toEqual(["Messages", "Claude Tokens", "Haiku Tokens", "Watcher Tokens (part of Haiku)"]);
});

test("nothing is written as 0", async ({ page }) => {
  await open(page, QUIET);
  for (const label of ["Messages today", "Running now", "Goals", "Tasks", "Memories", "Tokens · 7d"]) {
    await expect(value(page, label)).toHaveText("0");
  }
  await expect(tile(page, "Messages today").locator(".s-tile-sub")).toHaveText("in and out · 0 total");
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
    // MEADOW's list never shows the turn, and the next bot's list is read once: the answer must be in by then.
    else await expect.poll(async () => (await page.request.get(`${BASE}/api/activity`)).text()).toContain(harbour[0]!);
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
  await withoutLive(page);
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
  await settle(page);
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
    await expect(tile(page, "Messages today").locator(".s-tile-sub")).toHaveText(/^in and out · \S+ total$/);
  });
}

test("a chat turn's live updates are gathered into one read, and an older answer never replaces a newer one", async ({ page }) => {
  const reads: string[] = [];
  page.on("request", (r) => void (new URL(r.url()).pathname === "/api/stats" && reads.push(r.url())));
  const live = await liveEvents(page);
  await page.clock.install();
  await drawn(page, () => open(page, HARBOUR));
  await expect.poll(live.count).toBe(1);
  // From here the page's time stands still. The opening burst's own read is behind it.
  await page.clock.pauseAt(new Date(Date.now() + 20_000));
  await expect.poll(() => reads.length).toBe(2);
  const count = await stored(HARBOUR);
  await expect(value(page, "Messages today")).toHaveText(String(count));

  const older = await hold(page, `**/api/stats?bot=${HARBOUR}`, true);
  await page.evaluate("void refreshStats()");
  await older.asked;
  await talk(page);
  await expect.poll(live.count).toBe(3);
  expect(reads).toHaveLength(3);
  await page.clock.runFor(3_000);
  await expect(value(page, "Messages today")).toHaveText(String(count + 2));
  expect(reads).toHaveLength(4);
  await older.release();
  await settle(page);
  expect(await value(page, "Messages today").textContent()).toBe(String(count + 2));
});

test("a failed read of the numbers changes nothing, and an older good answer after it is still drawn", async ({ page }) => {
  await withoutLive(page);
  const reads = await statsReads(page);
  await open(page, HARBOUR);
  await expect.poll(() => reads.length).toBe(1);
  await reads[0]!.fulfill(numbers(5));
  await shows(page, "5");
  await page.evaluate("void refreshStats(); void refreshStats(); void refreshStats()");
  await expect.poll(() => reads.length).toBe(4);
  await reads[3]!.fulfill(FAILED);
  await reads[2]!.abort();
  await settle(page);
  await shows(page, "5");
  await reads[1]!.fulfill(numbers(6));
  await shows(page, "6");
});

test("a bot whose numbers cannot be read shows «–» and no chart, not the earlier bot's, and the other panels are filled", async ({ page }) => {
  await withoutLive(page);
  const { there } = await charts(page);
  const thrown: string[] = [];
  page.on("pageerror", (err) => thrown.push(err.message));
  const reads = await statsReads(page);
  await open(page, MEADOW);
  await expect.poll(() => reads.length).toBe(1);
  // The first load of all fails.
  await drawn(page, () => reads[0]!.fulfill(FAILED));
  await shows(page, "–");
  await expect(value(page, "Running now")).toHaveText("0");
  await page.getByRole("button", { name: "Full breakdown" }).click();
  await settle(page);
  expect(await there()).toBe(0);
  expect(thrown).toEqual([]);
  await page.evaluate("void refreshStats()");
  await expect.poll(() => reads.length).toBe(2);
  await reads[1]!.fulfill(numbers(5));
  await shows(page, "5");
  expect(await there()).toBe(1);

  await expect(page.locator("#usersCount")).toHaveText("0");
  // The other panels wait, so nothing else draws the tiles again.
  const goals = await hold(page, "**/api/goals*");
  await pill(page, HARBOUR).click();
  await expect.poll(() => reads.length).toBe(3);
  await reads[2]!.fulfill(FAILED);
  await shows(page, "–");
  expect(await there()).toBe(0);
  await goals.release();
  await expect(page.locator("#usersCount")).toHaveText("1");

  // A bot left before its read fails takes nothing from the one chosen now.
  await pill(page, QUIET).click();
  await pill(page, MEADOW).click();
  await expect.poll(() => reads.length).toBe(5);
  await reads[4]!.fulfill(numbers(7));
  await shows(page, "7");
  await reads[3]!.fulfill(FAILED);
  await settle(page);
  await shows(page, "7");
});

test("the open full chart is drawn each minute, from a live read's newer numbers too, also when the minute's own read fails", async ({ page }) => {
  const { drawn } = await charts(page);
  const { reads, send, after } = await still(page);
  await page.getByRole("button", { name: "Full breakdown" }).click();
  await after(60_000, 1);
  await send();
  await after(3_000, 2);
  await reads[1]!.fulfill(numbers(3));
  await shows(page, "3");
  expect(await drawn()).toEqual([1]);
  await reads[0]!.fulfill(numbers(2));
  await settle(page);
  await shows(page, "3");
  expect(await drawn()).toEqual([1, 3]);
  await send();
  await after(3_000, 3);
  await reads[2]!.fulfill(numbers(4));
  await shows(page, "4");
  await after(54_000, 4);
  expect(await drawn()).toEqual([1, 3]);
  await reads[3]!.fulfill(FAILED);
  await settle(page);
  expect(await drawn()).toEqual([1, 3, 4]);
});

test("the open full chart is drawn for a newly chosen bot when its numbers come, also when its first read failed", async ({ page }) => {
  const { drawn, there } = await charts(page);
  const { reads, send, after, answerLast } = await still(page);
  await page.getByRole("button", { name: "Full breakdown" }).click();
  await pill(page, MEADOW).click();
  await expect.poll(() => reads.length).toBe(1);
  expect(await drawn()).toEqual([1]);
  await answerLast(2);
  expect(await drawn()).toEqual([1, 2]);
  await send();
  await after(3_000, 2);
  await answerLast(3);
  await shows(page, "3");
  expect(await drawn()).toEqual([1, 2]);

  await pill(page, QUIET).click();
  await expect.poll(() => reads.length).toBe(3);
  await reads[2]!.fulfill(FAILED);
  await settle(page);
  expect(await there()).toBe(0);
  await send();
  await after(3_000, 4);
  await answerLast(4);
  expect(await drawn()).toEqual([1, 2, 4]);
  expect(await there()).toBe(1);

  // Back to a bot whose numbers a failed read took away: its next answer is a first one again.
  await pill(page, MEADOW).click();
  await expect.poll(() => reads.length).toBe(5);
  await reads[4]!.fulfill(FAILED);
  await settle(page);
  expect(await there()).toBe(0);
  await pill(page, QUIET).click();
  await expect.poll(() => reads.length).toBe(6);
  await answerLast(5);
  expect(await drawn()).toEqual([1, 2, 4, 5]);
});

test("«Running now» and the «Now» card change together when a bot is chosen, before any read has answered", async ({ page }) => {
  const run = { requestId: "r1", kind: "chat", botName: HARBOUR, startedAt: Date.now() };
  const next = { name: "Tide table", kind: "watcher", bot: HARBOUR, nextRunAt: Date.now() + 600_000 };
  await page.route("**/api/events", (route) => route.fulfill({ contentType: "text/event-stream", body: `event: agent_runs\ndata: ${JSON.stringify([run])}\n\n` }));
  await page.route("**/api/agents/overview", (route) => route.fulfill({ json: { upNext: [next] } }));
  await open(page);
  const both = () => page.evaluate(() => [...document.querySelectorAll("#overviewTiles .s-tile")].filter((t) => t.textContent!.startsWith("Running now")).map((t) => t.querySelector(".s-tile-value")!.textContent).concat(document.getElementById("nowSub")!.textContent));
  await expect.poll(both).toEqual(["1", "1 running · 1 up next"]);
  await page.route(/\/api\/.*\?bot=/, () => {}); // never answered
  await pill(page, QUIET).click();
  expect(await both()).toEqual(["0", "0 running · 0 up next"]);
  await pill(page, HARBOUR).click();
  expect(await both()).toEqual(["1", "1 running · 1 up next"]);
});

test("the tiles take three rows on a phone", async ({ page }) => {
  await page.route("**/api/stats*", (route) => route.fulfill({ json: { ...numbers(42).json, totalMessages: 16_900, memoriesCount: 1_200, tokensByDay: [{ date: "2026-01-05", mainTokens: 7_300_000 }] } }));
  await open(page, QUIET);
  await expect(tile(page, "Messages today").locator(".s-tile-sub")).toHaveText(/16\.9k total$/);
  const rows: Record<number, number> = {};
  for (const width of [360, 375, 390]) {
    await page.setViewportSize({ width, height: 800 });
    rows[width] = await page.locator("#overviewTiles .s-tile").evaluateAll((tiles) => new Set(tiles.map((t) => t.getBoundingClientRect().top)).size);
  }
  expect(rows).toEqual({ 360: 3, 375: 3, 390: 3 });
});

test("an equal warning stands once with how many times, whole on a phone and no higher for it", async ({ page }) => {
  const failure = (text: string, times?: number, trace = "t") => ({ kind: "failed_run", tone: "error", text, times, actionLabel: "Trace →", actionHref: `/traces#${trace}` });
  const long = 'Watcher "consolidation-gardener" (e2ehomeharbour) failed';
  // A watcher's name is typed by people: what looks like markup in it is text.
  const typed = 'Watcher "<b>News</b>" (e2ehomeharbour) failed';
  let items = [failure("Chat turn (e2ehomeharbour) failed", 6, "chat"), failure('Watcher "email" (e2ehomeharbour) failed', undefined, "email"), failure(typed, 2, "typed")];
  await page.route("**/api/attention", (route) => route.fulfill({ json: { generatedAt: 0, items } }));
  await open(page);
  const lines = page.locator("#attnBody .attn-row");
  const number = page.locator("#attnBody .attn-times");
  await expect(lines.locator(".attn-text")).toHaveText(["Chat turn (e2ehomeharbour) failed ×6", 'Watcher "email" (e2ehomeharbour) failed', `${typed} ×2`]);
  await expect(number).toHaveText(["×6", "×2"]);
  await expect(number.first()).toHaveAttribute("title", "6 times in the last 24 hours");
  await expect(page.locator("#attnCount")).toHaveText("3");
  expect(await lines.locator("a").evaluateAll((links) => links.map((a) => a.getAttribute("href")))).toEqual(["/traces#chat", "/traces#email", "/traces#typed"]);
  const heights = await lines.evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height));
  // Safari's engine rounds the two to a fifth of a pixel apart.
  expect(Math.abs(heights[0]! - heights[1]!)).toBeLessThan(0.5);

  items = [failure(long, 1048)];
  await page.setViewportSize({ width: 320, height: 800 });
  await page.reload();
  await expect(number).toHaveText("×1048");
  // Whole: on one line, inside the text's own box, and with nothing over its ends.
  expect(await number.evaluate((el) => {
    el.scrollIntoView({ block: "center" });
    const box = el.getBoundingClientRect();
    const text = el.parentElement!.getBoundingClientRect();
    const y = (box.top + box.bottom) / 2;
    return {
      lines: el.getClientRects().length,
      inside: box.left >= text.left && box.right <= text.right,
      seen: [box.left + 1, box.right - 1].map((x) => document.elementFromPoint(x, y) === el),
    };
  })).toEqual({ lines: 1, inside: true, seen: [true, true] });

  // A name with no break in it wraps inside its own box, short of the link.
  items = [failure(`Watcher "${"m".repeat(40)}" (e2ehomeharbour) failed`)];
  await page.reload();
  await expect(lines.locator(".attn-text")).toHaveText([items[0]!.text]);
  expect(await lines.evaluate((row) => {
    const text = row.querySelector<HTMLElement>(".attn-text")!;
    return {
      wider: text.scrollWidth > text.clientWidth,
      clear: text.getBoundingClientRect().right <= row.querySelector(".attn-action")!.getBoundingClientRect().left,
    };
  })).toEqual({ wider: false, clear: true });
});

test("going back to a bot, its earlier answer counts though the other bot's numbers came in between", async ({ page }) => {
  await withoutLive(page);
  const reads = await statsReads(page);
  await open(page, HARBOUR);
  await pill(page, MEADOW).click();
  await expect.poll(() => reads.length).toBe(2);
  await reads[1]!.fulfill(numbers(4));
  await shows(page, "4");
  await pill(page, HARBOUR).click();
  await expect.poll(() => reads.length).toBe(3);
  await reads[0]!.fulfill(numbers(5));
  await shows(page, "5");
  await reads[2]!.fulfill(FAILED);
  await settle(page);
  await shows(page, "5");
});

test("live events are read 3 seconds after the last, 10 after the first, and the end of a long burst is not lost", async ({ page }) => {
  const { send, after, answerLast } = await still(page);
  await send();
  await after(2_000, 0);
  await send();
  await after(2_900, 0);
  await after(100, 1);
  await answerLast(2);
  await after(8_000, 1);

  await send();
  for (let i = 0; i < 4; i++) {
    await after(2_400, 1);
    await send();
  }
  // 9.6 seconds in: the tenth does not wait for the last event, which then has its own read.
  await after(300, 1);
  await after(100, 2);
  await answerLast(3);
  await after(2_500, 2);
  await after(100, 3);
  // A burst that comes and goes quiet while that read is out: one read after it.
  await send();
  await after(7_500, 3);
  await send();
  await after(3_100, 3);
  await answerLast(4);
  await after(1, 4);
  await answerLast(5);
  await after(4_000, 4);
});

test("a live read waits for the one before it, and one that never ends does not stop the next", async ({ page }) => {
  const { send, after, answerLast } = await still(page);
  await send();
  await after(3_000, 1);
  await send();
  await after(1_000, 1);
  await send();
  await after(3_000, 1);
  await answerLast(2);
  await shows(page, "2");
  // Their wait is over by now; this one is never answered.
  await after(1, 2);
  await send();
  await after(4_000, 2);
  await after(27_000, 3);
  await answerLast(3);
  await shows(page, "3");
  await after(4_000, 3);
});

test("a hidden page does not read for live events, and hiding and showing it does not move the time of a read", async ({ page }) => {
  const { send, after, answerLast } = await still(page);
  const show = (visible: boolean) =>
    page.evaluate((v) => {
      Object.defineProperty(document, "hidden", { configurable: true, value: !v });
      document.dispatchEvent(new Event("visibilitychange"));
    }, visible);
  await show(false);
  await show(true);
  await after(3_100, 0);
  // Shown when the limit has passed: a read at once, and one more when the burst is over.
  await show(false);
  await send();
  await after(10_500, 0);
  await send();
  await after(2_000, 0);
  await show(true);
  await after(1, 1);
  await answerLast(2);
  await after(900, 1);
  await after(100, 2);
  await answerLast(3);
  // A burst that ended while the page was hidden: one read.
  await show(false);
  await send();
  await after(3_500, 2);
  await show(true);
  await after(1, 3);
  await answerLast(4);
  await after(3_100, 3);
  // Hidden and shown at 9 seconds of a steady burst: the read still comes at 10.
  await send();
  for (let i = 0; i < 4; i++) {
    await after(2_250, 3);
    await send();
  }
  await show(false);
  await show(true);
  await after(900, 3);
  await after(100, 4);
});

test("the list is filled from an earlier answer though a later load fails, for the bot chosen now", async ({ page }) => {
  await drawn(page, () => open(page, QUIET));
  const own = await hold(page, "**/api/activity", true);
  await pill(page, HARBOUR).click();
  await own.asked;
  await page.route("**/api/activity", (route) => route.abort());
  await page.route(`**/api/goals?bot=${MEADOW}`, (route) => route.abort());
  await pill(page, MEADOW).click();
  await own.release();
  await expect.poll(() => list(page)).toEqual(meadow);

  // And a failed read of the list leaves the other panels filled.
  for (const [failure, bot, users] of [[FAILED, HARBOUR, "1"], [{ status: 500, body: "no JSON" }, QUIET, "0"]] as const) {
    await page.route("**/api/activity", (route) => route.fulfill(failure));
    await pill(page, bot).click();
    await expect(page.locator("#usersCount")).toHaveText(users);
  }
});

test("the list does not wait for the other reads", async ({ page }) => {
  const goals = await hold(page, "**/api/goals*");
  const stream = await hold(page, "**/api/events");
  await open(page, HARBOUR);
  await goals.asked;
  await expect.poll(() => list(page)).toEqual(harbour);
  await goals.release();
  await stream.release();
});

test("one bot chosen twice: the first load's answers fill the panels when the second fails", async ({ page }) => {
  await drawn(page, () => open(page, QUIET));
  const users = await hold(page, `**/api/users?bot=${HARBOUR}`, true);
  await pill(page, HARBOUR).click();
  await users.asked;
  await page.route(`**/api/goals?bot=${HARBOUR}`, (route) => route.abort());
  await pill(page, HARBOUR).click();
  await drawn(page, users.release);
  await expect(page.locator("#usersCount")).toHaveText("1");
  await expect.poll(() => list(page)).toEqual(harbour);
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
