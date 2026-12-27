/** On the shared instance no property of a log line holds what a person wrote to the bot, or a title
 *  made of it; on any other the line says what it always said. The routes' lines: `shared-log.test.ts`
 *  in `src/dashboard/routes/`. */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import type { App } from "@slack/bolt";
import type { WebClient } from "@slack/web-api";
import type { Api, Context } from "grammy";
import * as haiku from "../ai/haiku-direct.ts";
import type { BotConfig } from "../bots/config.ts";
import { createVoiceHandler } from "../bot/voice-handler.ts";
import type { Config } from "../config.ts";
import * as goals from "../db/goals.ts";
import * as messages from "../db/messages.ts";
import * as tasks from "../db/scheduled-tasks.ts";
import * as threads from "../db/threads.ts";
import * as traces from "../db/traces.ts";
import { extractGoalAsync } from "../goals/detector.ts";
import { activityLog } from "../observability/activity-log.ts";
import { extractScheduleAsync } from "../scheduler/detector.ts";
import { runGoalRemindersFromList } from "../scheduler/goal-runner.ts";
import { runScheduledTasksFromList } from "../scheduler/task-executor.ts";
import { makePostToChannel } from "../slack/cache.ts";
import { createAssistantHandler } from "../slack/handlers/assistant-dm.ts";
import { registerChannelMentionHandler } from "../slack/handlers/channel-mention.ts";
import { handleDirectMessage } from "../slack/handlers/direct-message.ts";
import { handleThreadFollowUp } from "../slack/handlers/thread-follow-up.ts";
import { loggedOn } from "../test/logged.ts";
import type { Goal, ScheduledTask } from "../types.ts";
import * as stt from "../voice/stt.ts";
import { handleDelTopicCommand, handleTopicCommand } from "./topic-commands.ts";

const TITLE = "Kari Zeppelin owes tax";
/** Longer than any line shows. */
const WROTE = `${TITLE}, ${"and why ".repeat(12)}`.trim();
const ID = "11111111-2222-4333-8444-555555555555";
const BOT = { name: "ola", telegramBotToken: "t" } as BotConfig;
const CONFIG = {} as Config;

const nothing = async () => {};
const spies: { mockRestore(): void }[] = [];
const goalsOpen = spyOn(goals, "getActiveGoals");
const similar = spyOn(tasks, "findSimilarTask");
const model = spyOn(haiku, "callHaikuWithFallback");
beforeAll(() => {
  spies.push(
    goalsOpen, similar, model,
    spyOn(goals, "saveGoal").mockResolvedValue(ID), spyOn(goals, "updateGoalStatus").mockImplementation(nothing), spyOn(goals, "updateGoalReminderSentAt").mockImplementation(nothing),
    spyOn(tasks, "saveScheduledTask").mockResolvedValue(ID), spyOn(tasks, "updateTaskPrompt").mockImplementation(nothing), spyOn(tasks, "updateTaskLastRun").mockImplementation(nothing),
    spyOn(tasks, "updateScheduledTask").mockResolvedValue(null),
    // Two Telegram messages long.
    spyOn(haiku, "callHaikuMessageWithFallback").mockResolvedValue({ text: "word ".repeat(1500), usage: null }),
    spyOn(messages, "saveMessage").mockResolvedValue(ID),
    spyOn(threads, "getActiveThreadId").mockResolvedValue(ID), spyOn(threads, "getOrCreateSlackThread").mockResolvedValue(ID),
    spyOn(threads, "switchThread").mockResolvedValue({ id: ID, name: TITLE.toLowerCase() } as threads.Thread), spyOn(threads, "getThreadMessageCount").mockResolvedValue(3),
    spyOn(threads, "getActiveThread").mockResolvedValue(null), spyOn(threads, "deleteThread").mockResolvedValue(true),
    spyOn(traces, "saveSpan").mockResolvedValue(undefined as never), spyOn(traces, "updateSpan").mockResolvedValue(undefined as never),
    spyOn(activityLog, "push").mockReturnValue(undefined as never),
    spyOn(stt, "transcribeVoice").mockResolvedValue(WROTE),
  );
});
afterAll(() => spies.forEach((s) => s.mockRestore()));

/** Runs until a line says `last`: an extraction is not waited for by its caller. */
const until = (last: string, run: () => unknown) => async (lines: readonly string[]) => {
  await run();
  for (let i = 0; i < 200 && !lines.some((l) => l.includes(last)); i++) await Bun.sleep(5);
};
const goal = (reply: object, open: Partial<Goal>[] = []) => until("Goal", () => {
  model.mockResolvedValue({ result: JSON.stringify(reply) } as never);
  goalsOpen.mockResolvedValue(open as Goal[]);
  extractGoalAsync({ userId: "u1", botName: "ola", userMessage: WROTE, assistantResponse: "ok", platform: "web" } as Parameters<typeof extractGoalAsync>[0], CONFIG);
});
const schedule = (reply: object, found: Partial<ScheduledTask> | null) => until("Scheduled task", () => {
  model.mockResolvedValue({ result: JSON.stringify({ has_schedule: true, title: TITLE, task_type: "reminder", hour: 8, minute: 0, prompt: "p", ...reply }) } as never);
  similar.mockResolvedValue(found as ScheduledTask | null);
  extractScheduleAsync({ userId: "u1", botName: "ola", userMessage: WROTE, assistantResponse: "ok", platform: "web" } as Parameters<typeof extractScheduleAsync>[0], CONFIG);
});
const FOUND = { id: ID, title: TITLE, prompt: "p", scheduleHour: 8, scheduleMinute: 0, scheduleDays: null, scheduleIntervalMs: null };

/** Telegram takes the first of two messages. */
const telegram = () => {
  let sent = 0;
  return { sendMessage: async () => { if (sent++) throw new Error("gone"); return { message_id: 1 }; } } as unknown as Api;
};
const slack = () => {
  const client = {
    users: { info: async () => ({ user: { id: "U1", name: "ola" } }) },
    chat: { postMessage: async () => ({ ts: "1", channel: "C1" }), update: nothing, delete: nothing },
    conversations: { list: async () => ({ channels: [{ id: "C0HELP", name: "help" }] }), info: async () => ({ channel: { name: "help" } }), replies: async () => ({ messages: [] }), history: async () => ({ messages: [] }) },
    assistant: { threads: { setStatus: nothing } },
  };
  const events: ((a: object) => Promise<void>)[] = [];
  const app = { client, event: (_: string, on: (a: object) => Promise<void>) => void events.push(on) } as unknown as App;
  return { app, client: client as unknown as WebClient, said: (a: object) => events[0]!(a) };
};
const voice = async () => {
  const download = spyOn(globalThis, "fetch").mockImplementation((async () => new Response("x")) as unknown as typeof fetch);
  // Ends the turn right after the line about what was heard.
  const next = spyOn(threads, "getActiveThreadId").mockRejectedValueOnce(new Error("far enough"));
  try {
    const ctx = { message: { voice: { file_id: "f" } }, from: { id: 7, username: "ola" }, api: { getFile: async () => ({ file_path: "p" }) }, reply: nothing };
    await expect(createVoiceHandler(CONFIG, BOT)(ctx as unknown as Context)).rejects.toThrow("far enough");
  } finally {
    download.mockRestore();
    next.mockResolvedValue(ID);
  }
};

const SHORT = `(${TITLE.length} characters)`;
const CUT = `${WROTE.slice(0, 80)}...`;
const LONG = `(${WROTE.length} characters)`;
const LINES: [string, (lines: readonly string[]) => Promise<unknown>, there: string, here: string][] = [
  ["a new goal", goal({ action: "new", title: TITLE }), `Goal detected: "${TITLE}" (id: ${ID})`, `Goal detected: "${SHORT}" (id: ${ID})`],
  ["a goal that is reached", goal({ action: "completed", completed_goal_title: TITLE }, [{ id: ID, title: TITLE }]), `Goal completed: "${TITLE}" (id: ${ID})`, `Goal completed: "${SHORT}" (id: ${ID})`],
  ["a goal the model made up, its title for an id", goal({ action: "completed", completed_goal_title: TITLE, completed_goal_id: TITLE }), `detected for "${TITLE}" (id: ${TITLE}) but no`, `detected for "${SHORT}" (id: ${SHORT}) but no`],
  ["a new task", schedule({}, null), `Scheduled task detected: "${TITLE}" (reminder, id: ${ID})`, `Scheduled task detected: "${SHORT}" (reminder, id: ${ID})`],
  ["a task that is there", schedule({}, FOUND), `skipped (duplicate): "${TITLE}" (reminder, id: ${ID})`, `skipped (duplicate): "${SHORT}" (reminder, id: ${ID})`],
  ["a task with another prompt", schedule({ prompt: "q" }, FOUND), `updated (duplicate detected): "${TITLE}" (reminder, id: ${ID})`, `updated (duplicate detected): "${SHORT}" (reminder, id: ${ID})`],
  ["a task at another hour", schedule({ hour: 9 }, FOUND), `rescheduled (duplicate detected): "${TITLE}" (reminder, id: ${ID})`, `rescheduled (duplicate detected): "${SHORT}" (reminder, id: ${ID})`],
  ["a task that runs", () => runScheduledTasksFromList(telegram(), CONFIG, BOT, [{ ...FOUND, userId: "u1", taskType: "reminder" } as ScheduledTask]), `Scheduled task fired: "${TITLE}" (reminder) to user u1`, `Scheduled task fired: "${ID} ${SHORT}" (reminder) to user u1`],
  ["a task whose message is cut short", () => runScheduledTasksFromList(telegram(), CONFIG, BOT, [{ ...FOUND, userId: "u1", taskType: "reminder" } as ScheduledTask]), `Telegram message "${TITLE}" cut short`, `Telegram message "${ID} ${SHORT}" cut short`],
  ["a reminder of a goal", () => runGoalRemindersFromList(telegram(), CONFIG, BOT, [{ id: ID, userId: "u1", title: TITLE, tags: [] } as unknown as Goal]), `Goal reminder sent: "${TITLE}" to user u1`, `Goal reminder sent: "${ID} ${SHORT}" to user u1`],
  ["a reminder that is cut short", () => runGoalRemindersFromList(telegram(), CONFIG, BOT, [{ id: ID, userId: "u1", title: TITLE, tags: [] } as unknown as Goal]), `Telegram message "Goal reminder: ${TITLE}" cut short`, `Telegram message "Goal reminder: ${ID} ${SHORT}" cut short`],
  ["a topic opened by its name", () => handleTopicCommand("u1", "ola", TITLE, nothing), `switched to topic "${TITLE.toLowerCase()}" (3 msgs)`, `switched to topic "${ID} ${SHORT}" (3 msgs)`],
  ["a topic deleted by its name", () => handleDelTopicCommand("u1", "ola", TITLE, nothing), `User u1 deleted topic "${TITLE}"`, `User u1 deleted topic "${SHORT}"`],
  ["a voice message", voice, `Voice from ola: "${CUT}" (STT:`, `Voice from ola: "${LONG}" (STT:`],
  ["a message on Slack", async () => {
    const s = slack();
    await handleDirectMessage(s.app, s.client, BOT, nothing, nothing, "U1", WROTE, "D1");
  }, `DM from ola (U1): "${CUT}"`, `DM from ola (U1): "${LONG}"`],
  ["a message to the assistant on Slack", async () => {
    const s = slack();
    const { userMessage } = createAssistantHandler(s.app, BOT, nothing) as unknown as { userMessage: ((a: object) => Promise<void>)[] };
    await userMessage[0]!({ message: { text: WROTE, user: "U1" }, say: nothing, setStatus: nothing });
  }, `Assistant message from ola (U1): "${CUT}"`, `Assistant message from ola (U1): "${LONG}"`],
  ["a mention in a channel", async () => {
    const s = slack();
    registerChannelMentionHandler(s.app, BOT, nothing, () => {});
    await s.said({ event: { user: "U1", text: `<@B1> ${WROTE}`, ts: "1", channel: "C1" }, client: s.client });
  }, `Channel mention from ola (U1) in #help: "${CUT}"`, `Channel mention from ola (U1) in #help: "${LONG}"`],
  ["a later message in a channel's thread", async () => {
    const s = slack();
    expect(await handleThreadFollowUp(s.app, s.client, BOT, nothing, () => true, "U1", WROTE, "C1", "1")).toBe(true);
  }, `Thread follow-up from ola (U1) in #help: "${CUT}"`, `Thread follow-up from ola (U1) in #help: "${LONG}"`],
  ["a post to a channel", () => makePostToChannel(slack().client, "ola")("C1", WROTE), `resolved="C1", message="${WROTE.slice(0, 100)}"`, `resolved="(2 characters)", message="${LONG}"`],
  ["a post to a channel that is not there", () => makePostToChannel(slack().client, "ola")(`#${TITLE}`, "hi"), `channel="#${TITLE}" → resolved="${TITLE}"`, `channel="(${TITLE.length + 1} characters)" → resolved="${SHORT}"`],
  ["a post to a name that looks like a channel's id", () => makePostToChannel(slack().client, "ola")("CZEPPELIN", "hi"), 'channel="CZEPPELIN" → resolved="CZEPPELIN"', 'channel="(9 characters)" → resolved="(9 characters)"'],
];

test.each(LINES)("%s: its words are in the log elsewhere and not on the shared instance", async (_, run, there, here) => {
  expect(await loggedOn("default", run)).toContain(there);
  const shared = await loggedOn("nais", run);
  expect(shared).toContain(here);
  expect(shared).not.toMatch(/zeppelin/i);
});

test.each(["default", "nais"] as const)("a post to a channel Slack has names it: %s", async (profile) => {
  // Asked for, then from the cache.
  for (const channel of ["#help", "help"]) {
    expect(await loggedOn(profile, () => makePostToChannel(slack().client, "ola")(channel, "hi"))).toContain(`channel="${channel}" → resolved="C0HELP"`);
  }
});

/** What the model answers is JSON, so a title or an id can be anything: the value, and how a line and its property show it. */
const ODD: [unknown, string, string][] = [[42, "42", "42"], [{ of: TITLE }, "[object Object]", "{"], [[TITLE], TITLE, "["]];
const odd = ODD.flatMap(([value, text, property]) => ([
  [`Goal detected: "${text}"`, `title: ${property}`, "title", goal({ action: "new", title: value })],
  [`Goal completion detected for "" (id: ${text})`, `goalId: ${property}`, "goalId", goal({ action: "completed", completed_goal_id: value })],
  [`Scheduled task detected: "${text}"`, `title: ${property}`, "title", schedule({ title: value }, null)],
  [`Scheduled task skipped (duplicate): "${text}"`, `title: ${property}`, "title", schedule({ title: value }, FOUND)],
  [`Scheduled task updated (duplicate detected): "${text}"`, `title: ${property}`, "title", schedule({ title: value, prompt: "q" }, FOUND)],
  [`Scheduled task rescheduled (duplicate detected): "${text}"`, `title: ${property}`, "title", schedule({ title: value, hour: 9 }, FOUND)],
] as [string, string, string, (lines: readonly string[]) => Promise<unknown>][]).map((line) => [...line, typeof value] as const));
test.each(odd)("%s, with the property %s: on the shared instance only its kind", async (line, property, key, run, kind) => {
  const there = await loggedOn("default", run);
  expect(there).toContain(line);
  expect(there).toContain(property);
  const shared = await loggedOn("nais", run);
  expect(shared).toContain(line.slice(0, line.indexOf('"')));
  expect(shared).toContain(`${key}: "(no text: ${kind})"`);
  expect(shared).not.toMatch(/zeppelin/i);
});

test("a short message is whole in the log elsewhere", async () => {
  const s = slack();
  expect(await loggedOn("default", () => handleDirectMessage(s.app, s.client, BOT, nothing, nothing, "U1", TITLE, "D1"))).toContain(`DM from ola (U1): "${TITLE}" {`);
});
