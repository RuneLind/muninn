import { test, expect, describe } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { makeMessage } from "../test/fixtures.ts";
import { saveMessage, getRecentMessages } from "./messages.ts";
import {
  ensureDefaultThread,
  getActiveThread,
  getActiveThreadId,
  switchThread,
  listThreads,
  deleteThread,
  deleteThreadById,
  getOrCreateSlackThread,
  getAllThreadsForBot,
  getOrCreateWikiThread,
  getOrCreateWikiTraceThread,
  getLiveWikiTraceThread,
  getLiveWikiThread,
  closeWikiThread,
  listClosedWikiThreads,
  createThread,
  updateThreadConnector,
  WikiThreadRefused,
} from "./threads.ts";
import { getDb } from "./client.ts";
import { startDiscussTurn } from "./wiki-discuss-turns.ts";
import { traceThreadName, wikiThreadName } from "../wiki/discuss-agent.ts";
import { saveMemory, getMemoriesForUser } from "./memories.ts";

setupTestDb();

describe("threads", () => {
  describe("ensureDefaultThread", () => {
    test("creates a main thread if none exists", async () => {
      const id = await ensureDefaultThread("u1", "bot1");
      expect(id).toBeTruthy();
      expect(typeof id).toBe("string");

      const active = await getActiveThread("u1", "bot1");
      expect(active).not.toBeNull();
      expect(active!.name).toBe("main");
      expect(active!.isActive).toBe(true);
    });

    test("returns existing main thread id", async () => {
      const id1 = await ensureDefaultThread("u1", "bot1");
      const id2 = await ensureDefaultThread("u1", "bot1");
      expect(id1).toBe(id2);
    });

    test("isolates threads by bot", async () => {
      const id1 = await ensureDefaultThread("u1", "bot1");
      const id2 = await ensureDefaultThread("u1", "bot2");
      expect(id1).not.toBe(id2);
    });

    test("isolates threads by user", async () => {
      const id1 = await ensureDefaultThread("u1", "bot1");
      const id2 = await ensureDefaultThread("u2", "bot1");
      expect(id1).not.toBe(id2);
    });
  });

  describe("getActiveThreadId", () => {
    test("creates main thread on first call", async () => {
      const id = await getActiveThreadId("u1", "bot1");
      expect(id).toBeTruthy();

      const thread = await getActiveThread("u1", "bot1");
      expect(thread!.name).toBe("main");
    });

    test("returns active thread if one exists", async () => {
      const thread = await switchThread("u1", "bot1", "work");
      const id = await getActiveThreadId("u1", "bot1");
      expect(id).toBe(thread.id);
    });
  });

  describe("switchThread", () => {
    test("creates and activates a new thread", async () => {
      const thread = await switchThread("u1", "bot1", "work");
      expect(thread.name).toBe("work");
      expect(thread.isActive).toBe(true);

      const active = await getActiveThread("u1", "bot1");
      expect(active!.id).toBe(thread.id);
    });

    test("normalizes thread names to lowercase", async () => {
      const thread = await switchThread("u1", "bot1", "Work Stuff");
      expect(thread.name).toBe("work stuff");
    });

    test("rejects empty thread names", async () => {
      await expect(switchThread("u1", "bot1", "")).rejects.toThrow("Thread name cannot be empty");
      await expect(switchThread("u1", "bot1", "   ")).rejects.toThrow("Thread name cannot be empty");
    });

    test("rejects thread names over 50 characters", async () => {
      const longName = "a".repeat(51);
      await expect(switchThread("u1", "bot1", longName)).rejects.toThrow("Thread name too long");
    });

    test("rejects thread names with newlines", async () => {
      await expect(switchThread("u1", "bot1", "line1\nline2")).rejects.toThrow("cannot contain newlines");
    });

    test("switches between existing threads", async () => {
      const t1 = await switchThread("u1", "bot1", "work");
      const t2 = await switchThread("u1", "bot1", "play");

      // t2 should be active, t1 should not
      const active = await getActiveThread("u1", "bot1");
      expect(active!.id).toBe(t2.id);

      // Switch back to work
      const t1Again = await switchThread("u1", "bot1", "work");
      expect(t1Again.id).toBe(t1.id);
      expect(t1Again.isActive).toBe(true);
    });

    test("deactivates previous thread when switching", async () => {
      await ensureDefaultThread("u1", "bot1");
      await switchThread("u1", "bot1", "work");

      const threads = await listThreads("u1", "bot1");
      const activeThreads = threads.filter((t) => t.isActive);
      expect(activeThreads).toHaveLength(1);
      expect(activeThreads[0]!.name).toBe("work");
    });
  });

  describe("listThreads", () => {
    test("returns empty array when no threads exist", async () => {
      const threads = await listThreads("u1", "bot1");
      expect(threads).toHaveLength(0);
    });

    test("lists all threads for a user+bot", async () => {
      await switchThread("u1", "bot1", "main");
      await switchThread("u1", "bot1", "work");
      await switchThread("u1", "bot1", "play");

      const threads = await listThreads("u1", "bot1");
      expect(threads).toHaveLength(3);
      const names = threads.map((t) => t.name).sort();
      expect(names).toEqual(["main", "play", "work"]);
    });

    test("includes message counts", async () => {
      const thread = await switchThread("u1", "bot1", "work");
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "msg1", threadId: thread.id }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "msg2", threadId: thread.id }));

      const threads = await listThreads("u1", "bot1");
      const workThread = threads.find((t) => t.name === "work");
      expect(workThread!.messageCount).toBe(2);
    });

    test("does not include other users' threads", async () => {
      await switchThread("u1", "bot1", "work");
      await switchThread("u2", "bot1", "play");

      const threads = await listThreads("u1", "bot1");
      expect(threads).toHaveLength(1);
      expect(threads[0]!.name).toBe("work");
    });
  });

  describe("deleteThread", () => {
    test("deletes a thread by name", async () => {
      await switchThread("u1", "bot1", "work");
      const result = await deleteThread("u1", "bot1", "work");
      expect(result).toBe(true);

      const threads = await listThreads("u1", "bot1");
      expect(threads.find((t) => t.name === "work")).toBeUndefined();
    });

    test("cannot delete the main thread", async () => {
      await ensureDefaultThread("u1", "bot1");
      const result = await deleteThread("u1", "bot1", "main");
      expect(result).toBe(false);

      const threads = await listThreads("u1", "bot1");
      expect(threads.find((t) => t.name === "main")).toBeDefined();
    });

    test("returns false for non-existent thread", async () => {
      const result = await deleteThread("u1", "bot1", "nonexistent");
      expect(result).toBe(false);
    });

    test("switches to main when deleting active thread", async () => {
      await ensureDefaultThread("u1", "bot1");
      await switchThread("u1", "bot1", "work");
      await deleteThread("u1", "bot1", "work");

      const active = await getActiveThread("u1", "bot1");
      expect(active).not.toBeNull();
      expect(active!.name).toBe("main");
    });

    test("deletes messages when thread is deleted", async () => {
      const thread = await switchThread("u1", "bot1", "work");
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "in work thread", threadId: thread.id }));

      await deleteThread("u1", "bot1", "work");

      // Message should be deleted along with the thread
      const messages = await getRecentMessages("u1", 10, "bot1");
      expect(messages).toHaveLength(0);
    });

    test("deletes associated memories when thread is deleted", async () => {
      const thread = await switchThread("u1", "bot1", "researchx");
      const msgId = await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "source", threadId: thread.id }));
      await saveMemory({
        userId: "u1", botName: "bot1",
        content: "memory to delete", summary: "delete me", tags: ["test"],
        sourceMessageId: msgId,
      });

      await deleteThread("u1", "bot1", "researchx");

      const remaining = await getMemoriesForUser("u1", 100, "bot1");
      expect(remaining.find((m) => m.content === "memory to delete")).toBeUndefined();
    });

    test("does not affect other threads", async () => {
      await switchThread("u1", "bot1", "work");
      await switchThread("u1", "bot1", "play");
      await switchThread("u1", "bot1", "main");

      await deleteThread("u1", "bot1", "work");

      const threads = await listThreads("u1", "bot1");
      const names = threads.map((t) => t.name).sort();
      expect(names).toEqual(["main", "play"]);
    });
  });

  describe("deleteThreadById", () => {
    test("deletes a thread and its messages", async () => {
      const thread = await switchThread("u1", "bot1", "temp");
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "msg in temp", threadId: thread.id }));

      const deleted = await deleteThreadById(thread.id);
      expect(deleted).not.toBeNull();
      expect(deleted!.name).toBe("temp");

      // Thread should be gone
      const threads = await listThreads("u1", "bot1");
      expect(threads.find((t) => t.name === "temp")).toBeUndefined();

      // Messages should also be gone
      const msgs = await getRecentMessages("u1", 10, "bot1");
      expect(msgs.find((m) => m.text === "msg in temp")).toBeUndefined();
    });

    test("deletes associated memories", async () => {
      const thread = await switchThread("u1", "bot1", "research");
      const msgId = await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "source msg", threadId: thread.id }));

      await saveMemory({
        userId: "u1",
        botName: "bot1",
        content: "memory from research",
        summary: "research memory",
        tags: ["test"],
        sourceMessageId: msgId,
      });

      const deleted = await deleteThreadById(thread.id);
      expect(deleted).not.toBeNull();

      // Memory linked to thread messages should be gone
      const remaining = await getMemoriesForUser("u1", 100, "bot1");
      expect(remaining.find((m) => m.content === "memory from research")).toBeUndefined();
    });

    test("returns null for main thread", async () => {
      const mainId = await ensureDefaultThread("u1", "bot1");
      const result = await deleteThreadById(mainId);
      expect(result).toBeNull();
    });

    test("returns null for non-existent thread", async () => {
      const result = await deleteThreadById("00000000-0000-0000-0000-000000000000");
      expect(result).toBeNull();
    });

    test("activates main when deleting active thread", async () => {
      await ensureDefaultThread("u1", "bot1");
      const thread = await switchThread("u1", "bot1", "active-temp");

      await deleteThreadById(thread.id);

      const active = await getActiveThread("u1", "bot1");
      expect(active).not.toBeNull();
      expect(active!.name).toBe("main");
    });

    test("does not affect other threads' messages", async () => {
      const t1 = await switchThread("u1", "bot1", "keep");
      const t2 = await switchThread("u1", "bot1", "remove");
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "keep this", threadId: t1.id }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "remove this", threadId: t2.id }));

      await deleteThreadById(t2.id);

      const msgs = await getRecentMessages("u1", 10, "bot1", t1.id);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]!.text).toBe("keep this");
    });
  });

  for (const [how, del] of [
    ["by name", () => deleteThread("u1", "bot1", "work")],
    ["by id", (id: string) => deleteThreadById(id)],
  ] as const) {
    test(`deleting a thread ${how} takes its Jira drafts that were not saved, whatever their status`, async () => {
      const sql = getDb();
      const work = await switchThread("u1", "bot1", "work");
      const play = await switchThread("u1", "bot1", "play");
      for (const [name, thread] of [["work", work.id], ["play", play.id], ["none", null]] as const) {
        for (const status of ["generating", "failed", "ready", "saved"]) {
          await sql`
            INSERT INTO jira_drafts (bot_name, template, depth, notes, source, thread_id, status, saved_at)
            VALUES ('bot1', 'bug', 'full', ${`${name} ${status}`}, 'thread', ${thread}, ${status === "saved" ? "ready" : status}, ${status === "saved" ? new Date() : null})`;
        }
      }
      await del(work.id);
      const left = (await sql`SELECT notes FROM jira_drafts ORDER BY created_at, id`).map((r) => r.notes);
      expect(left.sort()).toEqual([
        "none failed", "none generating", "none ready", "none saved",
        "play failed", "play generating", "play ready", "play saved",
        "work saved",
      ]);
    });
  }

  describe("getOrCreateSlackThread", () => {
    test("creates a new thread on first call", async () => {
      const id = await getOrCreateSlackThread("u1", "bot1", "C123", "1737000000.000001");
      expect(id).toBeTruthy();
      expect(typeof id).toBe("string");
    });

    test("returns same id on subsequent calls (upsert)", async () => {
      const id1 = await getOrCreateSlackThread("u1", "bot1", "C123", "1737000000.000001");
      const id2 = await getOrCreateSlackThread("u1", "bot1", "C123", "1737000000.000001");
      expect(id1).toBe(id2);
    });

    test("different channel+threadTs creates different threads", async () => {
      const id1 = await getOrCreateSlackThread("u1", "bot1", "C123", "1737000000.000001");
      const id2 = await getOrCreateSlackThread("u1", "bot1", "C456", "1737000000.000001");
      const id3 = await getOrCreateSlackThread("u1", "bot1", "C123", "1737000000.000002");
      expect(id1).not.toBe(id2);
      expect(id1).not.toBe(id3);
      expect(id2).not.toBe(id3);
    });

    test("creates thread with is_active=false", async () => {
      await getOrCreateSlackThread("u1", "bot1", "C123", "1737000000.000001");
      const threads = await listThreads("u1", "bot1");
      const slackThread = threads.find((t) => t.name.startsWith("slack:"));
      expect(slackThread).toBeDefined();
      expect(slackThread!.isActive).toBe(false);
      expect(slackThread!.name).toBe("slack:C123:1737000000.000001");
    });

    test("does not interfere with active thread", async () => {
      await switchThread("u1", "bot1", "work");
      await getOrCreateSlackThread("u1", "bot1", "C123", "1737000000.000001");
      const active = await getActiveThread("u1", "bot1");
      expect(active).not.toBeNull();
      expect(active!.name).toBe("work");
    });
  });

  describe("getAllThreadsForBot", () => {
    test("returns empty array when no threads exist", async () => {
      const threads = await getAllThreadsForBot("bot1");
      expect(threads).toHaveLength(0);
    });

    test("returns threads for a specific bot", async () => {
      await switchThread("u1", "bot1", "work");
      await switchThread("u1", "bot1", "play");
      await switchThread("u2", "bot1", "research");
      await switchThread("u1", "bot2", "other");

      const threads = await getAllThreadsForBot("bot1");
      expect(threads).toHaveLength(3);
      const names = threads.map((t) => t.name).sort();
      expect(names).toEqual(["play", "research", "work"]);
    });

    test("returns all threads when no botName specified", async () => {
      await switchThread("u1", "bot1", "work");
      await switchThread("u1", "bot2", "play");

      const threads = await getAllThreadsForBot();
      expect(threads.length).toBeGreaterThanOrEqual(2);
    });

    test("includes message counts", async () => {
      const thread = await switchThread("u1", "bot1", "work");
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "msg1", threadId: thread.id }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "msg2", threadId: thread.id }));

      const threads = await getAllThreadsForBot("bot1");
      const workThread = threads.find((t) => t.name === "work");
      expect(workThread!.messageCount).toBe(2);
    });

    test("includes username from latest message", async () => {
      const thread = await switchThread("u1", "bot1", "work");
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", username: "alice", content: "hello", threadId: thread.id }));

      const threads = await getAllThreadsForBot("bot1");
      const workThread = threads.find((t) => t.name === "work");
      expect(workThread!.username).toBe("alice");
    });

    test("returns threads with updatedAt timestamps", async () => {
      await switchThread("u1", "bot1", "first");
      await switchThread("u1", "bot1", "second");

      const threads = await getAllThreadsForBot("bot1");
      // All threads should have valid updatedAt timestamps
      threads.forEach((t) => {
        expect(t.updatedAt).toBeGreaterThan(0);
      });
    });
  });

  describe("thread-scoped messages", () => {
    test("getRecentMessages filters by threadId", async () => {
      const t1 = await switchThread("u1", "bot1", "work");
      const t2 = await switchThread("u1", "bot1", "play");

      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "work msg", threadId: t1.id }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "play msg", threadId: t2.id }));

      const workMsgs = await getRecentMessages("u1", 10, "bot1", t1.id);
      expect(workMsgs).toHaveLength(1);
      expect(workMsgs[0]!.text).toBe("work msg");

      const playMsgs = await getRecentMessages("u1", 10, "bot1", t2.id);
      expect(playMsgs).toHaveLength(1);
      expect(playMsgs[0]!.text).toBe("play msg");
    });

    test("pre-thread messages (NULL thread_id) are included only in main thread", async () => {
      const mainThread = await switchThread("u1", "bot1", "main");
      const workThread = await switchThread("u1", "bot1", "work");

      // Save a message without threadId (pre-thread era)
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "old msg" }));
      // Save a message in each thread
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "main msg", threadId: mainThread.id }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "work msg", threadId: workThread.id }));

      // Main thread includes pre-migration (NULL) messages
      const mainMsgs = await getRecentMessages("u1", 10, "bot1", mainThread.id);
      expect(mainMsgs).toHaveLength(2);
      expect(mainMsgs.map((m) => m.text).sort()).toEqual(["main msg", "old msg"]);

      // Non-main threads do NOT include pre-migration messages
      const workMsgs = await getRecentMessages("u1", 10, "bot1", workThread.id);
      expect(workMsgs).toHaveLength(1);
      expect(workMsgs[0]!.text).toBe("work msg");

      // Without threadId, all messages are returned
      const allMsgs = await getRecentMessages("u1", 10, "bot1");
      expect(allMsgs).toHaveLength(3);
    });

    test("messages from other threads are excluded in thread-scoped queries", async () => {
      const t1 = await switchThread("u1", "bot1", "work");
      const t2 = await switchThread("u1", "bot1", "play");

      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "work msg", threadId: t1.id }));
      await saveMessage(makeMessage({ userId: "u1", botName: "bot1", content: "play msg", threadId: t2.id }));

      const workMsgs = await getRecentMessages("u1", 10, "bot1", t1.id);
      expect(workMsgs).toHaveLength(1);
      expect(workMsgs[0]!.text).toBe("work msg");
    });
  });
});

describe("wiki threads (kind 'wiki', migration 094)", () => {
  const nameFor = (suffix: string) => `wiki: ferry timetable${suffix}`;

  test("getOrCreateWikiThread: never active, lowercased name, and one live thread for two requests at once", async () => {
    await switchThread("u1", "bot1", "work");
    const [a, b] = await Promise.all([
      getOrCreateWikiThread("u1", "bot1", "mimir", "plans/ferry.mdx", (s) => `Wiki: Ferry Timetable${s}`),
      getOrCreateWikiThread("u1", "bot1", "mimir", "plans/ferry.mdx", (s) => `Wiki: Ferry Timetable${s}`),
    ]);
    expect(a.id).toBe(b.id);
    expect(a.kind).toBe("wiki");
    expect(a.name).toBe("wiki: ferry timetable");
    expect(a.isActive).toBe(false);
    expect((await getActiveThread("u1", "bot1"))!.name).toBe("work");
    const [n] = await getDb()`SELECT count(*)::int AS n FROM threads WHERE kind = 'wiki'`;
    expect(n!.n).toBe(1);
  });

  test("a name a chat thread or a closed wiki thread holds gets a short id suffix; the title is cut to fit 50 units", async () => {
    await createThread("u1", "bot1", "wiki: ferry timetable");
    const t = await getOrCreateWikiThread("u1", "bot1", "mimir", "plans/ferry.mdx", nameFor);
    expect(t.name).toMatch(/^wiki: ferry timetable #[0-9a-f]{4}$/);
    expect(await closeWikiThread(t.id)).toBe(true);
    expect(await closeWikiThread(t.id)).toBe(false);
    const again = await getOrCreateWikiThread("u1", "bot1", "mimir", "plans/ferry.mdx", nameFor);
    expect(again.id).not.toBe(t.id);
    expect((await listClosedWikiThreads("u1", "bot1", "mimir", "plans/ferry.mdx")).map((x) => x.id)).toEqual([t.id]);
    const long = "A".repeat(80);
    const names = [wikiThreadName(long, ""), wikiThreadName(long, " #abcd")];
    expect(names.map((x) => x.length)).toEqual([50, 50]);
    expect(names[1]!.endsWith(" #abcd")).toBe(true);
  });

  test("getOrCreateWikiTraceThread (PR 6): one live trace thread for two requests at once, keyed apart from the page threads, never active", async () => {
    await switchThread("u1", "bot1", "work");
    const page = await getOrCreateWikiThread("u1", "bot1", "kode", "plans/ferry.mdx", nameFor);
    const [a, b] = await Promise.all([
      getOrCreateWikiTraceThread("u1", "bot1", "kode", "MEL-77", (s) => traceThreadName("MEL-77", s)),
      getOrCreateWikiTraceThread("u1", "bot1", "kode", "MEL-77", (s) => traceThreadName("MEL-77", s)),
    ]);
    expect(a.id).toBe(b.id);
    expect(a.id).not.toBe(page.id);
    expect(a).toMatchObject({ kind: "wiki", wiki: "kode", traceKey: "MEL-77", name: "wiki trace: mel-77", isActive: false });
    expect(a.relPath).toBeUndefined();
    expect((await getActiveThread("u1", "bot1"))!.name).toBe("work");
    expect((await getLiveWikiTraceThread("u1", "bot1", "kode", "MEL-77"))!.id).toBe(a.id);
    // The page lookup never answers with the trace thread, nor the trace lookup with a page's.
    expect((await getLiveWikiThread("u1", "bot1", "kode", "plans/ferry.mdx"))!.id).toBe(page.id);
    expect(await getLiveWikiTraceThread("u1", "bot1", "kode", "MEL-78")).toBeNull();
  });

  test("a trace thread's name a chat thread or a closed trace thread holds gets a suffix; a closed one leaves room for a new live one", async () => {
    await createThread("u1", "bot1", "wiki trace: mel-77");
    const t = await getOrCreateWikiTraceThread("u1", "bot1", "kode", "MEL-77", (s) => traceThreadName("MEL-77", s));
    expect(t.name).toMatch(/^wiki trace: mel-77 #[0-9a-f]{4}$/);
    expect(await closeWikiThread(t.id)).toBe(true);
    expect(await getLiveWikiTraceThread("u1", "bot1", "kode", "MEL-77")).toBeNull();
    const again = await getOrCreateWikiTraceThread("u1", "bot1", "kode", "MEL-77", (s) => traceThreadName("MEL-77", s));
    expect(again.id).not.toBe(t.id);
    expect(traceThreadName("K".repeat(80), " #abcd")).toHaveLength(50);
  });

  test("switchThread, updateThreadConnector and createThread refuse a wiki thread; listThreads returns it with its kind", async () => {
    const t = await getOrCreateWikiThread("u1", "bot1", "mimir", "plans/ferry.mdx", nameFor);
    await expect(switchThread("u1", "bot1", t.name)).rejects.toBeInstanceOf(WikiThreadRefused);
    await expect(updateThreadConnector(t.id, null)).rejects.toBeInstanceOf(WikiThreadRefused);
    await expect(createThread("u1", "bot1", t.name)).rejects.toBeInstanceOf(WikiThreadRefused);
    expect((await listThreads("u1", "bot1")).find((x) => x.id === t.id)?.kind).toBe("wiki");
    expect(await deleteThread("u1", "bot1", t.name)).toBe(false);
  });

  test("deleting a wiki thread by id deletes its ledger rows (CASCADE) and its messages", async () => {
    const t = await getOrCreateWikiThread("u1", "bot1", "mimir", "plans/ferry.mdx", nameFor);
    const turn = await startDiscussTurn(
      { discussionId: t.id, threadId: t.id, wiki: "mimir", relPath: "plans/ferry.mdx", pageHash: "h", selection: null, question: "q", location: null, botName: "bot1", connector: "claude-sdk", model: null, surface: {}, userMessage: { userId: "u1", botName: "bot1", content: "q" } },
      { staleRunningMs: 60_000 },
    );
    expect(turn.userMessageId).not.toBeNull();
    expect(await deleteThreadById(t.id)).not.toBeNull();
    const [n] = await getDb()`SELECT (SELECT count(*) FROM wiki_discuss_turns)::int AS turns, (SELECT count(*) FROM messages)::int AS messages`;
    expect(n).toEqual({ turns: 0, messages: 0 });
  });

  test("a switch racing the wiki thread's creation for its name never makes the wiki thread active", async () => {
    await switchThread("u1", "bot1", "work");
    let refused = 0;
    for (let i = 0; i < 60; i++) {
      const [sw, wt] = await Promise.allSettled([
        switchThread("u1", "bot1", `wiki: race ${i}`),
        getOrCreateWikiThread("u1", "bot1", "mimir", `plans/race-${i}.mdx`, (s) => `wiki: race ${i}${s}`),
      ]);
      expect(wt.status).toBe("fulfilled");
      if (sw.status === "rejected") {
        expect(sw.reason).toBeInstanceOf(WikiThreadRefused);
        refused++;
      }
      const active = await getActiveThread("u1", "bot1");
      expect(active?.kind).toBe("chat");
    }
    // The race was run: some switches met the wiki thread and were refused.
    expect(refused).toBeGreaterThan(0);
  });

  /**
   * The chat thread that took the name between `switchThread`'s first look and
   * its INSERT is deleted before the re-select. Two statement triggers stage it
   * inside the switch's own INSERT, deterministically: BEFORE plants a chat row
   * of the name (so the INSERT conflicts), AFTER deletes it (so the re-select
   * finds nothing). `plants` bounds how many of the switch's INSERTs are staged.
   */
  async function withDeletedChatRace(plants: number, run: () => Promise<void>) {
    const db = getDb();
    await db`CREATE TABLE race_ctl (remaining int NOT NULL)`;
    await db`INSERT INTO race_ctl VALUES (${plants})`;
    await db.unsafe(`
      CREATE FUNCTION race_plant() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF pg_trigger_depth() = 1 AND (SELECT remaining FROM race_ctl) > 0 THEN
          UPDATE race_ctl SET remaining = remaining - 1;
          INSERT INTO threads (user_id, bot_name, name, description, is_active)
          VALUES ('u1', 'bot1', 'racing topic', 'doomed', false);
        END IF;
        RETURN NULL;
      END $$;
      CREATE FUNCTION race_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF pg_trigger_depth() = 1 THEN DELETE FROM threads WHERE description = 'doomed'; END IF;
        RETURN NULL;
      END $$;
      CREATE TRIGGER race_plant BEFORE INSERT ON threads FOR EACH STATEMENT EXECUTE FUNCTION race_plant();
      CREATE TRIGGER race_delete AFTER INSERT ON threads FOR EACH STATEMENT EXECUTE FUNCTION race_delete();
    `);
    try {
      await run();
    } finally {
      await db.unsafe(`
        DROP TRIGGER race_plant ON threads; DROP TRIGGER race_delete ON threads;
        DROP FUNCTION race_plant(); DROP FUNCTION race_delete(); DROP TABLE race_ctl;
      `);
    }
  }

  test("a chat thread deleted between the switch's INSERT and its re-select: the switch creates the thread, no wiki thread blamed", async () => {
    await switchThread("u1", "bot1", "work");
    await withDeletedChatRace(1, async () => {
      const t = await switchThread("u1", "bot1", "racing topic");
      expect(t.name).toBe("racing topic");
      expect(t.kind).toBe("chat");
      expect(t.isActive).toBe(true);
    });
    expect((await getActiveThread("u1", "bot1"))!.name).toBe("racing topic");
    const rows = await getDb()`SELECT description FROM threads WHERE name = 'racing topic'`;
    expect(rows.map((r) => r.description)).toEqual([null]);
  });

  test("a name that keeps vanishing: a bounded retry, then an error that claims no wiki thread, and nothing deactivated", async () => {
    await switchThread("u1", "bot1", "work");
    await withDeletedChatRace(1000, async () => {
      const err = await switchThread("u1", "bot1", "racing topic").then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(WikiThreadRefused);
      expect((err as Error).message).not.toContain("wiki");
    });
    expect((await getActiveThread("u1", "bot1"))!.name).toBe("work");
  });

  test("the schema refuses a wiki thread marked active", async () => {
    const t = await getOrCreateWikiThread("u1", "bot1", "mimir", "plans/ferry.mdx", nameFor);
    const err = await getDb()`UPDATE threads SET is_active = true WHERE id = ${t.id}`.then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ code: "23514" });
  });
});
