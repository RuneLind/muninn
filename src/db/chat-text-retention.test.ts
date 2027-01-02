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
import { cleanupOldJiraDrafts, cleanupOldMessageActivity, cleanupOldMessages } from "./chat-text-retention.ts";
import { deleteThread, deleteThreadById, getOrCreateWikiThread, listThreads, switchThread } from "./threads.ts";
import { closeAbandonedDiscussTurns, storeDiscussAssistantMessage } from "./wiki-discuss-turns.ts";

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

  test("a window under 1 day is refused and deletes nothing", async () => {
    await message("m", 5);
    await activity("message_in", "a", 5);
    await draft("d", 5);
    for (const del of [cleanupOldMessages, cleanupOldMessageActivity, cleanupOldJiraDrafts]) {
      await expect(del(0), del.name).rejects.toThrow(`${del.name}: retention must be at least 1 day`);
    }
    expect([await texts("messages"), await texts("activity_log"), await texts("jira_drafts")]).toEqual([["m"], ["a"], ["d"]]);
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

describe("a thread delete and the sweep at the same time", () => {
  /** Wait until `n` backends of this database wait on a lock. */
  async function lockWaiters(n: number): Promise<void> {
    for (let i = 0; i < 300; i++) {
      const [row] = await getDb()`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if ((row!.n as number) >= n) return;
      await Bun.sleep(10);
    }
    throw new Error(`fewer than ${n} backends waited on a lock`);
  }

  const SWEEPS = { messages: cleanupOldMessages, activity_log: cleanupOldMessageActivity, jira_drafts: cleanupOldJiraDrafts };
  const settled = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => String(e));

  // Three rows of one thread, in insert order (what an unordered delete follows),
  // each with its age in days and the last digit of its id.
  // A third transaction holds "gate" until both sides wait, so each side stops
  // holding whatever it locked before its next row.
  const layouts = [
    { name: "the gate is newer than the window", rows: [["b", 91, 3], ["gate", 1, 2], ["a", 92, 1]] },
    { name: "the gate is between two old rows", rows: [["b", 91, 3], ["a", 93, 1], ["gate", 92, 2]] },
    { name: "all three have the same age", rows: [["b", 91, 3], ["gate", 91, 2], ["a", 91, 1]] },
    { name: "the same age, the gate inserted last", rows: [["b", 91, 3], ["a", 91, 1], ["gate", 91, 2]] },
    { name: "the same age, inserted the other way", rows: [["a", 91, 1], ["gate", 91, 2], ["b", 91, 3]] },
    { name: "the ids run against the age", rows: [["b", 91, 1], ["gate", 92, 2], ["a", 93, 3]] },
    // Enough other rows, with statistics, that a delete joins by a scan of the table.
    { name: "a filled table", rows: [["b", 91, 3], ["a", 93, 1], ["gate", 92, 2]], filler: true },
  ] as const;

  for (const table of ["messages", "activity_log", "jira_drafts"] as const) {
    for (const layout of layouts) {
      test(`${table}, ${layout.name}: both finish, and nothing of the thread is left`, async () => {
        const work = await switchThread("u1", "bot1", "work");
        const now = Date.now();
        const rowId = (digit: number) => `00000000-0000-4000-8000-00000000000${digit}`;
        for (const [text, age, digit] of layout.rows) {
          const id = rowId(digit);
          const at = new Date(now - age * 86_400_000);
          if (table === "messages") {
            await getDb()`
              INSERT INTO messages (id, user_id, bot_name, role, content, thread_id, created_at)
              VALUES (${id}, 'u1', 'bot1', 'user', ${text}, ${work.id}, ${at})`;
            await saveMemory({ userId: "u1", botName: "bot1", content: `from ${text}`, summary: text, tags: [], sourceMessageId: id });
          } else if (table === "jira_drafts") {
            await getDb()`
              INSERT INTO jira_drafts (id, bot_name, template, depth, notes, source, thread_id, created_at)
              VALUES (${id}, 'bot1', 'task', 'full', ${text}, 'thread', ${work.id}, ${at})`;
          } else {
            await getDb()`
              INSERT INTO activity_log (id, type, user_id, bot_name, text, metadata, created_at)
              VALUES (${id}, 'message_in', 'u1', 'bot1', ${text}, ${getDb().json({ threadId: work.id })}, ${at})`;
          }
        }
        if ("filler" in layout) {
          const sql = getDb();
          const ages = sql`NOW() - make_interval(days => CASE WHEN g % 4 = 0 THEN 95 ELSE 1 END) FROM generate_series(1, 4000) g`;
          if (table === "messages") await sql`INSERT INTO messages (user_id, bot_name, role, content, created_at) SELECT 'u2', 'bot1', 'user', 'filler', ${ages}`;
          else if (table === "jira_drafts") await sql`INSERT INTO jira_drafts (bot_name, template, depth, notes, created_at) SELECT 'bot1', 'task', 'full', 'filler', ${ages}`;
          else await sql`INSERT INTO activity_log (type, user_id, bot_name, text, created_at) SELECT 'message_in', 'u2', 'bot1', 'filler', ${ages}`;
          await sql`ANALYZE ${sql(table)}`;
        }

        const locked = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const holder = getDb().begin(async (tx) => {
          await tx`SELECT 1 FROM ${tx(table)} WHERE id = ${rowId(2)} FOR UPDATE`;
          locked.resolve();
          await release.promise;
        });
        await locked.promise;
        const del = settled(deleteThreadById(work.id));
        const sweep = lockWaiters(1).then(() => settled(SWEEPS[table](WINDOW)));
        try {
          await lockWaiters(2);
        } finally {
          release.resolve();
        }
        await holder;

        expect([await del, await sweep]).toEqual(["done", "done"]);
        expect((await texts(table)).filter((t) => t !== "filler")).toEqual([]);
        expect((await getDb()`SELECT content FROM memories`).map((r) => r.content)).toEqual([]);
        expect((await listThreads("u1", "bot1")).map((t) => t.name)).not.toContain("work");
      });
    }
  }

  /** Hold one row until `queue` (each started once the one before it waits) all wait, then let go. */
  async function behindGate(table: "messages" | "activity_log" | "jira_drafts" | "memories" | "wiki_discuss_turns", id: string, queue: (() => Promise<unknown>)[]): Promise<string[]> {
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holder = getDb().begin(async (tx) => {
      await tx`SELECT 1 FROM ${tx(table)} WHERE id = ${id} FOR UPDATE`;
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    const runs: Promise<string>[] = [];
    try {
      for (const [i, start] of queue.entries()) {
        runs.push(settled(start()));
        await lockWaiters(i + 1);
      }
    } finally {
      release.resolve();
    }
    await holder;
    return Promise.all(runs);
  }

  /** A wiki thread and its turns, inserted in the order given, each with a
   *  question and an answer 91 days old. A turn's id ends in its digit. */
  async function wikiThread(page: string, digits: number[], endState = "done") {
    const thread = await getOrCreateWikiThread("u1", "bot1", "w", page, (suffix) => `${page}${suffix}`);
    const turns: string[] = [];
    for (const digit of digits) {
      const question = await message(`question ${digit}`, 91, { threadId: thread.id, source: "wiki" });
      const answer = await message(`answer ${digit}`, 91, { threadId: thread.id, source: "wiki", role: "assistant" });
      const id = `00000000-0000-4000-8000-00000000010${digit}`;
      await getDb()`
        INSERT INTO wiki_discuss_turns (id, discussion_id, thread_id, seq, wiki, rel_path, question, bot_name, connector, end_state, user_message_id, assistant_message_id, heartbeat_at)
        VALUES (${id}, ${thread.id}, ${thread.id}, ${digit}, 'w', ${page}, 'q', 'bot1', 'x', ${endState}, ${question}, ${answer}, NOW() - interval '91 days')`;
      turns.push(id);
    }
    return { thread, turns };
  }
  const links = async () =>
    (await getDb()`SELECT user_message_id AS u, assistant_message_id AS a FROM wiki_discuss_turns`).map((r) => [r.u, r.a]);

  for (const first of ["the sweep", "the delete"] as const) {
    test(`a wiki thread's delete, ${first} first at its turn: both finish`, async () => {
      const { thread, turns } = await wikiThread("p.md", [1]);
      const sweep = () => cleanupOldMessages(WINDOW);
      const del = () => deleteThreadById(thread.id);
      expect(await behindGate("wiki_discuss_turns", turns[0]!, first === "the sweep" ? [sweep, del] : [del, sweep])).toEqual(["done", "done"]);
      expect([await texts("messages"), await links()]).toEqual([[], []]);
    });
  }

  test("a wiki thread's delete against a sweep that holds its turn and waits for its messages", async () => {
    const { thread, turns } = await wikiThread("p.md", [1]);
    const [answer] = await getDb()`SELECT assistant_message_id AS id FROM wiki_discuss_turns WHERE id = ${turns[0]!}`;
    expect(await behindGate("messages", answer!.id as string, [() => deleteThreadById(thread.id), () => cleanupOldMessages(WINDOW)])).toEqual(["done", "done"]);
    expect([await texts("messages"), await links()]).toEqual([[], []]);
  });

  test("a wiki thread's delete takes its turns in the sweep's order", async () => {
    const { thread, turns } = await wikiThread("p.md", [3, 2, 1]);
    expect(await behindGate("wiki_discuss_turns", turns[1]!, [() => deleteThreadById(thread.id), () => cleanupOldMessages(WINDOW)])).toEqual(["done", "done"]);
    expect([await texts("messages"), await links()]).toEqual([[], []]);
  });

  test("a late answer rewriting an old one, and the sweep: both finish", async () => {
    const { turns } = await wikiThread("p.md", [1]);
    expect(await behindGate("wiki_discuss_turns", turns[0]!, [
      () => storeDiscussAssistantMessage(turns[0]!, "late"),
      () => cleanupOldMessages(WINDOW),
    ])).toEqual(["done", "done"]);
    expect([await texts("messages"), await links()]).toEqual([[], [[null, null]]]);
  });

  test("closing abandoned turns locks them in the sweep's order", async () => {
    const { turns } = await wikiThread("p.md", [3, 2, 1], "running");
    expect(await behindGate("wiki_discuss_turns", turns[1]!, [
      () => closeAbandonedDiscussTurns(60_000),
      () => cleanupOldMessages(WINDOW),
    ])).toEqual(["done", "done"]);
    expect(await links()).toEqual([[null, null], [null, null], [null, null]]);
  });

  for (const table of ["messages", "activity_log"] as const) {
    test(`two sweeps of ${table} at once (an old and a new pod): both finish`, async () => {
      for (const [text, age] of [["a", 93], ["gate", 92], ["b", 91]] as const) {
        await (table === "messages" ? message(text, age) : activity("message_in", text, age));
      }
      const [gate] = await getDb()`SELECT id FROM ${getDb()(table)} ORDER BY created_at OFFSET 1 LIMIT 1`;
      const sweep = () => SWEEPS[table](WINDOW);
      expect(await behindGate(table, gate!.id as string, [sweep, sweep])).toEqual(["done", "done"]);
      expect(await texts(table)).toEqual([]);
    });
  }

  // Two sweeps with one window normally run the same plan, so they lock in the same order
  // with or without the rule. A new pod with a shorter window gets another plan:
  // its many rows join by a scan of the table, the old pod's few by the index.
  // Written newest first fails without the sweep's lock, oldest first without its order.
  for (const written of ["newest", "oldest"] as const) {
    test(`two sweeps of jira_drafts at once, an old pod and a new one with a shorter window, written ${written} first: both finish`, async () => {
      const rows = [["b", 91], ["gate", 92], ["a", 93]] as const;
      for (const [text, age] of written === "newest" ? rows : rows.toReversed()) await draft(text, age);
      await getDb()`
        INSERT INTO jira_drafts (bot_name, template, depth, notes, created_at)
        SELECT 'bot1', 'task', 'full', CASE WHEN g % 4 = 0 THEN 'old' ELSE 'new' END, NOW() - make_interval(days => CASE WHEN g % 4 = 0 THEN 40 ELSE 1 END)
        FROM generate_series(1, 4000) g`;
      await getDb()`ANALYZE jira_drafts`;
      const [gate] = await getDb()`SELECT id FROM jira_drafts WHERE notes = 'gate'`;
      expect(await behindGate("jira_drafts", gate!.id as string, [() => cleanupOldJiraDrafts(WINDOW), () => cleanupOldJiraDrafts(30)])).toEqual(["done", "done"]);
      expect([...new Set(await texts("jira_drafts"))]).toEqual(["new"]);
    });
  }

  for (const kept of ["question 1", "answer 1"]) {
    test(`a turn whose ${kept} is newer than the window keeps that link`, async () => {
      await wikiThread("p.md", [1]);
      const [row] = await getDb()`UPDATE messages SET created_at = NOW() WHERE content = ${kept} RETURNING id`;
      await cleanupOldMessages(WINDOW);
      expect(await links()).toEqual([kept === "question 1" ? [row!.id, null] : [null, row!.id]]);
    });

    test(`a wiki thread's delete while the sweep takes all but its ${kept}: both finish`, async () => {
      const { thread, turns } = await wikiThread("p.md", [1]);
      await getDb()`UPDATE messages SET created_at = NOW() WHERE content = ${kept}`;
      expect(await behindGate("wiki_discuss_turns", turns[0]!, [() => deleteThreadById(thread.id), () => cleanupOldMessages(WINDOW)])).toEqual(["done", "done"]);
      expect([await texts("messages"), await links()]).toEqual([[], []]);
    });
  }

  test("a memory stored while its thread is being deleted is refused, not left behind", async () => {
    const work = await switchThread("u1", "bot1", "work");
    const id = await message("remembered", 1, { threadId: work.id });
    const remember = (summary: string) => saveMemory({ userId: "u1", botName: "bot1", content: "c", summary, tags: [], sourceMessageId: id });
    await remember("first");
    const [first] = await getDb()`SELECT id FROM memories`;
    // The delete waits on the first memory, its message rows already locked.
    const [del, late] = await behindGate("memories", first!.id as string, [() => deleteThreadById(work.id), () => remember("late")]);
    expect(del).toBe("done");
    expect(late).toContain("memories_source_message_id_fkey");
    expect((await getDb()`SELECT summary FROM memories`).map((r) => r.summary)).toEqual([]);
  });
});
