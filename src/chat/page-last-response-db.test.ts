/**
 * The inspector's card of the last response on the served /chat page
 * (`src/test/chat-page.ts`): whose numbers it shows when an answer about them
 * comes late, and when it links to a trace.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { saveSpan } from "../db/traces.ts";
import { chatState } from "./state.ts";
import { processChatMessage } from "./processor.ts";
import type { Config } from "../config.ts";
import { BOT, USER, bot, conversation, modelTurns, openThread, plainThread, setupChatPage, sleep, until, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

describe("the inspector's card of the last response", () => {
  const shown = (page: Page) => page.$("#insContextUsage")!.textContent + page.$("#insLastResponse")!.textContent;
  const trace = (page: Page) => page.$("#insLastResponse a")?.getAttribute("href");
  const answered = async (threadId: string, tokens: number, minutesAgo: number) => {
    const traceId = crypto.randomUUID();
    await saveSpan({ id: crypto.randomUUID(), traceId, name: "web_text", kind: "root", startedAt: new Date() });
    await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, input_tokens, output_tokens, trace_id, created_at)
      VALUES (${USER}, ${BOT}, 'assistant', 'An answer.', 'web', ${threadId}, ${tokens}, ${tokens}, ${traceId}, now() - make_interval(mins => ${minutesAgo}))`;
    return traceId;
  };
  /** Opens the thread, and keeps back what the server answered about its last response. */
  const openedSlowly = async (page: Page, threadId: string) => {
    page.holdAnswer = (c) => c.url.startsWith("/chat/context-usage/");
    page.pickThread(threadId);
    await until("the first answer is held", () => page.heldAnswers.length === 1);
    page.holdAnswer = null;
    return async () => { page.heldAnswers[0]!(); await sleep(20); };
  };
  const tell = async (threadId: string, tokens: number, traceId: string) =>
    chatState.publishResponseMeta(await conversation(), { threadId, inputTokens: tokens, outputTokens: tokens, durationMs: 1, costUsd: 0, model: "m", numTurns: 1, traceId });

  for (const first of ["an empty", "a full"]) {
    test(`stays when ${first} answer from before the turn comes after a newer one, the thread left and opened again`, async () => {
      const [other, t] = [await plainThread("other"), await plainThread("slow")];
      if (first === "a full") await answered(t.id, 111, 5);
      const page = await openThread(other.id);
      const late = await openedSlowly(page, t.id);
      const traceId = await answered(t.id, 222, 0);
      await tell(t.id, 222, traceId);
      page.pickThread(other.id);
      page.pickThread(t.id);
      await until("the newer one", () => trace(page) === `/traces#${traceId}`);
      const newer = shown(page);
      expect(newer).toContain("222");
      await late();
      expect([shown(page), trace(page)]).toEqual([newer, `/traces#${traceId}`]);
    });

    test(`stays when ${first} answer from before the turn comes after the turn's end, with none asked for since`, async () => {
      const [other, t] = [await plainThread("other"), await plainThread("slow")];
      if (first === "a full") await answered(t.id, 111, 5);
      const page = await openThread(other.id);
      const late = await openedSlowly(page, t.id);
      const asked = page.calls.filter((c) => c.url.startsWith("/chat/context-usage/")).length;
      await tell(t.id, 222, "live-trace");
      await until("the turn's own", () => trace(page) === "/traces#live-trace");
      const own = shown(page);
      expect(own).toContain("222");
      await late();
      expect(page.calls.filter((c) => c.url.startsWith("/chat/context-usage/")).length).toBe(asked);
      expect([shown(page), trace(page)]).toEqual([own, "/traces#live-trace"]);
    });
  }

  test("does not come for a thread deleted meanwhile, with none left to open", async () => {
    const t = await plainThread("only");
    await answered(t.id, 111, 5);
    const page = await openThread(t.id);
    const late = await openedSlowly(page, t.id);
    (page.$(`[data-delete-id="${t.id}"]`) as unknown as { onclick: (e: unknown) => void }).onclick({ stopPropagation() {} });
    await until("deleted", () => page.all(".thread-item").length === 0);
    await late();
    expect(shown(page)).toBe("");
  });

  for (const tracingEnabled of [true, false]) {
    test(`links to a live answer's trace ${tracingEnabled ? "when there is one" : "not when tracing is off"}`, async () => {
      const t = await plainThread();
      const page = await openThread(t.id);
      const turn = processChatMessage(await conversation(), "One?", bot, { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000, knowledgeApiUrl: "http://127.0.0.1:1", tracingEnabled } as unknown as Config, t.id, undefined, undefined, true);
      await until("the model is asked", () => modelTurns.length === 1);
      modelTurns[0]!.say("Yes.");
      modelTurns[0]!.end();
      const { traceId } = (await turn)!;
      await until("the turn's own", () => shown(page).includes("Duration"));
      expect(trace(page)).toBe(tracingEnabled ? `/traces#${traceId}` : undefined);
    });
  }
});
