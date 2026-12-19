/**
 * Chat-text retention: the hourly cleanup deletes chat text older than
 * `CHAT_TEXT_RETENTION_DAYS`, and a thread delete takes its activity copies.
 * Driven through `runRetentionCleanup` and the thread deletes on a real database.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { makeMessage } from "../test/fixtures.ts";
import { runRetentionCleanup, type RetentionCleanupConfig } from "../scheduler/retention-cleanup.ts";
import { getDb } from "./client.ts";
import { saveActivity } from "./activity.ts";
import { saveMemory } from "./memories.ts";
import { saveMessage } from "./messages.ts";
import { activityLog } from "../observability/activity-log.ts";
import { chatState } from "../chat/state.ts";
import { deleteThread, deleteThreadById, listThreads, switchThread } from "./threads.ts";

setupTestDb();

const WINDOW = 90;

function config(days: number | null): RetentionCleanupConfig {
  return {
    schedulerEnabled: true,
    tracingRetentionDays: 7,
    promptSnapshotsRetentionDays: 3,
    promptSnapshotsCaptureRetentionDays: 90,
    chatTextRetention: { days, refused: null },
  };
}

async function message(content: string, ageDays: number, extra: { threadId?: string | null; source?: string | null; role?: string } = {}): Promise<string> {
  const [row] = await getDb()`
    INSERT INTO messages (user_id, bot_name, role, content, source, thread_id, created_at)
    VALUES ('u1', 'bot1', ${extra.role ?? "user"}, ${content}, ${extra.source ?? null}, ${extra.threadId ?? null},
            NOW() - make_interval(days => ${ageDays}))
    RETURNING id`;
  return row!.id as string;
}

async function activity(type: string, text: string, ageDays: number): Promise<void> {
  await getDb()`
    INSERT INTO activity_log (type, user_id, bot_name, text, created_at)
    VALUES (${type}, 'u1', 'bot1', ${text}, NOW() - make_interval(days => ${ageDays}))`;
}

async function draft(notes: string, ageDays: number): Promise<void> {
  await getDb()`
    INSERT INTO jira_drafts (bot_name, template, depth, notes, created_at, updated_at, saved_at)
    VALUES ('bot1', 'task', 'full', ${notes}, NOW() - make_interval(days => ${ageDays}), NOW(), NOW())`;
}

const texts = async (table: "messages" | "activity_log" | "jira_drafts"): Promise<string[]> => {
  const sql = getDb();
  const rows =
    table === "messages" ? await sql`SELECT content AS t FROM messages`
    : table === "activity_log" ? await sql`SELECT text AS t FROM activity_log`
    : await sql`SELECT notes AS t FROM jira_drafts`;
  return rows.map((r) => r.t as string).sort();
};

describe("chat-text retention", () => {
  test("messages older than the window go, in every kind of thread; newer ones stay", async () => {
    const chat = await switchThread("u1", "bot1", "work");
    const [wiki] = await getDb()`
      INSERT INTO threads (user_id, bot_name, name, is_active, kind, wiki, rel_path)
      VALUES ('u1', 'bot1', 'page', false, 'wiki', 'w', 'p.md') RETURNING id`;
    for (const [age, when] of [[91, "old"], [89, "new"]] as const) {
      await message(`${when} chat`, age, { threadId: chat.id });
      await message(`${when} wiki`, age, { threadId: wiki!.id as string, source: "wiki" });
      await message(`${when} proactive`, age, { source: "watcher:email", role: "assistant" });
      await message(`${when} peer`, age, { role: "peer" });
      await message(`${when} no thread`, age);
    }

    await runRetentionCleanup(config(WINDOW));

    expect(await texts("messages")).toEqual(["new chat", "new no thread", "new peer", "new proactive", "new wiki"]);
    // The emptied thread itself stays listed.
    expect((await listThreads("u1", "bot1")).map((t) => t.name)).toContain("work");
  });

  test("activity_log: only message_in and message_out rows age out", async () => {
    for (const type of ["message_in", "message_out", "system", "error", "slack_channel_post"]) {
      await activity(type, `old ${type}`, 91);
      await activity(type, `new ${type}`, 89);
    }

    await runRetentionCleanup(config(WINDOW));

    expect(await texts("activity_log")).toEqual([
      "new error", "new message_in", "new message_out", "new slack_channel_post", "new system",
      "old error", "old slack_channel_post", "old system",
    ]);
  });

  test("jira_drafts age out by created_at, also when they were saved or updated today", async () => {
    await draft("old", 91);
    await draft("new", 89);
    await runRetentionCleanup(config(WINDOW));
    expect(await texts("jira_drafts")).toEqual(["new"]);
  });

  test("a message that a memory, a goal, a feedback row and a discuss turn point at goes; the memory and the goal stay", async () => {
    const id = await message("remembered", 91);
    const plain = await message("plain", 91);
    await saveMemory({ userId: "u1", botName: "bot1", content: "kept memory", summary: "kept", tags: [], sourceMessageId: id });
    const sql = getDb();
    await sql`INSERT INTO goals (user_id, bot_name, title, source_message_id) VALUES ('u1', 'bot1', 'kept goal', ${id})`;
    await sql`INSERT INTO message_feedback (message_id, user_id, source, value) VALUES (${id}, 'u1', 'web', 1)`;
    await sql`
      INSERT INTO wiki_discuss_turns (discussion_id, seq, wiki, rel_path, question, bot_name, connector, end_state, user_message_id, assistant_message_id)
      VALUES (gen_random_uuid(), 1, 'w', 'p.md', 'q', 'bot1', 'x', 'done', ${id}, ${plain})`;

    await runRetentionCleanup(config(WINDOW));

    expect(await texts("messages")).toEqual([]);
    expect([...(await sql`SELECT content, source_message_id FROM memories`)]).toEqual([{ content: "kept memory", source_message_id: null }]);
    expect([...(await sql`SELECT title, source_message_id FROM goals`)]).toEqual([{ title: "kept goal", source_message_id: null }]);
    expect([...(await sql`SELECT user_message_id, assistant_message_id FROM wiki_discuss_turns`)]).toEqual([
      { user_message_id: null, assistant_message_id: null },
    ]);
    expect((await sql`SELECT 1 FROM message_feedback`).length).toBe(0);
  });

  /** A `search` span, which the cleanup harvests into `search_signals` before it deletes the traces. */
  const searchSpan = (question: string, ageDays: number) => getDb()`
    INSERT INTO traces (trace_id, name, started_at, created_at, attributes)
    VALUES (gen_random_uuid(), 'search', NOW() - make_interval(days => ${ageDays}), NOW() - make_interval(days => ${ageDays}),
            ${getDb().json({ subQuestion: question, resultCount: 3, bestScore: 0.5, lowConfidence: true })})`;
  const signals = async () =>
    (await getDb()`SELECT query, result_count, best_score, low_confidence FROM search_signals ORDER BY span_started_at NULLS FIRST`).map((r) => ({ ...r }));

  test("search_signals: the question goes by the search's age, not the harvest's; the row and its numbers stay", async () => {
    await searchSpan("old question", 91); // harvested today
    await searchSpan("new question", 89);
    await getDb()`INSERT INTO search_signals (span_id, query, created_at) VALUES (gen_random_uuid(), 'no search time', NOW() - interval '91 days')`;

    // Traces kept longer than chat text: the second pass finds the spans again.
    const keepTraces = { ...config(WINDOW), tracingRetentionDays: 365 };
    for (const pass of ["first", "second"]) {
      await runRetentionCleanup(keepTraces);
      expect(await signals(), `${pass} pass`).toEqual([
        { query: null, result_count: 0, best_score: null, low_confidence: false },
        { query: null, result_count: 3, best_score: 0.5, low_confidence: true },
        { query: "new question", result_count: 3, best_score: 0.5, low_confidence: true },
      ]);
    }
  });

  /** One web conversation in memory: a message of each age. */
  async function inMemory(userId: string, ages: number[]) {
    const conv = await chatState.findOrCreateBotConversation({ userId, botName: "bot1" });
    for (const days of ages) {
      chatState.addMessage(conv.id, { id: crypto.randomUUID(), timestamp: Date.now() - days * 86_400_000, sender: "user", text: `${days} days` });
    }
    return () => chatState.getConversation(conv.id)!.messages.map((m) => m.text);
  }

  test("the chat state in memory drops messages older than the window", async () => {
    const held = await inMemory("sweep", [91, 89, 0]);
    await runRetentionCleanup(config(WINDOW));
    expect(held()).toEqual(["89 days", "0 days"]);
  });

  test("with no window set nothing is deleted, however old", async () => {
    await message("ancient", 4000);
    await activity("message_in", "ancient in", 4000);
    await draft("ancient draft", 4000);
    await searchSpan("ancient question", 4000);
    const held = await inMemory("no-window", [4000]);
    await runRetentionCleanup(config(null));
    expect([await texts("messages"), await texts("activity_log"), await texts("jira_drafts"), (await signals()).map((s) => s.query), held()]).toEqual([
      ["ancient"], ["ancient in"], ["ancient draft"], ["ancient question"], ["4000 days"],
    ]);
  });
});

describe("deleting a thread removes its copies in activity_log and in memory", () => {
  async function seed() {
    const work = await switchThread("u1", "bot1", "work");
    const play = await switchThread("u1", "bot1", "play");
    for (const t of [work, play]) {
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "same text", threadId: t.id }));
      await saveActivity({ type: "message_in", userId: "u1", botName: "bot1", text: "same text", metadata: { threadId: t.id } });
      await saveActivity({ type: "message_out", userId: "u1", botName: "bot1", text: `answer in ${t.name}`, metadata: { totalMs: 5, threadId: t.id } });
    }
    // A web client may send the id in upper case, and the row keeps it so.
    await saveActivity({ type: "message_in", userId: "u1", botName: "bot1", text: "upper", metadata: { threadId: work.id.toUpperCase() } });
    await saveActivity({ type: "system", userId: "u1", botName: "bot1", text: "system row", metadata: { threadId: work.id } });
    // Written before the thread id was: no key, so no thread delete touches it.
    await saveActivity({ type: "message_in", userId: "u1", botName: "bot1", text: "same text" });
    return { work, play };
  }
  const rows = async () =>
    (await getDb()`SELECT type, text, metadata->>'threadId' AS thread FROM activity_log`)
      .map((r) => `${r.type}|${r.text}|${r.thread ?? "none"}`).sort();

  for (const [how, del] of [
    ["by name", (t: { id: string }) => deleteThread("u1", "bot1", "work").then(() => t)],
    ["by id", (t: { id: string }) => deleteThreadById(t.id)],
    ["by id in upper case", (t: { id: string }) => deleteThreadById(t.id.toUpperCase())],
  ] as const) {
    test(how, async () => {
      const { work, play } = await seed();
      const conv = await chatState.findOrCreateBotConversation({ userId: how, botName: "bot1" });
      for (const threadId of [work.id, work.id.toUpperCase(), play.id, null]) {
        chatState.addMessage(conv.id, { id: crypto.randomUUID(), timestamp: Date.now(), sender: "user", text: "same text", threadId });
      }
      // The dashboard's feed reads the in-memory ring, not the table. Spied, not
      // pushed: a push in a shared process may also insert a row.
      const forget = spyOn(activityLog, "forgetThread");
      try {
        await del(work);
        expect(forget.mock.calls).toEqual([[work.id]]);
      } finally {
        forget.mockRestore();
      }
      expect(await rows()).toEqual([
        `message_in|same text|${play.id}`,
        "message_in|same text|none",
        `message_out|answer in play|${play.id}`,
        `system|system row|${work.id}`,
      ].sort());
      expect(chatState.getConversation(conv.id)!.messages.map((m) => m.threadId)).toEqual([play.id, null]);
    });
  }
});
