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
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** `ok`: an answer. `busy`: a 429 that asks for too long a wait to retry. `cut`: the connection breaks after some text.
 *  `rounds`: some text and a tool call, then `cut`. */
let mode: "ok" | "busy" | "cut" | "rounds" = "busy";
let answer = "The answer itself";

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
    if (mode === "ok") {
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: answer }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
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

  mkdirSync(path.join(botsRoot, BOT, "prompts"));
  writeFileSync(path.join(botsRoot, BOT, "prompts", "specDomain.md"), "Draft the domain spec");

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
  // The input opens before the thread's messages are read, so the count waits for that read and is the database's.
  const history = page.waitForResponse((r) => /\/chat\/conversations\/[^/]+\/messages\?/.test(r.url()) && r.url().includes(threadId) && r.ok());
  await page.goto(`${BASE}/chat?bot=${BOT}&user=${USER}&thread=${threadId}`);
  await expect(page.locator("#chatInput")).toBeEnabled();
  await history;
  const [row] = await sql!<{ n: number }[]>`SELECT count(*)::int AS n FROM messages WHERE thread_id = ${threadId} AND role = 'assistant'`;
  const before = row!.n;
  await expect(page.locator(".msg-bot")).toHaveCount(before);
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

test("a failed turn is no answer: no vote, no review, and nothing of it in a saved report or spec", async ({ page }) => {
  const busy = "The model service is busy right now.";
  const [thread] = await sql!<{ id: string }[]>`
    INSERT INTO threads (user_id, bot_name, name) VALUES (${USER}, ${BOT}, 'research') RETURNING id`;
  const research = "<!-- research:jira -->\n# TEST-1 A task";
  await sql!`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, source, created_at) VALUES
    (${USER}, ${BOT}, 'user', ${research}, 'web', ${thread!.id}, NULL, now() - interval '6 minutes'),
    (${USER}, ${BOT}, 'assistant', ${busy}, 'web', ${thread!.id}, 'failure:busy', now() - interval '5 minutes'),
    (${USER}, ${BOT}, 'assistant', 'The real analysis', 'web', ${thread!.id}, NULL, now() - interval '1 minute')`;
  await page.goto(`${BASE}/chat?bot=${BOT}&user=${USER}&thread=${thread!.id}`);
  const bubbles = page.locator(".msg-bot");
  await expect(bubbles).toHaveCount(2);
  await expect(bubbles.nth(1).locator(".msg-feedback")).toHaveCount(1);
  await expect(bubbles.nth(0).locator(".msg-feedback")).toHaveCount(0);

  const file = (kind: string) => readFileSync(path.join(botsRoot, BOT, kind, USER, "TEST-1.md"), "utf8");
  const saved = (kind: string) => page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes(`/chat/${kind}/`) && r.ok());
  const actions = page.locator(".research-actions");
  let save = saved("reports");
  await actions.getByText("Create Workplan").click();
  await save;
  expect(file("reports")).toMatch(/## Research Findings\n\nThe real analysis/);
  expect(file("reports")).not.toContain(busy);

  // Live: a spec that was never written opens no review gate; one that was does.
  mode = "busy";
  await actions.getByText("Generate Spec").click();
  await expect(bubbles).toHaveCount(3);
  await expect(bubbles.last()).toContainText(busy);
  await expect(actions.getByText("Generate Spec")).toBeVisible();
  await expect(page.getByText("Approve Spec")).toHaveCount(0);
  mode = "ok";
  await actions.getByText("Generate Spec").click();
  await expect(actions.getByText("Approve Spec")).toBeVisible();
  save = saved("specs");
  await actions.getByText("Approve Spec").click();
  await save;

  // Neither a later failed try nor the answer to the next question replaces the spec that was written.
  mode = "busy";
  await actions.getByText("Generate Spec").click();
  await expect(bubbles).toHaveCount(5);
  await expect(bubbles.last()).toContainText(busy);
  mode = "ok";
  answer = "It is still raining";
  await page.locator("#chatInput").fill("And the weather now?");
  await page.locator("#chatInput").press("Enter");
  await expect(bubbles).toHaveCount(6);
  await expect(bubbles.last()).toContainText(answer);
  save = saved("specs");
  await actions.getByText("Save Spec").click();
  await save;
  expect(file("specs")).toContain("The answer itself");
  expect(file("specs")).not.toMatch(/busy right now|still raining/);

  // A failed hand-off recommended no agent to confirm.
  mode = "busy";
  await actions.getByText("Start Building").click();
  await expect(bubbles).toHaveCount(7);
  await expect(actions.getByText("Start Building")).toBeVisible();
  await expect(page.getByText("Confirm Handoff")).toHaveCount(0);
});
