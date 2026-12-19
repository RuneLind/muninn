import { beforeAll, describe, expect, test } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "./client.ts";
import { upsertFeedback, deleteFeedback } from "./message-feedback.ts";
import { cleanupOldMessages } from "./chat-text-retention.ts";
import { createThread, deleteThreadById, getOrCreateWikiThread } from "./threads.ts";
import { saveActivity } from "./activity.ts";
import { saveSpan } from "./traces.ts";
import { finishDiscussTurn, startDiscussTurn, storeDiscussAssistantMessage } from "./wiki-discuss-turns.ts";
import { getActiveUsersPerWeek, getThumbsDownAnswers, getToolOutcomes, getTurnsPerDay } from "./usage-report.ts";
import { activityLog } from "../observability/activity-log.ts";
import { handleProcessError } from "../core/process-error.ts";
import { attachToolSpans } from "../core/tool-spans.ts";
import { recordToolSpan } from "../ai/connectors/tool-span.ts";
import { formatResearchResultText } from "../ai/research-knowledge.ts";
import type { ToolCall } from "../types.ts";

setupTestDb();
beforeAll(async () => {
  await activityLog.loadFromDb(); // `push` writes nothing before this
});

const osloDay = (ms: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Oslo" }).format(ms);
const at = (iso: string) => new Date(iso).getTime();

async function message(createdAt: string | Date, m: { user?: string; bot?: string; role?: string; source?: string | null; thread?: string | null; text?: string; typed?: boolean | null } = {}): Promise<string> {
  const [row] = await getDb()`
    INSERT INTO messages (user_id, bot_name, role, content, source, thread_id, created_at, typed)
    VALUES (${m.user ?? "u1"}, ${m.bot ?? "bot1"}, ${m.role ?? "user"}, ${m.text ?? "x"}, ${m.source ?? null}, ${m.thread ?? null}, ${createdAt}, ${m.typed === undefined ? true : m.typed})
    RETURNING id`;
  return row!.id as string;
}
const down = (messageId: string, userId = "u1") => upsertFeedback({ messageId, userId, source: "web", value: -1 });
const usersByWeek = (r: Awaited<ReturnType<typeof getActiveUsersPerWeek>>) => Object.fromEntries(r.weeks.map((w) => [w.day, w.users]));

describe("active users per week", () => {
  test("counts a person once, over two bots and any number of messages", async () => {
    await message("2026-12-08T10:00:00Z", { user: "u1", bot: "bot1" });
    await message("2026-12-09T10:00:00Z", { user: "u1", bot: "bot2" });
    await message("2026-12-09T11:00:00Z", { user: "u2", bot: "bot1" });
    await message("2026-12-15T10:00:00Z", { user: "u2", bot: "bot2" });
    const r = await getActiveUsersPerWeek(at("2026-12-16T12:00:00Z"), 3);
    expect(r.weeks.map((w) => [w.day, w.users])).toEqual([["2026-11-30", 0], ["2026-12-07", 2], ["2026-12-14", 1]]);
    expect(r.from).toBe("2026-12-08");
    expect(JSON.stringify(r)).not.toContain("u1");
  });

  test("a wiki Discuss question counts; answers, peers and what the bot sent first do not", async () => {
    const when = "2026-12-15T10:00:00Z";
    await message(when, { user: "discuss", source: "wiki" });
    await message(when, { user: "answered", role: "assistant" });
    await message(when, { user: "peer", role: "peer" });
    await message(when, { user: "watched", role: "assistant", source: "watcher:email" });
    await message(when, { user: "seeded", role: "user", source: "task:briefing" });
    expect(usersByWeek(await getActiveUsersPerWeek(at("2026-12-16T12:00:00Z"), 1))).toEqual({ "2026-12-14": 1 });
  });

  test("the week turns at Monday 00:00 in Oslo, also where the clock changes", async () => {
    // Autumn: Sunday 25 October has 25 hours, so its 23:30 is 22:30Z.
    await message("2026-10-25T22:30:00Z", { user: "sunday" });
    await message("2026-10-25T23:00:00Z", { user: "monday" });
    await message("2026-10-18T21:59:59Z", { user: "before" });
    const autumn = await getActiveUsersPerWeek(at("2026-10-26T12:00:00Z"), 2);
    expect(usersByWeek(autumn)).toEqual({ "2026-10-19": 1, "2026-10-26": 1 });
    expect((autumn.weeks[0]!.endsAt - autumn.weeks[0]!.startsAt) / 3_600_000).toBe(169);
    expect(autumn.weeks[1]!.startsAt).toBe(at("2026-10-25T23:00:00Z"));

    await getDb()`DELETE FROM messages`;
    // Spring: Sunday 29 March has 23 hours, so Monday starts at 22:00Z.
    await message("2026-03-29T21:59:59Z", { user: "sunday" });
    await message("2026-03-29T22:00:00Z", { user: "monday" });
    const spring = await getActiveUsersPerWeek(at("2026-03-30T12:00:00Z"), 2);
    expect(usersByWeek(spring)).toEqual({ "2026-03-23": 1, "2026-03-30": 1 });
    expect((spring.weeks[0]!.endsAt - spring.weeks[0]!.startsAt) / 3_600_000).toBe(167);
  });

  test("after a sweep `from` moves to the oldest message left; with none it is null", async () => {
    const day = 86_400_000;
    const now = Date.now();
    await message(new Date(now - 100 * day));
    const kept = now - 20 * day;
    await message(new Date(kept));
    await cleanupOldMessages(90);
    expect((await getActiveUsersPerWeek(now)).from).toBe(osloDay(kept));
    await cleanupOldMessages(10);
    expect((await getActiveUsersPerWeek(now)).from).toBeNull();
  });

  test("a deleted thread's messages leave the count", async () => {
    const t = await createThread("u1", "bot1", "gone");
    await message("2026-12-15T10:00:00Z", { thread: t.id });
    await deleteThreadById(t.id);
    expect(usersByWeek(await getActiveUsersPerWeek(at("2026-12-16T12:00:00Z"), 1))).toEqual({ "2026-12-14": 0 });
  });
});

describe("turns per day", () => {
  const now = at("2026-12-16T12:00:00Z");
  async function failure(createdAt: string, row: { text?: string; userId?: string | null; username?: string | null; type?: string; metadata?: object | null } = {}) {
    await getDb()`
      INSERT INTO activity_log (type, user_id, username, bot_name, text, metadata, created_at)
      VALUES (${row.type ?? "error"}, ${row.userId === undefined ? "u1" : row.userId}, ${row.username === undefined ? "Name" : row.username}, 'bot1',
              ${row.text ?? "boom"}, ${row.metadata ? getDb().json(row.metadata as never) : null}, ${createdAt})`;
  }

  test("chat questions per Oslo day, over both users and bots; Discuss, answers and proactive rows are out", async () => {
    await message("2026-12-14T22:59:59Z", { user: "u1", bot: "bot1" }); // 23:59:59 on the 14th in Oslo
    await message("2026-12-14T23:00:00Z", { user: "u2", bot: "bot2" });
    await message("2026-12-15T09:00:00Z", { user: "u1", bot: "bot2" });
    await message("2026-12-15T09:00:01Z", { role: "assistant" });
    await message("2026-12-15T09:00:02Z", { source: "wiki" });
    await message("2026-12-15T09:00:03Z", { role: "assistant", source: "goal:reminder" });
    const r = await getTurnsPerDay(now, 3);
    expect(r.days.map((d) => [d.day, d.turns])).toEqual([["2026-12-14", 1], ["2026-12-15", 2], ["2026-12-16", 0]]);
    expect(r.failedFrom).toBeNull();
  });

  test("the row a real failed turn writes is a failed turn", async () => {
    await handleProcessError({
      error: new Error("the model is down"),
      tracer: { error() {}, totalMs: () => 1, summary: () => ({}), traceId: crypto.randomUUID() },
      externalTracer: false, platform: "web", say: async () => {}, userId: "u1", username: "Name", botName: "bot1",
      logProps: { botName: "bot1", userId: "u1", username: "Name", platform: "web" },
    } as unknown as Parameters<typeof handleProcessError>[0]);
    let failed = 0;
    for (let i = 0; i < 60 && failed === 0; i++) {
      failed = (await getTurnsPerDay(Date.now(), 1)).days[0]!.failed;
      if (failed === 0) await Bun.sleep(25); // the activity write is fire-and-forget
    }
    expect(failed).toBe(1);
  });

  test("other error rows are no failed turn, and `failedFrom` is the oldest activity row", async () => {
    await failure("2026-12-15T09:00:00Z");
    await failure("2026-12-15T09:00:00Z", { text: 'Watcher "x" failed', username: null, metadata: { watcherId: "w" } });
    await failure("2026-12-15T09:00:00Z", { metadata: { watcherId: "w" } });
    await failure("2026-12-15T09:00:00Z", { username: null });
    await failure("2026-12-15T09:00:00Z", { text: "bot1 Slack app failed", userId: null });
    await failure("2026-12-15T09:00:00Z", { text: "[Voice] Transcription failed" });
    await failure("2026-12-15T09:00:00Z", { type: "message_in", text: "a question" });
    await failure("2026-12-10T23:30:00Z", { type: "system" }); // the 11th in Oslo
    const r = await getTurnsPerDay(now, 2);
    expect(r.days.map((d) => d.failed)).toEqual([1, 0]);
    expect(r.failedFrom).toBe("2026-12-11");
    expect(r.from).toBeNull();
  });

  test("a failed turn stays counted after its thread is deleted", async () => {
    const t = await createThread("u1", "bot1", "gone");
    await message("2026-12-15T09:00:00Z", { thread: t.id });
    await failure("2026-12-15T09:00:01Z");
    await saveActivity({ type: "message_in", userId: "u1", text: "x", metadata: { threadId: t.id } as never });
    await deleteThreadById(t.id);
    const r = await getTurnsPerDay(now, 2);
    expect(r.days.map((d) => [d.turns, d.failed])).toEqual([[0, 1], [0, 0]]);
  });
});

describe("answers with a thumbs-down", () => {
  const T0 = at("2026-12-15T10:00:00Z");
  const sec = (s: number) => new Date(T0 + s * 1000);
  /** A question at `s` seconds and its answer 5 s later. Returns the answer's id. */
  async function turn(thread: string, s: number, question: string, answer: string, user = "u1", bot = "bot1") {
    await message(sec(s), { user, bot, thread, text: question });
    return message(sec(s + 5), { user, bot, thread, text: answer, role: "assistant" });
  }
  /** An answer whose connector ran for `ranS` seconds. */
  async function slowAnswer(thread: string, s: number, text: string, ranS: number) {
    const id = await message(sec(s), { thread, text, role: "assistant" });
    await getDb()`UPDATE messages SET duration_ms = ${ranS * 1000} WHERE id = ${id}`;
    return id;
  }
  const shown = async () => (await getThumbsDownAnswers()).answers.map((x) => [x.answer, x.question, x.noQuestion]);

  test("the newest vote first, with the question of its own turn, and nothing else of the thread", async () => {
    const a = await createThread("user-one", "bot1", "a person's case");
    const b = await createThread("user-two", "bot2", "b");
    const first = await turn(a.id, 0, "Q one", "A one", "user-one");
    const second = await turn(a.id, 600, "Q two", "A two", "user-one");
    const other = await turn(b.id, 300, "Q other", "A other", "user-two", "bot2");
    const liked = await turn(b.id, 1200, "Q fine", "A fine", "user-two", "bot2");
    // Another thread on the same bot asks in between: not this answer's question.
    const c = await createThread("user-one", "bot1", "c");
    await message(sec(602), { user: "user-one", thread: c.id, text: "Q elsewhere" });
    await message(sec(603), { user: "user-one", thread: c.id, role: "assistant", text: "A elsewhere" });
    await message(sec(604), { user: "user-two", thread: a.id, text: "Q by another person" });
    await upsertFeedback({ messageId: first, userId: "user-one", source: "web", value: 1 }); // turned down last, below
    await down(second, "user-one");
    await down(other, "user-two");
    await down(first, "user-one");
    await upsertFeedback({ messageId: liked, userId: "user-two", source: "web", value: 1 });
    const r = await getThumbsDownAnswers();
    const votedOn = osloDay(Date.now());
    expect(r).toEqual({ total: 3, answers: [
      { botName: "bot1", votedOn, question: "Q one", answer: "A one", noQuestion: null },
      { botName: "bot2", votedOn, question: "Q other", answer: "A other", noQuestion: null },
      { botName: "bot1", votedOn, question: "Q two", answer: "A two", noQuestion: null },
    ] });
  });

  test("the day of the vote is the day in Oslo", async () => {
    const t = await createThread("u1", "bot1", "a");
    await getDb()`INSERT INTO message_feedback (message_id, user_id, source, value, updated_at)
      VALUES (${await turn(t.id, 0, "Q", "A")}, 'u1', 'web', -1, '2026-12-15T23:30:00Z')`;
    expect((await getThumbsDownAnswers()).answers[0]!.votedOn).toBe("2026-12-16");
  });

  test("two votes on one answer are one row, and the limit keeps the total", async () => {
    const t = await createThread("u1", "bot1", "a");
    const one = await turn(t.id, 0, "Q1", "A1");
    const two = await turn(t.id, 60, "Q2", "A2");
    await down(one);
    await upsertFeedback({ messageId: one, userId: "u1", source: "telegram_reaction", value: -1, raw: "👎" });
    await down(two);
    expect((await getThumbsDownAnswers()).answers.map((x) => x.answer)).toEqual(["A2", "A1"]);
    const limited = await getThumbsDownAnswers(1);
    expect([limited.total, limited.answers.map((x) => x.answer)]).toEqual([2, ["A2"]]);
  });

  test("only the asker's vote on an answer counts: not a bystander's, and not one on a question", async () => {
    const t = await createThread("u1", "bot1", "a");
    await down(await turn(t.id, 0, "Q", "A"), "bystander");
    await down(await message(sec(60), { thread: t.id, text: "my own question" }));
    expect(await getThumbsDownAnswers()).toEqual({ total: 0, answers: [] });
  });

  test("a question sent while the bot was still answering is not the answer's question", async () => {
    const t = await createThread("u1", "bot1", "a");
    await message(sec(0), { thread: t.id, text: "Q1" });
    await message(sec(10), { thread: t.id, text: "Q2" });
    await down(await slowAnswer(t.id, 30, "A1", 29));
    await down(await slowAnswer(t.id, 50, "A2", 19));
    expect(await shown()).toEqual([["A2", "Q2", null], ["A1", "Q1", null]]);
  });

  test("a deleted question is not replaced by the one before it", async () => {
    const t = await createThread("u1", "bot1", "a");
    await turn(t.id, 0, "Q1", "A1");
    const second = await turn(t.id, 60, "Q2", "A2");
    await down(second);
    expect(await shown()).toEqual([["A2", "Q2", null]]);
    await getDb()`DELETE FROM messages WHERE content = 'Q2'`;
    expect(await shown()).toEqual([["A2", null, "unknown"]]);
  });

  test("a message the bot sent first shows no question, and is not taken for an earlier answer", async () => {
    const t = await createThread("u1", "bot1", "a");
    await turn(t.id, 0, "an older question", "its answer");
    await down(await message(sec(60), { thread: t.id, role: "assistant", source: "watcher:email", text: "A digest" }));
    await message(sec(120), { thread: t.id, text: "Q" });
    await message(sec(121), { thread: t.id, role: "assistant", source: "task:briefing", text: "A briefing" });
    await message(sec(122), { thread: t.id, source: "task:briefing", text: "The briefing's own prompt" });
    await down(await message(sec(125), { thread: t.id, role: "assistant", text: "A" }));
    expect(await shown()).toEqual([["A", "Q", null], ["A digest", null, "proactive"]]);
  });

  test("an answer to a peer agent shows neither the peer's text nor an older question", async () => {
    const t = await createThread("u1", "bot1", "peer:x/y");
    await message(sec(0), { thread: t.id, text: "an older question" });
    await message(sec(10), { thread: t.id, role: "peer", text: "the peer's text" });
    await down(await message(sec(15), { thread: t.id, role: "assistant", text: "A" }));
    expect(await shown()).toEqual([["A", null, "peer"]]);
  });

  test("a Discuss answer shows its own turn's question, also when it is deleted", async () => {
    const wiki = await getOrCreateWikiThread("u1", "bot1", "w", "a.md", (suffix) => `w a${suffix}`);
    const discuss = async (question: string, answer: string) => {
      const t = await startDiscussTurn({
        discussionId: wiki.id, threadId: wiki.id, wiki: "w", relPath: "a.md", pageHash: "h", selection: null, question, location: null,
        botName: "bot1", connector: "claude-cli", model: null, surface: {}, userMessage: { userId: "u1", botName: "bot1", content: question },
      }, { staleRunningMs: 60_000 });
      const id = (await storeDiscussAssistantMessage(t.id, answer))!;
      await finishDiscussTurn(t.id, { endState: "done", answer });
      return id;
    };
    await message(sec(0), { thread: wiki.id, text: "not a Discuss question" });
    const first = await discuss("What is this page?", "A page.");
    const second = await discuss("And this?", "Another.");
    // Dated after both: the turn row decides, not the clock.
    await getDb()`UPDATE messages SET created_at = now() + interval '1 hour' WHERE id = ${first}`;
    await down(first);
    await down(second);
    expect(await shown()).toEqual([["Another.", "And this?", null], ["A page.", "What is this page?", null]]);
    await getDb()`DELETE FROM messages WHERE content = 'And this?'`;
    expect(await shown()).toEqual([["Another.", null, "unknown"], ["A page.", "What is this page?", null]]);
  });

  test("a deleted thread, a swept message and a vote taken back leave the list; a threadless answer has no question", async () => {
    const gone = await createThread("u1", "bot1", "gone");
    await down(await turn(gone.id, 0, "Q", "deleted"));
    await deleteThreadById(gone.id);
    await down(await message(new Date(Date.now() - 100 * 86_400_000), { role: "assistant", text: "swept" }));
    await cleanupOldMessages(90);
    const back = await message(sec(0), { role: "assistant", text: "taken back" });
    await down(back);
    await deleteFeedback(back, "u1", "web");
    await message(sec(0), { text: "a threadless question" });
    await down(await message(sec(1), { role: "assistant", text: "threadless" }));
    expect(await shown()).toEqual([["threadless", null, "unknown"]]);
  });
});

describe("tool outcomes", () => {
  const span = (name: string, attributes: Record<string, unknown>) =>
    saveSpan({ id: crypto.randomUUID(), traceId: crypto.randomUUID(), parentId: crypto.randomUUID(), name, kind: "span", startedAt: new Date(), attributes: { toolName: name, ...attributes } });

  test("judges what the connectors' shared tail stores", async () => {
    const stored: Record<string, unknown>[] = [];
    const call = async (rawResult: unknown, extra: Partial<ToolCall> = {}, capture = true) => {
      const { toolCall } = recordToolSpan({ id: "1", name: "t", input: undefined, rawResult, startMs: 0, endMs: 1, wallStart: 0, botName: "bot1", turn: undefined } as never);
      await attachToolSpans({ addChildSpan: (_p: string, _n: string, _d: number, a: Record<string, unknown>) => { stored.push(a); return "s"; }, spanStartedAt: () => undefined } as never, [{ ...toolCall, ...extra }], capture);
      return stored.at(-1)!;
    };
    const text = (t: string) => ({ content: [{ type: "text", text: t }] });
    const research = (subSearches: object[]) => formatResearchResultText({
      results: [], traceId: "t", subSearches,
      decomposition: { subQuestions: subSearches.map((_, i) => `question ${i} ${"long ".repeat(120)}`), rationale: "r", passthrough: false, haikuMs: 1 },
    } as never);
    const ran = { subQuestion: "q", durationMs: 1, resultCount: 0 };
    const threw = { ...ran, error: "timeout" };

    await span("failed", await call({ error: "Not connected to x" }));
    await span("failed", await call({ error: { message: "tool execution failed" } }));
    await span("failed", await call(text("research_knowledge failed: timeout")));
    await span("failed", await call(text(research([threw, threw]))));
    await span("failed", await call(undefined, { output: undefined, unterminated: true }));
    await span("failed", await call("<tool_use_error>No such tool</tool_use_error>"));
    await span("empty", await call(text("")));
    await span("empty", await call(text(" []\n")));
    await span("empty", await call({ content: [] }));
    await span("empty", await call(text("No results found for 'x' (low confidence).")));
    await span("empty", await call(text(research([ran, ran]))));
    await span("empty", await call(text(research([ran, threw]))));
    await span("fine", await call(text("The word error is in this answer, and no results found for it.")));
    await span("fine", await call(text(`{"items":[],"errors":0}`)));
    await span("fine", await call(text("x".repeat(40_000))));
    await span("unknown", await call(text("a result"), {}, false));

    const r = await getToolOutcomes(Date.now());
    expect(Object.fromEntries(r.tools.map((t) => [t.tool, [t.calls, t.failed, t.empty, t.unknown]]))).toEqual({
      failed: [6, 6, 0, 0], empty: [6, 0, 6, 0], fine: [3, 0, 0, 0], unknown: [1, 0, 0, 1],
    });
  });

  test("other spans and older traces are out; the worst tool comes first; no trace means no period", async () => {
    expect(await getToolOutcomes(Date.now())).toEqual({ from: null, total: 0, tools: [] });
    for (let i = 0; i < 3; i++) await span("busy", { output: "ok" });
    await span("broken", { output: `{"error":"x"}` });
    await span("old", { output: "ok" });
    await getDb()`UPDATE traces SET created_at = now() - interval '8 days' WHERE name = 'old'`;
    await saveSpan({ id: crypto.randomUUID(), traceId: crypto.randomUUID(), name: "root", kind: "root", startedAt: new Date(), attributes: { toolName: "root" } });
    await saveSpan({ id: crypto.randomUUID(), traceId: crypto.randomUUID(), parentId: crypto.randomUUID(), name: "claude", kind: "span", startedAt: new Date(), attributes: {} });
    const r = await getToolOutcomes(Date.now());
    expect(r.tools.map((t) => t.tool)).toEqual(["broken", "busy"]);
    expect(r.from).toBe(osloDay(Date.now()));
    const limited = await getToolOutcomes(Date.now(), 7, 1);
    expect([limited.total, limited.tools.length]).toEqual([2, 1]);
  });
});
