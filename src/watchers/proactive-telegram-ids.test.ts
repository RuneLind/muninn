/**
 * A reaction on a proactive Telegram message becomes a `message_feedback` row: each
 * sender run for real against the test database, then the real reaction handler.
 *
 * Own `bun test` process: `mock.module` on two checkers and the Haiku router.
 */
import { test, expect, describe, beforeEach, mock } from "bun:test";
import type { Api, Context } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import type { WatcherAlert } from "../types.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { makeGoal, makeScheduledTask, makeWatcher } from "../test/fixtures.ts";

let checker: () => Promise<WatcherAlert[]>;
const news = await import("./news.ts");
mock.module("./news.ts", () => ({ ...news, checkNews: () => checker() }));
const committer = await import("./wiki-committer.ts");
mock.module("./wiki-committer.ts", () => ({ ...committer, checkWikiCommitter: () => checker() }));
const haiku = await import("../ai/haiku-direct.ts");
mock.module("../ai/haiku-direct.ts", () => ({
  ...haiku,
  callHaikuMessageWithFallback: async () => ({ text: "A made-up goal message", usage: null }),
}));

const { runWatchers } = await import("./runner.ts");
const { handleWatcherFailure } = await import("./run-health.ts");
const { runScheduledTasksFromList } = await import("../scheduler/task-executor.ts");
const { runGoalRemindersFromList, runGoalCheckinsFromList } = await import("../scheduler/goal-runner.ts");
const { createReactionHandler } = await import("../bot/reaction-handler.ts");
const { getDb } = await import("../db/client.ts");
const { getMessageByTelegramId, saveMessage } = await import("../db/messages.ts");
const { saveWatcher, getWatcherById } = await import("../db/watchers.ts");
const { saveScheduledTask, getScheduledTaskById } = await import("../db/scheduled-tasks.ts");
const { saveGoal, getGoalById } = await import("../db/goals.ts");
const { upsertUserSettings } = await import("../db/user-settings.ts");

setupTestDb();

const CHAT = 4242;
const USER = String(CHAT);
const config = { claudeModel: "sonnet" } as Config;
const bot = { name: "testbot", dir: "/nonexistent", persona: "" } as BotConfig;

let lastId: number;
const api = { sendMessage: async () => ({ message_id: ++lastId }) } as unknown as Api;

beforeEach(() => {
  lastId = 700;
  checker = async () => [{ id: "a1", source: "news", sender: "Example Times", subject: "Invented headline", summary: "An invented headline", urgency: "low" }];
});

async function runWatcher(over: Parameters<typeof makeWatcher>[0] | { type: "wiki-committer"; userId: string }) {
  const id = await saveWatcher({ ...makeWatcher({ userId: USER }), type: "news", ...over });
  await runWatchers(api, bot, undefined, [(await getWatcherById(id))!]);
  return (await getWatcherById(id))!;
}

const senders: [string, () => Promise<unknown>][] = [
  ["watcher:news", () => runWatcher({})],
  // Called directly: a throwing checker in `runWatchers` also leaves an unhandled rejection
  // (`raw.finally(…)` in runner.ts), which fails a bun test.
  ["watcher:health", async () => {
    const id = await saveWatcher(makeWatcher({ userId: USER, intervalMs: 7 * 24 * 3_600_000 })); // weekly: escalates at once
    await handleWatcherFailure(api, (await getWatcherById(id))!, bot.name, "invented outage", false);
  }],
  ["task:custom", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ userId: USER, taskType: "custom" }));
    await runScheduledTasksFromList(api, config, bot, [(await getScheduledTaskById(id))!]);
  }],
  ["goal:reminder", async () => {
    const id = await saveGoal(makeGoal({ userId: USER }));
    await runGoalRemindersFromList(api, config, bot, [(await getGoalById(id))!]);
  }],
  ["goal:checkin", async () => {
    const id = await saveGoal(makeGoal({ userId: USER }));
    await runGoalCheckinsFromList(api, config, bot, [(await getGoalById(id))!]);
  }],
];

describe("a 👍 on a proactive message is stored", () => {
  test.each(senders)("%s", async (source, send) => {
    await send();
    expect(lastId).toBe(701);
    const owner = await getMessageByTelegramId(bot.name, CHAT, 701);

    await createReactionHandler(config, bot)({
      from: { id: CHAT },
      messageReaction: { chat: { id: CHAT }, message_id: 701, old_reaction: [], new_reaction: [{ type: "emoji", emoji: "👍" }] },
    } as unknown as Context);

    const rows = await getDb()`
      SELECT f.message_id, f.value, f.raw, f.source AS via, m.source, m.telegram_chat_id, m.telegram_message_id
      FROM message_feedback f JOIN messages m ON m.id = f.message_id`;
    expect([...rows]).toEqual([{
      message_id: owner!.id, value: 1, raw: "👍", via: "telegram_reaction", source,
      telegram_chat_id: String(CHAT), telegram_message_id: "701",
    }]);
  });
});

describe("a reaction in another bot's chat with the same ids", () => {
  // Private chats: the chat id is the user's id for every bot, and each bot counts its own messages.
  const react = (botName: string, emoji?: string) => createReactionHandler(config, { ...bot, name: botName })({
    from: { id: CHAT },
    messageReaction: { chat: { id: CHAT }, message_id: 701, old_reaction: [], new_reaction: emoji ? [{ type: "emoji", emoji }] : [] },
  } as unknown as Context);
  const votes = async () => (await getDb()`SELECT value, bot_name FROM message_feedback`).map((r) => ({ ...r }));

  test("neither changes nor removes this bot's vote", async () => {
    await runWatcher({});
    await react(bot.name, "👍");
    await react("otherbot", "👎");
    expect(await votes()).toEqual([{ value: 1, bot_name: bot.name }]);
    await react("otherbot");
    expect(await votes()).toEqual([{ value: 1, bot_name: bot.name }]);
  });

  test("lands on each bot's own row when both have one", async () => {
    await runWatcher({});
    await saveMessage({ userId: USER, botName: "otherbot", role: "assistant", content: "An invented reply", telegramChatId: USER, telegramMessageId: 701 });
    await react(bot.name, "👍");
    await react("otherbot", "👎");
    const rows = await getDb()`SELECT m.bot_name, f.value FROM message_feedback f JOIN messages m ON m.id = f.message_id ORDER BY f.value`;
    expect([...rows].map((r) => ({ ...r }))).toEqual([{ bot_name: "otherbot", value: -1 }, { bot_name: bot.name, value: 1 }]);
  });
});

describe("a row without a Telegram id", () => {
  const savedRows = () => getDb()`SELECT telegram_chat_id, telegram_message_id FROM messages`;

  test("a wiki-committer run in quiet hours saves its row and sends nothing", async () => {
    const hour = new Date().getUTCHours();
    await upsertUserSettings(USER, { quietStart: hour, quietEnd: (hour + 2) % 24, timezone: "UTC" });
    await runWatcher({ type: "wiki-committer", userId: USER });
    expect(lastId).toBe(700);
    expect([...(await savedRows())]).toEqual([{ telegram_chat_id: null, telegram_message_id: null }]);
  });

  test("a chat id that is not a number saves the row and records the alert as delivered", async () => {
    const after = await runWatcher({ userId: "not-a-number" });
    expect(lastId).toBe(701);
    expect([...(await savedRows())]).toEqual([{ telegram_chat_id: null, telegram_message_id: null }]);
    expect(after.lastNotifiedIds).toContain("a1");
  });
});
