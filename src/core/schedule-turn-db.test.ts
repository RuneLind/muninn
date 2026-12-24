/**
 * A chat turn that stores a schedule or a goal, through the real `processMessage`,
 * extractors, formatters and test database. Only the models are stubs.
 *
 * Own `bun test` link: `mock.module`.
 */
import { test, expect, describe, mock, beforeEach } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import type { Platform } from "../types.ts";
import { NO_REMINDERS } from "../utils/chat-notice.ts";

const ANSWER = "ANSWER: I will send it every day at 7.";
let modelFails = false;
mock.module("../ai/connector.ts", () => ({
  resolveConnector: () => async () => {
    if (modelFails) throw new Error("model down");
    return { result: ANSWER, costUsd: 0, durationMs: 1, durationApiMs: 1, numTurns: 1, model: "stub", inputTokens: 1, outputTokens: 1, wallClockMs: 1, startupMs: 1 };
  },
}));
mock.module("../ai/prompt-builder.ts", () => ({
  buildPrompt: async () => ({ systemPrompt: "s", userPrompt: "u", meta: { dbHistoryMs: 0, embeddingMs: 0, memorySearchMs: 0, messagesCount: 0, memoriesCount: 0, goalsCount: 0, scheduledTasksCount: 0, alertsCount: 0 } }),
}));
mock.module("../memory/extractor.ts", () => ({ extractMemoryAsync: () => {} }));

let gate: object;
let details: object;
let goal: object;
/** Runs before the details answer comes back, for a row that disappears meanwhile. */
let beforeDetails: () => Promise<void>;
let goalAsked = 0;
const prompts = { gate: [] as string[], details: [] as string[] };
mock.module("../ai/haiku-direct.ts", () => ({
  backendConnector: (b: string) => b,
  callHaikuWithFallback: async (prompt: string) => {
    const reply = (result: object) => ({ result: JSON.stringify(result), inputTokens: 1, outputTokens: 1, model: "stub" });
    if (prompt.includes("goal detection system")) {
      goalAsked++;
      return reply(goal);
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
const { waitForPendingExtractions } = await import("../ai/extraction-tracker.ts");
const { saveScheduledTask, getScheduledTasksForUser, deleteTask } = await import("../db/scheduled-tasks.ts");
const { getActiveGoals } = await import("../db/goals.ts");
const { createMessageHandler } = await import("../bot/handler.ts");
const { processChatMessage } = await import("../chat/processor.ts");
const { chatState } = await import("../chat/state.ts");

setupTestDb();

const DAILY = { action: "new", title: "Water the ferns", task_type: "reminder", hour: 7, minute: 0, prompt: "Two cups each" };

beforeEach(() => {
  modelFails = false;
  gate = { request: "new" };
  details = DAILY;
  goal = { action: "none" };
  beforeDetails = async () => {};
  prompts.gate.length = prompts.details.length = 0;
});

/** Until the turn's extractors are done. The goal extractor reads its rows before it registers, so its call is waited for. */
async function extracted() {
  const deadline = Date.now() + 3000;
  while (!modelFails && !goalAsked && Date.now() < deadline) await Bun.sleep(2);
  if (!modelFails && !goalAsked) throw new Error("the goal extractor never ran");
  await waitForPendingExtractions(3000);
}

async function turn(platform: Platform, text = "remind me every day to water the ferns", onSay?: (m: string) => Promise<void> | void, onReturn?: () => void) {
  const said: string[] = [];
  goalAsked = 0;
  const result = await processMessage({
    text, userId: "u-turn", username: "kari", platform,
    botConfig: { name: "testbot", dir: "/tmp/testbot", persona: "p", slackAllowedUserIds: [] } as any,
    config: { claudeModel: "stub", claudeTimeoutMs: 1000 } as any,
    say: async (m) => { await onSay?.(m); said.push(m); },
  });
  onReturn?.();
  await extracted();
  return { said, result, rows: await getScheduledTasksForUser("u-turn", "testbot") };
}

const stored = (over: object = {}) =>
  saveScheduledTask({ userId: "u-turn", botName: "testbot", title: "Water the ferns", taskType: "reminder", prompt: "Two cups each", scheduleHour: 7, platform: "telegram", ...over });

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

  test.each([[{ request: "NEW!" }], [{ request: true }], [{}], [null], [[{ request: "new" }, { request: "new" }]]])("a gate reply outside the four words stores nothing: %j", async (reply) => {
    gate = reply as object;
    expect((await turn("telegram")).rows).toEqual([]);
    expect(prompts.gate).toHaveLength(1);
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

  test.each([{ hour: 9 }, { prompt_action: "replace", prompt: "One cup" }])("an update that finds no row says nothing: %j", async (change) => {
    const id = await stored();
    details = { action: "change", number: 1, hour: 7, minute: 0, ...change };
    beforeDetails = () => deleteTask(id);
    const { said, rows } = await turn("telegram");
    expect(prompts.details[0]).toContain("Water the ferns");
    expect(rows).toEqual([]);
    expect(said).toHaveLength(1);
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
  const HOUR = 3_600_000;
  const change = (over: object = {}) => ({ action: "change", number: 1, hour: 7, minute: 0, days: null, interval_ms: null, timezone: "Europe/Oslo", prompt_action: "keep", ...over });
  const clockIn = (zone: string, ms: number) => new Date(ms).toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" });

  test("a new start for an interval changes neither the row nor its next run, and the line says why", async () => {
    await stored({ title: "Stretch", scheduleHour: 9, scheduleIntervalMs: 2 * HOUR });
    const [before] = await getScheduledTasksForUser("u-turn", "testbot");
    gate = { request: "change" };
    details = change({ hour: 8, interval_ms: 2 * HOUR });
    const { said, rows } = await turn("telegram", "start the stretch reminders at 8 instead of 9");
    expect(rows).toEqual([before!]);
    expect(said.slice(1)).toEqual(["<code>Stretch</code> was not changed: a schedule that repeats every 2 hours has no fixed start time."]);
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

  test("a new schedule with an exact stored title changes that row", async () => {
    await stored();
    details = { ...DAILY, title: "water the FERNS", hour: 10, prompt: undefined };
    const { rows } = await turn("telegram");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: "Water the ferns", scheduleHour: 10, prompt: "Two cups each" });
  });

  test("day 7 is Sunday, and an instruction given as a list is stored as text", async () => {
    details = { ...DAILY, days: [7], prompt: ["Two cups each", "Mist the leaves"] };
    const { rows, said } = await turn("telegram");
    expect(rows[0]).toMatchObject({ scheduleDays: [0], prompt: "Two cups each\nMist the leaves" });
    expect(new Date(rows[0]!.nextRunAt!).toLocaleDateString("en-GB", { timeZone: "Europe/Oslo", weekday: "long" })).toBe("Sunday");
    expect(said[1]).toBe("Schedule saved: <code>Water the ferns</code>, Sun at 07:00. Instruction: <code>Two cups each Mist the leaves</code>.");
  });

  test("the first run of a new interval is the one the line names", async () => {
    details = { ...DAILY, hour: 13, minute: 5, interval_ms: 90 * 60_000, timezone: "Asia/Tokyo", prompt: undefined };
    const { rows, said } = await turn("telegram");
    expect(said[1]).toBe("Schedule saved: <code>Water the ferns</code>, every 90 minutes, first at 13:05 (Asia/Tokyo).");
    expect(clockIn("Asia/Tokyo", rows[0]!.nextRunAt!)).toBe("13:05");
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

  test("on web the line is a notice, not a bot message", async () => {
    const conv = await chatState.findOrCreateBotConversation({ botName: "testbot", userId: "u-turn", username: "kari" });
    const events: any[] = [];
    const stop = chatState.subscribe((e) => events.push(e));
    goalAsked = 0;
    await processChatMessage(conv.id, "remind me every day to water the ferns", { name: "testbot", dir: "/tmp/testbot", persona: "p" } as any, { claudeModel: "stub", claudeTimeoutMs: 1000 } as any);
    await extracted();
    stop();
    expect(events.filter((e) => e.type === "message").map((e) => e.message.sender)).toEqual(["user", "bot"]);
    expect(events.filter((e) => e.type === "notice")).toMatchObject([{ conversationId: conv.id, threadId: null, text: `Schedule saved: <code>Water the ferns</code>, every day at 07:00. Instruction: <code>Two cups each</code>.${NO_REMINDERS}` }]);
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
