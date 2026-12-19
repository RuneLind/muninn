/**
 * A failed chat turn against the REAL test database and a scripted model
 * service: what the open tab shows, what a reload reads back, and what the
 * next turn sends to the model.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "../db/client.ts";
import { deleteThreadById, switchThread } from "../db/threads.ts";
import { countMessagesByRoleInWindow, getRecentMessages, getSimMessages } from "../db/messages.ts";
import { cleanupOldMessages } from "../db/chat-text-retention.ts";
import { registerDataRoutes } from "../dashboard/routes/data-routes.ts";
import { ChatState, chatState } from "./state.ts";
import { createChatRoutes } from "./routes.ts";
import { processChatMessage } from "./processor.ts";
import { processMessage } from "../core/message-processor.ts";
import { retryClock } from "../ai/connectors/openai-compat-retry.ts";
import { FAILURE_SENTENCES } from "../ai/failure-text.ts";
import { answerStep, startFakeUpstream, textChunk, type FakeUpstream, type UpstreamStep } from "../test/fake-openai-upstream.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import type { Platform } from "../types.ts";

// The local embedding model crashes Bun at exit and is not downloaded in CI;
// this mock is why the file runs in a process of its own.
mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupTestDb();

const USER = "kari";
const real = { ...retryClock };
const config = { profile: "nais", claudeModel: "m", claudeTimeoutMs: 20_000, knowledgeApiUrl: "http://127.0.0.1:1" } as unknown as Config;
/** What the provider says about itself, none of which a user may read. */
const PROVIDER_JSON = JSON.stringify({ error: { code: 429, message: "Quota exceeded for projects/secret-project", status: "RESOURCE_EXHAUSTED" } });

let upstream: FakeUpstream;
let bot: BotConfig;
beforeAll(() => {
  upstream = startFakeUpstream();
  bot = { name: "ivar", dir: "/nonexistent", persona: "Du er Ivar.", telegramAllowedUserIds: [], slackAllowedUserIds: [], connector: "openai-compat", baseUrl: upstream.baseUrl, model: "m", toolsDisabled: true } as BotConfig;
});
afterAll(() => upstream.stop());
beforeEach(() => {
  retryClock.sleep = async () => {};
});
afterEach(() => void Object.assign(retryClock, real));

/** One web turn; returns the conversation and the thread. */
async function webTurn(question: string, steps: UpstreamStep[]) {
  const thread = await switchThread(USER, "ivar", "arbeid");
  const conv = await chatState.findOrCreateBotConversation({ botName: "ivar", userId: USER });
  conv.messages = [];
  upstream.script(...steps);
  await processChatMessage(conv.id, question, bot, config, thread.id, undefined, undefined, true);
  return { conv, thread, live: conv.messages.map((m) => m.text) };
}

const listed = async (convId: string, threadId: string) => {
  const app = new Hono();
  app.route("/chat", createChatRoutes([bot], config, {}));
  const res = await app.request(`/chat/conversations/${convId}/messages?thread=${threadId}`);
  return ((await res.json()) as { messages: { sender: string; text: string; traceId: string | null }[] }).messages;
};

describe("a failed turn", () => {
  test("shows one sentence, and the same sentence after a reload, on every list", async () => {
    const { conv, thread, live } = await webTurn("Hva er status?", [{ status: 429, body: PROVIDER_JSON }]);
    const sentence = FAILURE_SENTENCES.busy.nb;
    expect(live).toHaveLength(2);
    expect(live[1]).toContain(sentence);

    const after = await listed(conv.id, thread.id);
    expect(after.map((m) => [m.sender, m.text])).toEqual([["user", "Hva er status?"], ["bot", live[1]!]]);
    expect(after[1]!.traceId).toBeNull();

    const restarted = new ChatState();
    await restarted.hydrateFromDb();
    const bubble = restarted.getConversations().find((c) => c.userId === USER)!.messages[1]!;
    expect(bubble).toMatchObject({ text: live[1]!, failure: true });

    const dashboard = new Hono();
    registerDataRoutes(dashboard);
    const { messages } = (await (await dashboard.request(`/api/messages/${USER}?bot=ivar&thread=${thread.id}`)).json()) as { messages: { text: string }[] };
    expect(messages.map((m) => m.text)).toEqual(["Hva er status?", sentence]);

    const stored = await getDb()`SELECT role, source, content, trace_id, platform FROM messages WHERE thread_id = ${thread.id} ORDER BY created_at`;
    expect(stored[1]).toMatchObject({ role: "assistant", source: "failure:busy", content: sentence, platform: "web" });
    expect(stored[1]!.trace_id).not.toBeNull();
    expect(JSON.stringify([live, after, messages, stored])).not.toMatch(/secret-project|RESOURCE_EXHAUSTED|Quota/);
  });

  test("a cut-off answer keeps its text above the sentence, live and after a reload", async () => {
    const { conv, thread, live } = await webTurn("Forklar", [{ chunks: [textChunk("Det er **to** grunner")], end: "cut" }]);
    expect(live[1]).toContain("<strong>to</strong> grunner");
    expect(live[1]).toContain(FAILURE_SENTENCES.interrupted.nb);
    expect((await listed(conv.id, thread.id))[1]!.text).toBe(live[1]!);
  });

  test("never reaches the next turn's prompt, the history reads or the autorespond count", async () => {
    const { thread } = await webTurn("Første spørsmål", [{ chunks: [textChunk("Halvt svar")], end: "cut" }]);
    await webTurn("Andre spørsmål", [answerStep("Helt svar")]);
    const sent = upstream.requests[0]!.rawBody;
    expect(sent).toContain("Første spørsmål");
    expect(sent).not.toContain("Halvt svar");
    expect(sent).not.toContain("Svaret ble avbrutt");

    for (const t of [thread.id, undefined]) {
      expect((await getRecentMessages(USER, 20, "ivar", t)).map((m) => m.text)).toEqual(["Første spørsmål", "Andre spørsmål", "Helt svar"]);
    }
    expect((await getRecentMessages(USER, 20)).map((m) => m.text)).not.toContain("Halvt svar");
    expect(await countMessagesByRoleInWindow(thread.id, "assistant", 1)).toBe(1);
  });

  test("stays out of the channel context a Slack conversation's next turn is given", async () => {
    const conv = chatState.createConversation({ type: "slack_channel", botName: "ivar", userId: USER, username: USER, channelName: "#x" });
    for (const step of [{ status: 429, body: PROVIDER_JSON }, answerStep("Svar")]) {
      upstream.script(step);
      await processChatMessage(conv.id, "Spørsmål i kanalen", bot, config, undefined, undefined, undefined, true);
    }
    expect(upstream.requests[0]!.rawBody).toContain("#x");
    expect(upstream.requests[0]!.rawBody).not.toContain(FAILURE_SENTENCES.busy.nb);
  });

  test("goes by age, like any message", async () => {
    await webTurn("Hei", [{ status: 400, body: "nei" }]);
    await getDb()`UPDATE messages SET created_at = now() - interval '91 days' WHERE source = 'failure:other'`;
    await cleanupOldMessages(90);
    expect((await getDb()`SELECT content FROM messages WHERE user_id = ${USER}`).map((r) => r.content)).toEqual(["Hei"]);
  });

  test("goes with its thread", async () => {
    const { thread } = await webTurn("Hei", [{ status: 400, body: "nei" }]);
    expect(await getSimMessages(USER, "ivar", "web", 50, thread.id)).toHaveLength(2);
    await deleteThreadById(thread.id);
    expect(await getDb()`SELECT 1 FROM messages WHERE user_id = ${USER}`).toHaveLength(0);
  });

  test("a failure after the answer was stored adds no second message", async () => {
    upstream.script(answerStep("Svaret"));
    const thread = await switchThread(USER, "ivar", "arbeid");
    const said: string[] = [];
    await processMessage({
      text: "Hei", userId: USER, username: USER, platform: "web", botConfig: bot, config, threadId: thread.id, skipExtractions: true,
      say: async (m) => {
        said.push(m);
        if (said.length === 1) throw new Error("socket gone at /Users/x");
      },
    });
    expect(said[1]).toContain(FAILURE_SENTENCES.other.nb);
    expect((await getSimMessages(USER, "ivar", "web", 50, thread.id)).map((m) => m.content)).toEqual(["Hei", "Svaret"]);
  });

  test.each<Platform>(["telegram", "slack_dm"])("%s: the kept text in the platform's format, then the sentence, and no provider text", async (platform) => {
    const said: string[] = [];
    const turn = (steps: UpstreamStep[]) => {
      upstream.script(...steps);
      return processMessage({
        text: "Hei", userId: USER, username: USER, platform, botConfig: bot, config: { ...config, profile: "default" }, skipExtractions: true,
        say: async (m) => void said.push(m),
      });
    };
    await turn([{ chunks: [textChunk("Det er **to** grunner")], end: "cut" }]);
    await turn([{ status: 429, body: PROVIDER_JSON }]);
    expect(said).toEqual([
      `Det er ${platform === "telegram" ? "<b>to</b>" : "*to*"} grunner\n\n${FAILURE_SENTENCES.interrupted.en}`,
      FAILURE_SENTENCES.busy.en,
    ]);
  });
});
