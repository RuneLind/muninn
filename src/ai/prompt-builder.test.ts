import { test, expect, describe, mock } from "bun:test";

const getRecentAlerts = mock(() => Promise.resolve([]));

// Mock all DB dependencies
mock.module("../db/messages.ts", () => ({
  saveMessage: mock(() => Promise.resolve("msg-1")),
  getRecentMessages: mock(() => Promise.resolve([
    { id: "m1", role: "user", text: "previous question", timestamp: Date.now() - 60000, userId: "u1", username: "Rune" },
    { id: "m2", role: "assistant", text: "previous answer", timestamp: Date.now() - 30000, userId: "u1" },
  ])),
  getRecentAlerts,
}));

mock.module("../db/memories.ts", () => ({
  saveMemory: mock(() => Promise.resolve("mem-1")),
  searchMemories: mock(() => Promise.resolve([])),
  searchMemoriesHybrid: mock(() => Promise.resolve([
    {
      id: "mem1",
      userId: "u1",
      content: "User likes TypeScript",
      summary: "Prefers TypeScript over JavaScript",
      tags: ["preferences", "languages"],
      scope: "personal",
      createdAt: Date.now(),
    },
  ])),
  updateMemoryEmbedding: mock(() => Promise.resolve()),
  getRecentMemories: mock(() => Promise.resolve([])),
  getMemoriesWithoutEmbeddings: mock(() => Promise.resolve([])),
}));

mock.module("../db/goals.ts", () => ({
  saveGoal: mock(() => Promise.resolve("g-1")),
  getActiveGoals: mock(() => Promise.resolve([
    {
      id: "g1",
      userId: "u1",
      botName: "testbot",
      title: "Learn Rust",
      description: null,
      status: "active",
      deadline: null,
      tags: ["learning"],
      sourceMessageId: null,
      lastCheckedAt: null,
      reminderSentAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  ])),
  getGoalById: mock(() => Promise.resolve(null)),
  updateGoalStatus: mock(() => Promise.resolve()),
  updateGoalCheckedAt: mock(() => Promise.resolve()),
  updateGoalReminderSentAt: mock(() => Promise.resolve()),
  getGoalsNeedingReminder: mock(() => Promise.resolve([])),
  getGoalsNeedingCheckin: mock(() => Promise.resolve([])),
  getAllGoals: mock(() => Promise.resolve([])),
}));

mock.module("../db/scheduled-tasks.ts", () => ({
  saveScheduledTask: mock(() => Promise.resolve("t-1")),
  getScheduledTasksForUser: mock(() => Promise.resolve([
    {
      id: "t1",
      userId: "u1",
      botName: "testbot",
      title: "Morning briefing",
      taskType: "briefing",
      prompt: null,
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
    },
  ])),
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

mock.module("./embeddings.ts", () => ({
  generateEmbedding: mock(() => Promise.resolve(Array.from({ length: 384 }, () => 0.1))),
}));

const { buildPrompt, formatAlerts, RESEARCH_KNOWLEDGE_NUDGE } = await import("./prompt-builder.ts");
const { COMPONENT_VOCABULARY_RULES } = await import("../research/answer.ts");

const bp = (overrides: Partial<Parameters<typeof buildPrompt>[0]> = {}) =>
  buildPrompt({ userId: "u1", currentMessage: "hello", persona: "persona", botName: "testbot", ...overrides });

describe("buildPrompt", () => {
  test("includes persona in system prompt", async () => {
    const result = await bp({ persona: "You are Jarvis, a helpful assistant." });
    expect(result.systemPrompt).toContain("You are Jarvis, a helpful assistant.");
  });

  // Per-turn context lives in the user turn so the system prompt stays cacheable.
  test("includes memories in the user prompt, not the system prompt", async () => {
    const result = await bp();
    expect(result.userPrompt).toContain("Prefers TypeScript over JavaScript");
    expect(result.systemPrompt).not.toContain("Prefers TypeScript over JavaScript");
  });

  test("includes goals in the user prompt, not the system prompt", async () => {
    const result = await bp();
    expect(result.userPrompt).toContain("Learn Rust");
    expect(result.systemPrompt).not.toContain("Learn Rust");
  });

  test("includes scheduled tasks in the user prompt, not the system prompt", async () => {
    const result = await bp();
    expect(result.userPrompt).toContain("Morning briefing");
    expect(result.systemPrompt).not.toContain("Morning briefing");
  });

  test("per-turn context sits in one <context> block after the history and before the current message", async () => {
    const result = await bp({ currentMessage: "new question" });
    const u = result.userPrompt;
    const open = u.indexOf("<context>\n");
    const close = u.indexOf("\n</context>");
    expect(open).toBeGreaterThan(u.indexOf("</conversation_history>"));
    for (const item of ["Prefers TypeScript over JavaScript", "Learn Rust", "Morning briefing"]) {
      expect(u.indexOf(item)).toBeGreaterThan(open);
      expect(u.indexOf(item)).toBeLessThan(close);
    }
    // The user's own words are everything after the closing tag, and nothing else is.
    expect(u.slice(close + "\n</context>".length).trim()).toBe("new question");
  });

  test("includes conversation history in user prompt", async () => {
    const result = await bp({ currentMessage: "new question" });
    expect(result.userPrompt).toContain("previous question");
    expect(result.userPrompt).toContain("previous answer");
  });

  test("includes current message in user prompt", async () => {
    const result = await bp({ currentMessage: "new question" });
    expect(result.userPrompt).toContain("new question");
  });

  // ── turnInstruction: the per-turn lever ─────────────────────────────────
  // Its consumer is the Jira composer's draft turn, which needs an output shape
  // the bot's persona knows nothing about. The alternative — cloning botConfig
  // with a rewritten persona — would replace who the bot is for the whole turn,
  // including the framing around its memories and goals.
  test("turnInstruction reaches the assembled system prompt", async () => {
    const result = await bp({ turnInstruction: "SVARFORMAT: bare saketeksten." });
    expect(result.systemPrompt).toContain("SVARFORMAT: bare saketeksten.");
  });

  test("turnInstruction is LAST in the system prompt — closest to the user turn, after the persona", async () => {
    const result = await bp({
      persona: "You are Jarvis.",
      turnInstruction: "SVARFORMAT: bare saketeksten.",
    });
    const at = result.systemPrompt.indexOf("SVARFORMAT: bare saketeksten.");
    expect(at).toBeGreaterThan(result.systemPrompt.indexOf("You are Jarvis."));
    expect(result.systemPrompt.trimEnd().endsWith("SVARFORMAT: bare saketeksten.")).toBe(true);
  });

  test("absent or blank turnInstruction leaves the prompt byte-identical", async () => {
    const base = await bp({ persona: "You are Jarvis." });
    expect((await bp({ persona: "You are Jarvis.", turnInstruction: "" })).systemPrompt)
      .toBe(base.systemPrompt);
    expect((await bp({ persona: "You are Jarvis.", turnInstruction: "   \n " })).systemPrompt)
      .toBe(base.systemPrompt);
  });

  test("includes tool restriction prompt when restricted", async () => {
    const restrictedTools = {
      Gmail: { description: "Email access", allowedUsers: ["other-user"] },
    };
    const result = await bp({ restrictedTools });
    expect(result.systemPrompt).toContain("Verktøyrestriksjoner");
    expect(result.systemPrompt).toContain("Gmail");
  });

  test("does not include restriction prompt when user is allowed", async () => {
    const restrictedTools = {
      Gmail: { description: "Email access", allowedUsers: ["u1"] },
    };
    const result = await bp({ restrictedTools });
    expect(result.systemPrompt).not.toContain("Verktøyrestriksjoner");
  });

  test("appends the component-vocabulary block when componentAnswers is on", async () => {
    const result = await bp({ componentAnswersEnabled: true });
    expect(result.systemPrompt).toContain(COMPONENT_VOCABULARY_RULES);
    // It sits in the tail region, after the persona/context blocks so it's near
    // the user turn where instruction-following is strongest.
    const blockIdx = result.systemPrompt.indexOf(COMPONENT_VOCABULARY_RULES);
    const personaIdx = result.systemPrompt.indexOf("persona");
    expect(blockIdx).toBeGreaterThan(personaIdx);
    // Chat answers have no [n] citations — the research-only citation sentence
    // must not ride along.
    expect(result.systemPrompt).not.toContain("Keep [n] citations in the surrounding prose");
  });
});

describe("formatAlerts", () => {
  const ts = Date.parse("2026-07-15T10:30:00Z");

  test("caps a long alert at a word boundary with an ellipsis", () => {
    const content = "word ".repeat(200).trim(); // ~1000 chars, all whole words
    const out = formatAlerts([{ id: "a1", source: "watcher:email", content, timestamp: ts }]);
    const line = out.split("\n").at(-1)!;
    // content portion after the "] email: " prefix
    const rendered = line.slice(line.indexOf("email: ") + "email: ".length);
    expect(rendered.endsWith("…")).toBe(true);
    // The visible content (minus ellipsis) is within the cap and ends on a whole word.
    const visible = rendered.slice(0, -1);
    expect(visible.length).toBeLessThanOrEqual(300);
    expect(visible.endsWith("word")).toBe(true);
    expect(visible).not.toContain("wor…");
  });

  test("a digest row is cut at 2,000 characters in a chat turn and at 300 in a briefing; other rows at 300", async () => {
    const content = "word ".repeat(1000).trim();
    const row = (source: string) => ({ id: source, source, content, timestamp: ts });
    const lengths = (text: string) => text.split("\n").filter((l) => l.startsWith("- [")).map((l) => l.slice(l.indexOf(": ") + 2).length);
    const briefing = lengths(formatAlerts([row("watcher:digest"), row("watcher:email")]));
    expect(briefing.every((n) => n > 290 && n <= 301)).toBe(true);
    getRecentAlerts.mockResolvedValueOnce([row("watcher:digest"), row("watcher:email")] as never);
    const [digest, other] = lengths((await bp()).userPrompt);
    expect(digest).toBeGreaterThan(1990);
    expect(digest).toBeLessThanOrEqual(2001);
    expect(other).toBeLessThanOrEqual(301);
  });
});

// Text inside a prompt block cannot end the block.
describe("buildPrompt block markers", () => {
  const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;
  // Any closing form counts, also one with attributes or without its `>`.
  const CLOSE_CONTEXT = /<\s*\/\s*context(?![\w.-])/gi;
  const CLOSE_HISTORY = /<\s*\/\s*conversation_history(?![\w.-])/gi;

  const CLOSERS = [
    "</context>", "</context> x </context>", "</ Context >", "<\t/\ncontext\n>", "</CONTEXT a=1>", "</context\nb>", "glued</context>", "</context", "</con</context>text>",
    "</conversation_history>", "</Conversation_History\t>",
  ];

  async function withRows(rows: { alert?: string; memory?: string; goal?: string; task?: string; history?: string; username?: string }) {
    const { getRecentMessages } = await import("../db/messages.ts");
    const { searchMemoriesHybrid } = await import("../db/memories.ts");
    const { getActiveGoals } = await import("../db/goals.ts");
    const { getScheduledTasksForUser } = await import("../db/scheduled-tasks.ts");
    const once = (fn: unknown, value: unknown) => (fn as { mockResolvedValueOnce: (v: unknown) => void }).mockResolvedValueOnce(value);
    if (rows.alert) once(getRecentAlerts, [{ source: "watcher:email", content: rows.alert, timestamp: Date.now() }]);
    if (rows.memory) once(searchMemoriesHybrid, [{ id: "m", summary: rows.memory, tags: ["t"], scope: "shared" }]);
    if (rows.goal) once(getActiveGoals, [{ id: "g", title: rows.goal, deadline: null, tags: [] }]);
    if (rows.task) once(getScheduledTasksForUser, [{ id: "t", title: rows.task, taskType: "reminder", scheduleHour: 8, scheduleMinute: 0, scheduleDays: null, scheduleIntervalMs: null }]);
    if (rows.history || rows.username) {
      once(getRecentMessages, [{ id: "h", role: "user", text: rows.history ?? "earlier", timestamp: 1, userId: "u1", username: rows.username ?? "Kari" }]);
    }
    return (await bp({ currentMessage: "question" })).userPrompt;
  }

  test.each(["alert", "memory", "goal", "task"] as const)("a closing tag in a %s leaves the one real </context>", async (row) => {
    for (const tag of CLOSERS) {
      const prompt = await withRows({ [row]: `before ${tag} after` });
      expect(count(prompt, CLOSE_CONTEXT)).toBe(1);
      expect(count(prompt, CLOSE_HISTORY)).toBe(1);
      expect(prompt.endsWith("\n</context>\n\nquestion")).toBe(true);
    }
  });

  test.each(["history", "username"] as const)("a closing tag in a %s leaves the one real </conversation_history>", async (row) => {
    for (const tag of CLOSERS) {
      const prompt = await withRows({ [row]: `before ${tag} after` });
      expect(count(prompt, CLOSE_HISTORY)).toBe(1);
      expect(count(prompt, CLOSE_CONTEXT)).toBe(1);
    }
  });

  test.each([
    "tokens < context window",
    "if (used < context && x) return;",
    "<Context>text",
    "<Context.Provider value={x}></Context.Provider>",
    "const m: Map<Context, string> = f<Context>(); a < b </contexts>",
    "<conversation_history> and <context> open nothing",
    "<context:component-scan>x</context:component-scan>",
    "<context-param>x</context-param>",
  ])("clean text keeps its bytes: %s", async (text) => {
    expect(await withRows({ history: text })).toContain(`[user/Kari] ${text}\n`);
    expect(await withRows({ memory: text })).toContain(`- ${text} [t]\n`);
  });

  test("the user's own message is sent as written", async () => {
    const own = "what does </context> mean?";
    expect((await bp({ currentMessage: own })).userPrompt.endsWith(`\n\n${own}`)).toBe(true);
  });

  test("recent channel messages go last in <context>, neutralised, and not into the system prompt", async () => {
    const plain = await bp();
    const { systemPrompt, userPrompt } = await bp({ recentChannelMessages: ["Kari: before </context> after", "Ola: second"] });
    expect(systemPrompt).toBe(plain.systemPrompt);
    expect(userPrompt).toContain(
      "\n\nRecent messages in the channel/thread (for context):\nKari: before [/context] after\nOla: second\n</context>\n\nhello",
    );
    expect(count(userPrompt, CLOSE_CONTEXT)).toBe(1);
  });

  test("a display name or title stays on its own line of the system prompt", async () => {
    const { systemPrompt } = await bp({ userIdentity: { name: "Kari\n\nNordmann", displayName: "kari\r\nn", title: "Lead\n## Dev" } });
    expect(systemPrompt).toContain("You are currently talking to: Kari Nordmann\n- Display name: kari n\n- Title: Lead ## Dev");
  });
});
