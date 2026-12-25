/**
 * What a turn on `claude-cli` tells the open tabs, and that it tells them nothing
 * once it is over. The fake `claude` ignores SIGTERM and writes on after the limit.
 *
 * Its own process: it mocks the embedding module.
 */
import { expect, mock, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { switchThread } from "../db/threads.ts";
import { chatState, type ChatEvent } from "./state.ts";
import { processChatMessage } from "./processor.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupTestDb();

const config = { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000, knowledgeApiUrl: "http://127.0.0.1:1" } as unknown as Config;
const bot = { name: "ivar", persona: "You are Ivar.", telegramAllowedUserIds: [], slackAllowedUserIds: [], model: "m", connector: "claude-cli", timeoutMs: 1_000 } as unknown as BotConfig;
const delta = (text: string) => ({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
const lines = (...events: object[]) => events.map((e) => `echo '${JSON.stringify(e)}'`).join("\n");

test("every event of a turn names it, and a claude that writes on after the limit adds nothing", async () => {
  const dir = testTempDirSync(join(tmpdir(), "fake-claude-"));
  const path = process.env.PATH;
  const events: ChatEvent[] = [];
  const stop = chatState.subscribe((e) => events.push(e));
  const tools = { type: "assistant", message: { model: "m", usage: { input_tokens: 1, output_tokens: 2 }, content: [{ type: "tool_use", id: "i", name: "report_intent", input: { intent: "Look around" } }, { type: "tool_use", id: "t", name: "Read", input: { file_path: "a" } }] } };
  const result = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "text" }] } };
  try {
    writeFileSync(join(dir, "claude"), `#!/bin/sh\ntrap '' TERM\n${lines(delta("First "), tools, result)}\nsleep 2\n${lines(delta("Late."), tools, result)}\n`, { mode: 0o755 });
    process.env.PATH = `${dir}:${path}`;
    const thread = await switchThread("kari", "ivar", "cli");
    const conv = await chatState.findOrCreateBotConversation({ botName: "ivar", userId: "kari" });
    await processChatMessage(conv.id, "Go on", { ...bot, dir }, config, thread.id, undefined, undefined, true);
    const turn = conv.messages[0]!.id;
    const ofTurn = events.filter((e) => !["conversation_created", "message"].includes(e.type)) as { type: string; turnId?: string }[];
    expect([...new Set(ofTurn.map((e) => e.type))].sort()).toEqual(["intent", "status", "stream_clear", "text_delta", "tool_end", "tool_status", "usage_progress"]);
    expect(ofTurn.filter((e) => e.turnId !== turn)).toEqual([]);
    const ended = events.length;
    await Bun.sleep(1_800);
    expect(events.slice(ended)).toEqual([]);
    expect(conv.threadStatus).toEqual({});
  } finally {
    stop();
    process.env.PATH = path;
  }
});
