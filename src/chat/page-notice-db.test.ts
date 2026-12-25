/**
 * The line about what a turn stored (`chat-notice-ui.ts`) in the served /chat page
 * (`src/test/chat-page.ts`): it is no answer, and it stands below the message it is
 * about, once, also after a lost connection and a thread read.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { chatState } from "./state.ts";
import { renderChatPage } from "./views/page.ts";
import { BOT, USER, bot, conversation, cutOff, modelTurns, openThread, order, plainThread, setupChatPage, sleep, startTurn, until, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

const SAVED = "Schedule saved: <code>Ferns</code>.";
const LINE = "Schedule saved: Ferns.";
const notice = async (threadId: string, after: string, text = SAVED) => {
  chatState.publishNotice(await conversation(), text, threadId, after);
  await sleep(10);
};
const idOf = async (threadId: string, content: string) =>
  (await getDb()`SELECT id FROM messages WHERE thread_id = ${threadId} AND content = ${content}`)[0]!.id as string;
/** One finished turn, and its answer's id. */
async function answered(threadId: string, question: string, answer: string): Promise<string> {
  await (await startTurn("chat", threadId, question)).end(answer);
  await sleep(20);
  return idOf(threadId, answer);
}
const open = async (page: Page, threadId: string) => {
  const n = page.reads().length;
  page.pickThread(threadId);
  await until("the thread is read", () => page.reads().length > n && page.landed === page.reads().length);
  await sleep(20);
};

describe("a line while the next answer streams", () => {
  test("stands below its own answer, and leaves the bubble, the tools, the dots and the count alone", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const first = await answered(t.id, "One?", "First.");
    const next = await startTurn("chat", t.id, "Two?");
    chatState.publishToolStatus(await conversation(), "Searching", t.id, "search", "search", Object.keys(chatState.getConversation(await conversation())!.threadStatus![t.id]!)[0]);
    await next.delta("Half an ");
    const seen = () => ({ status: page.$("#chatStatus")!.textContent, tools: page.all(".tool-activity").length, half: page.$(".msg-streaming")?.textContent, count: page.$(`.thread-item[data-id="${t.id}"]`)!.textContent });
    const before = seen();
    expect(before.half).toContain("Half an");
    expect(before.tools).toBe(1);

    await notice(t.id, first);
    expect(seen()).toEqual(before);
    expect(order(page).slice(0, 4)).toEqual(["One?", "First.", LINE, "Two?"]);
    await next.end("answer");
    await sleep(20);
    expect(order(page).filter((l) => l !== "(tools)")).toEqual(["One?", "First.", LINE, "Two?", "Half an answer"]);
    expect(page.all(".chat-notice .msg-feedback").length).toBe(0);
  });

  test("comes before the answer's own figures, which still land on the answer", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    page.holdFrame = (e) => e.type === "response_meta";
    const first = await answered(t.id, "One?", "First.");
    await until("the figures are held", () => page.heldFrames.length === 1);
    await notice(t.id, first);
    expect(page.all(".msg-feedback").length).toBe(0);
    page.heldFrames[0]!();
    expect(page.all(".msg-bot .msg-feedback").length).toBe(1);
    expect(page.all(".chat-notice .msg-feedback").length).toBe(0);
    expect(order(page)).toEqual(["One?", "First.", LINE]);
  });

  test("opens no gate that waits for an answer, and leaves it open for that answer", async () => {
    const t = await plainThread("research");
    await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at) VALUES
      (${USER}, ${BOT}, 'user', ${"<!-- research:jira -->\n# TEST-1 A task"}, 'web', ${t.id}, now() - interval '2 minutes'),
      (${USER}, ${BOT}, 'assistant', 'The analysis.', 'web', ${t.id}, now() - interval '1 minute')`;
    (bot as { prompts?: Record<string, string> }).prompts = { specDomain: "Draft the domain spec" };
    const page = await openThread(t.id);
    const button = (text: string) => page.all(".research-actions button").find((b) => b.textContent!.includes(text)) as unknown as { onclick: () => void } | undefined;
    await until("the buttons", () => !!button("Generate Spec"));
    button("Generate Spec")!.onclick();
    await notice(t.id, await idOf(t.id, "The analysis."));
    await sleep(30);
    expect(page.all(".chat-notice").length).toBe(1);
    expect(!!button("Approve Spec")).toBe(false);
    await until("the spec is asked for", () => modelTurns.length === 1);
    modelTurns[0]!.say("The spec.");
    modelTurns[0]!.end();
    await until("the gate opens", () => !!button("Approve Spec"));
  });
});

describe("a line and a lost connection", () => {
  test("keeps its place among what was missed, once", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await notice(t.id, await answered(t.id, "One?", "First."));
    expect(order(page)).toEqual(["One?", "First.", LINE]);
    for (const [n, q, a] of [[1, "Two?", "Second."], [2, "Three?", "Third."]] as const) {
      const landed = page.landed;
      await cutOff(page, () => answered(t.id, q, a));
      await until(`catch-up ${n}`, () => page.landed > landed);
      await sleep(20);
    }
    expect(order(page)).toEqual(["One?", "First.", LINE, "Two?", "Second.", "Three?", "Third."]);
  });

  test("that comes before the read that brings its answer ends up below that answer", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    page.holdReads = true;
    let answer = "";
    await cutOff(page, async () => { answer = await answered(t.id, "One?", "First."); });
    await until("the catch-up is sent", () => page.heldReads.length === 1);
    await notice(t.id, answer);
    await notice(t.id, answer, "Second line.");
    expect(page.all(".chat-notice").length).toBe(2);
    page.heldReads[0]!();
    await until("the answer is drawn", () => order(page).includes("First."));
    expect(order(page)).toEqual(["One?", "First.", LINE, "Second line."]);
  });

  test("whose message the page does not have goes last, and stays there when the next comes", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await answered(t.id, "One?", "First.");
    await notice(t.id, crypto.randomUUID(), "Whose?");
    await notice(t.id, await answered(t.id, "Two?", "Second."));
    expect(order(page)).toEqual(["One?", "First.", "Whose?", "Two?", "Second.", LINE]);
  });
});

test("a thread that is opened again shows its lines in their place, and no other thread's", async () => {
  const [one, two] = [await plainThread("one"), await plainThread("two")];
  const page = await openThread(two.id);
  const a = await answered(one.id, "One?", "First.");
  await answered(one.id, "Two?", "Second.");
  await answered(two.id, "Other?", "Another.");
  await notice(one.id, a);
  await notice(one.id, await idOf(one.id, "Two?"), "About a question.");
  await notice(one.id, crypto.randomUUID(), "Its message is gone.");
  chatState.publishNotice("another conversation", SAVED, two.id, await idOf(two.id, "Another."));
  await notice(two.id, await idOf(two.id, "Another."), "Here.");
  expect(order(page)).toEqual(["Other?", "Another.", "Here."]);
  for (let i = 0; i < 2; i++) {
    await open(page, one.id);
    expect(order(page)).toEqual(["One?", "First.", LINE, "Two?", "About a question.", "Second."]);
    await open(page, two.id);
    expect(order(page)).toEqual(["Other?", "Another.", "Here."]);
  }
});

describe("the reader's place", () => {
  /** Gives the list a layout in a window of 300: every child is 100 high, a streaming answer 1000. */
  function layout(page: Page): HTMLElement {
    const list = page.$("#chatMessages")!;
    const rect = (top: number, height: number) => ({ top, height, bottom: top + height }) as DOMRect;
    const height = (el: Element) => (el.classList.contains("msg-streaming") ? 1000 : 100);
    const above = (el: Element) => { const all = [...list.children]; return all.slice(0, all.indexOf(el)).reduce((n, e) => n + height(e), 0); };
    let scrollTop = 0;
    const all = () => [...list.children].reduce((n, e) => n + height(e), 0);
    Object.defineProperties(list, {
      scrollHeight: { get: all }, clientHeight: { get: () => 300 },
      scrollTop: { get: () => scrollTop, set: (v: number) => { scrollTop = Math.max(0, Math.min(v, all() - 300)); } },
    });
    list.getBoundingClientRect = () => rect(0, 300);
    // A node that left the page has an empty box, as in a browser.
    const place = (el: Element) => { el.getBoundingClientRect = () => (el.parentElement === list ? rect(above(el) - scrollTop, height(el)) : rect(0, 0)); };
    [...list.children].forEach(place);
    const insert = list.insertBefore.bind(list);
    list.insertBefore = ((el: Element, at: Node | null) => { place(el); return insert(el, at); }) as typeof list.insertBefore;
    return list;
  }

  test("one inside a streaming answer stays there when a line lands above it, and when the answer is drawn anew", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const first = await answered(t.id, "One?", "First.");
    const next = await startTurn("chat", t.id, "Two?");
    await next.delta("Half an answer");
    const list = layout(page);
    const bubble = page.$(".msg-streaming")!;
    const inBubble = () => -bubble.getBoundingClientRect().top;
    list.scrollTop += bubble.getBoundingClientRect().top + 400;
    expect(inBubble()).toBe(400);
    await notice(t.id, first);
    expect(order(page).slice(0, 4)).toEqual(["One?", "First.", LINE, "Two?"]);
    expect(inBubble()).toBe(400);

    // The bubble goes, and nothing the reader saw is left to hold on to.
    list.scrollTop = 200;
    [...list.children].forEach((el) => { if (el !== bubble) el.getBoundingClientRect = () => ({ top: -100, height: 100, bottom: 0 }) as DOMRect; });
    await cutOff(page, () => next.end("."));
    await until("the answer is drawn", () => !bubble.isConnected);
    await sleep(20);
    expect(list.scrollTop).toBe(200);
  });

  test("one who has scrolled up keeps the line they are on; one at the end follows", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const first = await answered(t.id, "One?", "First.");
    for (const n of [2, 3]) await answered(t.id, `${n}?`, `Answer ${n}.`);
    const list = layout(page);
    const top = () => (list.children[list.scrollTop / 100] as HTMLElement).textContent!.trim();
    list.scrollTop = 200;
    expect(top()).toContain("2?");
    await notice(t.id, first);
    expect(order(page)[2]).toBe(LINE);
    expect(top()).toContain("2?");
    await notice(t.id, await idOf(t.id, "Answer 3."));
    expect(top()).toContain("2?");

    list.scrollTop = 10_000;
    await notice(t.id, await idOf(t.id, "Answer 3."), "Last.");
    expect(list.scrollTop + 300).toBe(list.scrollHeight);
  });

  // The line lands between "First." and "2?": what counts is whether any text of "First." is still seen.
  test.each([
    [0, 0, "2?"], [1, 0, "2?"], [16, 0, "2?"], [17, 0, "First."], [40, 0, "First."],
    [40, 50, "2?"], [66, 50, "2?"], [67, 50, "First."],
  ])("with %d px of an answer left under a progress card of %d px, %s stays where it is", async (left, card, stays) => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const first = await answered(t.id, "One?", "First.");
    for (const n of [2, 3]) await answered(t.id, `${n}?`, `Answer ${n}.`);
    const list = layout(page);
    page.$("#requestProgress")!.getBoundingClientRect = () => ({ top: 0, height: card, bottom: card }) as DOMRect;
    const at = () => [...list.children].find((el) => el.textContent!.includes(stays))!.getBoundingClientRect().top;
    list.scrollTop = 200 - left;
    const before = at();
    await notice(t.id, first);
    expect(order(page)[2]).toBe(LINE);
    expect(at()).toBe(before);
  });

  test("a long word in a line wraps", async () => {
    expect(await renderChatPage()).toMatch(/\.chat-notice \{[^}]*overflow-wrap: anywhere;/);
  });
});
