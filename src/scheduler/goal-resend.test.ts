/**
 * Goal reminders and check-ins over many scheduler ticks on the test database, with a write or a
 * send that fails: how often the owner hears from muninn, and how many model calls it costs.
 *
 * Own `bun test` process: `mock.module` on Haiku and the profile refresh.
 */
import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import type { Api } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import { makeGoal } from "../test/fixtures.ts";
import { setupTestDb } from "../test/setup-db.ts";

let modelCalls: string[] = [];
const haiku = await import("../ai/haiku-direct.ts");
mock.module("../ai/haiku-direct.ts", () => ({
  ...haiku,
  callHaikuMessageWithFallback: async (prompt: string) => {
    const title = prompt.match(/Goal: "(.*)"/)![1]!;
    modelCalls.push(title);
    return { text: title, usage: null };
  },
}));
mock.module("./profile-refresh.ts", () => ({ maybeRefreshInterestProfile: async () => {} }));

const { runSchedulerTick } = await import("./runner.ts");
const { getDb } = await import("../db/client.ts");
const goalsDb = await import("../db/goals.ts");
const messagesDb = await import("../db/messages.ts");
const { agentStatus } = await import("../observability/agent-status.ts");

setupTestDb();

const config = { claudeModel: "m" } as unknown as Config;
const bot = { name: "harbourbot", dir: "/nonexistent", persona: "" } as unknown as BotConfig;
const MINUTE = 60_000;

let sent: string[];
/** Chats Telegram refuses. */
let refused: Set<string>;
const api = {
  sendMessage: async (chat: string, text: string) => {
    if (refused.has(chat)) throw new Error("invented refusal");
    sent.push(text);
    return { message_id: 700 + sent.length };
  },
} as unknown as Api;

let now: number;
beforeEach(() => {
  [sent, refused, modelCalls] = [[], new Set(), []];
  now = Date.now();
});
afterEach(() => {
  mock.restore();
  setSystemTime();
});

/** `minutes` ticks, one a minute, on this process's clock; the database keeps the real one. */
async function ticks(minutes: number): Promise<void> {
  for (let i = 0; i < minutes; i++) {
    setSystemTime(new Date((now += MINUTE)));
    await runSchedulerTick(api, config, bot);
  }
}
/** A stale goal: its last check-in is `daysAgo` days old. The oldest is first in line. */
async function stale(title: string, daysAgo: number, userId = "u-ok"): Promise<string> {
  const id = await goalsDb.saveGoal(makeGoal({ title, userId, botName: bot.name }));
  await getDb()`UPDATE goals SET last_checked_at = now() - ${daysAgo + " days"}::interval WHERE id = ${id}`;
  return id;
}
async function dueReminder(title: string, userId = "u-ok"): Promise<string> {
  const id = await goalsDb.saveGoal(makeGoal({ title, userId, botName: bot.name }));
  await getDb()`UPDATE goals SET last_checked_at = now(), deadline = now() + interval '2 hours' WHERE id = ${id}`;
  return id;
}
const failing = (target: object, name: string, times: number) => {
  const spy = spyOn(target as Record<string, () => Promise<unknown>>, name);
  for (let i = 0; i < times; i++) spy.mockRejectedValueOnce(new Error(`invented: ${name}`));
};

describe.each([
  ["reminder", dueReminder, "updateGoalReminderSentAt", "reminder_sent_at", "goal_reminder"],
  ["check-in", (title: string, userId?: string) => stale(title, 5, userId), "updateGoalCheckedAt", "last_checked_at", "goal_checkin"],
] as const)("a goal %s", (_kind, due, stampName, column, rootName) => {
  const stampedNow = async () => (await getDb()`SELECT ${getDb()(column)} > now() - interval '1 minute' IS TRUE AS done FROM goals`)[0]!.done;
  /** The one finished trace of a goal message. */
  const root = async () => {
    const roots = () => getDb()`SELECT status, attributes->>'error' AS error FROM traces WHERE name = ${rootName} AND duration_ms IS NOT NULL`;
    for (let i = 0; i < 100 && (await roots()).length === 0; i++) await Bun.sleep(20);
    return [...(await roots())];
  };

  test("whose message cannot be saved is sent once", async () => {
    await due("paint");
    failing(messagesDb, "saveMessage", 1);
    await ticks(3);
    expect([sent, modelCalls.length, await stampedNow()]).toEqual([["paint"], 1, true]);
    expect(await root()).toEqual([{ status: "error", error: "sent, but not saved: invented: saveMessage" }]);
    expect(agentStatus.getRecentCompleted().at(-1)!.status).toBe("error");
  });

  test("whose save and stamps fail is sent once, and stamped when the database is back", async () => {
    await due("paint");
    failing(messagesDb, "saveMessage", 1);
    failing(goalsDb, stampName, 3);
    await ticks(3);
    expect([sent, modelCalls.length, await stampedNow()]).toEqual([["paint"], 1, false]);
    expect(await root()).toEqual([{ status: "error", error: `sent, but not stamped: invented: ${stampName}\nsent, but not saved: invented: saveMessage` }]);
    await ticks(2);
    expect([sent, await stampedNow()]).toEqual([["paint"], true]);
  });

  test("whose stamp took effect without an answer is not skipped the next time it is due", async () => {
    const id = await due("paint");
    const real = goalsDb[stampName];
    spyOn(goalsDb, stampName).mockImplementationOnce(async (goalId: string) => {
      await real(goalId);
      throw new Error("invented: the connection closed");
    });
    await ticks(1);
    await getDb()`UPDATE goals SET ${getDb()(column)} = now() - interval '4 days' WHERE id = ${id}`;
    await ticks(1);
    expect(sent).toEqual(["paint", "paint"]);
  });

  test("whose send failed is tried again, and is not marked before it got out", async () => {
    await due("paint", "u-refused");
    refused.add("u-refused");
    await ticks(1);
    expect([sent, await stampedNow()]).toEqual([[], false]);
    refused.clear();
    await ticks(6);
    expect([sent, await stampedNow()]).toEqual([["paint"], true]);
  });
});

describe("a check-in that always fails", () => {
  test("the next stale goal is sent in the same tick, and the failing one is not tried again on every tick", async () => {
    await stale("refused", 9, "u-refused");
    await stale("paint", 5);
    refused.add("u-refused");
    await ticks(1);
    expect([sent, modelCalls]).toEqual([["paint"], ["refused", "paint"]]);
    await ticks(3);
    expect(modelCalls.length).toBe(2);
  });

  test("its waits grow, and end at an hour", async () => {
    await stale("refused", 9, "u-refused");
    refused.add("u-refused");
    const triedAt: number[] = [];
    for (let minute = 0; minute < 200; minute++) {
      const before = modelCalls.length;
      await ticks(1);
      if (modelCalls.length > before) triedAt.push(minute);
    }
    expect(triedAt).toEqual([0, 5, 20, 65, 125, 185]);
  });

  test("a check-in that got out starts the waits over", async () => {
    const id = await stale("paint", 9, "u-refused");
    refused.add("u-refused");
    await ticks(6); // failed twice: the next wait would be 15 minutes
    refused.clear();
    await ticks(15);
    expect(sent).toEqual(["paint"]);
    await getDb()`UPDATE goals SET last_checked_at = now() - interval '4 days' WHERE id = ${id}`;
    refused.add("u-refused");
    modelCalls = [];
    await ticks(6);
    expect(modelCalls.length).toBe(2);
  });

  test("one tick makes two model calls at most, and goals that wait do not fill the list", async () => {
    for (let i = 0; i < 7; i++) await stale(`refused ${i}`, 20 - i, "u-refused");
    await stale("paint", 5);
    refused.add("u-refused");
    await ticks(1);
    expect(modelCalls).toEqual(["refused 0", "refused 1"]);
    await ticks(3);
    expect([sent, modelCalls.length]).toEqual([["paint"], 8]);
  });

  test("one check-in a tick when they succeed", async () => {
    await stale("paint", 9);
    await stale("sail", 5);
    await ticks(1);
    expect(sent).toEqual(["paint"]);
    await ticks(1);
    expect(sent).toEqual(["paint", "sail"]);
  });
});
