/**
 * A failed chat turn on `claude-cli`, against the real test database and a fake
 * `claude` on PATH that prints the events the real one sends. Most of these wait
 * out a time limit, so they are apart from `turn-failure-db.test.ts`.
 */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";
import { loggedOn } from "../test/logged.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "../db/client.ts";
import { switchThread } from "../db/threads.ts";
import { chatState } from "./state.ts";
import { processChatMessage } from "./processor.ts";
import { FAILURE_SENTENCES } from "../ai/failure-text.ts";
import { activityLog } from "../observability/activity-log.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";

// The local embedding model crashes Bun at exit and is not downloaded in CI;
// this mock is why the file runs in a process of its own.
mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupTestDb();

const USER = "kari";
const config = { profile: "nais", claudeModel: "m", claudeTimeoutMs: 20_000, knowledgeApiUrl: "http://127.0.0.1:1" } as unknown as Config;
const bot = { name: "ivar", dir: "/nonexistent", persona: "Du er Ivar.", telegramAllowedUserIds: [], slackAllowedUserIds: [], model: "m" } as unknown as BotConfig;
const profile = process.env.MUNINN_PROFILE;
beforeEach(() => void (process.env.MUNINN_PROFILE = "nais"));
afterAll(() => {
  if (profile === undefined) delete process.env.MUNINN_PROFILE;
  else process.env.MUNINN_PROFILE = profile;
});
const stored = async (threadId: string) =>
  (await getDb()`SELECT source, content FROM messages WHERE thread_id = ${threadId} AND role = 'assistant' ORDER BY created_at`).map((r) => ({ ...r }));

const delta = (text: string) => ({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
const toolUse = { type: "assistant", message: { model: "m", content: [{ type: "text", text: "Første del." }, { type: "tool_use", id: "t1", name: "Read", input: {} }] } };
const path = process.env.PATH;
afterEach(() => void (process.env.PATH = path));

/** One web turn with a `claude` that prints `lines` and then runs `after`. */
async function cliTurn(lines: object[], after: string, timeoutMs: number) {
  const dir = testTempDirSync(join(tmpdir(), "fake-claude-"));
  writeFileSync(join(dir, "out.ndjson"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  writeFileSync(join(dir, "claude"), `#!/bin/sh\ncat '${dir}/out.ndjson'\n${after}\n`, { mode: 0o755 });
  process.env.PATH = `${dir}:${path}`;
  const thread = await switchThread(USER, "ivar", "cli");
  const conv = await chatState.findOrCreateBotConversation({ botName: "ivar", userId: USER });
  conv.messages = [];
  await processChatMessage(conv.id, "Forklar", { ...bot, dir, connector: "claude-cli", timeoutMs }, config, thread.id, undefined, undefined, true);
  rmSync(dir, { recursive: true, force: true });
  return { live: conv.messages.map((m) => m.text), stored: await stored(thread.id) };
}

test("a turn that runs out of time keeps the text shown", async () => {
  const r = await cliTurn([delta("Første "), delta("del."), toolUse, delta("Andre **del**")], "exec sleep 5", 1_500);
  expect(r.stored).toEqual([{ source: "failure:timeout", content: `Første del.\n\nAndre **del**\n\n${FAILURE_SENTENCES.timeout.nb}` }]);
  expect(r.live[1]).toContain("<strong>del</strong>");
  expect(activityLog.getRecent(1)[0]!.text).toBe("Claude timed out after 1500ms");
});

test("a message sent again after a break is kept once", async () => {
  const start = { type: "stream_event", event: { type: "message_start", message: {} } };
  const abandoned = { type: "stream_event", event: { type: "message_stop" }, abandoned_blocks: { from_block_index: 0 } };
  const r = await cliTurn([start, delta("Halvt "), abandoned, start, delta("Halvt svar")], "exec sleep 5", 1_500);
  expect(r.stored[0]!.content).toBe(`Halvt svar\n\n${FAILURE_SENTENCES.timeout.nb}`);
});

/** The events of CLI 2.1.353 when a stream breaks and it asks once more without streaming. */
test("a message that came whole, without a stream, replaces its own half and no earlier round", async () => {
  const se = (event: object, over: object = {}) => ({ type: "stream_event", parent_tool_use_id: null, event, ...over });
  const start = (id: string) => se({ type: "message_start", message: { id } });
  const broke = se({ type: "message_stop" }, { abandoned_blocks: { from_block_index: 0 } });
  const whole = (id: string, ...content: object[]) => ({ type: "assistant", parent_tool_use_id: null, message: { id, model: "m", content } });
  const read = (id: string) => ({ type: "tool_use", id, name: "Read", input: {} });
  const error = { type: "assistant", parent_tool_use_id: null, error: "server_error", message: { id: "e", model: "<synthetic>", content: [{ type: "text", text: "API Error: Connection lost" }] } };
  const r = await cliTurn([
    start("m1"), delta("Første ha"), broke, start("m2"), delta("Første ha"), broke,
    whole("w1", { type: "text", text: "Første hele." }), whole("w1", read("t1")),
    start("m3"), delta("Halvt"), broke, whole("w2", read("t2")),
    start("m4"), delta("Siste ha"), broke, error,
  ], "exec sleep 5", 1_500);
  expect(r.stored[0]!.content).toBe(`Første hele.\n\nSiste ha\n\n${FAILURE_SENTENCES.timeout.nb}`);
});

const begins = { type: "stream_event", event: { type: "message_start", message: {} } };
const subagentTool = { type: "assistant", parent_tool_use_id: "a", message: { model: "m", content: [{ type: "tool_use", id: "s", name: "Read", input: {} }] } };
const whole = { type: "assistant", message: { model: "m", content: [{ type: "text", text: "Svaret er fire." }] } };
test.each([
  ["its whole block", [delta("er fire."), whole], "Svaret er fire."],
  ["a break and a new try", [delta("er"), begins, delta("Svaret er fi")], "Svaret er fi"],
])("a subagent's tool call beside the answer, before %s, keeps the answer once", async (_, then, kept) => {
  const r = await cliTurn([begins, delta("Svaret "), subagentTool, ...then], "exec sleep 5", 1_000);
  expect(r.stored[0]!.content).toBe(`${kept}\n\n${FAILURE_SENTENCES.timeout.nb}`);
});

const reported = { type: "result", is_error: true, api_error_status: 400, result: `API Error: 400 {"error":{"message":"prompt is too long: Forklar"}}` };
test.each<["nais" | "default", string, object[], string, string | RegExp]>([
  ["nais", "a reported error", [{ type: "assistant", error: "invalid_request", message: { content: [] } }, reported], "exit 1", /^claude-cli call failed: ModelCallError 400 invalid_request src\/ai\/stream-parser\.ts:\d+$/],
  ["nais", "what it wrote before it died", [], "echo 'prompt is too long: Forklar' >&2; exit 1", /^claude-cli call failed: Error src\/ai\/executor\.ts:\d+$/],
  ["default", "a reported error", [reported], "exit 1", `Claude error: ${reported.result}`],
])("on %s, %s is logged without the prompt on nais and as it came elsewhere, and its kind is kept", async (profile, _, lines, after, error) => {
  let r!: Awaited<ReturnType<typeof cliTurn>>;
  const log = await loggedOn(profile, async () => void (r = await cliTurn(lines, after, 10_000)));
  expect(log).toContain("Request failed after");
  expect(log.includes("Forklar")).toBe(profile === "default");
  expect(r.stored).toEqual([{ source: "failure:too_long", content: FAILURE_SENTENCES.too_long.nb }]);
  expect(activityLog.getRecent(1)[0]!.text).toMatch(error);
});

test("a bug in the connector: on nais the log and the trace say its class and place, and the line leads to the trace", async () => {
  let r!: Awaited<ReturnType<typeof cliTurn>>;
  const log = await loggedOn("nais", async () => void (r = await cliTurn([{ said: "Forklar", modelUsage: { a: null, b: null } }], "exit 0", 10_000)));
  const [, traceId, said] = log.match(/kind: other, trace: ([\w-]+)\)\n  Error: (.*)\n/) ?? [];
  expect(said).toMatch(/^claude-cli call failed: TypeError src\/ai\/result-parser\.ts:\d+$/);
  expect(log).not.toMatch(/Forklar|undefined is not/);
  let error: string | undefined;
  for (let i = 0; i < 100 && !error; i++) {
    await Bun.sleep(20);
    error = (await getDb()`SELECT attributes->>'error' AS error FROM traces WHERE trace_id = ${traceId!} AND parent_id IS NULL`)[0]?.error;
  }
  expect(error).toBe(said!);
  expect(r.stored).toEqual([{ source: "failure:other", content: FAILURE_SENTENCES.other.nb }]);
});

test("a turn that hits the usage limit keeps the text, and the sentence has the reset time", async () => {
  const r = await cliTurn([delta("Første del."), toolUse, { type: "result", is_error: true, api_error_status: 429, result: "You've hit your limit · resets 3pm (Europe/Oslo)" }], "exit 1", 10_000);
  expect(r.stored).toEqual([{ source: "failure:limit", content: "Første del.\n\nBruksgrensen for modelltjenesten er nådd. Den nullstilles kl. 15.00. Det hjelper ikke å prøve igjen før den nullstilles eller heves." }]);
});
