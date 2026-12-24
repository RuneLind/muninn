/**
 * /chat in a real browser over a connection that is really cut. The page reaches
 * its server through a TCP proxy in this process; `cut()` destroys every open
 * connection and refuses new ones, so the browser sees what a lost network or a
 * closed laptop gives it, and reconnects by its own backoff.
 *
 * What a unit test cannot show: that the browser's own socket, scroll position
 * and running stream end up right. `src/chat/page-catch-up-db.test.ts` has every
 * order in which a read and a live message can cross.
 *
 * Boots its own muninn with a throwaway openai-compat bot whose model service is
 * a `node:http` server in this process. No model is called.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`. Ports come from `e2e/ports.ts`.
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("chat-catch-up");
const BOT = "e2ecatchup";
const USER = "e2e-catch-up";

let muninn: ChildProcess | undefined;
let model: Server | undefined;
let proxy: net.Server | undefined;
let base = "";
let botsRoot = "";
let sql: ReturnType<typeof postgres> | undefined;

/** The model's open answers, oldest first; the test writes and ends them. */
let answers: ServerResponse[] = [];
const sse = (res: ServerResponse, choice: unknown) => res.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);

const live = new Set<net.Socket>();
let down = false;
/** While set, a sent message reaches the server and nothing comes back: from then
 *  on the browser gets no byte, and the server's answer cuts every connection. */
let losePosts = false;
let mute = false;
function cut(): void {
  down = true;
  for (const s of live) s.destroy();
}

async function clean(): Promise<void> {
  await sql!`DELETE FROM messages WHERE user_id = ${USER}`;
  await sql!`DELETE FROM threads WHERE user_id = ${USER}`;
  await sql!`DELETE FROM users WHERE id = ${USER}`;
}

test.beforeAll(async () => {
  model = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    answers.push(res);
  });
  await new Promise<void>((resolve) => model!.listen(0, "127.0.0.1", resolve));
  proxy = net.createServer((client) => {
    if (down) return void client.destroy();
    const server = net.connect(PORT, "127.0.0.1");
    for (const [a, b] of [[client, server], [server, client]] as const) {
      live.add(a);
      a.on("error", () => {});
      a.on("close", () => { live.delete(a); b.destroy(); });
      a.on("data", (d) => {
        if (a === client && losePosts && /^POST \S+\/messages /.test(d.toString())) {
          mute = true;
          server.once("data", cut);
        }
        if (a === client || !mute) b.write(d);
      });
    }
  });
  await new Promise<void>((resolve) => proxy!.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;

  botsRoot = mkdtempSync(path.join(tmpdir(), "muninn-e2e-catch-up-"));
  mkdirSync(path.join(botsRoot, BOT), { recursive: true });
  writeFileSync(path.join(botsRoot, BOT, "CLAUDE.md"), "# e2e catch-up bot\n");
  writeFileSync(
    path.join(botsRoot, BOT, "config.json"),
    JSON.stringify({ connector: "openai-compat", model: "m", baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1` }),
  );
  sql = postgres(TEST_DB, { max: 2 });
  await clean();
  await sql`INSERT INTO users (id, username, display_name, platform) VALUES (${USER}, 'e2e-catch-up', 'E2E Catch Up', 'web')`;

  await assertPortFree(PORT);
  muninn = spawn("bun", ["run", "src/index.ts"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: { ...process.env, ...e2eEnv(), DATABASE_URL: TEST_DB, DASHBOARD_PORT: String(PORT), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false", MUNINN_BOTS_DIR: botsRoot },
    stdio: "ignore",
  });
  await waitForOwnServer(muninn, `http://127.0.0.1:${PORT}/api/live`);
});

test.afterAll(async () => {
  for (const a of answers) a.destroy();
  cut();
  proxy?.close();
  muninn?.kill("SIGTERM");
  model?.close();
  try {
    if (sql) await clean();
  } finally {
    await sql?.end();
    if (botsRoot) rmSync(botsRoot, { recursive: true, force: true });
  }
});

test.beforeEach(() => {
  down = false;
  losePosts = mute = false;
  answers = [];
});

async function openThread(page: Page, name: string, rows = 0): Promise<string> {
  const [thread] = await sql!<{ id: string }[]>`INSERT INTO threads (user_id, bot_name, name) VALUES (${USER}, ${BOT}, ${name}) RETURNING id`;
  for (let i = 0; i < rows; i++) {
    await sql!`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at)
      VALUES (${USER}, ${BOT}, ${i % 2 ? "assistant" : "user"}, ${`Row ${i}. ${"Some words to fill a line. ".repeat(12)}`}, 'web', ${thread!.id}, now() - make_interval(mins => ${rows - i}))`;
  }
  const read = page.waitForResponse((r) => r.url().includes(`/messages?thread=${thread!.id}`) && r.ok());
  await page.goto(`${base}/chat?bot=${BOT}&user=${USER}&thread=${thread!.id}`);
  await expect(page.locator("#chatInput")).toBeEnabled();
  await read;
  await expect(page.locator("#chatMessages .msg")).toHaveCount(rows);
  return thread!.id;
}

async function ask(page: Page, question: string): Promise<ServerResponse> {
  const n = answers.length;
  await page.locator("#chatInput").fill(question);
  await page.locator("#chatInput").press("Enter");
  await expect.poll(() => answers.length).toBe(n + 1);
  return answers[n]!;
}

/** Ends the turn and waits until its answer is stored. */
async function finish(threadId: string, res: ServerResponse, text: string): Promise<void> {
  sse(res, { delta: { content: text }, finish_reason: "stop" });
  res.end("data: [DONE]\n\n");
  await expect.poll(async () => (await sql!`SELECT 1 FROM messages WHERE thread_id = ${threadId} AND content LIKE ${`%${text}`}`).length).toBe(1);
}

test("the connection is cut during a turn and the turn ends: after the reconnect the answer is there once, with no Thinking", async ({ page }) => {
  const thread = await openThread(page, "cut");
  const turn = await ask(page, "When does the harbour open?");
  sse(turn, { delta: { content: "The harbour " } });
  await expect(page.locator(".msg-streaming")).toContainText("The harbour");
  await page.locator("#chatInput").fill("half a thought");
  cut();
  await finish(thread, turn, "opens at six.");
  await expect(page.locator(".msg-streaming")).toHaveCount(1);
  down = false;

  await expect(page.locator(".msg-bot")).toHaveText(/The harbour opens at six\./, { timeout: 20_000 });
  await expect(page.locator(".msg-user")).toHaveCount(1);
  await expect(page.locator(".typing-indicator, .msg-streaming")).toHaveCount(0);
  await expect(page.locator("#chatStatus")).toHaveText("");
  await expect(page.locator("#chatInput")).toHaveValue("half a thought");
  await expect(page.locator(".msg-bot .msg-feedback")).toHaveCount(1);

  // And the connection is live again: the next answer comes over it, once.
  await finish(thread, await ask(page, "And when does it close?"), "It closes at ten.");
  await expect(page.locator(".msg-bot").last()).toContainText("It closes at ten.");
  await expect(page.locator(".msg")).toHaveCount(4);
});

test("a reader who has scrolled up keeps their line, also when a message lands above it; one at the end follows", async ({ page }) => {
  const thread = await openThread(page, "scrolled", 20);
  const turn = await ask(page, "Long one?");
  const list = page.locator("#chatMessages");
  const row = page.locator(".msg", { hasText: "Row 10." });
  // By the wheel: a reader's own scroll is what the browser anchors on.
  await list.hover();
  await page.mouse.wheel(0, (await row.boundingBox())!.y - (await list.boundingBox())!.y - 40);
  await expect(row).toBeInViewport();
  await page.waitForTimeout(300);
  const at = async () => Math.round((await row.boundingBox())!.y);
  const before = await at();
  const heightBefore = await list.evaluate((el) => el.scrollHeight);

  cut();
  await finish(thread, turn, "A long answer.");
  await sql!`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at)
    VALUES (${USER}, ${BOT}, 'assistant', ${`Above. ${"More words to fill a line. ".repeat(40)}`}, 'web', ${thread}, now() - make_interval(mins => 18, secs => 30))`;
  down = false;
  await expect(page.locator(".msg")).toHaveCount(23, { timeout: 20_000 });
  await page.waitForTimeout(300);
  expect(await list.evaluate((el) => el.scrollHeight)).toBeGreaterThan(heightBefore + 100);
  expect(Math.abs((await at()) - before)).toBeLessThanOrEqual(1);

  await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const second = await ask(page, "One more?");
  cut();
  await finish(thread, second, "The last answer.");
  down = false;
  await expect(page.locator(".msg-bot").last()).toContainText("The last answer.", { timeout: 20_000 });
  expect(await list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(5);
});

test("a message whose answer is lost with the connection: it may not have been sent, and after the reconnect it is out of the box and ran once", async ({ page }) => {
  const thread = await openThread(page, "lost");
  const input = page.locator("#chatInput");
  const notice = page.locator("#chatRefusal");
  losePosts = true;
  await input.fill("Book the harbour");
  await input.press("Enter");
  await expect(input).toHaveValue("Book the harbour");
  await expect(notice).toContainText("may not have been sent");
  await expect.poll(() => answers.length).toBe(1);
  await finish(thread, answers[0]!, "Booked.");
  losePosts = mute = false;
  down = false;
  await expect(page.locator(".msg-bot")).toHaveText(/Booked\./, { timeout: 20_000 });
  await expect(input).toHaveValue("");
  await expect(notice).toBeHidden();
  await expect(page.locator(".msg")).toHaveCount(2);
  expect(answers.length).toBe(1);
});
