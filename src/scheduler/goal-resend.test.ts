/**
 * Goal reminders, check-ins and scheduled tasks over many scheduler ticks on the test database, with a write or a
 * send that fails: how often the owner hears from muninn, and how many model calls it costs.
 *
 * Own `bun test` process: `mock.module` on Haiku and the profile refresh.
 */
import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import type { Api } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import { makeGoal, makeScheduledTask } from "../test/fixtures.ts";
import { setupTestDb } from "../test/setup-db.ts";

let modelCalls: string[] = [];
const haiku = await import("../ai/haiku-direct.ts");
mock.module("../ai/haiku-direct.ts", () => ({
  ...haiku,
  callHaikuMessageWithFallback: async (prompt: string) => {
    const title = prompt.match(/(?:Goal|Reminder): "(.*)"/)![1]!;
    modelCalls.push(title);
    return { text: title, usage: null };
  },
}));
mock.module("./profile-refresh.ts", () => ({ maybeRefreshInterestProfile: async () => {} }));

const { runSchedulerTick } = await import("./runner.ts");
const { runScheduledTasksFromList } = await import("./task-executor.ts");
const { getDb } = await import("../db/client.ts");
const goalsDb = await import("../db/goals.ts");
const tasksDb = await import("../db/scheduled-tasks.ts");
const messagesDb = await import("../db/messages.ts");
const watchers = await import("../watchers/runner.ts");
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
async function ticks(minutes: number, who = bot): Promise<void> {
  for (let i = 0; i < minutes; i++) {
    setSystemTime(new Date((now += MINUTE)));
    await runSchedulerTick(api, config, who);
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

describe("a scheduled task", () => {
  const DAY = 24 * 60 * MINUTE;
  async function dueTask(title: string, over: Parameters<typeof makeScheduledTask>[0] = {}): Promise<string> {
    const id = await tasksDb.saveScheduledTask(makeScheduledTask({ title, userId: "u-ok", botName: bot.name, scheduleIntervalMs: DAY, ...over }));
    await getDb()`UPDATE scheduled_tasks SET next_run_at = now() - interval '1 second' WHERE id = ${id}`;
    return id;
  }
  const moved = async () => (await getDb()`SELECT next_run_at > now() AS moved FROM scheduled_tasks`)[0]!.moved;
  const span = async () => {
    const spans = () => getDb()`SELECT status, attributes->>'error' AS error FROM traces WHERE name = 'task:reminder' AND duration_ms IS NOT NULL`;
    for (let i = 0; i < 100 && (await spans()).length === 0; i++) await Bun.sleep(20);
    return [...(await spans())];
  };

  test("whose save and next time both fail is sent once, and has its next time at the next tick", async () => {
    await dueTask("paint");
    failing(messagesDb, "saveMessage", 1);
    failing(tasksDb, "updateTaskLastRun", 2);
    await ticks(2);
    expect([sent, modelCalls.length, await moved()]).toEqual([["paint"], 1, false]);
    expect(await span()).toEqual([{ status: "error", error: "sent, but its next time is not written: invented: updateTaskLastRun\nsent, but not saved: invented: saveMessage" }]);
    await ticks(2);
    expect([sent, await moved()]).toEqual([["paint"], true]);
  });

  test("whose message cannot be saved still has its next time at once", async () => {
    await dueTask("paint");
    const order: string[] = [];
    const real = tasksDb.updateTaskLastRun;
    spyOn(tasksDb, "updateTaskLastRun").mockImplementation(async (task) => (order.push("next time"), real(task)));
    spyOn(messagesDb, "saveMessage").mockImplementation(async () => { order.push("save"); throw new Error("invented"); });
    await ticks(3);
    expect([sent, order, await moved()]).toEqual([["paint"], ["next time", "save"], true]);
  });

  test("whose next time is never written is sent once, and again when that time has come", async () => {
    await dueTask("paint");
    spyOn(tasksDb, "updateTaskLastRun").mockRejectedValue(new Error("invented"));
    await ticks(20);
    expect(sent).toEqual(["paint"]);
    now += DAY;
    await ticks(2);
    expect(sent).toEqual(["paint", "paint"]);
  });

  test("in a time zone that does not exist is sent once", async () => {
    await dueTask("paint");
    await getDb()`UPDATE scheduled_tasks SET schedule_interval_ms = NULL, timezone = 'Nowhere/None'`;
    await ticks(5);
    expect(sent).toEqual(["paint"]);
  });

  test("that the owner edits meanwhile is not held back", async () => {
    const id = await dueTask("paint");
    failing(tasksDb, "updateTaskLastRun", 2);
    await ticks(2);
    await tasksDb.updateScheduledTask(id, { title: "sail" });
    await ticks(2);
    expect(sent).toEqual(["paint", "sail"]);
  });

  test("whose write took effect without an answer is sent at its next time", async () => {
    const id = await dueTask("paint");
    const real = tasksDb.updateTaskLastRun;
    spyOn(tasksDb, "updateTaskLastRun").mockImplementationOnce(async (task) => {
      await real(task);
      throw new Error("invented: the connection closed");
    });
    await ticks(1);
    await getDb()`UPDATE scheduled_tasks SET next_run_at = now() - interval '1 second' WHERE id = ${id}`;
    await ticks(1);
    expect(sent).toEqual(["paint", "paint"]);
  });

  test("that its owner runs by hand before it is due is sent, although its last next time is not written", async () => {
    const id = await tasksDb.saveScheduledTask(makeScheduledTask({ title: "paint", userId: "u-ok", botName: bot.name }));
    failing(tasksDb, "updateTaskLastRun", 2);
    const press = async () => runScheduledTasksFromList(api, config, bot, [(await tasksDb.getScheduledTaskById(id))!]);
    await press();
    await press();
    expect(sent).toEqual(["paint", "paint"]);
  });
});

describe("a check-in that always fails", () => {
  test("costs one model call a tick, and the next stale goal is sent on the next tick", async () => {
    await stale("refused", 9, "u-refused");
    await stale("paint", 5);
    refused.add("u-refused");
    await ticks(1);
    expect([sent, modelCalls]).toEqual([[], ["refused"]]);
    await ticks(1);
    expect([sent, modelCalls]).toEqual([["paint"], ["refused", "paint"]]);
    await ticks(2);
    expect(modelCalls.length).toBe(2);
  });

  test("does not hold its tick open for the next goal, which an overlapping tick would then send too", async () => {
    await stale("refused", 9, "u-refused");
    await stale("paint", 5);
    refused.add("u-refused");
    let held = 0;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const hold = () => (held++, released);
    const slowApi = {
      sendMessage: async (chat: string, text: string) => {
        if (!refused.has(chat)) await hold();
        return api.sendMessage(chat, text);
      },
    } as unknown as Api;
    spyOn(watchers, "runWatchers").mockImplementationOnce(hold); // keeps the first tick running
    const overlapping: Promise<void>[] = [];
    for (const wanted of [1, 2]) {
      overlapping.push(runSchedulerTick(slowApi, config, bot));
      for (let i = 0; i < 100 && held < wanted; i++) await Bun.sleep(20);
      expect(held).toBe(wanted);
    }
    release();
    await Promise.all(overlapping);
    expect(sent).toEqual(["paint"]);
  });

  test("a clock set back by three hours does not hold it", async () => {
    await stale("refused", 9, "u-refused");
    refused.add("u-refused");
    await ticks(1);
    now -= 180 * MINUTE;
    await ticks(60);
    expect(modelCalls.length).toBeGreaterThan(1);
  });

  test("a clock set back by 90 minutes does not hold it: no wait is that long", async () => {
    await stale("refused", 9, "u-refused");
    refused.add("u-refused");
    await ticks(1);
    now -= 90 * MINUTE;
    await ticks(1);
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

  test("goals that wait do not fill the list", async () => {
    for (let i = 0; i < 5; i++) await stale(`refused ${i}`, 20 - i, "u-refused");
    await stale("paint", 5);
    refused.add("u-refused");
    await ticks(10); // two tries each, so all five wait now
    expect(sent).toEqual([]);
    await ticks(1);
    expect([sent, modelCalls.length]).toEqual([["paint"], 11]);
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

describe.each([
  ["deleted, and put back", "DELETE FROM goals", true],
  ["done, and reopened", "UPDATE goals SET status = 'completed'", true],
  ["given another title", "UPDATE goals SET title = 'sail'", false],
  ["given another description", "UPDATE goals SET description = 'the hull first'", false],
  ["given another tag", "UPDATE goals SET tags = '{boat}'", false],
] as const)("a goal that is %s", (_change, change, putBack) => {
  /** Change the goal; where it must go away first, a tick sees that before it is back as it was. */
  const changeGoal = async () => {
    const [row] = await getDb()`SELECT * FROM goals`;
    await getDb().unsafe(change);
    if (!putBack) return;
    await ticks(1);
    await getDb()`DELETE FROM goals`;
    await getDb()`INSERT INTO goals ${getDb()(row!)}`;
  };

  test("does not wait for its earlier failed check-in", async () => {
    await stale("paint", 5, "u-refused");
    refused.add("u-refused");
    await ticks(1);
    await changeGoal();
    await ticks(1);
    expect(modelCalls.length).toBe(2);
  });

  test.each([
    ["check-in", (title: string) => stale(title, 5), "updateGoalCheckedAt"],
    ["reminder", (title: string) => dueReminder(title), "updateGoalReminderSentAt"],
  ] as const)("gets its next %s although the last one could not be stamped", async (_kind, due, stampName) => {
    await due("paint");
    failing(goalsDb, stampName, 1);
    await ticks(1);
    expect(sent).toEqual(["paint"]);
    await changeGoal();
    await ticks(1);
    expect(sent.length).toBe(2);
  });
});

test("a reminder for a new deadline is sent although the last one could not be stamped", async () => {
  await dueReminder("paint");
  failing(goalsDb, "updateGoalReminderSentAt", 1);
  await ticks(1);
  await getDb()`UPDATE goals SET deadline = now() + interval '20 hours'`;
  await ticks(1);
  expect(sent).toEqual(["paint", "paint"]);
});

test.each(["updateGoalReminderSentAt", "updateGoalCheckedAt"] as const)("a reminder and a check-in on one goal are sent once each when %s fails", async (stampName) => {
  const id = await dueReminder("paint");
  await getDb()`UPDATE goals SET last_checked_at = now() - interval '5 days' WHERE id = ${id}`;
  failing(goalsDb, stampName, 2);
  await ticks(5);
  expect(sent).toEqual(["paint", "paint"]);
  const [row] = await getDb()`SELECT reminder_sent_at, last_checked_at > now() - interval '1 minute' AS checked FROM goals`;
  expect([row!.reminder_sent_at !== null, row!.checked]).toEqual([true, true]);
});

describe("a remembered goal that cannot be read", () => {
  test("does not end the tick: another goal's reminder goes out", async () => {
    await stale("refused", 9, "u-refused");
    refused.add("u-refused");
    await ticks(1);
    await dueReminder("sail");
    const read = spyOn(goalsDb, "getGoalById").mockRejectedValue(new Error("invented: getGoalById"));
    await ticks(1);
    expect([read.mock.calls.length, sent]).toEqual([1, ["sail"]]);
  });

  test("is not read on another bot's tick", async () => {
    await stale("refused", 9, "u-refused");
    refused.add("u-refused");
    await ticks(1);
    const read = spyOn(goalsDb, "getGoalById");
    await ticks(1, { ...bot, name: "pierbot" });
    expect(read).not.toHaveBeenCalled();
    await ticks(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  test("still gets the reminder for its new deadline, although the last one could not be stamped", async () => {
    await dueReminder("paint");
    failing(goalsDb, "updateGoalReminderSentAt", 1);
    await ticks(1);
    await getDb()`UPDATE goals SET deadline = now() + interval '20 hours'`;
    failing(goalsDb, "getGoalById", 1);
    await ticks(2);
    expect(sent).toEqual(["paint", "paint"]);
  });
});
