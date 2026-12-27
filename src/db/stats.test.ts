import { test, expect, describe } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { makeMessage, makeMemory, makeGoal, makeScheduledTask, makeWatcher } from "../test/fixtures.ts";
import { saveMessage } from "./messages.ts";
import { saveMemory } from "./memories.ts";
import { saveGoal, updateGoalStatus } from "./goals.ts";
import { saveScheduledTask } from "./scheduled-tasks.ts";
import { getDashboardStats, getUsersSummary } from "./stats.ts";
import { getDb } from "./client.ts";
import { cleanupOldMessages } from "./chat-text-retention.ts";
import { switchThread } from "./threads.ts";

setupTestDb();

describe("stats", () => {
  test("getDashboardStats returns zeros for empty DB", async () => {
    const stats = await getDashboardStats();
    expect(stats.totalMessages).toBe(0);
    expect(stats.messagesToday).toBe(0);
    expect(stats.memoriesCount).toBe(0);
    expect(stats.activeGoalsCount).toBe(0);
    expect(stats.completedGoalsCount).toBe(0);
    expect(stats.scheduledTasksCount).toBe(0);
    expect(stats.totalTokens).toBe(0);
    expect(stats.tokensToday).toBe(0);
    expect(stats.avgResponseMs).toBe(0);
  });

  test("getDashboardStats counts messages", async () => {
    await saveMessage(makeMessage({ content: "msg 1" }));
    await saveMessage(makeMessage({ content: "msg 2" }));

    const stats = await getDashboardStats();
    expect(stats.totalMessages).toBe(2);
    expect(stats.messagesToday).toBe(2);
  });

  test("getDashboardStats counts tokens", async () => {
    await saveMessage(makeMessage({ inputTokens: 100, outputTokens: 50, role: "assistant" }));

    const stats = await getDashboardStats();
    expect(stats.totalTokens).toBeGreaterThanOrEqual(150);
    expect(stats.tokensToday).toBeGreaterThanOrEqual(150);
  });

  test("getDashboardStats counts memories", async () => {
    await saveMemory(makeMemory());
    await saveMemory(makeMemory());

    const stats = await getDashboardStats();
    expect(stats.memoriesCount).toBe(2);
  });

  test("getDashboardStats counts goals by status", async () => {
    await saveGoal(makeGoal({ title: "active goal 1" }));
    await saveGoal(makeGoal({ title: "active goal 2" }));
    const id3 = await saveGoal(makeGoal({ title: "completed goal" }));
    await updateGoalStatus(id3, "completed");

    const stats = await getDashboardStats();
    expect(stats.activeGoalsCount).toBe(2);
    expect(stats.completedGoalsCount).toBe(1);
  });

  test("getDashboardStats counts scheduled tasks", async () => {
    await saveScheduledTask(makeScheduledTask());

    const stats = await getDashboardStats();
    expect(stats.scheduledTasksCount).toBe(1);
  });

  test("getDashboardStats calculates avg response time", async () => {
    await saveMessage(makeMessage({ role: "assistant", durationMs: 1000 }));
    await saveMessage(makeMessage({ role: "assistant", durationMs: 2000 }));

    const stats = await getDashboardStats();
    expect(stats.avgResponseMs).toBe(1500);
  });

  test("getDashboardStats includes messagesByDay array", async () => {
    const stats = await getDashboardStats();
    expect(stats.messagesByDay).toBeArray();
    expect(stats.messagesByDay.length).toBe(7);
    expect(stats.messagesByDay[0]!).toHaveProperty("date");
    expect(stats.messagesByDay[0]!).toHaveProperty("count");
  });

  test("getDashboardStats includes tokensByDay array", async () => {
    const stats = await getDashboardStats();
    expect(stats.tokensByDay).toBeArray();
    expect(stats.tokensByDay.length).toBe(7);
    expect(stats.tokensByDay[0]!).toHaveProperty("date");
    expect(stats.tokensByDay[0]!).toHaveProperty("mainTokens");
    expect(stats.tokensByDay[0]!).toHaveProperty("haikuTokens");
  });

  test("the Haiku tokens hold the watchers' tokens, in the totals and per day, for one bot and for all", async () => {
    const sql = getDb();
    for (const [bot, times] of [["bot1", 1], ["bot2", 100]] as const) {
      await sql`INSERT INTO messages (user_id, bot_name, role, content, input_tokens, output_tokens) VALUES ('u1', ${bot}, 'assistant', 'x', ${times}, 0)`;
      await sql`INSERT INTO haiku_usage (source, bot_name, input_tokens, output_tokens) VALUES ('memory', ${bot}, ${2 * times}, 0), ('watcher-email', ${bot}, 0, ${4 * times})`;
    }
    for (const [bot, n] of [["bot1", 1], [undefined, 101]] as const) {
      const stats = await getDashboardStats(bot);
      expect(stats).toMatchObject({ totalTokens: 7 * n, tokensToday: 7 * n, watcherTokensTotal: 4 * n, watcherTokensToday: 4 * n });
      expect(stats.tokensByDay.at(-1)).toMatchObject({ mainTokens: n, haikuTokens: 6 * n, watcherTokens: 4 * n });
    }
  });

  test("getDashboardStats filters by botName", async () => {
    await saveMessage(makeMessage({ botName: "bot1", content: "bot1 msg" }));
    await saveMessage(makeMessage({ botName: "bot2", content: "bot2 msg" }));

    const stats = await getDashboardStats("bot1");
    expect(stats.totalMessages).toBe(1);
  });

  test("first seen survives the retention sweep, and is never later than the first message or the user row", async () => {
    const sql = getDb();
    // [user, user row's age, message ages]
    for (const [id, rowAge, ages] of [
      ["row-first", 400, [365, 5]],
      ["message-first", 30, [60]],
      ["all-swept", 400, [365]],
      ["silent", 20, []],
    ] as const) {
      await sql`INSERT INTO users (id, username, created_at) VALUES (${id}, ${id}, NOW() - make_interval(days => ${rowAge}))`;
      await switchThread(id, "bot1", "main");
      for (const age of ages) {
        await sql`
          INSERT INTO messages (user_id, bot_name, role, content, created_at)
          VALUES (${id}, 'bot1', 'user', 'x', NOW() - make_interval(days => ${age}))`;
      }
    }
    const firstSeenDays = async (bot?: string) =>
      Object.fromEntries((await getUsersSummary(bot)).map((u) => [u.userId, Math.round((Date.now() - u.firstSeen) / 86_400_000)]));
    const expected = { "row-first": 400, "message-first": 60, "all-swept": 400, silent: 20 };
    const before = await firstSeenDays();
    await cleanupOldMessages(90);
    expect({ before, after: await firstSeenDays(), afterForBot: await firstSeenDays("bot1") })
      .toEqual({ before: expected, after: expected, afterForBot: expected });
  });
});
