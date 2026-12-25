import { test, expect, describe } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { makeScheduledTask } from "../test/fixtures.ts";
import {
  saveScheduledTask,
  getScheduledTasksForUser,
  getTasksDueNow,
  updateTaskLastRun,
  getAllScheduledTasks,
  disableTask,
  enableTask,
  deleteTask,
  computeNextRun,
  updateScheduledTask,
  findSimilarTask,
  changeEnabledTask,
} from "./scheduled-tasks.ts";
import { remindersReach } from "../utils/chat-notice.ts";
import { getDb } from "./client.ts";

setupTestDb();

describe("scheduled-tasks", () => {
  test("saveScheduledTask returns an id", async () => {
    const id = await saveScheduledTask(makeScheduledTask());
    expect(id).toBeTruthy();
  });

  test("getScheduledTasksForUser returns enabled tasks", async () => {
    await saveScheduledTask(makeScheduledTask({ userId: "u1", botName: "bot1", title: "morning briefing" }));
    await saveScheduledTask(makeScheduledTask({ userId: "u1", botName: "bot1", title: "evening check" }));

    const tasks = await getScheduledTasksForUser("u1", "bot1");
    expect(tasks).toHaveLength(2);
  });

  test("getScheduledTasksForUser filters by userId", async () => {
    await saveScheduledTask(makeScheduledTask({ userId: "u1", botName: "bot1" }));
    await saveScheduledTask(makeScheduledTask({ userId: "u2", botName: "bot1" }));

    const tasks = await getScheduledTasksForUser("u1", "bot1");
    expect(tasks).toHaveLength(1);
  });

  test("getScheduledTasksForUser excludes disabled tasks", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ userId: "u1", botName: "bot1" }));
    await disableTask(id);

    const tasks = await getScheduledTasksForUser("u1", "bot1");
    expect(tasks).toHaveLength(0);
  });

  test("disableTask and enableTask toggle enabled", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ userId: "u1", botName: "bot1" }));

    await disableTask(id);
    let all = await getAllScheduledTasks("bot1");
    let task = all.find((t) => t.id === id);
    expect(task!.enabled).toBe(false);

    await enableTask(id);
    all = await getAllScheduledTasks("bot1");
    task = all.find((t) => t.id === id);
    expect(task!.enabled).toBe(true);
  });

  test("deleteTask removes the task", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ userId: "u1", botName: "bot1" }));
    await deleteTask(id);

    const all = await getAllScheduledTasks("bot1");
    expect(all.find((t) => t.id === id)).toBeUndefined();
  });

  test("getTasksDueNow returns tasks with past next_run_at", async () => {
    const id = await saveScheduledTask(makeScheduledTask({
      userId: "u1",
      botName: "bot1",
      scheduleHour: 0,
      scheduleMinute: 0,
    }));

    // Force next_run_at to the past
    const sql = getDb();
    await sql`UPDATE scheduled_tasks SET next_run_at = now() - interval '1 hour' WHERE id = ${id}`;

    const due = await getTasksDueNow("bot1");
    expect(due.length).toBeGreaterThanOrEqual(1);
    expect(due.some((t) => t.id === id)).toBe(true);
  });

  test("getTasksDueNow excludes disabled tasks", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ userId: "u1", botName: "bot1" }));
    const sql = getDb();
    await sql`UPDATE scheduled_tasks SET next_run_at = now() - interval '1 hour' WHERE id = ${id}`;
    await disableTask(id);

    const due = await getTasksDueNow("bot1");
    expect(due.find((t) => t.id === id)).toBeUndefined();
  });

  test("updateTaskLastRun updates last_run_at and next_run_at", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ userId: "u1", botName: "bot1", scheduleHour: 10 }));

    const all = await getAllScheduledTasks("bot1");
    const task = all.find((t) => t.id === id)!;
    expect(task.lastRunAt).toBeNull();

    await updateTaskLastRun(task);

    const updated = await getAllScheduledTasks("bot1");
    const updatedTask = updated.find((t) => t.id === id)!;
    expect(updatedTask.lastRunAt).not.toBeNull();
    expect(updatedTask.nextRunAt).not.toBeNull();
  });

  test("getAllScheduledTasks sorts enabled first", async () => {
    const id1 = await saveScheduledTask(makeScheduledTask({ userId: "u1", botName: "bot1", title: "disabled" }));
    await disableTask(id1);
    await saveScheduledTask(makeScheduledTask({ userId: "u1", botName: "bot1", title: "enabled" }));

    const all = await getAllScheduledTasks("bot1");
    expect(all[0]!.enabled).toBe(true);
  });

  test("saveScheduledTask with interval_ms", async () => {
    const id = await saveScheduledTask(makeScheduledTask({
      userId: "u1",
      botName: "bot1",
      scheduleIntervalMs: 7200000, // 2 hours
    }));

    const all = await getAllScheduledTasks("bot1");
    const task = all.find((t) => t.id === id)!;
    expect(task.scheduleIntervalMs).toBe(7200000);
  });

  test("saveScheduledTask with scheduleDays", async () => {
    const id = await saveScheduledTask(makeScheduledTask({
      userId: "u1",
      botName: "bot1",
      scheduleDays: [1, 2, 3, 4, 5], // Mon-Fri
    }));

    const all = await getAllScheduledTasks("bot1");
    const task = all.find((t) => t.id === id)!;
    expect(task.scheduleDays).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("computeNextRun", () => {
  test("interval-style returns now + interval", () => {
    const task = {
      id: "test",
      userId: "u1",
      botName: "bot1",
      title: "test",
      taskType: "reminder" as const,
      prompt: null,
      scheduleHour: 8,
      scheduleMinute: 0,
      scheduleDays: null,
      scheduleIntervalMs: 3600000,
      timezone: "Europe/Oslo",
      enabled: true,
      lastRunAt: null,
      nextRunAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const next = computeNextRun(task);
    const diff = next.getTime() - Date.now();
    // Should be approximately 1 hour from now
    expect(diff).toBeGreaterThan(3500000);
    expect(diff).toBeLessThan(3700000);
  });

  test("cron-style returns a future date", () => {
    const task = {
      id: "test",
      userId: "u1",
      botName: "bot1",
      title: "test",
      taskType: "briefing" as const,
      prompt: null,
      scheduleHour: 8,
      scheduleMinute: 30,
      scheduleDays: null,
      scheduleIntervalMs: null,
      timezone: "Europe/Oslo",
      enabled: true,
      lastRunAt: null,
      nextRunAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const next = computeNextRun(task);
    // Should be in the future (either today or tomorrow at 08:30 Oslo time)
    expect(next.getTime()).toBeGreaterThan(Date.now() - 60000);
  });
});

// The chat line promises a reminder only for the rows the runner reads.
describe("remindersReach", () => {
  test.each(["telegram", null, "web", "slack_dm", "slack_channel", "slack_assistant", "slack_unknown", "entra"] as const)("agrees with getTasksDueNow for platform %s", async (platform) => {
    const id = await saveScheduledTask(makeScheduledTask({ botName: "bot1" }));
    await getDb()`UPDATE scheduled_tasks SET platform = ${platform}, next_run_at = now() - interval '1 minute' WHERE id = ${id}`;
    expect((await getTasksDueNow("bot1")).length === 1).toBe(remindersReach(platform));
  });
});

describe("updateScheduledTask", () => {
  test("returns the updated row, or null when there is none", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ title: "Ferns" }));
    expect(await updateScheduledTask(id, { prompt: "Two cups" })).toMatchObject({ id, title: "Ferns", prompt: "Two cups" });
    await deleteTask(id);
    expect(await updateScheduledTask(id, { prompt: "One cup" })).toBeNull();
    expect(await updateScheduledTask(id, { timezone: "Asia/Tokyo" })).toBeNull();
  });

  test("waits for a change under way, so the next run is that of the row that is written", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ scheduleHour: 8, scheduleMinute: 0 }));
    const clockIn = (zone: string, ms: number | null) => new Date(ms!).toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
    const locked = Promise.withResolvers<void>();
    const written = Promise.withResolvers<void>();
    const chat = getDb().begin(async (tx) => {
      await tx`SELECT 1 FROM scheduled_tasks WHERE id = ${id} FOR UPDATE`;
      locked.resolve();
      await written.promise;
      await tx`UPDATE scheduled_tasks SET timezone = 'Asia/Tokyo' WHERE id = ${id}`;
    });
    await locked.promise;
    const dashboard = updateScheduledTask(id, { scheduleMinute: 15 });
    await Bun.sleep(100);
    written.resolve();
    await chat;
    const row = (await dashboard)!;
    expect(row).toMatchObject({ scheduleHour: 8, scheduleMinute: 15, timezone: "Asia/Tokyo" });
    expect(clockIn("Asia/Tokyo", row.nextRunAt)).toBe("08:15");
  });

  test("changes a row that is switched off too, and nothing for no fields", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ scheduleHour: 8 }));
    await disableTask(id);
    const row = (await updateScheduledTask(id, { scheduleHour: 9, enabled: true, scheduleDays: [1, 3] }))!;
    expect(row).toMatchObject({ scheduleHour: 9, enabled: true, scheduleDays: [1, 3] });
    expect(await updateScheduledTask(id, {})).toEqual(row);
  });

  test("a new time zone moves the next run to that zone's clock, an instruction alone does not", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ scheduleHour: 8, scheduleMinute: 15 }));
    const clockIn = (zone: string, ms: number | null) => new Date(ms!).toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
    const before = (await getScheduledTasksForUser(makeScheduledTask().userId))[0]!;
    expect(clockIn("Europe/Oslo", before.nextRunAt)).toBe("08:15");
    expect((await updateScheduledTask(id, { prompt: "x" }))!.nextRunAt).toBe(before.nextRunAt);
    const after = (await updateScheduledTask(id, { timezone: "Asia/Tokyo" }))!;
    expect(after.timezone).toBe("Asia/Tokyo");
    expect(clockIn("Asia/Tokyo", after.nextRunAt)).toBe("08:15");
  });
});

test("findSimilarTask: from Telegram only a row that sends there, from elsewhere any, and that one first", async () => {
  const at = { botName: "bot1", title: "Ferns", taskType: "reminder" as const };
  const find = async (platform?: "telegram" | "web" | "slack_dm") => (await findSimilarTask(makeScheduledTask().userId, "bot1", "ferns", "reminder", platform))?.id;
  const web = await saveScheduledTask({ ...makeScheduledTask(at), platform: "web" });
  expect(await find("telegram")).toBeUndefined();
  expect(await find()).toBeUndefined();
  expect(await find("slack_dm")).toBe(web);
  const telegram = await saveScheduledTask({ ...makeScheduledTask(at), platform: "telegram" });
  for (const platform of ["telegram", "web", "slack_dm"] as const) expect(await find(platform)).toBe(telegram);
  await getDb()`UPDATE scheduled_tasks SET platform = NULL WHERE id = ${telegram}`;
  expect(await find("telegram")).toBe(telegram);
  expect(await find("web")).toBe(telegram);
});

test("findSimilarTask: the title decides, and the type only between two rows with it", async () => {
  const at = { botName: "bot1", title: "Ferns", taskType: "briefing" as const };
  const { userId } = makeScheduledTask();
  const briefing = await saveScheduledTask(makeScheduledTask(at));
  const find = async () => (await findSimilarTask(userId, "bot1", "ferns", "reminder", "telegram"))?.id;
  expect(await find()).toBe(briefing);
  const reminder = await saveScheduledTask(makeScheduledTask({ ...at, taskType: "reminder" }));
  expect(await find()).toBe(reminder);
});

describe("changeEnabledTask", () => {
  test("waits for a write under way, plans on what it left, and gives both states", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ scheduleHour: 8 }));
    const writing = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<void>();
    const other = getDb().begin(async (tx) => {
      await tx`UPDATE scheduled_tasks SET schedule_hour = 6 WHERE id = ${id}`;
      locked.resolve();
      await writing.promise;
    });
    await locked.promise;
    const seen: number[] = [];
    const change = changeEnabledTask(id, (row) => { seen.push(row.scheduleHour); return { scheduleMinute: 40 }; });
    await Bun.sleep(100);
    expect(seen).toEqual([]);
    writing.resolve();
    await other;
    expect(await change).toMatchObject({ before: { scheduleHour: 6, scheduleMinute: 0 }, after: { scheduleHour: 6, scheduleMinute: 40 } });
    expect(seen).toEqual([6]);
    expect((await getScheduledTasksForUser(makeScheduledTask().userId))[0]).toMatchObject({ scheduleHour: 6, scheduleMinute: 40 });
  });

  test("holds the row until its own write is in", async () => {
    const id = await saveScheduledTask(makeScheduledTask({ scheduleHour: 8 }));
    let late: Promise<unknown> = Promise.resolve();
    await changeEnabledTask(id, () => { late = updateScheduledTask(id, { prompt: "late" }); Bun.sleepSync(50); return { prompt: "first" }; });
    await late;
    expect((await getScheduledTasksForUser(makeScheduledTask().userId))[0]!.prompt).toBe("late");
  });

  test("writes nothing for an empty plan, a row that is gone or one switched off", async () => {
    const id = await saveScheduledTask(makeScheduledTask());
    const kept = (await changeEnabledTask(id, () => ({})))!;
    expect(kept.after).toEqual(kept.before);
    await disableTask(id);
    let asked = 0;
    const plan = () => { asked++; return { scheduleHour: 3 }; };
    expect(await changeEnabledTask(id, plan)).toBeNull();
    await deleteTask(id);
    expect(await changeEnabledTask(id, plan)).toBeNull();
    expect(asked).toBe(0);
  });
});
