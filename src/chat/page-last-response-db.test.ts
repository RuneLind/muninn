/**
 * The inspector's card of the last response on the served /chat page
 * (`src/test/chat-page.ts`): whose numbers it shows when an answer about them
 * comes late, and when it links to a trace.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { switchThread } from "../db/threads.ts";
import { saveSpan } from "../db/traces.ts";
import { chatState } from "./state.ts";
import { processChatMessage } from "./processor.ts";
import type { Config } from "../config.ts";
import { BOT, BOT2, USER, bot, conversation, cutOff, modelTurns, newestTurn, openThread, plainThread, setupChatPage, sleep, startTurn, until, type Page, type PageOptions } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

describe("the inspector's card of the last response", () => {
  const shown = (page: Page) => page.$("#insContextUsage")!.textContent + page.$("#insLastResponse")!.textContent;
  const trace = (page: Page) => page.$("#insLastResponse a")?.getAttribute("href");
  const answered = async (threadId: string, tokens: number | null, minutesAgo: number) => {
    const traceId = crypto.randomUUID();
    await saveSpan({ id: crypto.randomUUID(), traceId, name: "web_text", kind: "root", startedAt: new Date() });
    const [row] = await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, input_tokens, output_tokens, trace_id, created_at)
      VALUES (${USER}, ${BOT}, 'assistant', 'An answer.', 'web', ${threadId}, ${tokens}, ${tokens}, ${traceId}, now() - make_interval(mins => ${minutesAgo})) RETURNING id`;
    return { traceId, messageId: row!.id as string };
  };
  /** Opens the thread, and keeps back what the server answered about its last response. */
  const openedSlowly = async (page: Page, threadId: string) => {
    page.holdAnswer = (c) => c.url.startsWith("/chat/context-usage/");
    page.pickThread(threadId);
    await until("the first answer is held", () => page.heldAnswers.length === 1);
    page.holdAnswer = null;
    return async () => { page.heldAnswers[0]!(); await sleep(20); };
  };
  const tell = async (threadId: string, tokens: number, answer: { traceId: string; messageId?: string }) =>
    chatState.publishResponseMeta(await conversation(), { threadId, inputTokens: tokens, outputTokens: tokens, durationMs: 1, costUsd: 0, model: "m", numTurns: 1, toolCalls: [{ name: "read_tide", displayName: "read_tide", durationMs: 1 }], ...answer });
  /** A thread whose last answer, of 111 tokens and with a tool, ended while the page was open. */
  const ended = async (opts: PageOptions = {}) => {
    const t = await plainThread();
    const answer = await answered(t.id, 111, 5);
    const page = await openThread(t.id, { users: [{ userId: USER, username: "Kari" }, { userId: "ola", username: "Ola" }], ...opts });
    await tell(t.id, 111, answer);
    await until("the turn's own", () => shown(page).includes("read_tide"));
    return { t, page, answer };
  };
  /** Both the «Window» line and the card are of the answer of 222 tokens, and nothing is of the one before it. */
  const showsNewer = async (page: Page, traceId: string) => {
    await until("the newer trace", () => trace(page) === `/traces#${traceId}`);
    expect(page.$("#insContextUsage")!.textContent).toContain("222");
    expect(page.$("#insLastResponse")!.textContent).toContain("222");
    expect(shown(page)).not.toMatch(/111|read_tide/);
  };

  for (const first of ["an empty", "a full"]) {
    test(`stays when ${first} answer from before the turn comes after a newer one, the thread left and opened again`, async () => {
      const [other, t] = [await plainThread("other"), await plainThread("slow")];
      if (first === "a full") await answered(t.id, 111, 5);
      const page = await openThread(other.id);
      const late = await openedSlowly(page, t.id);
      const answer = await answered(t.id, 222, 0), { traceId } = answer;
      await tell(t.id, 222, answer);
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
      await tell(t.id, 222, { traceId: "live-trace", messageId: crypto.randomUUID() });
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

  for (const how of ["the thread picked again", "a reconnect"]) {
    test(`is of an answer the page was told nothing of, after ${how}`, async () => {
      const { t, page } = await ended();
      const { traceId } = await answered(t.id, 222, 0);
      if (how === "a reconnect") await cutOff(page, async () => {});
      else page.pickThread(t.id);
      await showsNewer(page, traceId);
    });
  }

  test("is of an answer whose bubble is drawn and whose numbers were lost with the connection", async () => {
    const { t, page } = await ended();
    page.holdFrame = (e) => e.type === "response_meta";
    const turn = await startTurn("chat", t.id, "One?");
    await turn.end("Drawn.");
    await until("drawn", () => page.bubbles().includes("Drawn."));
    const traceId = crypto.randomUUID();
    await saveSpan({ id: crypto.randomUUID(), traceId, name: "web_text", kind: "root", startedAt: new Date() });
    await getDb()`UPDATE messages SET input_tokens = 222, output_tokens = 222, trace_id = ${traceId} WHERE thread_id = ${t.id} AND content = 'Drawn.'`;
    await cutOff(page, async () => {});
    await showsNewer(page, traceId);
  });

  for (const other of ["bot", "user"]) {
    test(`is of the turn that ended while another ${other} was selected, back again`, async () => {
      await switchThread(other === "bot" ? USER : "ola", other === "bot" ? BOT2 : BOT, "main");
      const { t, page } = await ended();
      const pick = (first: boolean) => other === "bot"
        ? (page.$(`.bot-pill[data-bot="${first ? BOT : BOT2}"]`) as unknown as { click: () => void }).click()
        : page.choose("#userSelector", first ? USER : "ola");
      pick(false);
      await until("the other one's", () => page.$("#inspectorContent")!.textContent!.includes(other === "bot" ? BOT2 : "Ola"));
      expect(shown(page)).toBe("");
      const answer = await answered(t.id, 222, 0);
      await tell(t.id, 222, answer);
      pick(true);
      await until("back", () => page.$(`.thread-item[data-id="${t.id}"]`) !== null);
      await showsNewer(page, answer.traceId);
    });
  }

  for (const [what, tokens] of [["nothing newer", undefined], ["only a newer row without tokens", null]] as const) {
    test(`keeps a live answer's tools when drawn again, with ${what} stored`, async () => {
      const { t, page } = await ended();
      if (tokens === null) await answered(t.id, null, 0);
      const own = shown(page);
      for (const again of [() => page.pickThread(t.id), () => cutOff(page, async () => {})]) {
        await again();
        await page.quiet();
        expect(shown(page)).toBe(own);
      }
    });
  }

  test("keeps a live answer when the server cannot say what is stored", async () => {
    let failing = false;
    const { t, page } = await ended({ answer: (c) => (failing && c.url.startsWith("/chat/context-usage/") ? Response.json({ inputTokens: 0, outputTokens: 0, contextWindow: null }) : undefined) });
    const own = shown(page);
    failing = true;
    page.pickThread(t.id);
    await page.quiet();
    expect(shown(page)).toBe(own);
  });

  test("a live answer goes with its thread: one with nothing stored shows nothing", async () => {
    const empty = await plainThread("empty");
    const { page } = await ended();
    page.pickThread(empty.id);
    await page.quiet();
    expect(shown(page)).toBe("");
  });

  test("a live answer that a newer one took over from does not come back", async () => {
    const { t, page } = await ended();
    const { traceId } = await answered(t.id, 222, 0);
    page.pickThread(t.id);
    await showsNewer(page, traceId);
    await openedSlowly(page, t.id);
    expect(shown(page)).toBe("");
  });

  test("a running turn's card stays when a newer answer is stored, and the «Window» line is of that one", async () => {
    const { t, page } = await ended();
    const turn = await startTurn("chat", t.id, "One?");
    chatState.publishToolStatus(await conversation(), "x", t.id, "read_harbour", "read_harbour", await newestTurn(t.id));
    await until("live", () => shown(page).includes("read_harbour"));
    await answered(t.id, 222, 0);
    await cutOff(page, async () => {});
    await until("the newer window", () => page.$("#insContextUsage")!.textContent!.includes("222"));
    expect(page.$("#insLastResponse")!.textContent).toContain("read_harbour");
    expect(shown(page)).not.toMatch(/111|read_tide/);
    await turn.end(".");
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
