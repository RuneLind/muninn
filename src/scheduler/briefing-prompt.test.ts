import { test, expect, describe, mock, beforeEach } from "bun:test";
import type { ScheduledTask, Memory, Goal } from "../types.ts";

const mockSearchMemoriesHybrid = mock((..._args: any[]) => Promise.resolve([] as Memory[]));
const mockGenerateEmbedding = mock((..._args: any[]) => Promise.resolve([0.1, 0.2, 0.3] as number[] | null));
const mockGetActiveGoals = mock(() => Promise.resolve([] as Goal[]));
const mockGetScheduledTasksForUser = mock(() => Promise.resolve([] as ScheduledTask[]));
const mockGetRecentAlerts = mock(() => Promise.resolve([] as any[]));

mock.module("../db/memories.ts", () => ({
  searchMemories: mock(() => Promise.resolve([])),
  searchMemoriesHybrid: mockSearchMemoriesHybrid,
  saveMemory: mock(() => Promise.resolve("mem-1")),
  updateMemoryEmbedding: mock(() => Promise.resolve()),
  getRecentMemories: mock(() => Promise.resolve([])),
  getMemoriesWithoutEmbeddings: mock(() => Promise.resolve([])),
}));

mock.module("../ai/embeddings.ts", () => ({
  generateEmbedding: mockGenerateEmbedding,
  warmupEmbeddings: mock(() => Promise.resolve()),
}));

mock.module("../db/goals.ts", () => ({
  saveGoal: mock(() => Promise.resolve("g-1")),
  getActiveGoals: mockGetActiveGoals,
  getGoalById: mock(() => Promise.resolve(null)),
  updateGoalStatus: mock(() => Promise.resolve()),
  getGoalsNeedingReminder: mock(() => Promise.resolve([])),
  getGoalsNeedingCheckin: mock(() => Promise.resolve([])),
  updateGoalReminderSentAt: mock(() => Promise.resolve()),
  updateGoalCheckedAt: mock(() => Promise.resolve()),
  getAllGoals: mock(() => Promise.resolve([])),
}));

mock.module("../db/scheduled-tasks.ts", () => ({
  getScheduledTasksForUser: mockGetScheduledTasksForUser,
  saveScheduledTask: mock(() => Promise.resolve("task-1")),
  getTasksDueNow: mock(() => Promise.resolve([])),
  updateTaskLastRun: mock(() => Promise.resolve()),
  getAllScheduledTasks: mock(() => Promise.resolve([])),
  disableTask: mock(() => Promise.resolve()),
  enableTask: mock(() => Promise.resolve()),
  deleteTask: mock(() => Promise.resolve()),
  findSimilarTask: mock(() => Promise.resolve(null)),
  updateTaskPrompt: mock(() => Promise.resolve()),
  computeNextRun: mock(() => new Date()),
}));

mock.module("../db/messages.ts", () => ({
  getRecentAlerts: mockGetRecentAlerts,
  getRecentMessages: mock(() => Promise.resolve([])),
  saveMessage: mock(() => Promise.resolve("msg-1")),
}));

const { buildBriefingPrompt } = await import("./briefing-prompt.ts");

const baseTask: ScheduledTask = {
  id: "task-1",
  userId: "u1",
  botName: "jarvis",
  title: "Morning Tech Briefing",
  taskType: "briefing",
  prompt: "Search for the latest tech news and summarize them",
  scheduleHour: 8,
  scheduleMinute: 0,
  scheduleDays: [1, 2, 3, 4, 5],
  scheduleIntervalMs: null,
  timezone: "Europe/Oslo",
  enabled: true,
  lastRunAt: null,
  nextRunAt: null,
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

const persona = "You are Jarvis, a personal AI assistant.";

beforeEach(() => {
  mockSearchMemoriesHybrid.mockClear();
  mockGenerateEmbedding.mockClear();
  mockGetActiveGoals.mockClear();
  mockGetScheduledTasksForUser.mockClear();
  mockGetRecentAlerts.mockClear();
});

describe("buildBriefingPrompt", () => {

  test("uses task prompt as user prompt", async () => {
    const { userPrompt } = await buildBriefingPrompt(baseTask, persona, "jarvis");
    expect(userPrompt).toBe("Search for the latest tech news and summarize them");
  });

  test("includes memories when available", async () => {
    const memories: Memory[] = [
      {
        id: "m1",
        userId: "u1",
        content: "User prefers TypeScript",
        summary: "User prefers TypeScript",
        tags: ["preferences"],
        scope: "personal",
        createdAt: Date.now(),
      },
    ];
    mockSearchMemoriesHybrid.mockResolvedValueOnce(memories);

    const { userPrompt, meta } = await buildBriefingPrompt(baseTask, persona, "jarvis");
    expect(userPrompt).toContain("User prefers TypeScript");
    expect(meta.memoriesCount).toBe(1);
  });

  test("includes alerts in context", async () => {
    mockGetRecentAlerts.mockResolvedValueOnce([
      { source: "watcher:email", content: "New email from boss", timestamp: Date.now() },
    ]);

    const { userPrompt, meta } = await buildBriefingPrompt(baseTask, persona, "jarvis");
    expect(userPrompt).toContain("email");
    expect(userPrompt).toContain("New email from boss");
    expect(meta.alertsCount).toBe(1);
  });

  test("cuts a digest row as short as any other alert", async () => {
    mockGetRecentAlerts.mockResolvedValueOnce([{ source: "watcher:digest", content: "berth ".repeat(400), timestamp: Date.now() }]);
    const { userPrompt } = await buildBriefingPrompt(baseTask, persona, "jarvis");
    expect(userPrompt.match(/berth/g)!.length).toBe(50); // 300 characters
  });

  test("the fetched rows sit in one <context> block before the task prompt, and none in the system prompt", async () => {
    const plain = await buildBriefingPrompt(baseTask, persona, "jarvis");
    const text = (kind: string) => `${kind} before </context> after`;
    mockSearchMemoriesHybrid.mockResolvedValueOnce([{ id: "m", summary: text("memory"), tags: [], scope: "personal" } as unknown as Memory]);
    mockGetActiveGoals.mockResolvedValueOnce([{ id: "g", title: text("goal"), deadline: null, tags: [] } as unknown as Goal]);
    mockGetScheduledTasksForUser.mockResolvedValueOnce([{ ...baseTask, title: text("task") }]);
    mockGetRecentAlerts.mockResolvedValueOnce([{ source: "watcher:email", content: text("alert"), timestamp: Date.now() }]);

    const { systemPrompt, userPrompt } = await buildBriefingPrompt(baseTask, persona, "jarvis");
    expect(systemPrompt).toBe(plain.systemPrompt);
    expect(userPrompt.startsWith("<context>\n")).toBe(true);
    expect(userPrompt.endsWith(`\n</context>\n\n${baseTask.prompt}`)).toBe(true);
    expect(userPrompt.match(/<\/context>/g)).toHaveLength(1);
    for (const kind of ["memory", "goal", "task", "alert"]) expect(userPrompt).toContain(`${kind} before [/context] after`);
  });

  test("handles DB errors gracefully", async () => {
    mockSearchMemoriesHybrid.mockRejectedValueOnce(new Error("DB down"));
    mockGetActiveGoals.mockRejectedValueOnce(new Error("DB down"));
    mockGetScheduledTasksForUser.mockRejectedValueOnce(new Error("DB down"));
    mockGetRecentAlerts.mockRejectedValueOnce(new Error("DB down"));

    const { systemPrompt, meta } = await buildBriefingPrompt(baseTask, persona, "jarvis");
    // Should still include persona and tool instructions
    expect(systemPrompt).toContain("You are Jarvis");
    expect(systemPrompt).toContain("med verktøyene du har");
    expect(meta.memoriesCount).toBe(0);
    expect(meta.goalsCount).toBe(0);
  });
});
