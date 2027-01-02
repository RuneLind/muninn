/**
 * The guard behind `CHAT_TEXT_RETENTION_DAYS`: a marker typed in a chat goes
 * through the real chat turn and the other real writers, every row is aged past
 * the window, the real `runRetentionCleanup` runs, and then every column of every
 * table is searched for it. A column that still holds it is in `KEPT`, with the
 * reason, or the test fails. It sees only what it plants: a new writer of chat
 * text belongs in `plant()`.
 *
 * Own `bun test` link: `mock.module` replaces the model (connector, Haiku,
 * embeddings); the database, tracer, prompt builder and chat state are real.
 */
import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import type { RetentionCleanupConfig } from "./retention-cleanup.ts";

const MARKER = "zq7marker91";
const QUESTION = `what about ${MARKER}`;
const ANSWER = `the answer on ${MARKER}`;

/** The fake knowledge API: one hit per search. */
const knowledge = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () => Response.json({ results: [{ collection: "c", id: "d1", relevance: 0.9, title: "Doc" }], bestScore: 0.9 }),
});

const realConnector = await import("../ai/connector.ts");
const realHaiku = await import("../ai/haiku-direct.ts");
const realEmbeddings = await import("../ai/embeddings.ts");
let connector: () => Promise<unknown>;
mock.module("../ai/connector.ts", () => ({ ...realConnector, resolveConnector: () => () => connector() }));
// No Haiku: the decomposer falls back to the question, verbatim.
mock.module("../ai/haiku-direct.ts", () => ({
  ...realHaiku,
  callHaikuWithFallback: async () => {
    throw new Error("no haiku in this test");
  },
}));
mock.module("../ai/embeddings.ts", () => ({ ...realEmbeddings, generateEmbedding: async () => null }));

const { setupTestDb } = await import("../test/setup-db.ts");
const { getDb } = await import("../db/client.ts");
const { Hono } = await import("hono");
const { createChatRoutes } = await import("../chat/routes.ts");
const { chatState } = await import("../chat/state.ts");
const { processChatMessage } = await import("../chat/processor.ts");
const { activityLog } = await import("../observability/activity-log.ts");
const { researchKnowledge } = await import("../ai/research-knowledge.ts");
const { persistThreadCitations } = await import("../research/thread-citations.ts");
const { persistResearchCitations } = await import("../db/research-citations.ts");
const { createThread, getOrCreateWikiThread } = await import("../db/threads.ts");
const { insertAnswerSourceCheck } = await import("../db/answer-source-checks.ts");
const { holdAlerts, markHeldAlertsSent, claimHeldAlerts } = await import("../db/held-alerts.ts");
const { saveWatcher } = await import("../db/watchers.ts");
const { saveMemory } = await import("../db/memories.ts");
const { saveGoal } = await import("../db/goals.ts");
const { FAILURE_SENTENCES } = await import("../ai/failure-text.ts");
const { upsertInterestProfile } = await import("../db/interest-profiles.ts");
const { saveScheduledTask } = await import("../db/scheduled-tasks.ts");
const { createJiraDraft, finishJiraDraft } = await import("../db/jira-drafts.ts");
const { finishDiscussTurn, startDiscussTurn, storeDiscussAssistantMessage } = await import("../db/wiki-discuss-turns.ts");
const { birthDevRun, insertDevRunEvent, insertHandoff, updateHandoffStatus } = await import("../db/dev-runs.ts");
const { runRetentionCleanup } = await import("./retention-cleanup.ts");

setupTestDb();
beforeAll(async () => {
  await getDb()`TRUNCATE activity_log`; // an earlier run's rows would load into the feed
  await activityLog.loadFromDb(); // from here a push also writes its row
});
afterAll(() => knowledge.stop(true));

const WINDOW = 90;
const bot: BotConfig = {
  name: "ivar", dir: "/nonexistent", persona: "You are Ivar.", telegramAllowedUserIds: [], slackAllowedUserIds: [],
  connector: "openai-compat", model: "invented-model",
};
const config = { profile: "default", claudeModel: "invented-model", claudeTimeoutMs: 1000, tracingCaptureToolOutputs: true } as unknown as Config;
const cleanupConfig: RetentionCleanupConfig = {
  schedulerEnabled: true,
  tracingRetentionDays: 7,
  promptSnapshotsRetentionDays: 3,
  promptSnapshotsCaptureRetentionDays: 90,
  chatTextRetention: { days: WINDOW, refused: null },
};

/** What may hold chat text past the window: the column, which of its rows (all by default), and why. */
const KEPT: { column: string; rows?: string; why: string }[] = [
  { column: "activity_log.text", rows: "type = 'error'", why: "a connector error can quote model output; open, listed in src/db/CLAUDE.md" },
  { column: "dev_run_events.text", why: "a peer agent's progress note on a dev run; open, listed in src/db/CLAUDE.md" },
  { column: "dev_run_handoffs.last_message", why: "a peer agent's last report on a dev run; as dev_run_events" },
  { column: "goals.description", why: "as goals.title" },
  { column: "goals.title", why: "the goal detector writes it; nothing deletes a goal, a closed one only changes status" },
  { column: "interest_profiles.profile", why: "distilled from the user's goals and memories; overwritten, never deleted" },
  { column: "memories.content", why: "the extractor stores the exchange word for word, unasked; nothing deletes it once the sweep has unlinked it" },
  { column: "memories.search_vector", why: "the search index of memories.content" },
  { column: "memories.summary", why: "as memories.content" },
  { column: "research_citations.question", rows: "thread_id IS NULL", why: "a question asked on /research or a wiki's Ask, not in a chat; open, listed in src/db/CLAUDE.md" },
  { column: "scheduled_tasks.prompt", why: "a task runs until the user removes it" },
  { column: "threads.description", why: "as threads.name" },
  { column: "threads.name", why: "the thread itself stays listed, under the name it was given" },
  { column: "wiki_discuss_turns.answer", why: "as wiki_discuss_turns.question" },
  { column: "wiki_discuss_turns.question", why: "the Discuss ledger; open, listed in src/db/CLAUDE.md" },
  { column: "wiki_discuss_turns.selection", why: "the page text the question is about; as wiki_discuss_turns.question" },
];

/** Every column of every table, from the schema, so a new table is searched too. */
async function columns(): Promise<{ table: string; column: string; type: string }[]> {
  const rows = await getDb()`
    SELECT c.table_name AS table, c.column_name AS column, c.data_type AS type
    FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' ORDER BY 1, 2`;
  return rows.map((r) => ({ table: r.table as string, column: r.column as string, type: r.type as string }));
}

/** The columns holding the marker: in rows `KEPT` covers, and in rows it does not. */
async function findMarker(): Promise<{ kept: string[]; uncovered: string[] }> {
  const found = { kept: [] as string[], uncovered: [] as string[] };
  for (const { table, column } of await columns()) {
    const name = `${table}.${column}`;
    const entry = KEPT.find((k) => k.column === name);
    const [r] = await getDb().unsafe(
      `SELECT count(*) FILTER (WHERE ${entry ? (entry.rows ?? "true") : "false"})::int AS kept, count(*)::int AS total
       FROM "${table}" WHERE "${column}"::text ILIKE '%${MARKER}%'`,
    );
    if (r!.kept > 0) found.kept.push(name);
    if (r!.total > r!.kept) found.uncovered.push(name);
  }
  return found;
}

async function ageEveryRow(days: number): Promise<void> {
  const stamps = (await columns()).filter((c) => c.type === "timestamp with time zone" && c.table !== "schema_migrations");
  for (const [table, cols] of Map.groupBy(stamps, (c) => c.table)) {
    await getDb().unsafe(`UPDATE "${table}" SET ${cols.map((c) => `"${c.column}" = "${c.column}" - interval '${days} days'`).join(", ")}`);
  }
}

async function until(what: string, ok: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await ok()) return;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A model turn that searches the knowledge base, as the `research_knowledge` tool does. */
async function researchingTurn() {
  const result = await researchKnowledge({ question: QUESTION, botName: bot.name, knowledgeApiUrl: `http://127.0.0.1:${knowledge.port}` });
  persistThreadCitations({
    botName: bot.name, question: QUESTION, traceId: result.traceId,
    hits: result.results.map((h) => ({ docId: h.id, collection: h.collection, title: h.title })),
  });
  return {
    result: ANSWER, costUsd: 0, durationMs: 1, durationApiMs: 1, numTurns: 1, model: "m", inputTokens: 1, outputTokens: 1, wallClockMs: 1, startupMs: 1,
    toolCalls: [{ id: "t1", name: "research_knowledge", displayName: "research", durationMs: 1, startOffsetMs: 0, input: QUESTION, output: ANSWER }],
  };
}

async function plant(): Promise<void> {
  const thread = await createThread("u1", bot.name, `about ${MARKER}`, QUESTION);
  const conv = await chatState.findOrCreateBotConversation({ botName: bot.name, userId: "u1", username: "alice" });
  connector = researchingTurn;
  const turn = await processChatMessage(conv.id, QUESTION, bot, config, thread.id, undefined, undefined, true);
  if (!turn?.messageId) throw new Error("the chat turn failed");
  await insertAnswerSourceCheck({
    messageId: turn.messageId, questionId: null, earlierId: null, state: "done", reason: null, model: "m", ms: 1, claimsVersion: 1,
    claims: [{ n: 1, text: ANSWER, mark: "none" }],
  });
  connector = async () => {
    throw new Error(`Claude error: ${ANSWER}`);
  };
  await processChatMessage(conv.id, "again", bot, config, thread.id, undefined, undefined, true);

  await saveMemory({ userId: "u1", botName: bot.name, content: QUESTION, summary: QUESTION, tags: [], sourceMessageId: turn.messageId });
  await saveGoal({ userId: "u1", botName: bot.name, title: QUESTION, description: QUESTION, sourceMessageId: turn.messageId });
  await upsertInterestProfile({ userId: "u1", botName: bot.name, profile: QUESTION, derivedFrom: { goals: 1, memories: 1 } });
  await saveScheduledTask({ userId: "u1", botName: bot.name, title: "t", taskType: "custom", prompt: QUESTION, scheduleHour: 8 });
  const watcher = { userId: "u1", botName: bot.name, name: "w", type: "email" as const };
  await holdAlerts({ ...watcher, id: await saveWatcher(watcher) }, [{ id: "a", summary: QUESTION, sender: QUESTION, subject: QUESTION, headline: QUESTION, urgency: "low" }]);
  await markHeldAlertsSent((await claimHeldAlerts(bot.name, "u1", Date.now() + 60_000)).map((r) => ({ ...r, placement: "line" })));
  const draft = (await createJiraDraft({ botName: bot.name, template: "task", depth: "full", notes: QUESTION, extra: QUESTION, source: "thread", threadId: thread.id }))!;
  await finishJiraDraft(draft, { markdown: ANSWER, keyVerdicts: [], markdownFlags: [], messageId: turn.messageId });

  const wiki = await getOrCreateWikiThread("u1", bot.name, "w", "p.md", (suffix) => `page${suffix}`);
  const discuss = await startDiscussTurn({
    discussionId: wiki.id, threadId: wiki.id, wiki: "w", relPath: "p.md", pageHash: null, selection: QUESTION, question: QUESTION, location: null,
    botName: bot.name, connector: "x", model: null, surface: {},
    userMessage: { userId: "u1", botName: bot.name, username: "alice", content: QUESTION },
  }, { staleRunningMs: 60_000 });
  await storeDiscussAssistantMessage(discuss.id, ANSWER);
  await finishDiscussTurn(discuss.id, { endState: "done", answer: ANSWER });

  await persistResearchCitations({ botName: bot.name, userId: "u1", question: QUESTION, citations: [{ n: 1, collection: "c", docId: "d" }], citedIndices: [1] });
  const run = await birthDevRun({ botName: bot.name, userId: "u1", issueKey: "research-1", threadId: thread.id });
  await insertHandoff({ runId: run.id, peerName: "p", role: "build" });
  await insertDevRunEvent({ runId: run.id, peerName: "p", kind: "discovery", text: ANSWER });
  await updateHandoffStatus({ runId: run.id, peerName: "p", status: "working", lastMessage: ANSWER });
}

/** Where the planted text sits before the sweep, besides the `KEPT` rows. */
const SWEPT = [
  "activity_log.text", "answer_source_checks.claims", "held_alerts.body", "held_alerts.headline", "held_alerts.sender", "held_alerts.subject", "jira_drafts.extra", "jira_drafts.markdown", "jira_drafts.notes", "messages.content",
  "prompt_snapshots.user_prompt", "research_citations.question", "search_signals.query", "traces.attributes",
];

test("once chat text is older than the window, no column outside KEPT holds it", async () => {
  await plant();
  // Spans, the prompt snapshot, the activity rows and the citations are fire-and-forget.
  await until("the turn's writes", async () => {
    const { uncovered } = await findMarker();
    return SWEPT.every((c) => c === "search_signals.query" || uncovered.includes(c));
  });
  // An hourly pass while the text is new: it harvests the searches and deletes nothing.
  await runRetentionCleanup(cleanupConfig);
  expect(await findMarker()).toEqual({ kept: KEPT.map((k) => k.column), uncovered: SWEPT });

  await ageEveryRow(WINDOW + 1);
  await runRetentionCleanup(cleanupConfig);

  // `kept` in full: an entry whose rows no longer hold the text is out of date.
  expect(await findMarker()).toEqual({ kept: KEPT.map((k) => k.column), uncovered: [] });
});

test("DELETE /chat/threads/:id, the id in upper case: the thread's text is gone from GET /chat/conversations/:id and from activity_log", async () => {
  const app = new Hono().route("/chat", createChatRoutes([bot], config));
  const conv = await chatState.findOrCreateBotConversation({ botName: bot.name, userId: "u2", username: "bob" });
  const gone = await createThread("u2", bot.name, "gone");
  const stays = await createThread("u2", bot.name, "stays");
  connector = researchingTurn;
  // The message route keeps the id as the client wrote it, so a turn can carry either case.
  for (const threadId of [gone.id, gone.id.toUpperCase(), stays.id]) {
    const sent = await app.request(`/chat/conversations/${conv.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello", threadId, skipExtractions: true }),
    });
    expect(sent.status).toBe(202);
  }
  const activity = async () => (await getDb()`SELECT metadata->>'threadId' AS t FROM activity_log WHERE user_id = 'u2'`).map((r) => r.t as string);
  const served = async () => {
    const res = (await (await app.request(`/chat/conversations/${conv.id}`)).json()) as { conversation: { messages: { threadId: string }[] } };
    return res.conversation.messages.map((m) => m.threadId);
  };
  await until("three turns", async () => (await activity()).length === 6 && (await served()).length === 6);

  expect((await app.request(`/chat/threads/${gone.id.toUpperCase()}`, { method: "DELETE" })).status).toBe(200);

  expect({ served: await served(), activity: await activity() }).toEqual({ served: [stays.id, stays.id], activity: [stays.id, stays.id] });
  expect(activityLog.getAll().filter((e) => e.userId === "u2").map((e) => e.metadata?.threadId)).toEqual([stays.id, stays.id]);
});

test("a chat turn still running when its thread is deleted adds nothing to the chat state, and the tab is told why", async () => {
  const app = new Hono().route("/chat", createChatRoutes([bot], config));
  const conv = await chatState.findOrCreateBotConversation({ botName: bot.name, userId: "u3", username: "carol" });
  const thread = await createThread("u3", bot.name, "going");
  const asked = Promise.withResolvers<void>();
  const go = Promise.withResolvers<void>();
  connector = async () => {
    asked.resolve();
    await go.promise;
    return researchingTurn();
  };
  const seen: string[] = [];
  const turnOver = Promise.withResolvers<void>();
  const unsubscribe = chatState.subscribe((e) => {
    if (e.type === "message") seen.push(`message ${e.message.sender}: ${e.message.text}`);
    if (e.type === "transient_error") seen.push(`notice on ${e.threadId === thread.id ? "the thread" : e.threadId}: ${e.message}`);
    if (e.type === "status" && e.status === "") turnOver.resolve();
  });
  const send = (text: string) => app.request(`/chat/conversations/${conv.id}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, threadId: thread.id, skipExtractions: true }),
  });
  try {
    expect((await send("hello")).status).toBe(202);
    await asked.promise;
    expect((await app.request(`/chat/threads/${thread.id}`, { method: "DELETE" })).status).toBe(200);
    go.resolve();
    await turnOver.promise;
    expect(chatState.getConversation(conv.id)!.messages).toEqual([]);
    expect(seen).toEqual(["message user: hello", "notice on the thread: This thread was deleted, so the message was not kept."]);
  } finally {
    go.resolve();
    unsubscribe();
  }
});

test("the bubble of a turn that failed outside the pipeline goes with its thread", async () => {
  const app = new Hono().route("/chat", createChatRoutes([bot], config));
  const conv = await chatState.findOrCreateBotConversation({ botName: bot.name, userId: "u4", username: "dan" });
  const thread = await createThread("u4", bot.name, "failing");
  connector = researchingTurn;
  const meta = spyOn(chatState, "publishResponseMeta").mockImplementation(() => {
    throw new Error("broke");
  });
  const bubbles = () => chatState.getConversation(conv.id)!.messages.filter((m) => m.failure).map((m) => [m.threadId, m.text]);
  try {
    await app.request(`/chat/conversations/${conv.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello", threadId: thread.id, skipExtractions: true }),
    });
    await until("the error bubble", async () => bubbles().length === 1);
  } finally {
    meta.mockRestore();
  }
  expect(bubbles()).toEqual([[thread.id, FAILURE_SENTENCES.other.en]]);
  await app.request(`/chat/threads/${thread.id}`, { method: "DELETE" });
  expect(chatState.getConversation(conv.id)!.messages).toEqual([]);
});
