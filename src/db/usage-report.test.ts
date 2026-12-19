import { beforeAll, describe, expect, test } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "./client.ts";
import { upsertFeedback, deleteFeedback } from "./message-feedback.ts";
import { cleanupOldMessages } from "./chat-text-retention.ts";
import { createThread, deleteThreadById, getOrCreateWikiThread } from "./threads.ts";
import { saveActivity } from "./activity.ts";
import { saveSpan } from "./traces.ts";
import { getActiveUsersPerWeek, getThumbsDownAnswers, getThumbsDownThread, getToolOutcomes, getTurnsPerDay } from "./usage-report.ts";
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

const at = (iso: string) => new Date(iso).getTime();

async function message(createdAt: string | Date, m: { user?: string; bot?: string; role?: string; source?: string | null; thread?: string | null; text?: string } = {}): Promise<string> {
  const [row] = await getDb()`
    INSERT INTO messages (user_id, bot_name, role, content, source, thread_id, created_at)
    VALUES (${m.user ?? "u1"}, ${m.bot ?? "bot1"}, ${m.role ?? "user"}, ${m.text ?? "x"}, ${m.source ?? null}, ${m.thread ?? null}, ${createdAt})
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
    expect(r.from).toBe(at("2026-12-08T10:00:00Z"));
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
    expect((await getActiveUsersPerWeek(now)).from).toBe(kept);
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
    await failure("2026-12-10T09:00:00Z", { type: "system" });
    const r = await getTurnsPerDay(now, 2);
    expect(r.days.map((d) => d.failed)).toEqual([1, 0]);
    expect(r.failedFrom).toBe(at("2026-12-10T09:00:00Z"));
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
  async function turn(thread: string, minute: number, question: string, answer: string, opts: { user?: string; bot?: string; source?: string } = {}) {
    const when = (s: number) => new Date(at("2026-12-15T10:00:00Z") + minute * 60_000 + s * 1000);
    await message(when(0), { ...opts, thread, text: question });
    return message(when(5), { ...opts, thread, text: answer, role: "assistant" });
  }

  test("the newest vote first, with the question of its own turn, and no user in it", async () => {
    const a = await createThread("user-one", "bot1", "a");
    const b = await createThread("user-two", "bot2", "b");
    const first = await turn(a.id, 0, "Q one", "A one", { user: "user-one", bot: "bot1" });
    const second = await turn(a.id, 10, "Q two", "A two", { user: "user-one", bot: "bot1" });
    const other = await turn(b.id, 5, "Q other", "A other", { user: "user-two", bot: "bot2" });
    const liked = await turn(b.id, 20, "Q fine", "A fine", { user: "user-two", bot: "bot2" });
    // Another thread on the same bot asks in between: not this answer's question.
    const c = await createThread("user-two", "bot1", "c");
    await message("2026-12-15T10:10:03Z", { user: "user-two", thread: c.id, text: "Q elsewhere" });
    await upsertFeedback({ messageId: first, userId: "user-one", source: "web", value: 1 }); // turned down last, below
    await down(second, "user-one");
    await down(other, "user-two");
    await down(first, "user-one");
    await upsertFeedback({ messageId: liked, userId: "user-two", source: "web", value: 1 });
    const r = await getThumbsDownAnswers();
    expect(r.answers.map((x) => [x.botName, x.question, x.answer, x.hasThread])).toEqual([
      ["bot1", "Q one", "A one", true], ["bot2", "Q other", "A other", true], ["bot1", "Q two", "A two", true],
    ]);
    expect(r.total).toBe(3);
    expect(JSON.stringify(r)).not.toMatch(/user-one|user-two/);
  });

  test("two votes on one answer are one row, and the limit keeps the total", async () => {
    const t = await createThread("u1", "bot1", "a");
    const one = await turn(t.id, 0, "Q1", "A1");
    const two = await turn(t.id, 1, "Q2", "A2");
    await down(one);
    await upsertFeedback({ messageId: one, userId: "u1", source: "telegram_reaction", value: -1, raw: "👎" });
    await down(two);
    expect((await getThumbsDownAnswers()).answers.map((x) => x.answer)).toEqual(["A2", "A1"]);
    const limited = await getThumbsDownAnswers(1);
    expect([limited.total, limited.answers.map((x) => x.answer)]).toEqual([2, ["A2"]]);
  });

  test("a message the bot sent first shows no question, a Discuss answer shows its own", async () => {
    const t = await createThread("u1", "bot1", "a");
    await turn(t.id, 0, "an older question", "its answer");
    await down(await message("2026-12-15T11:00:00Z", { thread: t.id, role: "assistant", source: "watcher:email", text: "A digest" }));
    const wiki = await getOrCreateWikiThread("u1", "bot1", "w", "a.md", (suffix) => `w a${suffix}`);
    await down(await turn(wiki.id, 5, "What is this page?", "A page.", { source: "wiki" }));
    expect((await getThumbsDownAnswers()).answers.map((x) => [x.answer, x.question, x.proactive])).toEqual([
      ["A page.", "What is this page?", false], ["A digest", null, true],
    ]);
  });

  test("a deleted thread, a swept message and a vote taken back leave the list; a threadless answer has no thread", async () => {
    const gone = await createThread("u1", "bot1", "gone");
    await down(await turn(gone.id, 0, "Q", "deleted"));
    await deleteThreadById(gone.id);
    await down(await message(new Date(Date.now() - 100 * 86_400_000), { role: "assistant", text: "swept" }));
    await cleanupOldMessages(90);
    const back = await message("2026-12-15T10:00:00Z", { role: "assistant", text: "taken back" });
    await down(back);
    await deleteFeedback(back, "u1", "web");
    await down(await message("2026-12-15T10:00:00Z", { role: "assistant", text: "threadless" }));
    expect((await getThumbsDownAnswers()).answers.map((x) => [x.answer, x.hasThread, x.question])).toEqual([["threadless", false, null]]);
  });

  test("the thread read: bounded on both sides, and only for an answer with a thumbs-down", async () => {
    const t = await createThread("u1", "bot1", "a");
    const other = await createThread("u1", "bot1", "b");
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await turn(t.id, i, `Q${i}`, `A${i}`));
    await turn(other.id, 2, "elsewhere", "elsewhere");
    expect(await getThumbsDownThread(ids[2]!)).toBeNull();
    await upsertFeedback({ messageId: ids[2]!, userId: "u1", source: "web", value: 1 });
    expect(await getThumbsDownThread(ids[2]!)).toBeNull();
    await down(ids[2]!);
    const cut = (await getThumbsDownThread(ids[2]!, 2, 1))!;
    expect([cut.messages.map((m) => m.content), cut.earlier, cut.later]).toEqual([["A1", "Q2", "A2", "Q3"], true, true]);
    const whole = (await getThumbsDownThread(ids[2]!))!;
    expect([whole.messages.map((m) => m.content).join(" "), whole.earlier, whole.later]).toEqual(["Q0 A0 Q1 A1 Q2 A2 Q3 A3 Q4 A4", false, false]);
    expect(whole.threadId).toBe(t.id);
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
    expect(r.from).toBeGreaterThan(Date.now() - 60_000);
    const limited = await getToolOutcomes(Date.now(), 7, 1);
    expect([limited.total, limited.tools.length]).toEqual([2, 1]);
  });
});
