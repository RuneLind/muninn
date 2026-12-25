/**
 * A chat turn that stores a schedule or a goal, through the real `processMessage`,
 * extractors, formatters and test database. Only the models are stubs.
 *
 * Own `bun test` link: `mock.module`.
 */
import { test, expect, describe, mock, beforeEach } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import type { Platform } from "../types.ts";
import { MORE_ASKED, NOT_FOUND } from "../scheduler/schedule-notice.ts";
import { NO_REMINDERS } from "../utils/chat-notice.ts";

let ANSWER = "ANSWER: I will send it every day at 7.";
let modelFails = false;
mock.module("../ai/connector.ts", () => ({
  resolveConnector: () => async () => {
    if (modelFails) throw new Error("model down");
    return { result: ANSWER, costUsd: 0, durationMs: 1, durationApiMs: 1, numTurns: 1, model: "stub", inputTokens: 1, outputTokens: 1, wallClockMs: 1, startupMs: 1 };
  },
}));
mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));
mock.module("../memory/extractor.ts", () => ({ extractMemoryAsync: () => {} }));

let gate: object | string;
let details: object | string;
let goal: object;
/** Whether the two were talking about a schedule before the answer to it. */
let talk: object | string;
/** Runs before the details answer comes back, for a row that disappears meanwhile. */
let beforeDetails: () => Promise<void>;
let goalAsked = 0;
const prompts = { gate: [] as string[], details: [] as string[], talk: [] as string[] };
mock.module("../ai/haiku-direct.ts", () => ({
  backendConnector: (b: string) => b,
  callHaikuWithFallback: async (prompt: string) => {
    const reply = (result: object | string) => ({ result: typeof result === "string" ? result : JSON.stringify(result), inputTokens: 1, outputTokens: 1, model: "stub" });
    if (prompt.includes("goal detection system")) {
      goalAsked++;
      return reply(goal);
    }
    if (prompt.includes("The user answered")) {
      prompts.talk.push(prompt);
      return reply(talk);
    }
    if (!prompt.includes("Assistant replied")) {
      prompts.gate.push(prompt);
      return reply(gate);
    }
    prompts.details.push(prompt);
    await beforeDetails();
    return reply(details);
  },
}));

const { processMessage } = await import("./message-processor.ts");
const { extractionTrackerStats, waitForPendingExtractions } = await import("../ai/extraction-tracker.ts");
const { saveScheduledTask, getScheduledTasksForUser, updateScheduledTask, disableTask, deleteTask } = await import("../db/scheduled-tasks.ts");
const { getDb } = await import("../db/client.ts");
const { getActiveGoals } = await import("../db/goals.ts");
const { createMessageHandler } = await import("../bot/handler.ts");
const { processChatMessage } = await import("../chat/processor.ts");
const { chatState } = await import("../chat/state.ts");
const { createThread, getActiveThreadId } = await import("../db/threads.ts");
const { saveMessage } = await import("../db/messages.ts");
const { createSlackMessageHandler } = await import("../slack/handler.ts");
const { handleDirectMessage } = await import("../slack/handlers/direct-message.ts");

setupTestDb();

const DAILY = { action: "new", title: "Water the ferns", task_type: "reminder", hour: 7, minute: 0, prompt: "Two cups each" };

beforeEach(() => {
  modelFails = false;
  ANSWER = "ANSWER: I will send it every day at 7.";
  gate = { request: "new" };
  details = DAILY;
  goal = { action: "none" };
  talk = { assistant: "offers", user: "a reminder", schedule: true };
  beforeDetails = async () => {};
  prompts.gate.length = prompts.details.length = prompts.talk.length = 0;
});

/** Until the turn's extractors are done. The goal extractor reads its rows before it registers, so its call is waited for. */
async function extracted() {
  const deadline = Date.now() + 3000;
  while (!modelFails && !goalAsked && Date.now() < deadline) await Bun.sleep(2);
  if (!modelFails && !goalAsked) throw new Error("the goal extractor never ran");
  // `waitForPendingExtractions` looks once every 100 ms, which every turn here would pay.
  const running = () => extractionTrackerStats().active + extractionTrackerStats().queued + extractionTrackerStats().sends;
  while (running() > 0 && Date.now() < deadline) await Bun.sleep(2);
  if (running() > 0) throw new Error("the extractors never finished");
}

/** The newest finished span of that name. A span is written after its turn, so its row is waited for. */
async function span(name: string): Promise<any> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const [row] = await getDb()`SELECT status, trace_id, parent_id, attributes FROM traces WHERE name = ${name} ORDER BY created_at DESC LIMIT 1`;
    if (row?.attributes?.model) return row;
    await Bun.sleep(5);
  }
  throw new Error(`no finished span ${name}`);
}

async function turn(platform: Platform, text = "remind me every day to water the ferns", onSay?: (m: string) => Promise<void> | void, onReturn?: () => void, over: object = {}) {
  const said: string[] = [];
  goalAsked = 0;
  const result = await processMessage({
    text, userId: "u-turn", username: "kari", platform,
    botConfig: { name: "testbot", dir: "/tmp/testbot", persona: "p", slackAllowedUserIds: [] } as any,
    config: { claudeModel: "stub", claudeTimeoutMs: 1000 } as any,
    say: async (m) => { await onSay?.(m); said.push(m); },
    threadId: await getActiveThreadId("u-turn", "testbot"),
    ...over,
  });
  onReturn?.();
  await extracted();
  return { said, result, rows: await getScheduledTasksForUser("u-turn", "testbot") };
}

const stored = (over: object = {}) =>
  saveScheduledTask({ userId: "u-turn", botName: "testbot", title: "Water the ferns", taskType: "reminder", prompt: "Two cups each", scheduleHour: 7, platform: "telegram", ...over });

const HOUR = 3_600_000;
const change = (over: object = {}) => ({ action: "change", number: 1, hour: 7, minute: 0, days: null, interval_ms: null, timezone: "Europe/Oslo", prompt_action: "keep", ...over });
const dayIn = (zone: string, ms: number) => {
  const part = (o: object) => new Date(ms).toLocaleDateString("en-GB", { timeZone: zone, ...o });
  return `${part({ weekday: "short" })} ${part({ day: "numeric" })} ${part({ month: "short" })}`;
};
const clockIn = (zone: string, ms: number) => new Date(ms).toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" });

describe("a schedule starts only from the user's own message", () => {
  test("no request in the message: the details are never asked for, and nothing is stored or said", async () => {
    gate = { request: "none" };
    const { said, rows } = await turn("telegram", "thanks!");
    expect(prompts.details).toEqual([]);
    expect(rows).toEqual([]);
    expect(said).toHaveLength(1);
  });

  test("the gate reads the message and not the answer; the details read both", async () => {
    await turn("telegram");
    expect(prompts.gate).toHaveLength(1);
    expect(prompts.gate[0]).toContain("remind me every day to water the ferns");
    expect(prompts.gate[0]).not.toContain("ANSWER");
    expect(prompts.details).toHaveLength(1);
    expect(prompts.details[0]).toContain(ANSWER);
  });

  test.each([[{ request: "NEW!" }], [{ request: true }], [{}], [null], [[{ request: "new" }, { request: "new" }]]])("a gate reply outside the known words stores nothing and is an error on its span: %j", async (reply) => {
    gate = reply as object;
    expect((await turn("telegram")).rows).toEqual([]);
    expect(prompts.gate).toHaveLength(1);
    expect(prompts.details).toEqual([]);
    expect(await span("schedule_gate")).toMatchObject({ status: "error", attributes: { error: "parse_failed" } });
  });

  test.each([
    '{"action": "new", "title": "SECRET", "hour": 8, "days": [1, 2, 3], "prompt": "abc', '[{"action": "new", "title": "SECRET", "hour": 8}]', '{"title": "SECRET", "hour": 8}', "I am not sure SECRET",
    '{"action": "new", "hour": 8, "prompt": "SECRET"}', '{"action": "new", "title": " ", "hour": 8, "prompt": "SECRET"}',
  ])("a details reply that cannot be read stores nothing and is an error, without its text: %s", async (reply) => {
    details = reply;
    const { rows, said } = await turn("telegram");
    expect(rows).toEqual([]);
    expect(said).toHaveLength(1);
    const row = await span("schedule_detection");
    expect(row).toMatchObject({ status: "error", attributes: { error: "parse_failed", rawResult: `${reply.length} characters` } });
    expect(JSON.stringify(row)).not.toContain("SECRET");
  });

  test("a details reply with text around its object is read", async () => {
    details = `Here it is:\n${JSON.stringify(DAILY)}\nDone.`;
    expect((await turn("telegram")).rows).toHaveLength(1);
  });

  test("both calls stand under the turn in its trace", async () => {
    const { result } = await turn("telegram");
    const [root] = await getDb()`SELECT id FROM traces WHERE trace_id = ${result!.traceId} AND parent_id IS NULL`;
    for (const name of ["schedule_gate", "schedule_detection"]) expect(await span(name)).toMatchObject({ trace_id: result!.traceId, parent_id: root!.id, status: "ok" });
  });

  const SETS = "I will send it every day at 7";
  test.each([
    ["refers", SETS, true], ["refers", "i'll send it, every DAY at 7", true], ["refers", null, false], ["refers", undefined, false], ["refers", "", false], ["refers", "a daily note was made for you", false], ["refers", [SETS], false],
    ["accept", SETS, true], ["accept", null, false], ["accept", "Shall I?", false],
    ["new", null, true], ["new", undefined, true],
  ])("a message that %s and an answer quoted as settling it with %j: stored is %p", async (request, sets, stores) => {
    gate = { request };
    details = { ...DAILY, sets, more: true };
    const { rows, said } = await turn("telegram", "the ferns too");
    expect(prompts.details).toHaveLength(1);
    expect(rows).toHaveLength(stores ? 1 : 0);
    expect(said).toHaveLength(stores ? 2 : 1);
  });

  test("a change is held back the same way", async () => {
    await stored();
    gate = { request: "refers" };
    details = { action: "change", number: 1, hour: 9, sets: null };
    expect((await turn("telegram", "an hour later")).rows[0]!.scheduleHour).toBe(7);
    details = { action: "change", number: 1, hour: 9, sets: SETS };
    expect((await turn("telegram", "an hour later")).rows[0]!.scheduleHour).toBe(9);
  });

  test("the details are told whether the message asks by itself", async () => {
    for (const request of ["new", "change", "accept", "refers"]) {
      gate = { request };
      await turn("telegram");
    }
    expect(prompts.details.map((p) => p.includes("The user asks for it in their own words."))).toEqual([true, true, false, false]);
    expect(prompts.details.map((p) => p.includes('Start your JSON object with "does"'))).toEqual([false, false, true, true]);
    expect(prompts.details.map((p) => p.match(/^\{"does": .*"sets": /gm)?.length ?? 0)).toEqual([0, 0, 5, 5]);
    expect(prompts.details.map((p) => p.match(/^\{"why": /gm)?.length ?? 0)).toEqual([5, 5, 0, 0]);
  });
});

describe("what was said before a short message", () => {
  const OFFER = "Shall I remind you to water the ferns every day at 7?";
  const before = (n = 0) => /The assistant said before: """\n([^]*?)\n"""/.exec(prompts.details[n]!)?.[1];
  const bot = { name: "testbot", dir: "/tmp/testbot", persona: "p", slackAllowedUserIds: [] } as any;
  const cfg = { claudeModel: "stub", claudeTimeoutMs: 1000 } as any;
  const USERS = { telegram: "88", slack: "U-before", web: "u-turn" };
  /** One message from the platform's own handler, in the user's open thread. */
  const send = {
    telegram: (text: string) => createMessageHandler(cfg, bot)({
      message: { text }, from: { id: 88, first_name: "Kari" }, chat: { id: 5, type: "private" },
      reply: async () => ({ message_id: 1 }), replyWithChatAction: async () => {}, api: { deleteMessage: async () => {} },
    } as any),
    slack: (text: string) => handleDirectMessage(
      { client: { users: { info: async () => ({ user: { name: "kari" } }) } } } as any,
      { chat: { postMessage: async () => ({ ts: "1.0" }), update: async () => ({}), delete: async () => ({}) } } as any,
      bot, createSlackMessageHandler(cfg, bot) as any, async () => {}, "U-before", text, "D1"),
    web: async (text: string, threadId?: string) => {
      const conv = await chatState.findOrCreateBotConversation({ botName: "testbot", userId: "u-turn", username: "kari" });
      await processChatMessage(conv.id, text, bot, cfg, threadId);
    },
  };

  test.each(["telegram", "slack", "web"] as const)("%s: the answer the user had just read, in that thread, and no deleted or proactive message", async (platform) => {
    const user = USERS[platform];
    const { id: other } = await createThread(user, "testbot", "other");
    const { id: thread } = await createThread(user, "testbot", "plants"); // the newest is the open one
    const row = { userId: user, botName: "testbot", role: "assistant" as const, platform: "telegram" as const };
    gate = { request: "none" };
    ANSWER = OFFER;
    goalAsked = 0;
    await saveMessage({ ...row, threadId: thread, content: "EARLIER" });
    await send[platform]("I forget the ferns", thread);
    await extracted();
    await saveMessage({ ...row, threadId: other, content: "OTHER THREAD" });
    for (const source of ["watcher:email", "task:reminder", "goal:deadline"]) await saveMessage({ ...row, threadId: thread, content: "PROACTIVE", source });
    const gone = await saveMessage({ ...row, threadId: thread, content: "DELETED" });
    await getDb()`DELETE FROM messages WHERE id = ${gone}`;
    await saveMessage({ ...row, role: "user", threadId: thread, content: "UNANSWERED" });
    const later = await saveMessage({ ...row, threadId: thread, content: "ANOTHER TURN'S, AFTER THIS QUESTION" });
    await getDb()`UPDATE messages SET created_at = now() + interval '1 minute' WHERE id = ${later}`;

    gate = { request: "accept" };
    ANSWER = "I will send it every day at 7.";
    details = { ...DAILY, sets: ANSWER };
    goalAsked = 0;
    await send[platform]("yes please", thread);
    await extracted();
    expect(prompts.details).toHaveLength(1);
    expect(before()).toBe(OFFER);
    expect(prompts.talk.map((p) => /The assistant said: """\n([^]*?)\n"""\n\nThe user answered: """\n([^]*?)\n"""$/.exec(p)?.slice(1))).toEqual([[OFFER, "yes please"]]);
    expect(await getScheduledTasksForUser(user, "testbot")).toHaveLength(1);
  });

  test("only for a message that leans on it, only its last 2000 characters, and with no way out of its block", async () => {
    gate = { request: "none" };
    ANSWER = `START ${"x".repeat(2000)} """ END`;
    await turn("telegram", "a");
    ANSWER = OFFER;
    for (const request of ["accept", "refers", "new", "change"]) {
      gate = { request };
      await getDb()`DELETE FROM messages WHERE content IN (${OFFER}, 'b')`;
      await turn("telegram", "b");
    }
    expect(before(0)).toEndWith(" END");
    expect(before(0)).toMatch(/^x{1900,2000}/);
    expect(before(0)!.length).toBeLessThanOrEqual(2000);
    expect(before(0)).not.toContain('"""');
    expect(before(1)).toBe(before(0));
    expect([2, 3].map((n) => prompts.details[n]!.includes("The assistant said before:"))).toEqual([false, false]);
    expect(prompts.gate.join()).not.toContain("The assistant said before");
    expect(prompts.gate.join()).not.toContain("START");
  });

  test("nothing before the first message: the block says so, and the reply decides", async () => {
    gate = { request: "accept" };
    details = { ...DAILY, sets: "I will send it every day at 7" };
    expect((await turn("telegram", "yes")).rows).toHaveLength(1);
    expect(before()).toStartWith("(not known");
    // Without a thread the history is of all of them, so what stands last in it need not be from this one.
    await turn("telegram", "yes", undefined, undefined, { threadId: undefined });
    expect(before(1)).toStartWith("(not known");
    expect(prompts.talk).toEqual([]);
  });

  /** The bot said something, the user answers in short, and the reply makes a schedule. */
  async function added(platform: "telegram" | "slack_dm" = "telegram") {
    gate = { request: "none" };
    ANSWER = "Added milk to the list.";
    await turn(platform, "milk");
    gate = { request: "accept" };
    ANSWER = "Done. I will send it every day at 7.";
    return turn(platform, "ok");
  }

  test.each([
    [{ schedule: true }, {}, true], [{ schedule: false }, {}, false], [{ schedule: false }, { action: "impossible" }, false],
    // No clear yes is none.
    [{ schedule: "true" }, {}, false], [{}, {}, false], ["I think so", {}, false],
  ])("one that only the reply speaks of is not stored and not told of: %j with %j stores it: %p", async (answer, over, stores) => {
    talk = answer;
    details = { ...DAILY, more: true, ...over, sets: "I will send it every day at 7" };
    const { rows, said } = await added();
    expect(rows).toHaveLength(stores ? 1 : 0);
    expect(said).toHaveLength(stores ? 2 : 1);
    expect(prompts.talk).toHaveLength(1);
    expect(prompts.talk[0]).not.toContain("every day at 7"); // it does not see the reply
  });

  test("is not asked about for a change, a request in the user's own words, or what is not stored anyway", async () => {
    await stored();
    talk = { schedule: false };
    details = { ...change({ hour: 9 }) as object, sets: "I will send it every day at 7" };
    expect((await added()).rows).toMatchObject([{ scheduleHour: 9 }]);
    details = { ...DAILY, title: "Milk", sets: null };
    expect((await added()).rows).toHaveLength(1);
    gate = { request: "new" };
    details = { ...DAILY, title: "Milk" };
    expect((await turn("telegram", "remind me of the milk")).rows).toHaveLength(2);
    expect(prompts.talk).toEqual([]);
  });
});

describe("a new schedule nobody named a time for", () => {
  const QUESTION = "Which day, and at what time?";
  const ASKS = `Sure. ${QUESTION}`;
  test.each([
    [{ hour: null }, QUESTION, false, ASKS], [{ hour: undefined, interval_ms: 7 * 24 * 3_600_000 }, QUESTION, false, ASKS], [{ hour: null }, "which day and at what time", false, ASKS],
    [{ hour: 7 }, QUESTION, true, ASKS], [{ hour: null }, null, true, ASKS], [{ hour: null }, undefined, true, ASKS], [{ hour: null }, "When does it suit you?", false, ASKS],
    [{ hour: null }, QUESTION, true, "I will send it every day."], [{ hour: null }, "let me know the time", false, "Sure, let me know the time."],
  ])("waits while the answer asks for one: %j with the question %j is stored: %p", async (over, question, stores, answer) => {
    ANSWER = answer;
    details = { ...DAILY, ...over, question, more: true };
    const { rows, said } = await turn("telegram");
    expect(rows).toHaveLength(stores ? 1 : 0);
    expect(said).toHaveLength(stores ? 2 : 1);
    expect((await span("schedule_detection")).attributes.open).toBe(stores ? undefined : true);
  });

  test("the next message settles it, and the weekday wins over every seven days", async () => {
    ANSWER = ASKS;
    details = { ...DAILY, hour: null, minute: null, interval_ms: 7 * 24 * 3_600_000, question: QUESTION };
    expect((await turn("telegram", "remind me weekly")).rows).toEqual([]);
    gate = { request: "refers" };
    ANSWER = "Mondays at 08:30 it is.";
    details = { ...DAILY, hour: 8, minute: 30, days: [1], interval_ms: 7 * 24 * 3_600_000, sets: ANSWER };
    expect((await turn("telegram", "monday half past eight")).rows).toMatchObject([{ scheduleHour: 8, scheduleMinute: 30, scheduleDays: [1], scheduleIntervalMs: null }]);
  });

  test("a change is not held back by a question", async () => {
    await stored();
    ANSWER = ASKS;
    details = { action: "change", number: 1, days: [1], question: QUESTION };
    expect((await turn("telegram")).rows).toMatchObject([{ scheduleDays: [1], scheduleHour: 7 }]);
  });
});

test("a schedule that cannot exist stores nothing and gets one line, when it was asked for", async () => {
  await stored();
  const [before] = await getScheduledTasksForUser("u-turn", "testbot");
  details = { action: "impossible" };
  const { rows, said } = await turn("telegram", "remind me on the 1st of every month");
  expect(rows).toEqual([before!]);
  expect(said.slice(1)).toEqual(["No schedule was saved or changed: one cannot repeat every month or year, or on a date."]);
  gate = { request: "accept" };
  details = { action: "impossible", sets: null };
  expect((await turn("telegram", "yes")).said).toHaveLength(1);
});

describe("two messages of one user close together", () => {
  const until = async (ready: () => boolean) => { const end = Date.now() + 3000; while (!ready() && Date.now() < end) await Bun.sleep(2); };
  /** Both turns are over and both gates have answered, while the first details call still thinks. */
  async function both(first: () => object, second: () => object, secondGate: object = { request: "change" }) {
    await stored();
    gate = { request: "change" };
    const held = Promise.withResolvers<void>();
    let calls = 0;
    beforeDetails = async () => {
      if (calls++ > 0) return void (details = second());
      await held.promise;
      details = first();
    };
    const say = (text: string, userId = "u-turn") => processMessage({ text, userId, username: "kari", platform: "telegram", botConfig: { name: "testbot", dir: "/tmp/testbot", persona: "p" } as any, config: { claudeModel: "stub", claudeTimeoutMs: 1000 } as any, say: async () => {} });
    goalAsked = 0;
    await say("move it to 9");
    await until(() => prompts.details.length === 1);
    gate = secondGate;
    await say("no, keep it at 8");
    await until(() => prompts.gate.length === 2 && goalAsked === 2 && extractionTrackerStats().active === 1);
    await Bun.sleep(30);
    return { say, go: held.resolve, release: async () => { held.resolve(); await extracted(); return getScheduledTasksForUser("u-turn", "testbot"); } };
  }

  test("the second reads the rows and is stored after the first, and meanwhile holds no slot and nobody else up", async () => {
    const { say, release } = await both(() => change({ hour: 9 }), () => change({ hour: 8 }));
    expect(prompts.details).toHaveLength(1);
    expect(extractionTrackerStats()).toMatchObject({ active: 1, queued: 0 });
    await say("move it to 9", "u-else");
    await until(() => prompts.details.length === 2);
    expect(prompts.details[1]).toContain("(none)");
    expect((await release()).map((t) => t.scheduleHour)).toEqual([8]);
    expect(prompts.details[2]).toContain("every day at 09:00");
  });

  test("two additions of a day both hold", async () => {
    const { release } = await both(() => change({ days: [1, 2] }), () => {
      const days = JSON.parse(/"days":(\[[^\]]*\]|null)/.exec(prompts.details[1]!)![1]!) ?? [];
      return change({ days: [...days, 3] });
    });
    expect((await release())[0]!.scheduleDays).toEqual([1, 2, 3]);
  });

  test("one that asks for nothing in between does not let the third pass the first", async () => {
    const { say, release } = await both(() => change({ hour: 9 }), () => change({ hour: 8 }), { request: "none" });
    gate = { request: "change" };
    await say("no, keep it at 8");
    await until(() => prompts.gate.length === 3 && extractionTrackerStats().active === 1);
    await Bun.sleep(30);
    expect(prompts.details).toHaveLength(1);
    expect((await release()).map((t) => t.scheduleHour)).toEqual([8]);
  });

  test("a third waits for the second also when the first is done", async () => {
    const { say, go } = await both(() => change({ hour: 9 }), () => change({ hour: 8 }));
    const held = Promise.withResolvers<void>();
    let calls = 0;
    beforeDetails = async () => { const n = ++calls; if (n === 1) await held.promise; details = change({ hour: 9 - n }); };
    go();
    await until(() => prompts.details.length === 2);
    await say("or no, at 7");
    await until(() => prompts.gate.length === 3 && extractionTrackerStats().active === 1);
    await Bun.sleep(30);
    expect(prompts.details).toHaveLength(2);
    held.resolve();
    await extracted();
    expect((await getScheduledTasksForUser("u-turn", "testbot")).map((t) => t.scheduleHour)).toEqual([7]);
  });

  test("one that failed lets the next one through, and nothing is kept of either", async () => {
    const { running } = await import("../scheduler/detector.ts");
    const { release } = await both(() => { throw new Error("model down"); }, () => change({ hour: 8 }));
    expect(running.size).toBe(1);
    expect((await release()).map((t) => t.scheduleHour)).toEqual([8]);
    await Bun.sleep(1);
    expect(running.size).toBe(0);
  });
});

describe("the line in chat", () => {
  test.each([
    ["telegram", "Schedule saved: <code>Water the ferns</code>, every day at 07:00. Instruction: <code>Two cups each</code>."],
    ["web", "Schedule saved: <code>Water the ferns</code>, every day at 07:00. Instruction: <code>Two cups each</code>." + NO_REMINDERS],
    ["slack_dm", "Schedule saved: `Water the ferns`, every day at 07:00. Instruction: `Two cups each`." + NO_REMINDERS],
    ["slack_assistant", "Schedule saved: `Water the ferns`, every day at 07:00. Instruction: `Two cups each`." + NO_REMINDERS],
    ["slack_channel", "Schedule saved: `Water the ferns`, every day at 07:00." + NO_REMINDERS],
    ["slack_unknown", "Schedule saved: `Water the ferns`, every day at 07:00." + NO_REMINDERS],
  ] as const)("%s: one line after the answer, for the stored row", async (platform, line) => {
    const { said, rows } = await turn(platform);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.platform).toBe(platform);
    expect(said).toHaveLength(2);
    expect(said[0]).toContain("ANSWER");
    expect(said[1]).toBe(line);
  });

  test("a changed hour keeps the instruction and says what changed", async () => {
    await stored();
    gate = { request: "change" };
    details = { action: "change", number: 1, hour: 9, minute: 0, prompt_action: "keep" };
    const { said, rows } = await turn("telegram", "move Water the ferns to 9");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scheduleHour: 9, prompt: "Two cups each" });
    expect(said.slice(1)).toEqual(["Schedule changed: <code>Water the ferns</code>, now every day at 09:00 instead of every day at 07:00."]);
  });

  test("a changed row that no reminder reaches says so", async () => {
    await stored({ platform: "web" });
    details = { action: "change", number: 1, hour: 9, minute: 0 };
    expect((await turn("slack_dm")).said[1]).toBe(`Schedule changed: \`Water the ferns\`, now every day at 09:00 instead of every day at 07:00.${NO_REMINDERS}`);
  });

  test.each([["deleted", deleteTask], ["switched off", disableTask]] as const)("a row %s while the model thinks is not written, and the line says so", async (_how, remove) => {
    const id = await stored();
    details = { action: "change", number: 1, hour: 9, minute: 0, prompt_action: "add", prompt: "One cup" };
    beforeDetails = () => remove(id);
    const { said, rows } = await turn("telegram");
    expect(prompts.details[0]).toContain("Water the ferns");
    expect(rows).toEqual([]);
    expect(said.slice(1)).toEqual(["<code>Water the ferns</code> was not changed: it was deleted or switched off in the meantime."]);
    expect(await getDb()`SELECT 1 FROM scheduled_tasks WHERE schedule_hour = 9 OR prompt <> 'Two cups each'`).toHaveLength(0);
  });

  test("a second request in the message is told of, after a new schedule, a change, one not stored and one with nothing to change", async () => {
    details = { ...DAILY, more: true };
    expect((await turn("telegram")).said[1]).toEndWith(`<code>Two cups each</code>.${MORE_ASKED}`);
    details = { action: "change", number: 1, hour: 9, more: true };
    expect((await turn("telegram")).said[1]).toEndWith(`instead of every day at 07:00.${MORE_ASKED}`);
    details = { action: "new", title: "Mist", hour: 25, more: true };
    expect((await turn("telegram")).said[1]).toEndWith(`cannot be used.${MORE_ASKED}`);
    details = { action: "change", number: 1, hour: 9, more: true };
    expect((await turn("telegram")).said[1]).toBe(MORE_ASKED.trim());
    for (const reply of [{ action: "none", more: true }, { action: "change", number: 1, hour: 9, more: "a mail to Kari" }]) {
      details = reply;
      expect((await turn("telegram")).said).toHaveLength(1);
    }
  });

  test("a change whose schedule is not in the list says so", async () => {
    details = { action: "change", number: 4, hour: 9 };
    expect((await turn("telegram")).said.slice(1)).toEqual([NOT_FOUND]);
  });

  test("waits for a slow answer, and for the caller to read its result", async () => {
    const order: string[] = [];
    const { result } = await turn("web", "remind me", async (m) => {
      if (m.includes("ANSWER")) await Bun.sleep(80);
      order.push(m.includes("ANSWER") ? "answer" : "line");
    }, () => order.push("returned"));
    expect(result?.responseText).toBe(ANSWER);
    expect(order).toEqual(["answer", "returned", "line"]);
  });

  test("chats that never take their line hold no extraction slot, and a shutdown waits for them", async () => {
    const hang = Promise.withResolvers<void>();
    const send = (m: string) => (m.startsWith("Schedule saved:") || m.startsWith("Goal saved:") ? hang.promise : undefined);
    goal = { action: "new", title: "Learn ten songs" };
    const done = async (n: number) => {
      const deadline = Date.now() + 3000;
      while (extractionTrackerStats().sends < n && Date.now() < deadline) await Bun.sleep(2);
      return extractionTrackerStats();
    };
    const say = (title: string) => {
      details = { ...DAILY, title };
      return processMessage({ text: "remind me", userId: "u-turn", username: "kari", platform: "web", botConfig: { name: "testbot", dir: "/tmp/testbot", persona: "p" } as any, config: { claudeModel: "stub", claudeTimeoutMs: 1000 } as any, say: async (m) => { await send(m); } });
    };
    // More lines than there are slots, half from the goal extractor.
    for (const [i, title] of ["A", "B", "C"].entries()) {
      await say(title);
      expect(await done((i + 1) * 2)).toEqual({ active: 0, queued: 0, sends: (i + 1) * 2 });
    }
    expect(await getScheduledTasksForUser("u-turn", "testbot")).toHaveLength(3);
    let over = false;
    const shutdown = waitForPendingExtractions(2000).then(() => { over = true; });
    await Bun.sleep(150);
    expect(over).toBe(false);
    hang.resolve();
    await shutdown;
    expect(extractionTrackerStats().sends).toBe(0);
  });

  test("a line that cannot be sent leaves the turn and the row alone", async () => {
    const { result, rows, said } = await turn("telegram", "remind me", (m) => { if (!m.includes("ANSWER")) throw new Error("chat gone"); });
    expect(result?.responseText).toBe(ANSWER);
    expect(rows).toHaveLength(1);
    expect(said).toHaveLength(1);
  });

  test("a turn whose answer cannot be sent still tells of the stored row; a failed model stores nothing", async () => {
    const { result, rows, said } = await turn("telegram", "remind me", (m) => { if (m.includes("ANSWER")) throw new Error("chat gone"); });
    expect(result).toBeUndefined();
    expect(rows).toHaveLength(1);
    expect(said.at(-1)).toStartWith("Schedule saved:");
    expect(said.filter((m) => m.startsWith("Schedule saved:"))).toHaveLength(1);
    await deleteTask(rows[0]!.id);
    modelFails = true;
    expect((await turn("telegram")).rows).toEqual([]);
  });

  test.each([
    ["telegram", "<code>&lt;b&gt;x&lt;/b&gt; *y* _z_ [t](https://example.com) &lt;!channel&gt; `c` &amp;amp;</code>"],
    ["web", "<code>&lt;b&gt;x&lt;/b&gt; *y* _z_ [t](https://example.com) &lt;!channel&gt; `c` &amp;amp;</code>"],
    ["slack_dm", "`&lt;b&gt;x&lt;/b&gt; *y* _z_ [t](https://example.com) &lt;!channel&gt; \u02CBc\u02CB &amp;amp;`"],
  ] as const)("%s shows the title and the instruction as written", async (platform, shown) => {
    const raw = "<b>x</b> *y* _z_\n[t](https://example.com) <!channel> `c` &amp;";
    details = { ...DAILY, title: raw, prompt: `${raw} end` };
    const line = (await turn(platform)).said[1]!;
    expect(line).toStartWith(`Schedule saved: ${shown}, every day at 07:00. Instruction: ${shown.replace(/(<\/code>|`)$/, " end$1")}.`);
  });
});

describe("a change to a stored schedule", () => {
  test("a new start for an interval changes neither the row nor its next run, and the line says why", async () => {
    await stored({ title: "Stretch", scheduleHour: 9, scheduleIntervalMs: 2 * HOUR });
    const [before] = await getScheduledTasksForUser("u-turn", "testbot");
    gate = { request: "change" };
    details = change({ hour: 8, interval_ms: 2 * HOUR });
    const { said, rows } = await turn("telegram", "start the stretch reminders at 8 instead of 9");
    expect(rows).toEqual([before!]);
    expect(said.slice(1)).toEqual(["<code>Stretch</code> was not changed: a schedule that repeats at an interval keeps no weekday or time of day."]);
  });

  test("a schedule that becomes an interval names its next run and what it does not keep, and its weekdays do not come back", async () => {
    await stored({ scheduleDays: [1, 5] });
    details = change({ hour: 10, days: [1, 5], timezone: "Asia/Tokyo", interval_ms: 14 * 24 * HOUR });
    const { said, rows } = await turn("telegram", "every other week from 10, Tokyo time");
    expect(rows[0]).toMatchObject({ scheduleIntervalMs: 14 * 24 * HOUR, scheduleHour: 7, scheduleDays: null, timezone: "Asia/Tokyo" });
    expect(Math.abs(rows[0]!.nextRunAt! - Date.now() - 14 * 24 * HOUR)).toBeLessThan(5000);
    expect(said[1]).toBe(`Schedule changed: <code>Water the ferns</code>, now every 14 days, first ${dayIn("Asia/Tokyo", rows[0]!.nextRunAt!)} at ${clockIn("Asia/Tokyo", rows[0]!.nextRunAt!)} (Asia/Tokyo), instead of Mon, Fri at 07:00 (Europe/Oslo).`
      + " A schedule that repeats at an interval keeps no weekday or time of day.");

    details = change({ hour: 9, timezone: "Asia/Tokyo" });
    const back = await turn("telegram", "daily at 9 again");
    expect(prompts.details[1]).toContain('"days":null,"interval_ms":1209600000');
    expect(back.said[1]).toBe("Schedule changed: <code>Water the ferns</code>, now every day at 09:00 (Asia/Tokyo) instead of every 14 days.");
  });

  test("an interval that cannot be used takes nothing of its answer's time and days, and says both limits", async () => {
    await stored({ scheduleDays: [1, 5] });
    const [before] = await getScheduledTasksForUser("u-turn", "testbot");
    details = change({ hour: 9, days: null, interval_ms: 30_000 });
    const { said, rows } = await turn("telegram", "every 30 seconds instead");
    expect(rows).toEqual([before!]);
    expect(said.slice(1)).toEqual(["<code>Water the ferns</code> was not changed: the new interval cannot be used (the shortest is one minute, the longest a year)."]);
  });

  test.each([
    [{ days: "weekdays" }, "Its days were not changed: the new days cannot be used."],
    [{ days: [1, "x"] }, "Its days were not changed: the new days cannot be used."],
    [{ timezone: "Mars/Base" }, "Its time zone was not changed: the new time zone cannot be used."],
  ])("a field that cannot be used keeps the stored value beside a change, and stores no new schedule: %j", async (over, line) => {
    await stored({ scheduleDays: [1, 5], timezone: "Asia/Tokyo" });
    details = change({ hour: 9, days: [1, 5], timezone: "Asia/Tokyo", ...over });
    const { said, rows } = await turn("telegram");
    expect(rows[0]).toMatchObject({ scheduleHour: 9, scheduleDays: [1, 5], scheduleIntervalMs: null, timezone: "Asia/Tokyo" });
    expect(said[1]).toBe(`Schedule changed: <code>Water the ferns</code>, now Mon, Fri at 09:00 (Asia/Tokyo) instead of Mon, Fri at 07:00 (Asia/Tokyo). ${line}`);

    details = { ...DAILY, title: "Mist the ferns", ...over };
    const second = await turn("telegram");
    expect(second.rows).toHaveLength(1);
    expect(second.said[1]).toStartWith("No schedule was saved for <code>Mist the ferns</code>: its ");
  });

  test("an hour out of range changes nothing, and the line says why", async () => {
    await stored();
    details = change({ hour: 24 });
    const { said, rows } = await turn("telegram");
    expect(rows[0]!.scheduleHour).toBe(7);
    expect(said.slice(1)).toEqual(["<code>Water the ferns</code> was not changed: the new time cannot be used."]);
  });

  test("a rewrite of a very long instruction is not stored, and the line says why", async () => {
    await stored({ prompt: "x".repeat(4001) });
    details = change({ prompt_action: "replace", prompt: "One cup" });
    const { said, rows } = await turn("telegram");
    expect(rows[0]!.prompt).toHaveLength(4001);
    expect(said.slice(1)).toEqual(["<code>Water the ferns</code> was not changed: the instruction is too long to be rewritten from chat."]);
  });

  test("a change made while the model thinks is kept, but the time is one value, and the line starts from it", async () => {
    const id = await stored({ scheduleMinute: 15 });
    details = change({ hour: 9, minute: 15, prompt_action: "add", prompt: "Mist the leaves" });
    beforeDetails = async () => { await updateScheduledTask(id, { scheduleHour: 6, scheduleMinute: 45, scheduleDays: [2], prompt: "Three cups", title: "Water all ferns" }); };
    const { said, rows } = await turn("telegram");
    expect(rows[0]).toMatchObject({ scheduleHour: 9, scheduleMinute: 15, scheduleDays: [2], prompt: "Three cups\nMist the leaves" });
    expect(said[1]).toBe("Schedule changed: <code>Water all ferns</code>, now Tue at 09:15 instead of Tue at 06:45. New instruction: <code>Three cups Mist the leaves</code>.");
  });

  test("a new answer for a stored title that repeats what the model saw leaves a change made meanwhile alone", async () => {
    const id = await stored();
    beforeDetails = async () => { await updateScheduledTask(id, { scheduleHour: 6 }); };
    const { rows, said } = await turn("telegram");
    expect(rows.map((t) => t.scheduleHour)).toEqual([6]);
    expect(said).toHaveLength(1);
  });

  test("another bot's schedules are neither listed nor changed", async () => {
    await stored({ botName: "otherbot", title: "Feed the cat" });
    details = change({ hour: 9 });
    const { rows, said } = await turn("telegram", "move it to 9");
    expect(prompts.details[0]).not.toContain("Feed the cat");
    expect(rows).toEqual([]);
    expect(said.slice(1)).toEqual([NOT_FOUND]);
    expect(await getScheduledTasksForUser("u-turn", "otherbot")).toMatchObject([{ scheduleHour: 7 }]);
  });

  test("weekdays become every day", async () => {
    await stored({ scheduleDays: [1, 2, 3, 4, 5] });
    details = change({ days: [0, 1, 2, 3, 4, 5, 6] });
    const { said, rows } = await turn("telegram", "every day, also weekends");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scheduleDays: null, scheduleHour: 7, prompt: "Two cups each" });
    expect(said[1]).toBe("Schedule changed: <code>Water the ferns</code>, now every day at 07:00 instead of Mon, Tue, Wed, Thu, Fri at 07:00.");
  });

  test("a new time zone moves the next run", async () => {
    await stored();
    details = change({ timezone: "Asia/Tokyo" });
    const { said, rows } = await turn("telegram", "send it at 7 Tokyo time");
    expect(rows[0]!.timezone).toBe("Asia/Tokyo");
    expect(clockIn("Asia/Tokyo", rows[0]!.nextRunAt!)).toBe("07:00");
    expect(said[1]).toBe("Schedule changed: <code>Water the ferns</code>, now every day at 07:00 (Asia/Tokyo) instead of every day at 07:00 (Europe/Oslo).");
  });

  test("a row saved from web is not offered on Telegram, where the request makes a row of its own", async () => {
    await stored({ platform: "web" });
    const { rows } = await turn("telegram");
    expect(prompts.details[0]).toContain('"""\n(none)\n"""');
    expect(rows.map((r) => r.platform).sort()).toEqual(["telegram", "web"]);
    expect(rows.find((r) => r.platform === "web")).toMatchObject({ scheduleHour: 7, prompt: "Two cups each" });
  });

  test.each(["web", "slack_dm"] as const)("a turn on %s sees the Telegram schedules too, first, and changes the one meant", async (platform) => {
    await stored({ platform: "web", scheduleHour: 5, title: "Ferns on the web" });
    await stored();
    gate = { request: "change" };
    details = change({ hour: 9 });
    const { rows, said } = await turn(platform, "move Water the ferns to 9");
    expect(prompts.details[0]).toContain("1. Water the ferns (reminder), every day at 07:00\n");
    expect(prompts.details[0]).toContain("2. Ferns on the web (reminder), every day at 05:00 (asleep)\n");
    expect(rows.map((t) => [t.platform, t.scheduleHour])).toEqual([["web", 5], ["telegram", 9]]);
    expect(said[1]).not.toContain(NO_REMINDERS);
  });

  test("an exact stored title from web lands in the row whose reminders go out", async () => {
    await stored({ platform: "web" });
    await stored();
    details = { ...DAILY, hour: 10 };
    const { rows } = await turn("web");
    expect(rows.map((t) => [t.platform, t.scheduleHour])).toEqual([["web", 7], ["telegram", 10]]);
  });

  test("a new schedule with an exact stored title changes only what is no default of the prompt", async () => {
    await stored({ scheduleDays: [1, 5], timezone: "Asia/Tokyo" });
    // The type is no part of what makes it the same schedule, and the stored instruction stays.
    details = { action: "new", title: "water the FERNS", task_type: "briefing", prompt: "Mention the ferns", hour: 10, minute: 0, days: null, interval_ms: null, timezone: "Europe/Oslo" };
    const { rows, said } = await turn("telegram");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: "Water the ferns", scheduleHour: 10, scheduleDays: [1, 5], timezone: "Asia/Tokyo", prompt: "Two cups each" });
    expect(said[1]).toBe("Schedule changed: <code>Water the ferns</code>, now Mon, Fri at 10:00 (Asia/Tokyo) instead of Mon, Fri at 07:00 (Asia/Tokyo). Its instruction was not changed: a schedule that is asked for again keeps the instruction it has.");
  });

  test("day 7 is Sunday, and an instruction given as a list is stored as text", async () => {
    details = { ...DAILY, days: [7], prompt: ["Two cups each", "Mist the leaves"] };
    const { rows, said } = await turn("telegram");
    expect(rows[0]).toMatchObject({ scheduleDays: [0], prompt: "Two cups each\nMist the leaves" });
    expect(new Date(rows[0]!.nextRunAt!).toLocaleDateString("en-GB", { timeZone: "Europe/Oslo", weekday: "long" })).toBe("Sunday");
    expect(said[1]).toBe("Schedule saved: <code>Water the ferns</code>, Sun at 07:00. Instruction: <code>Two cups each Mist the leaves</code>.");
  });

  test("the first run of a new interval is the one the line names, and a weekday it was given is told of", async () => {
    details = { ...DAILY, hour: 17, minute: 5, days: [2], interval_ms: 14 * 24 * HOUR, timezone: "Asia/Tokyo", prompt: undefined };
    const { rows, said } = await turn("telegram");
    expect(clockIn("Asia/Tokyo", rows[0]!.nextRunAt!)).toBe("17:05");
    expect(said[1]).toBe(`Schedule saved: <code>Water the ferns</code>, every 14 days, first ${dayIn("Asia/Tokyo", rows[0]!.nextRunAt!)} at 17:05 (Asia/Tokyo). A schedule that repeats at an interval keeps no weekday or time of day.`);
  });

  test("a refused time brings no change of zone with it", async () => {
    await stored();
    details = change({ hour: 25, timezone: "Asia/Tokyo" });
    const { rows, said } = await turn("telegram");
    expect(rows[0]).toMatchObject({ scheduleHour: 7, timezone: "Europe/Oslo" });
    expect(said.slice(1)).toEqual(["<code>Water the ferns</code> was not changed: the new time cannot be used."]);
  });

  test("a time nobody named is 09:00 for a new schedule and the stored one for a stored one", async () => {
    details = { ...DAILY, hour: null, minute: null };
    expect((await turn("telegram")).said[1]).toStartWith("Schedule saved: <code>Water the ferns</code>, every day at 09:00.");
    await updateScheduledTask((await getScheduledTasksForUser("u-turn", "testbot"))[0]!.id, { scheduleHour: 6, scheduleMinute: 40 });
    const { rows, said } = await turn("telegram");
    expect(rows).toMatchObject([{ scheduleHour: 6, scheduleMinute: 40 }]);
    expect(said).toHaveLength(1);
  });
});

describe("who reads the line", () => {
  test.each([["group", false], ["supergroup", false], ["private", true]])("a Telegram %s shows the instruction: %p", async (type, shown) => {
    const said: string[] = [];
    goalAsked = 0;
    await createMessageHandler({ claudeModel: "stub", claudeTimeoutMs: 1000 } as any, { name: "testbot", dir: "/tmp/testbot", persona: "p" } as any)({
      message: { text: "remind me every day to water the ferns" }, from: { id: 77, first_name: "Kari" }, chat: { id: 5, type },
      reply: async (m: string) => { said.push(m); return { message_id: said.length }; }, replyWithChatAction: async () => {}, api: { deleteMessage: async () => {} },
    } as any);
    await extracted();
    expect(await getScheduledTasksForUser("77", "testbot")).toHaveLength(1);
    expect(said[1]).toStartWith("Schedule saved: <code>Water the ferns</code>, every day at 07:00.");
    expect(said[1]!.includes("Two cups each")).toBe(shown);
  });

  test("a stored schedule is not named where others read, wherever it was saved", async () => {
    let id = await stored({ title: "Private thing" });
    details = change({ hour: 9, prompt_action: "add", prompt: "Hidden" });
    const line = "A stored schedule of yours was changed, now every day at 09:00 instead of every day at 07:00. Its instruction was changed.";
    expect((await turn("slack_channel")).said[1]).toBe(line);
    details = change({ hour: 7 });
    expect((await turn("telegram", "a", undefined, undefined, { groupChat: true })).said[1]).toBe("A stored schedule of yours was changed, now every day at 07:00 instead of every day at 09:00.");
    details = change({ days: "x" });
    expect((await turn("slack_unknown")).said[1]).toBe("A stored schedule of yours was not changed: the new days cannot be used.");
    // The model took it for a new one: still the stored row, so still not named.
    details = { ...DAILY, title: "private THING", hour: 11, prompt: undefined };
    expect((await turn("slack_channel")).said[1]).toStartWith("A stored schedule of yours was changed, now every day at 11:00");
    // Gone before the write.
    details = change({ hour: 7 });
    beforeDetails = () => deleteTask(id);
    expect((await turn("slack_channel")).said[1]).toBe("A stored schedule of yours was not changed: it was deleted or switched off in the meantime.");

    beforeDetails = async () => {};
    id = await stored({ title: "Team lunch", platform: "slack_channel" });
    details = change({ hour: 12 });
    expect((await turn("slack_channel")).said[1]).toStartWith("A stored schedule of yours was changed, now every day at 12:00");
  });

  /** A turn from the web chat, with every event it sent. */
  async function webTurn(threadId?: string) {
    const conv = await chatState.findOrCreateBotConversation({ botName: "testbot", userId: "u-turn", username: "kari" });
    const events: any[] = [];
    const stop = chatState.subscribe((e) => events.push(e));
    goalAsked = 0;
    await processChatMessage(conv.id, "remind me every day to water the ferns", { name: "testbot", dir: "/tmp/testbot", persona: "p" } as any, { claudeModel: "stub", claudeTimeoutMs: 1000 } as any, threadId);
    await extracted();
    stop();
    return { conv, events, notices: events.filter((e) => e.type === "notice") };
  }

  test("in a thread the line names it, and a turn without a bubble has it below its question", async () => {
    const { id } = await createThread("u-turn", "testbot", "plants");
    ANSWER = " ";
    const { events, notices } = await webTurn(id);
    const shown = events.filter((e) => e.type === "message").map((e) => e.message);
    expect(shown.map((m) => m.sender)).toEqual(["user"]);
    expect(notices).toMatchObject([{ threadId: id, after: shown[0].id }]);
  });

  test("on web the line is a notice, not a bot message", async () => {
    chatState.clear();
    const { conv, events } = await webTurn();
    expect(events.filter((e) => e.type === "message").map((e) => e.message.sender)).toEqual(["user", "bot"]);
    expect(events.filter((e) => e.type === "notice")).toMatchObject([{ conversationId: conv.id, threadId: null, after: events.findLast((e) => e.type === "message").message.id, text: `Schedule saved: <code>Water the ferns</code>, every day at 07:00. Instruction: <code>Two cups each</code>.${NO_REMINDERS}` }]);
    expect(conv.messages).toHaveLength(2);
  });
});

describe("a new goal", () => {
  beforeEach(() => {
    gate = { request: "none" };
    goal = { action: "new", title: "Learn *ten* songs", description: "On the piano" };
  });

  test.each([
    ["web", "Goal saved: <code>Learn *ten* songs</code>." + NO_REMINDERS],
    ["slack_dm", "Goal saved: `Learn *ten* songs`." + NO_REMINDERS],
  ] as const)("from %s is announced with no reminders", async (platform, line) => {
    const { said } = await turn(platform, "I want to learn ten songs");
    expect(await getActiveGoals("u-turn", "testbot")).toHaveLength(1);
    expect(said.slice(1)).toEqual([line]);
  });

  test.each(["slack_channel", "slack_unknown"] as const)("from %s, where others read, is stored without a line", async (platform) => {
    const { said } = await turn(platform, "I want to learn ten songs");
    expect(await getActiveGoals("u-turn", "testbot")).toHaveLength(1);
    expect(said).toHaveLength(1);
  });

  test("from Telegram stays silent, as does a completed one", async () => {
    expect((await turn("telegram", "I want to learn ten songs")).said).toHaveLength(1);
    expect((await getActiveGoals("u-turn", "testbot")).map((g) => g.title)).toEqual(["Learn *ten* songs"]);
    goal = { action: "completed", completed_goal_title: "Learn *ten* songs" };
    expect((await turn("web", "I learned them")).said).toHaveLength(1);
    expect(await getActiveGoals("u-turn", "testbot")).toEqual([]);
  });
});
