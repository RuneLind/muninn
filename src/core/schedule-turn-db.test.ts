/**
 * A chat turn that stores a schedule or a goal, through the real `processMessage`,
 * extractors, formatters and test database. Only the models are stubs.
 *
 * Own `bun test` link: `mock.module`.
 */
import { test, expect, describe, mock, beforeEach } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import type { Platform } from "../types.ts";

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
const prompts = { gate: [] as string[], details: [] as string[] };
mock.module("../ai/haiku-direct.ts", () => ({
  backendConnector: (b: string) => b,
  callHaikuWithFallback: async (prompt: string) => {
    const reply = (result: object) => ({ result: JSON.stringify(result), inputTokens: 1, outputTokens: 1, model: "stub" });
    if (prompt.includes("goal detection system")) return reply(goal);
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

setupTestDb();

const DAILY = { has_schedule: true, title: "Water the ferns", task_type: "reminder", hour: 7, minute: 0, prompt: "Two cups each" };

beforeEach(() => {
  modelFails = false;
  gate = { request: "new" };
  details = DAILY;
  goal = { action: "none" };
  beforeDetails = async () => {};
  prompts.gate.length = prompts.details.length = 0;
});

async function turn(platform: Platform, text = "remind me every day to water the ferns", onSay?: (m: string) => Promise<void> | void, onReturn?: () => void) {
  const said: string[] = [];
  const result = await processMessage({
    text, userId: "u-turn", username: "kari", platform,
    botConfig: { name: "testbot", dir: "/tmp/testbot", persona: "p", slackAllowedUserIds: [] } as any,
    config: { claudeModel: "stub", claudeTimeoutMs: 1000 } as any,
    say: async (m) => { await onSay?.(m); said.push(m); },
  });
  onReturn?.();
  await Bun.sleep(50); // the goal extractor reads its rows before it registers
  await waitForPendingExtractions(3000);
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

  test.each([{ request: "NEW!" }, { request: true }, {}, null])("a gate reply outside the four words stores nothing: %j", async (reply) => {
    gate = reply as object;
    expect((await turn("telegram")).rows).toEqual([]);
    expect(prompts.gate).toHaveLength(1);
  });
});

describe("the line in chat", () => {
  test.each([
    ["telegram", "Schedule saved: <code>Water the ferns</code>, every day at 07:00. Instruction: <code>Two cups each</code>."],
    ["web", "Schedule saved: <code>Water the ferns</code>, every day at 07:00. Instruction: <code>Two cups each</code>. No reminder will be sent for it, because reminders only go out on Telegram."],
    ["slack_dm", "Schedule saved: `Water the ferns`, every day at 07:00. Instruction: `Two cups each`. No reminder will be sent for it, because reminders only go out on Telegram."],
    ["slack_assistant", "Schedule saved: `Water the ferns`, every day at 07:00. Instruction: `Two cups each`. No reminder will be sent for it, because reminders only go out on Telegram."],
    ["slack_channel", "Schedule saved: `Water the ferns`, every day at 07:00. No reminder will be sent for it, because reminders only go out on Telegram."],
    ["slack_unknown", "Schedule saved: `Water the ferns`, every day at 07:00. No reminder will be sent for it, because reminders only go out on Telegram."],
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
    details = { has_schedule: true, title: "water the ferns", task_type: "reminder", hour: 9, minute: 0 };
    const { said, rows } = await turn("telegram", "move Water the ferns to 9");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scheduleHour: 9, prompt: "Two cups each" });
    expect(said.slice(1)).toEqual(["Schedule changed: <code>Water the ferns</code>, now every day at 09:00 instead of every day at 07:00."]);
  });

  test("the stored row's platform decides the reminder sentence, not the chat's", async () => {
    await stored();
    details = { ...DAILY, hour: 9 };
    expect((await turn("web")).said[1]).not.toContain("No reminder");
    await deleteTask((await getScheduledTasksForUser("u-turn", "testbot"))[0]!.id);
    await stored({ platform: "web" });
    expect((await turn("telegram")).said[1]).toContain("No reminder");
  });

  test.each([{ hour: 9 }, { prompt: "One cup" }])("an update that finds no row says nothing: %j", async (change) => {
    const id = await stored();
    details = { ...DAILY, ...change };
    const tasks = await import("../db/scheduled-tasks.ts");
    // The row goes after it was matched and before the update.
    const find = tasks.findSimilarTask;
    mock.module("../db/scheduled-tasks.ts", () => ({ ...tasks, findSimilarTask: async (...a: Parameters<typeof find>) => { const row = await find(...a); await deleteTask(id); return row; } }));
    try {
      const { said, rows } = await turn("telegram");
      expect(rows).toEqual([]);
      expect(said).toHaveLength(1);
    } finally {
      mock.module("../db/scheduled-tasks.ts", () => ({ ...tasks, findSimilarTask: find }));
    }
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

describe("a new goal", () => {
  beforeEach(() => {
    gate = { request: "none" };
    goal = { action: "new", title: "Learn *ten* songs", description: "On the piano" };
  });

  test.each([
    ["web", "Goal saved: <code>Learn *ten* songs</code>. No reminder will be sent for it, because reminders only go out on Telegram."],
    ["slack_channel", "Goal saved: `Learn *ten* songs`. No reminder will be sent for it, because reminders only go out on Telegram."],
  ] as const)("from %s is announced with no reminders", async (platform, line) => {
    const { said } = await turn(platform, "I want to learn ten songs");
    expect(await getActiveGoals("u-turn", "testbot")).toHaveLength(1);
    expect(said.slice(1)).toEqual([line]);
  });

  test("from Telegram stays silent, as does a completed one", async () => {
    expect((await turn("telegram", "I want to learn ten songs")).said).toHaveLength(1);
    goal = { action: "completed", completed_goal_title: "Learn *ten* songs" };
    expect((await turn("web", "I learned them")).said).toHaveLength(1);
    expect(await getActiveGoals("u-turn", "testbot")).toEqual([]);
  });
});
