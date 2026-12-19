/**
 * A failed turn in a real browser: the bubble the open tab shows and the one a
 * reload renders say the same, and neither holds anything from the provider.
 * A unit test covers the two texts; only a browser shows that the streamed
 * text is replaced once, not lost or doubled.
 *
 * Boots its own muninn (the default profile, so the sentences are in
 * English) with a throwaway openai-compat bot whose model service is a
 * `node:http` server in this process.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`. Ports come from `e2e/ports.ts`.
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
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

const PORT = e2ePort("chat-turn-failure");
const BASE = `http://127.0.0.1:${PORT}`;
const BOT = "e2eturnfailure";
const USER = "e2e-turn-failure";

let muninn: ChildProcess | undefined;
let model: Server | undefined;
let botsRoot = "";
let sql: ReturnType<typeof postgres> | undefined;
let threadId = "";

/** `busy`: a 429 that asks for too long a wait to retry. `cut`: the connection breaks after some text.
 *  `rounds`: some text and a tool call, then `cut`. */
let mode: "busy" | "cut" | "rounds" = "busy";

async function clean(): Promise<void> {
  await sql!`DELETE FROM messages WHERE user_id = ${USER}`;
  await sql!`DELETE FROM threads WHERE user_id = ${USER}`;
  await sql!`DELETE FROM users WHERE id = ${USER}`;
}

test.beforeAll(async () => {
  model = createServer((req, res) => {
    req.resume();
    if (mode === "busy") {
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
      res.end(JSON.stringify({ error: { code: 429, message: "Quota exceeded for projects/secret-project", status: "RESOURCE_EXHAUSTED" } }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (mode === "rounds") {
      mode = "cut";
      const call = { index: 0, id: "c1", type: "function", function: { name: "lookup", arguments: "{}" } };
      const chunks = [{ delta: { content: "Let me look that up." } }, { delta: { tool_calls: [call] } }, { delta: {}, finish_reason: "tool_calls" }];
      res.end(chunks.map((c) => `data: ${JSON.stringify({ choices: [c] })}\n\n`).join("") + "data: [DONE]\n\n");
      return;
    }
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "There are **two** reasons" } }] })}\n\n`);
    setTimeout(() => res.socket?.destroy(), 300);
  });
  await new Promise<void>((resolve) => model!.listen(0, "127.0.0.1", resolve));

  botsRoot = mkdtempSync(path.join(tmpdir(), "muninn-e2e-turn-failure-"));
  mkdirSync(path.join(botsRoot, BOT), { recursive: true });
  writeFileSync(path.join(botsRoot, BOT, "CLAUDE.md"), "# e2e turn failure bot\n");
  writeFileSync(
    path.join(botsRoot, BOT, "config.json"),
    JSON.stringify({ connector: "openai-compat", model: "m", baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1` }),
  );

  sql = postgres(TEST_DB, { max: 2 });
  await clean();
  await sql`INSERT INTO users (id, username, display_name, platform) VALUES (${USER}, 'e2e-failure', 'E2E Turn Failure', 'web')`;
  const [thread] = await sql<{ id: string }[]>`
    INSERT INTO threads (user_id, bot_name, name) VALUES (${USER}, ${BOT}, 'failures') RETURNING id`;
  threadId = thread!.id;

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
});

test.afterAll(async () => {
  muninn?.kill("SIGTERM");
  model?.close();
  try {
    if (threadId) await clean();
  } finally {
    await sql?.end();
    if (botsRoot) rmSync(botsRoot, { recursive: true, force: true });
  }
});

/** Sends a question, reads the last bot bubble, reloads and reads it again. */
async function askAndReload(page: Page, question: string, sentence: string, check = async (): Promise<void> => {}): Promise<void> {
  await page.goto(`${BASE}/chat?bot=${BOT}&user=${USER}&thread=${threadId}`);
  await expect(page.locator("#chatInput")).toBeEnabled();
  const before = await page.locator(".msg-bot").count();
  await page.locator("#chatInput").fill(question);
  await page.locator("#chatInput").press("Enter");
  const last = page.locator(".msg-bot").last();
  await expect(last).toContainText(sentence, { timeout: 20_000 });
  await expect(page.locator(".msg-bot")).toHaveCount(before + 1);
  await expect(page.locator("body")).not.toContainText(/secret-project|RESOURCE_EXHAUSTED/);
  await check();

  await page.reload();
  await expect(page.locator(".msg-user").last()).toContainText(question);
  await expect(page.locator(".msg-bot")).toHaveCount(before + 1);
  await expect(page.locator(".msg-bot").last()).toContainText(sentence);
  await check();
  await expect(page.locator("body")).not.toContainText(/secret-project|RESOURCE_EXHAUSTED/);
}

test("a busy model service: one sentence, there after a reload", async ({ page }) => {
  mode = "busy";
  await askAndReload(page, "Are you there?", "The model service is busy right now. Wait a minute and try again.");
});

test("an answer cut off halfway keeps its text above the sentence, there after a reload", async ({ page }) => {
  mode = "cut";
  await askAndReload(page, "Why is that?", "The answer was cut off before it was finished.");
  await expect(page.locator(".msg-bot").last().locator("strong")).toHaveText("two");
});

test("text from before a tool call is kept too, once, in the open tab and after a reload", async ({ page }) => {
  mode = "rounds";
  await askAndReload(page, "Can you look it up?", "The answer was cut off before it was finished.", async () => {
    await expect(page.getByText("Let me look that up.")).toHaveCount(1);
    await expect(page.locator(".msg-bot").last()).toContainText(/Let me look that up\.\s*There are two reasons\s*The answer was cut off/);
  });
});
