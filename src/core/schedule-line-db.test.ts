/**
 * What a chat turn stores as a schedule, and the line that tells the user, through the
 * real `processMessage`, extractor, formatters and test database. Only the models are stubs.
 *
 * Own `bun test` link: `mock.module`.
 */
import { test, expect, describe, mock, beforeEach } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import type { Platform } from "../types.ts";

let ANSWER = "ANSWER: noted.";
mock.module("../ai/connector.ts", () => ({
  resolveConnector: () => async () => ({ result: ANSWER, costUsd: 0, durationMs: 1, durationApiMs: 1, numTurns: 1, model: "stub", inputTokens: 1, outputTokens: 1, wallClockMs: 1, startupMs: 1 }),
}));
mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));
mock.module("../memory/extractor.ts", () => ({ extractMemoryAsync: () => {} }));
mock.module("../goals/detector.ts", () => ({ extractGoalAsync: () => {} }));

let detected: object;
const calls: [string, Record<string, unknown>][] = [];
mock.module("../ai/haiku-direct.ts", () => ({
  backendConnector: (b: string) => b,
  callHaikuWithFallback: async (prompt: string, opts: Record<string, unknown>) => {
    calls.push([prompt, opts]);
    if (detected instanceof Error) throw detected;
    return { result: JSON.stringify(detected), inputTokens: 1, outputTokens: 1, model: "stub" };
  },
}));

const { processMessage } = await import("./message-processor.ts");
const { extractionTrackerStats } = await import("../ai/extraction-tracker.ts");
const { saveScheduledTask, getAllScheduledTasks, getTasksDueNow, computeNextRun } = await import("../db/scheduled-tasks.ts");
const { getDb } = await import("../db/client.ts");
const { endsWithFailureSentence } = await import("../ai/failure-text.ts");

setupTestDb();

const HOUR = 3_600_000;
const NEW = { has_schedule: true, title: "Water the ferns", task_type: "reminder", hour: 7, minute: 30, prompt: "Two cups each" };
const bot = { name: "testbot", dir: "/tmp/testbot", persona: "p", slackAllowedUserIds: [] } as any;
const cfg = { claudeModel: "stub", claudeTimeoutMs: 1000 } as any;

beforeEach(() => {
  ANSWER = "ANSWER: noted.";
  detected = NEW;
  calls.length = 0;
});

async function extracted() {
  const deadline = Date.now() + 3000;
  while (extractionTrackerStats().active + extractionTrackerStats().queued > 0) {
    if (Date.now() > deadline) throw new Error("the extractor never finished");
    await Bun.sleep(2);
  }
  await Bun.sleep(5); // the line is sent after the slot is free
}

async function turn(platform: Platform, over: object = {}) {
  const said: string[] = [];
  const lines: string[] = [];
  const result = await processMessage({
    text: "remind me to water the ferns", userId: "u-line", username: "kari", platform, botConfig: bot, config: cfg,
    say: async (m) => { said.push(m); },
    sendNotice: async (m) => { lines.push(m); },
    ...over,
  });
  await extracted();
  return { said, lines, result, rows: await getAllScheduledTasks("testbot") };
}

/** The row a turn meets. Its next run is far off, so a write that computes it again shows. */
const FAR = Date.UTC(2030, 0, 1, 6, 0);
async function stored(over: object = {}) {
  const id = await saveScheduledTask({ userId: "u-line", botName: "testbot", title: "Water the ferns", taskType: "reminder", prompt: "Two cups each", scheduleHour: 7, scheduleMinute: 30, platform: "telegram", ...over });
  await getDb()`UPDATE scheduled_tasks SET next_run_at = ${new Date(FAR)} WHERE id = ${id}`;
}
/** "Sat 26 Dec at 08:00" */
const at = (ms: number, timeZone = "Europe/Oslo") => {
  const part = (o: object) => new Date(ms).toLocaleString("en-GB", { timeZone, ...o });
  return `${part({ weekday: "short" })} ${part({ day: "numeric" })} ${part({ month: "short" })} at ${part({ hour: "2-digit", minute: "2-digit" })}`;
};

// Passes on the code before the line in chat was added, too: telling the user changes nothing that is stored.
describe("what is stored for a model answer", () => {
  const ROW = { title: "Water the ferns", taskType: "reminder", prompt: "Two cups each", scheduleHour: 7, scheduleMinute: 30, scheduleDays: null, scheduleIntervalMs: null, timezone: "Europe/Oslo", platform: "telegram", enabled: true };
  type Case = [name: string, before: object | null, answer: object, rows: object[], run: "computed" | "kept" | "none"];
  test.each<Case>([
    ["a new one", null, NEW, [{ ...ROW, platform: "web" }], "computed"],
    ["a new one with every field", null, { ...NEW, task_type: "custom", days: [1, 5], timezone: "Asia/Tokyo" }, [{ ...ROW, platform: "web", taskType: "custom", scheduleDays: [1, 5], timezone: "Asia/Tokyo" }], "computed"],
    ["a new one with the least", null, { has_schedule: true, title: "Mist", hour: 0 }, [{ ...ROW, platform: "web", title: "Mist", prompt: null, scheduleHour: 0, scheduleMinute: 0 }], "computed"],
    ["a new interval", null, { ...NEW, interval_ms: 2 * HOUR }, [{ ...ROW, platform: "web", scheduleIntervalMs: 2 * HOUR }], "none"],
    ["another title", {}, { ...NEW, title: "Water the fern" }, [ROW, { ...ROW, title: "Water the fern", platform: "web" }], "none"],
    ["another type", {}, { ...NEW, task_type: "custom" }, [ROW, { ...ROW, taskType: "custom", platform: "web" }], "none"],
    ["a new time, the title in other letters", {}, { ...NEW, title: "WATER the ferns", hour: 9, minute: 0 }, [{ ...ROW, scheduleHour: 9, scheduleMinute: 0 }], "computed"],
    ["new days", {}, { ...NEW, days: [1, 5] }, [{ ...ROW, scheduleDays: [1, 5] }], "computed"],
    ["days left out", { scheduleDays: [1, 5] }, NEW, [{ ...ROW, scheduleDays: [1, 5] }], "kept"],
    ["days left out with a new time", { scheduleDays: [1, 5] }, { ...NEW, hour: 9 }, [{ ...ROW, scheduleHour: 9, scheduleDays: [1, 5] }], "computed"],
    ["a time that becomes an interval", {}, { ...NEW, interval_ms: 2 * HOUR }, [{ ...ROW, scheduleIntervalMs: 2 * HOUR }], "none"],
    ["an interval that becomes a time", { scheduleIntervalMs: 2 * HOUR }, { ...NEW, hour: 9 }, [{ ...ROW, scheduleHour: 9 }], "computed"],
    ["another zone", {}, { ...NEW, timezone: "Asia/Tokyo" }, [ROW], "kept"],
    ["the instruction left out", {}, { ...NEW, prompt: undefined }, [{ ...ROW, prompt: null }], "kept"],
    ["a new instruction", {}, { ...NEW, prompt: "One cup" }, [{ ...ROW, prompt: "One cup" }], "kept"],
    ["a duplicate", {}, NEW, [ROW], "kept"],
    ["no schedule", {}, { has_schedule: false, title: "Mist", hour: 7 }, [ROW], "kept"],
    ["no hour", null, { ...NEW, hour: undefined }, [], "none"],
    ["no title", null, { ...NEW, title: "" }, [], "none"],
    ["an hour out of range, new", null, { ...NEW, hour: 25 }, [], "none"],
    ["an hour out of range, stored", {}, { ...NEW, hour: 24, prompt: "One cup" }, [ROW], "kept"],
    ["a minute out of range", null, { ...NEW, minute: 60 }, [], "none"],
    ["days out of range", null, { ...NEW, days: [1, 9] }, [{ ...ROW, platform: "web", scheduleDays: [1, 9] }], "computed"],
    ["a zone that does not exist", null, { ...NEW, timezone: "Here/There" }, [], "none"],
  ])("%s", async (_name, before, answer, rows, run) => {
    if (before) await stored(before);
    detected = answer;
    const got = (await turn("web")).rows.sort((a, b) => a.createdAt - b.createdAt);
    expect(got).toMatchObject(rows);
    expect(got).toHaveLength(rows.length);
    if (run === "computed") expect(got[0]!.nextRunAt).toBe(computeNextRun(got[0]!).getTime());
    if (run === "kept") expect(got[0]!.nextRunAt).toBe(FAR);
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toMatchObject({ source: "schedule", entrypoint: "jarvis-schedule-detector", botName: "testbot" });
    expect(calls[0]![0]).toContain(ANSWER);
  });
});

describe("the line in chat", () => {
  const NOT_RUN = "It will not run: only schedules made on Telegram do.";
  test.each<[Platform, boolean, string]>([
    ["telegram", false, "Schedule saved: <code>Water the ferns</code>, every day at 07:30. RUN Instruction: <code>Two cups each</code>."],
    ["telegram", true, "Schedule saved: <code>Water the ferns</code>, every day at 07:30. RUN"],
    ["web", false, `Schedule saved: <code>Water the ferns</code>, every day at 07:30. ${NOT_RUN} Instruction: <code>Two cups each</code>.`],
    ["slack_dm", false, `Schedule saved: \`Water the ferns\`, every day at 07:30. ${NOT_RUN} Instruction: \`Two cups each\`.`],
    ["slack_assistant", false, `Schedule saved: \`Water the ferns\`, every day at 07:30. ${NOT_RUN} Instruction: \`Two cups each\`.`],
    ["slack_channel", false, `Schedule saved: \`Water the ferns\`, every day at 07:30. ${NOT_RUN}`],
    ["slack_unknown", false, `Schedule saved: \`Water the ferns\`, every day at 07:30. ${NOT_RUN}`],
  ])("%s (group: %p), a new schedule", async (platform, groupChat, line) => {
    const { said, lines, rows } = await turn(platform, { groupChat });
    expect(said).toHaveLength(1);
    expect(lines).toEqual([line.replace("RUN", `First run: ${at(rows[0]!.nextRunAt!)}.`)]);
    expect(await getDb()`SELECT role FROM messages ORDER BY created_at`).toMatchObject([{ role: "user" }, { role: "assistant" }]);
  });

  test("a changed time, and an instruction the model left out", async () => {
    await stored();
    detected = { ...NEW, title: "water the FERNS", hour: 9, days: [1, 5] };
    let { lines, rows } = await turn("telegram");
    expect(lines).toEqual([`Schedule changed: <code>Water the ferns</code>, now Mon, Fri at 09:30 instead of every day at 07:30. Next run: ${at(rows[0]!.nextRunAt!)}.`]);
    detected = { ...detected, prompt: undefined };
    ({ lines, rows } = await turn("telegram"));
    expect(lines).toEqual([`Schedule changed: <code>Water the ferns</code>, still Mon, Fri at 09:30. Next run: ${at(rows[0]!.nextRunAt!)}. Its instruction was removed.`]);
  });

  test("the row's platform decides whether it runs, not the turn's", async () => {
    await stored();
    detected = { ...NEW, hour: 9 };
    const { lines, rows } = await turn("web");
    expect(lines).toEqual([`Schedule changed: <code>Water the ferns</code>, now every day at 09:30 instead of every day at 07:30. Next run: ${at(rows[0]!.nextRunAt!)}.`]);
    await getDb()`UPDATE scheduled_tasks SET platform = 'web'`;
    detected = { ...NEW, hour: 10 };
    expect((await turn("telegram")).lines[0]).toEndWith(NOT_RUN);
  });

  test.each<[Platform, string]>([["telegram", "Schedules are switched off here."], ["web", NOT_RUN]])("%s, on an instance without a scheduler: %s", async (platform, OFF) => {
    const config = { ...cfg, schedulerEnabled: false };
    expect((await turn(platform, { config })).lines).toEqual([`Schedule saved: <code>Water the ferns</code>, every day at 07:30. ${OFF} Instruction: <code>Two cups each</code>.`]);
    detected = { ...NEW, hour: 9 };
    expect((await turn(platform, { config })).lines).toEqual([`Schedule changed: <code>Water the ferns</code>, now every day at 09:30 instead of every day at 07:30. ${OFF}`]);
  });

  test("an interval that starts over is told where no scheduler runs, too", async () => {
    await stored({ scheduleIntervalMs: 2 * HOUR });
    detected = { ...NEW, interval_ms: 2 * HOUR, hour: 9 };
    expect((await turn("telegram", { config: { ...cfg, schedulerEnabled: false } })).lines).toEqual(["Schedule changed: <code>Water the ferns</code>, still every 2 hours. Schedules are switched off here."]);
  });

  test("the request made on Slack, made again on Telegram under another id, is a schedule that runs", async () => {
    const slack = await turn("slack_dm", { userId: "U-line" });
    expect(slack.lines).toEqual([`Schedule saved: \`Water the ferns\`, every day at 07:30. ${NOT_RUN} Instruction: \`Two cups each\`.`]);
    const { lines, rows } = await turn("telegram", { userId: "77" });
    expect(rows.map((r) => [r.userId, r.platform]).sort()).toEqual([["77", "telegram"], ["U-line", "slack_dm"]]);
    expect(lines[0]).toContain(`First run: ${at(rows.find((r) => r.userId === "77")!.nextRunAt!)}.`);
  });

  test("an instance with a scheduler gives the run", async () => {
    const { lines, rows } = await turn("telegram", { config: { ...cfg, schedulerEnabled: true } });
    expect(lines[0]).toContain(`First run: ${at(rows[0]!.nextRunAt!)}.`);
  });

  test("the zone in the line is the row's", async () => {
    detected = { ...NEW, timezone: "Asia/Tokyo" };
    const { lines, rows } = await turn("telegram");
    expect(lines[0]).toContain(`First run: ${at(rows[0]!.nextRunAt!, "Asia/Tokyo")} (Asia/Tokyo).`);
    // The extractor stores no new zone on a stored row, so the line names none.
    detected = { ...NEW, timezone: "America/Lima", hour: 9 };
    expect((await turn("telegram")).lines[0]).toEndWith(" (Asia/Tokyo).");
  });

  test.each<[Platform, boolean]>([["slack_channel", false], ["slack_unknown", false], ["telegram", true]])("%s (group: %p): a stored schedule is not named where others read", async (platform, groupChat) => {
    await stored({ prompt: "Hidden" });
    detected = { ...NEW, hour: 9 };
    expect((await turn(platform, { groupChat })).lines).toEqual(["A stored schedule of yours was changed."]);
  });

  test.each<[string, object]>([
    ["a duplicate", NEW], ["no schedule", { has_schedule: false }], ["a failed model call", new Error("down")],
    ["a write that fails", { ...NEW, hour: 25 }], ["a rewrite of every day as seven days", { ...NEW, days: [0, 1, 2, 3, 4, 5, 6] }],
  ])("no line for %s", async (_name, answer) => {
    await stored();
    await getDb()`UPDATE scheduled_tasks SET next_run_at = ${computeNextRun((await getAllScheduledTasks())[0]!)}`;
    detected = answer;
    expect((await turn("telegram")).lines).toEqual([]);
  });

  test("the title and the instruction are shown as written", async () => {
    detected = { ...NEW, title: "<b>x</b> *y*\n[t](https://example.com) <!here> `c`", prompt: "&amp; _z_" };
    expect((await turn("telegram")).lines[0]).toMatch(/^Schedule saved: <code>&lt;b&gt;x&lt;\/b&gt; \*y\* \[t\]\(https:\/\/example.com\) &lt;!here&gt; `c`<\/code>, .* Instruction: <code>&amp;amp; _z_<\/code>\.$/);
    await getDb()`DELETE FROM scheduled_tasks`;
    expect((await turn("slack_dm")).lines[0]).toMatch(/^Schedule saved: `&lt;b&gt;x&lt;\/b&gt; \*y\* \[t\]\(https:\/\/example.com\) &lt;!here&gt; \u02CBc\u02CB`, .* Instruction: `&amp;amp; _z_`\.$/);
  });

  test("waits for a slow answer without holding an extraction slot", async () => {
    const order: string[] = [];
    const release = Promise.withResolvers<void>();
    const running = turn("web", {
      say: async () => { await release.promise; order.push("answer"); },
      sendNotice: async () => { order.push("line"); },
    });
    const deadline = Date.now() + 3000;
    while ((await getAllScheduledTasks()).length === 0 && Date.now() < deadline) await Bun.sleep(5);
    await extracted();
    expect(extractionTrackerStats()).toEqual({ active: 0, queued: 0 });
    expect(order).toEqual([]);
    release.resolve();
    await running;
    expect(order).toEqual(["answer", "line"]);
  });

  test("an answer that could not be sent: the line still comes, after the failure sentence", async () => {
    const order: string[] = [];
    let sends = 0;
    const { result, rows } = await turn("telegram", {
      say: async (m: string) => { if (++sends === 1) throw new Error("chat gone"); order.push(m); },
      sendNotice: async (m: string) => { order.push(m); },
    });
    expect(result).toBeUndefined();
    expect(rows).toHaveLength(1);
    expect(order).toHaveLength(2);
    expect(endsWithFailureSentence(order[0]!)).toBe(true);
    expect(order[1]).toStartWith("Schedule saved: <code>Water the ferns</code>");
  });

  test("a chat that never takes its line, or refuses it, leaves the slot, the turn and the row alone", async () => {
    for (const sendNotice of [() => new Promise<void>(() => {}), async () => { throw new Error("chat gone"); }]) {
      await getDb()`DELETE FROM scheduled_tasks`;
      const { result, rows } = await turn("telegram", { sendNotice });
      expect(result?.responseText).toBe(ANSWER);
      expect(rows).toHaveLength(1);
      const [span] = await getDb()`SELECT status FROM traces WHERE name = 'schedule_detection' ORDER BY created_at DESC LIMIT 1`;
      expect(span?.status).toBe("ok");
    }
  });
});

test("the scheduler reads the rows of just the platforms the line says run", async () => {
  const { schedulesRunOn } = await import("../scheduler/schedule-notice.ts");
  const platforms: Record<Platform, true> = { telegram: true, slack_dm: true, slack_channel: true, slack_assistant: true, slack_unknown: true, web: true, entra: true };
  for (const platform of Object.keys(platforms) as Platform[]) await stored({ title: platform, platform });
  await stored({ title: "none" });
  await getDb()`UPDATE scheduled_tasks SET platform = NULL WHERE title = 'none'`;
  await getDb()`UPDATE scheduled_tasks SET next_run_at = now() - interval '1 minute'`;
  const run = (await getAllScheduledTasks()).filter((t) => schedulesRunOn(t.platform)).map((t) => t.title).sort();
  expect((await getTasksDueNow()).map((t) => t.title).sort()).toEqual(run);
  expect(run).toEqual(["none", "telegram"]);
});

describe("through the handlers", () => {
  /** A Telegram turn. The answer is message 100, the line 101. */
  async function telegram(type: string, refuseLine = false) {
    const { createMessageHandler } = await import("../bot/handler.ts");
    const said: string[] = [];
    await createMessageHandler(cfg, bot)({
      message: { text: "remind me to water the ferns" }, from: { id: 77, first_name: "Kari" }, chat: { id: 5, type },
      reply: async (m: string) => {
        if (refuseLine && m.startsWith("Schedule saved")) throw new Error("chat gone");
        return { message_id: 99 + said.push(m) };
      },
      replyWithChatAction: async () => {}, api: { deleteMessage: async () => {} },
    } as any);
    await extracted();
    return said;
  }

  test.each([["private", true], ["group", false], ["supergroup", false]])("a Telegram %s shows the instruction: %p, and a reaction is tied to the answer", async (type, shown) => {
    const said = await telegram(type);
    expect(said).toHaveLength(2);
    expect(said[1]).toStartWith("Schedule saved: <code>Water the ferns</code>");
    expect(said[1]!.includes("Two cups each")).toBe(shown);
    expect(await getDb()`SELECT telegram_message_id FROM messages WHERE role = 'assistant'`).toMatchObject([{ telegram_message_id: expect.anything() }]);
    const [answer] = await getDb()`SELECT telegram_message_id FROM messages WHERE role = 'assistant'`;
    expect(Number(answer!.telegram_message_id)).toBe(100);
  });

  test("a line Telegram refuses is logged, not sent again without its marks", async () => {
    const { configure, reset } = await import("@logtape/logtape");
    const warned: string[] = [];
    await configure({ reset: true, sinks: { mem: (r) => { if (r.level === "warning") warned.push(String(r.rawMessage)); } }, loggers: [{ category: "muninn", sinks: ["mem"], lowestLevel: "warning" }, { category: ["logtape", "meta"], sinks: [] }] });
    try {
      expect(await telegram("private", true)).toHaveLength(1);
    } finally {
      await reset();
    }
    expect(warned).toContain("Failed to send a notice: {error}");
  });

  test("on web the line is a notice below the turn's last bubble, or below its question without one", async () => {
    const { processChatMessage } = await import("../chat/processor.ts");
    const { chatState } = await import("../chat/state.ts");
    const { createThread } = await import("../db/threads.ts");
    const { id: threadId } = await createThread("u-line", "testbot", "plants");
    const conv = await chatState.findOrCreateBotConversation({ botName: "testbot", userId: "u-line", username: "kari" });
    for (const answer of ["ANSWER: noted.", " "]) {
      await getDb()`DELETE FROM scheduled_tasks`;
      ANSWER = answer;
      const events: any[] = [];
      const stop = chatState.subscribe((e) => events.push(e));
      const before = conv.messages.length;
      await processChatMessage(conv.id, "remind me to water the ferns", bot, cfg, threadId);
      await extracted();
      stop();
      const shown = events.filter((e) => e.type === "message").map((e) => e.message);
      expect(shown.map((m) => m.sender)).toEqual(answer === " " ? ["user"] : ["user", "bot"]);
      expect(events.filter((e) => e.type === "notice")).toEqual([{ type: "notice", conversationId: conv.id, threadId, after: shown.at(-1).id, text: expect.stringMatching(/^Schedule saved: <code>/) }]);
      expect(conv.messages).toHaveLength(before + shown.length);
    }
  });

  test.each([["ANSWER: noted.", 1, 0], [" ", 0, 1]])("in a Slack direct message the line is its own message (answer %j)", async (answer, updates, deletes) => {
    const { createSlackMessageHandler } = await import("../slack/handler.ts");
    const { handleDirectMessage } = await import("../slack/handlers/direct-message.ts");
    ANSWER = answer;
    const texts: string[] = [];
    const said: string[] = [];
    let deleted = 0;
    await handleDirectMessage(
      { client: { users: { info: async () => ({ user: { name: "kari" } }) } } } as any,
      { chat: { postMessage: async () => ({ ts: "1.0" }), update: async ({ text }: { text: string }) => { texts.push(text); }, delete: async () => { deleted++; } } } as any,
      bot, createSlackMessageHandler(cfg, bot) as any, async (m) => { said.push(m); }, "U-line", "remind me to water the ferns", "D1",
    );
    await extracted();
    expect(said).toEqual([expect.stringMatching(/^Schedule saved: `Water the ferns`/)]);
    expect(texts.filter((t) => t.includes("ANSWER"))).toHaveLength(updates);
    expect(texts.filter((t) => t.includes("Schedule"))).toEqual([]);
    expect(deleted).toBe(deletes);
  });

  test("a follow-up in a Slack channel thread gets the line in that thread", async () => {
    const { createSlackMessageHandler } = await import("../slack/handler.ts");
    const { handleThreadFollowUp } = await import("../slack/handlers/thread-follow-up.ts");
    const posts: { channel: string; thread_ts?: string; text: string }[] = [];
    const client = {
      auth: { test: async () => ({ user_id: "UBOT" }) },
      conversations: { info: async () => ({ channel: { name: "garden" } }), replies: async () => ({ messages: [] }) },
      chat: { postMessage: async (m: (typeof posts)[number]) => { posts.push(m); } },
    };
    const app = { client: { users: { info: async () => ({ user: { name: "kari" } }) } } };
    await handleThreadFollowUp(app as any, client as any, bot, createSlackMessageHandler(cfg, bot), () => true, "U-line", "remind me to water the ferns", "C1", "5.0");
    await extracted();
    expect(posts).toEqual([
      { channel: "C1", thread_ts: "5.0", text: expect.stringContaining(ANSWER) },
      { channel: "C1", thread_ts: "5.0", text: expect.stringMatching(/^Schedule saved: `Water the ferns`/) },
    ]);
  });
});
