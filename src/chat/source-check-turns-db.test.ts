/**
 * The turns that are not a person's own message, and a bot without the setting
 * (`src/test/checked-chat.ts`).
 *
 * Its own process: it mocks the embedding module.
 */
import { expect, mock, spyOn, test } from "bun:test";
import * as checksDb from "../db/answer-source-checks.ts";
import { setBotDefaultUser } from "../db/chat-preferences.ts";
import { getDb } from "../db/client.ts";
import { birthDevRun, insertHandoff, updateDevRun } from "../db/dev-runs.ts";
import { getOrCreatePeerThread } from "../db/threads.ts";
import { shortRunId } from "../hivemind/mcp-server.ts";
import { HivemindRouter } from "../hivemind/router.ts";
import { ANSWERS } from "../test/bot-answers.ts";
import { BOT, bot, conversation, openThread, plainThread, sleep, until, USER, type Page } from "../test/chat-page.ts";
import { answerRows, ask, chatApp, checks, checksOver, config, ended, events, model, notes, read, rows, SETTING, setupCheckedChat, signs, states } from "../test/checked-chat.ts";
import { LOANS, LOANS_MARKS, ROOMS } from "../test/library-wiki.ts";
import { formatAnswerHtml } from "../web/answer-html.ts";
import { processChatMessage } from "./processor.ts";
import { chatState } from "./state.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupCheckedChat();

/** Runs the turn that `peer` starts, through the router's own code and the real pipeline. */
async function hivemindTurn(peer: string, text: string): Promise<void> {
  bot.hivemind = { enabled: true, namespaces: ["private"], autoRespondPeers: ["harbour"], devLoop: { autoOrchestrate: true, autoReengageOnRed: true } };
  const router = new HivemindRouter(chatState, {
    getBotConfig: () => bot, getClient: () => null, config,
  });
  await router.route(BOT, { fromId: `${peer}-id`, fromSummary: peer, fromCwd: `/work/${peer}`, text, sentAt: new Date().toISOString(), namespace: "private" });
  await router.pendingAutorespond;
  await router.pendingHandoffInterpret;
  await router.pendingAdvanceRun;
}
/** A development run on `threadId` that waits for its last peer. */
async function devRun(threadId: string, handoffs: [peerName: string, role: "build" | "test" | "orchestrate", status: "done" | "sent"][], status?: "verifying"): Promise<string> {
  const run = await birthDevRun({ botName: BOT, userId: USER, issueKey: "LIB-1", threadId });
  await updateDevRun(run.id, { specPath: "specs/LIB-1.md", ...(status ? { status } : {}) });
  for (const [peerName, role, state] of handoffs) await insertHandoff({ runId: run.id, peerName, role, status: state });
  return shortRunId(run.id);
}
const HIVEMIND_TURNS: [what: string, start: (threadId: string) => Promise<void>][] = [
  ["a reply to a peer", () => hivemindTurn("harbour", LOANS.question)],
  ["the turn that starts the end-to-end test by itself", async (threadId) => {
    const run = await devRun(threadId, [["builder", "build", "done"], ["tester", "test", "sent"]]);
    await hivemindTurn("tester", `done\n<!-- status: done run:${run} -->`);
  }],
  ["the turn that starts the build again by itself", async (threadId) => {
    const run = await devRun(threadId, [["builder", "build", "done"], ["tester", "test", "done"], ["runner", "orchestrate", "sent"]], "verifying");
    await hivemindTurn("runner", `failed\n<!-- e2e: red run:${run} -->`);
  }],
];
const OWN_TURNS: typeof HIVEMIND_TURNS = [
  ["a button's prompt", (threadId) => ask(`<!-- prompt:deep -->${LOANS.question}`, threadId)],
  ["a machine's prompt", (threadId) => ask(`<!-- research:jira -->${LOANS.question}`, threadId)],
  ["a turn with an instruction of its own", async (threadId) => {
    await processChatMessage(await conversation(), LOANS.question, bot, config,
      threadId, undefined, undefined, true, { turnInstruction: "Write a draft." });
  }],
];

/** What the page has of its one answer. */
const drawn = (page: Page) => page.all("#chatMessages .msg-bot").map((m) => [m.querySelector(".msg-body")!.innerHTML, m.querySelector(".msg-source-note")?.outerHTML]);

test.each([...HIVEMIND_TURNS, ...OWN_TURNS])("%s: the server says that it is not checked, and a reload changes nothing", async (_what, start) => {
  model.rules = [{ ...LOANS, question: "" }];
  await setBotDefaultUser(BOT, USER);
  const thread = await getOrCreatePeerThread(USER, BOT, "private/harbour");
  const page = await openThread(thread.id);
  page.holdFrame = (e) => e.type === "source_check";
  const conv = await conversation();
  await start(thread.id);
  await until("the server has said it", () => states().length > 0 && page.heldFrames.length > 0);
  await until("the turn is over", () => Object.keys(chatState.getConversations().find((c) => c.botName === BOT)?.threadStatus ?? {}).length === 0);
  await sleep(30);
  // The page does not guess it.
  expect([page.all(".msg-bot").length, notes(page).length]).toEqual([1, 0]);
  page.heldFrames.shift()!();

  expect(notes(page)).toEqual(["none"]);
  expect(signs(page)).toHaveLength(LOANS_MARKS.length);
  expect(drawn(page)).toEqual(drawn(await openThread(thread.id)));
  expect(checks().map((e) => [e.state, e.conversationId === conv, e.threadId === thread.id])).toEqual([["none", true, true]]);
  expect(events.findIndex((e) => e.type === "source_check")).toBeGreaterThan(events.findIndex((e) => e.type === "message" && e.message.sender === "bot"));
  await checksOver();
  expect(model.requests.filter((r) => r.kind !== "answer")).toEqual([]);
  expect(await rows()).toHaveLength(0);
});

test.each([...HIVEMIND_TURNS, ...OWN_TURNS])("%s, for a bot without the setting: no event, no query and the same HTML as before", async (_what, start) => {
  bot.answerSources = undefined;
  model.rules = [{ ...LOANS, question: "" }];
  await setBotDefaultUser(BOT, USER);
  const thread = await getOrCreatePeerThread(USER, BOT, "private/harbour");
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks");
  try {
    const page = await openThread(thread.id);
    await start(thread.id);
    await until("the answer is there", () => page.all(".msg-bot").length === 1);
    await sleep(30);
    expect(events.flatMap((e) => (e.type === "message" && e.message.sender === "bot" ? [e.message.text] : []))).toEqual([formatAnswerHtml(LOANS.answer)]);
    expect((await read(thread.id)).at(-1)!.text).toBe(formatAnswerHtml(LOANS.answer));
    expect([states(), notes(page), marksRead.mock.calls]).toEqual([[], [], []]);
  } finally {
    marksRead.mockRestore();
  }
});

test("an answer from before the setting is not checked, and says so; so does one whose claims are cut in another way now", async () => {
  const thread = await plainThread();
  bot.answerSources = undefined;
  await ask(LOANS.question, thread.id);
  await until("the answer is stored", async () => (await answerRows(thread.id)).length === 1);
  bot.answerSources = SETTING;
  await ask(ROOMS.question, thread.id);
  await ended();
  await getDb()`UPDATE answer_source_checks SET claims = claims - 0`;
  const page = await openThread(thread.id);
  expect(notes(page)).toEqual(["none", "none"]);
  expect(signs(page).join("")).toBe("");
});

test("a bot without the setting: the same HTML, events, rows and reads as ever, for twenty answers", async () => {
  bot.answerSources = undefined;
  model.rules = ANSWERS.map((answer, i) => ({ question: `Question ${i + 1}.`, answer }));
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks");
  const stored = spyOn(checksDb, "insertAnswerSourceCheck");
  try {
    const thread = await plainThread();
    const page = await openThread(thread.id);
    await Promise.all(model.rules.map((rule) => ask(rule.question, thread.id)));
    // Which one ends first is not given.
    const plain = ANSWERS.map((answer) => formatAnswerHtml(answer)).toSorted();
    const live = () => events.flatMap((e) => (e.type === "message" && e.message.sender === "bot" ? [e.message.text] : []));
    await until("all are sent", () => live().length === ANSWERS.length);
    expect(live().toSorted()).toEqual(plain);
    const got = (await read(thread.id)).filter((m) => m.sender === "bot");
    expect(got.map((m) => m.text).toSorted()).toEqual(plain);
    expect(got.some((m) => "sourceCheck" in m)).toBe(false);
    expect(states()).toEqual([]);
    expect([marksRead.mock.calls.length, stored.mock.calls.length]).toEqual([0, 0]);
    expect(page.all(".src-slot, .msg-source-note")).toHaveLength(0);
    const { bots } = (await (await (await chatApp()).request("/chat/bots")).json()) as { bots: object[] };
    expect("answerSources" in bots[0]!).toBe(false);
  } finally {
    marksRead.mockRestore();
    stored.mockRestore();
  }
});
