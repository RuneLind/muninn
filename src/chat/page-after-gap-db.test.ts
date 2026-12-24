/**
 * What the served /chat page (`src/test/chat-page.ts`) shows round the messages
 * after a lost connection: the inspector's card, the typing dots and the
 * sidebar's count.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { chatState } from "./state.ts";
import { BOT, USER, conversation, cutOff, newestTurn, openThread, order, plainThread, setupChatPage, sleep, startTurn, until, wikiThread, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

const row = (threadId: string, role: string, content: string, minutesAgo: number, source: string | null = null) =>
  getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, source, created_at)
    VALUES (${USER}, ${BOT}, ${role}, ${content}, 'web', ${threadId}, ${source}, now() - make_interval(mins => ${minutesAgo})) RETURNING id`;
const caughtUp = async (page: Page, gap: () => Promise<unknown>) => {
  const n = page.landed;
  await cutOff(page, gap);
  await until("caught up", () => page.landed === n + 1);
  await sleep(20);
};

describe("the inspector's card after a catch-up", () => {
  const card = (page: Page) => page.$("#insLastResponse")!.textContent!;
  const answered = (threadId: string, tokens: number) => getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, input_tokens, output_tokens, model)
    VALUES (${USER}, ${BOT}, 'assistant', 'Before.', 'web', ${threadId}, 5, ${tokens}, 'm')`;
  const toolOf = async (threadId: string, name: string) => chatState.publishToolStatus(await conversation(), "x", threadId, name, name, await newestTurn(threadId));
  /** A catch-up, with the card before and after the stored numbers land. */
  const cards = async (page: Page, gap: () => Promise<unknown> = async () => {}) => {
    page.holdAnswer = (c) => c.url.startsWith("/chat/context-usage/");
    await caughtUp(page, gap);
    await until("the stored numbers are held", () => page.heldAnswers.length > 0);
    const before = card(page);
    page.holdAnswer = null;
    for (const give of page.heldAnswers.splice(0)) give();
    await sleep(20);
    return [before, card(page)] as const;
  };

  for (const stored of [true, false]) {
    test(`keeps the running turn's tools and tokens ${stored ? "over the stored numbers" : "when nothing is stored"}, and the turn's end replaces them`, async () => {
      const t = await plainThread();
      if (stored) await answered(t.id, 4321);
      const page = await openThread(t.id);
      const turn = await startTurn("chat", t.id, "One?");
      await toolOf(t.id, "read_tide");
      chatState.publishUsageProgress(await conversation(), { inputTokens: 5, outputTokens: 777 }, t.id, await newestTurn(t.id));
      await until("live", () => card(page).includes("777"));
      for (const shown of await cards(page)) {
        expect(shown).toContain("read_tide");
        expect(shown).toContain("777");
      }
      await turn.end(".");
      await until("the turn's own numbers", () => !/read_tide|777/.test(card(page)));
    });
  }

  test("shows nothing of another thread: not its running turn, and not its last response", async () => {
    const [busy, idle] = [await plainThread("busy"), await plainThread("idle")];
    await answered(idle.id, 4321);
    const page = await openThread(busy.id);
    const turn = await startTurn("chat", busy.id, "One?");
    await toolOf(busy.id, "read_tide");
    await until("live", () => card(page).includes("read_tide"));
    page.pickThread(idle.id);
    await until("the idle thread's", () => card(page).includes("4.3"));
    const own = card(page);
    expect(await cards(page)).toEqual(["", own]);
    page.pickThread(busy.id);
    await sleep(20);
    await turn.end(".");
    await getDb()`UPDATE messages SET input_tokens = 5, output_tokens = 999 WHERE thread_id = ${busy.id} AND role = 'assistant'`;
    chatState.publishResponseMeta(await conversation(), { threadId: busy.id, inputTokens: 5, outputTokens: 999, durationMs: 1, costUsd: 0, model: "m", numTurns: 1, toolCalls: [{ name: "read_tide", displayName: "read_tide", durationMs: 1 }] });
    await until("the busy thread's last response", () => card(page).includes("999"));
    const response = card(page);
    expect(response).toContain("read_tide"); // no row holds it
    expect(await cards(page)).toEqual([response, response]);
    page.pickThread(idle.id);
    await sleep(20);
    expect(await cards(page)).toEqual(["", own]);
  });

  test("shows the stored numbers of an answer missed in the gap, not the response before it", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    chatState.publishResponseMeta(await conversation(), { threadId: t.id, inputTokens: 5, outputTokens: 999, durationMs: 1, costUsd: 0, model: "m", numTurns: 1 });
    await until("live", () => card(page).includes("999"));
    expect(await cards(page, () => answered(t.id, 4321))).toEqual(["", expect.stringContaining("4.3k")]);
  });

  test("shows the turn heard of last, of two that run, and none that ended in the gap", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const one = await startTurn("chat", t.id, "One?");
    const q1 = await newestTurn(t.id);
    await toolOf(t.id, "read_tide");
    const two = await startTurn("chat", t.id, "Two?");
    await toolOf(t.id, "read_harbour");
    chatState.publishToolEnd(await conversation(), { name: "read_tide", displayName: "read_tide", tokensEstimate: 55 }, t.id, q1);
    await until("the first turn's", () => card(page).includes("read_tide"));
    for (const shown of await cards(page)) expect(shown).toContain("read_tide");
    for (const shown of await cards(page, () => one.end("."))) expect(shown).toContain("read_harbour");
    for (const shown of await cards(page, () => two.end("."))) expect(shown).not.toMatch(/read_/);
  });

  test("keeps the tools of a wiki thread's running turn, and not those of one that ended in the gap", async () => {
    const t = await wikiThread();
    const page = await openThread(t.id);
    const turn = await startTurn("wiki", t.id, "One?");
    const [{ id }] = await getDb()`SELECT id FROM messages WHERE thread_id = ${t.id} AND role = 'user'` as unknown as [{ id: string }];
    chatState.publishToolStatus(await conversation(), "x", t.id, "read_page", "read_page", id);
    await until("live", () => card(page).includes("read_page"));
    for (const shown of await cards(page)) expect(shown).toContain("read_page");
    for (const shown of await cards(page, () => turn.end("First."))) expect(shown).not.toContain("read_page");
  });
});

describe("the dots after a catch-up", () => {
  const last = (page: Page) => order(page).at(-1)!;

  for (const fails of [false, true]) {
    test(`do not come back under a text that is being written${fails ? ", also when the read fails" : ""}`, async () => {
      const t = await plainThread();
      let failing = false;
      const page = await openThread(t.id, { answer: (c) => (failing && c.method === "GET" && c.url.includes("/messages") ? new Response("no", { status: 502 }) : undefined) });
      const turn = await startTurn("chat", t.id, "One?");
      await until("dots", () => last(page) === "(dots)");
      await caughtUp(page, async () => { failing = fails; });
      expect(order(page)).toEqual(["One?", "(dots)"]);
      failing = false;
      await turn.delta("Half");
      expect(order(page)).toEqual(["One?", "~Half"]);
      await caughtUp(page, async () => { failing = fails; });
      expect(order(page)).toEqual(["One?", "~Half"]);
      expect(page.$("#chatStatus")!.textContent).toBe("Thinking...");
      failing = false;
      await turn.end(".");
    });
  }

  test("two turns, one writing and one thinking: they stay as the later of the two events left them", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const one = await startTurn("chat", t.id, "One?");
    await one.delta("Text of one");
    const two = await startTurn("chat", t.id, "Two?"); // asked last: dots
    await until("dots", () => last(page) === "(dots)");
    await caughtUp(page, async () => {});
    expect(order(page)).toEqual(["One?", "~Text of one", "Two?", "(dots)"]);
    await two.delta("Text of two"); // written last: none
    expect(last(page)).toBe("~Text of two");
    let three!: Awaited<ReturnType<typeof startTurn>>;
    await caughtUp(page, async () => { await two.end("."); three = await startTurn("chat", t.id, "Three?"); });
    expect(order(page)).toEqual(["One?", "~Text of one", "Two?", "Text of two.", "Three?", "(dots)"]);
    await one.end(".");
    await three.end(".");
  });

  test("two turns, both asked before the first one writes: no dots, until its answer is there", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const [one, two] = [await startTurn("chat", t.id, "One?"), await startTurn("chat", t.id, "Two?")];
    await one.delta("Text of one");
    const live = order(page);
    expect(live).toEqual(["One?", "~Text of one", "Two?"]);
    await caughtUp(page, async () => {});
    expect(order(page)).toEqual(live);
    // A message of another writer begins no turn.
    await caughtUp(page, () => row(t.id, "assistant", "Meanwhile.", 0, "watcher:tide"));
    expect(order(page).filter((x) => x === "(dots)")).toEqual([]);
    await caughtUp(page, () => one.end("."));
    expect(order(page)).toEqual(["One?", "Two?", "Meanwhile.", "Text of one.", "(dots)"]);
    await two.end(".");
  });

  test("a question missed in the gap whose text comes before the read: none", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    let turn!: Awaited<ReturnType<typeof startTurn>>;
    page.holdReads = true;
    await cutOff(page, async () => { turn = await startTurn("chat", t.id, "One?"); });
    await until("the read is held", () => page.heldReads.length === 1);
    await turn.delta("Half");
    page.heldReads[0]!();
    await until("the question", () => page.bubbles().includes("One?"));
    expect(order(page)).toEqual(["One?", "~Half"]);
    await turn.end(".");
  });
});

describe("the sidebar's count after a catch-up", () => {
  const rows = (threadId: string, n: number) => getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at)
    SELECT ${USER}, ${BOT}, 'assistant', 'Row', 'web', ${threadId}, clock_timestamp() + i * interval '1 microsecond' FROM generate_series(1, ${n}::int) i`;
  const count = (page: Page, threadId: string) => page.$(`.thread-item[data-id="${threadId}"] .count`)?.textContent;
  const lists = (page: Page) => page.calls.filter((c) => c.url === `/chat/threads/${USER}/${BOT}`).length;

  for (const [missed, shown] of [[199, "229 msgs"], [201, "231 msgs"], [400, "430 msgs"]] as const) {
    test(`is right when ${missed} were missed`, async () => {
      const t = await plainThread();
      await rows(t.id, 30);
      const page = await openThread(t.id);
      expect(count(page, t.id)).toBe("30 msgs");
      const n = lists(page);
      await caughtUp(page, () => rows(t.id, missed));
      await sleep(20);
      expect(count(page, t.id)).toBe(shown);
      expect(lists(page) - n).toBe(missed < 200 ? 0 : 1);
    });
  }

  test("counts a message once, whether its event or the read comes first", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    page.holdReads = true;
    page.drop();
    await until("the read is held", () => page.heldReads.length === 1);
    const turn = await startTurn("chat", t.id, "One?");
    await until("live", () => count(page, t.id) === "1 msgs");
    page.heldReads.shift()!();
    page.holdReads = false;
    await until("read", () => page.landed === page.reads().length);
    page.holdFrame = (e) => e.type === "message";
    await turn.end("First.");
    page.drop();
    await until("the read brings the answer", () => page.bubbles().includes("First."));
    expect(count(page, t.id)).toBe("2 msgs");
  });

  test("a message that comes while the server counts is counted too", async () => {
    const t = await plainThread();
    await rows(t.id, 30);
    const page = await openThread(t.id);
    page.holdAnswer = (c) => c.url === `/chat/threads/${USER}/${BOT}`;
    await cutOff(page, () => rows(t.id, 400));
    await until("the count is out", () => page.heldAnswers.length === 1);
    const [r] = await row(t.id, "assistant", "Now.", 0);
    chatState.appendBotMessage(await conversation(), "Now.", t.id, { messageId: r!.id });
    await until("live", () => page.bubbles().includes("Now."));
    page.holdAnswer = null;
    page.heldAnswers[0]!();
    await until("counted", () => count(page, t.id) === "431 msgs");
  });
});
