import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { getDb } from "./client.ts";
import { upsertFeedback, deleteFeedback } from "./message-feedback.ts";
import { cleanupOldMessages } from "./chat-text-retention.ts";
import { createThread, deleteThreadById } from "./threads.ts";
import { saveSpan } from "./traces.ts";
import { CONVERSATION_PAGE_SIZE, getActiveUsersPerWeek, getRatedConversation, getThumbsDownAnswers, getToolOutcomes, getTurnsPerDay } from "./usage-report.ts";
import { handleProcessError } from "../core/process-error.ts";
import { attachToolSpans } from "../core/tool-spans.ts";
import { recordToolSpan } from "../ai/connectors/tool-span.ts";
import { formatResearchResultText } from "../ai/research-knowledge.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { HivemindMcpServer } from "../hivemind/mcp-server.ts";
import { wikiGrepTool, wikiHistoryTool, wikiReadTool } from "../research/wiki-tools.ts";
import { truncateOutput } from "../ai/truncate-output.ts";
import type { ToolCall } from "../types.ts";

setupTestDb();

const osloDay = (ms: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Oslo" }).format(ms);
const at = (iso: string) => new Date(iso).getTime();
const DAY = 86_400_000;

async function message(createdAt: string | Date, m: { user?: string; bot?: string; role?: string; source?: string | null; thread?: string | null; text?: string; name?: string } = {}): Promise<string> {
  const [row] = await getDb()`
    INSERT INTO messages (user_id, username, bot_name, role, content, source, thread_id, created_at)
    VALUES (${m.user ?? "u1"}, ${m.name ?? "Name"}, ${m.bot ?? "bot1"}, ${m.role ?? "user"}, ${m.text ?? "x"}, ${m.source ?? null}, ${m.thread ?? null}, ${createdAt})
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
    const now = Date.now();
    await message(new Date(now - 100 * DAY));
    const kept = now - 20 * DAY;
    await message(new Date(kept));
    await cleanupOldMessages(90);
    expect((await getActiveUsersPerWeek(now)).from).toBe(osloDay(kept));
    await cleanupOldMessages(10);
    expect((await getActiveUsersPerWeek(now)).from).toBeNull();
  });
});

describe("turns per day", () => {
  const now = at("2026-12-26T12:00:00Z");
  const FAILED = { role: "assistant", source: "failure:busy" };

  test("chat questions per Oslo day, over both users and bots; Discuss, answers and proactive rows are out", async () => {
    await message("2026-12-24T22:59:59Z", { user: "u1", bot: "bot1" }); // 23:59:59 on the 24th in Oslo
    await message("2026-12-24T23:00:00Z", { user: "u2", bot: "bot2" });
    await message("2026-12-25T09:00:00Z", { user: "u1", bot: "bot2" });
    await message("2026-12-25T09:00:01Z", { role: "assistant" });
    await message("2026-12-25T09:00:02Z", { source: "wiki" });
    await message("2026-12-25T09:00:03Z", { role: "assistant", source: "goal:reminder" });
    const r = await getTurnsPerDay(now, 3);
    expect(r.days.map((d) => [d.day, d.turns, d.failed])).toEqual([["2026-12-24", 1, 0], ["2026-12-25", 2, 0], ["2026-12-26", 0, 0]]);
  });

  test("the real writer: a failed turn counts once, one whose answer was stored before the send threw does not", async () => {
    const t = await createThread("u1", "bot1", "a");
    await message(new Date(Date.now() - 1000), { thread: t.id });
    const fail = (answerStored: boolean) => handleProcessError({
      error: new Error("down"), tracer: { error() {}, totalMs: () => 1, summary: () => ({}), traceId: crypto.randomUUID() },
      externalTracer: false, platform: "web", say: async () => {}, userId: "u1", username: "Name", botName: "bot1", threadId: t.id,
      logProps: { botName: "bot1", userId: "u1", username: "Name", platform: "web" }, fromModel: !answerStored, answerStored, shownText: "",
    } as unknown as Parameters<typeof handleProcessError>[0]);
    await fail(true);
    expect((await getTurnsPerDay(Date.now(), 1)).days[0]!.failed).toBe(0);
    await fail(false);
    expect((await getTurnsPerDay(Date.now(), 1)).days[0]!.failed).toBe(1);
  });

  /** Gives a failed turn's message the trace of a person's turn. */
  const asked = async (id: string) => {
    const traceId = crypto.randomUUID();
    await saveSpan({ id: crypto.randomUUID(), parentId: null, traceId, name: "db_save_user", kind: "span", startedAt: new Date() });
    await getDb()`UPDATE messages SET trace_id = ${traceId} WHERE id = ${id}`;
  };

  // A trace is kept 7 days: without one the rows of the thread say whose turn failed.
  test.each<[string, ("q" | "answer" | "fail" | "peer" | "peer-answer" | "peer-fail" | "seeded")[], number]>([
    ["a person's turn", ["q", "fail"], 1],
    ["with a peer's message in between", ["q", "peer", "fail"], 1],
    ["with a peer's whole turn in between", ["q", "peer", "peer-answer", "fail"], 1],
    ["with a peer's failed turn in between", ["q", "peer", "peer-fail", "fail"], 1],
    ["a person's second turn", ["q", "answer", "q", "fail"], 1],
    ["a turn muninn started before the question came", ["fail", "q"], 0],
    ["a turn after a message muninn itself stored as the person's", ["q", "answer", "seeded", "fail"], 0],
    ["a peer's turn", ["peer", "peer-fail"], 0],
    ["a peer's turn after an answered question", ["q", "answer", "peer", "peer-fail"], 0],
    ["a peer's turn while the person's still runs", ["q", "peer", "peer-fail", "answer"], 0],
    ["a turn muninn started, with no question", ["fail"], 0],
    ["a turn muninn started after an answered question", ["q", "answer", "fail"], 0],
    ["a turn muninn started after a failed question", ["q", "fail", "fail"], 1],
  ])("whose turn failed, by the rows alone: %s", async (_, rows, failed) => {
    const t = await createThread("u1", "bot1", "a");
    const other = await createThread("u1", "bot1", "b");
    await message("2026-12-25T08:59:00Z", { thread: other.id });
    for (const [i, kind] of rows.entries()) {
      const peer = kind.startsWith("peer") ? { name: "a-peer" } : {};
      const what = kind === "q" ? {} : kind === "seeded" ? { source: "task:briefing" } : kind === "peer" ? { role: "peer" } : kind.endsWith("answer") ? { role: "assistant" } : FAILED;
      await message(`2026-12-25T09:00:0${i}Z`, { thread: t.id, ...peer, ...what });
    }
    expect((await getTurnsPerDay(now, 2)).days[0]!.failed).toBe(failed);
  });

  test.each<[string, string, ("q" | "answer" | "fail" | "peer" | "peer-answer" | "alert")[], [turns: number, failed: number]]>([
    ["sent to the peer, which answers", "peer:ns/a", ["q", "peer", "peer-answer"], [0, 0]],
    ["asked of the bot", "peer:ns/a", ["q", "answer"], [1, 0]],
    ["asked of the bot, which failed", "peer:ns/a", ["q", "fail"], [1, 1]],
    ["asked of the bot while a peer writes", "peer:ns/a", ["q", "peer", "peer-answer", "alert", "answer"], [1, 0]],
    ["the same, and it failed", "peer:ns/a", ["q", "peer", "peer-answer", "alert", "fail"], [1, 1]],
    ["one sent to the peer, then one asked of the bot", "peer:ns/a", ["q", "q", "answer"], [1, 0]],
    ["two before the first reply, both failed", "peer:ns/a", ["q", "q", "fail", "fail"], [1, 1]],
    ["two before the first reply, the second failed", "peer:ns/a", ["q", "q", "answer", "fail"], [1, 0]],
    ["a failure whose question is deleted", "peer:ns/a", ["fail"], [0, 0]],
    ["only an alert after it", "peer:ns/a", ["q", "alert"], [0, 0]],
    ["the same rows in a thread of another kind", "about peer:ns/a", ["q", "peer", "peer-answer"], [1, 0]],
    ["two that both failed in a thread of another kind", "about peer:ns/a", ["q", "q", "fail", "fail"], [2, 2]],
  ])("a message in a peer agent's thread is a turn, and can fail, when the bot ran one: %s", async (_, name, rows, counted) => {
    const t = await createThread("u1", "bot1", name);
    const other = await createThread("u1", "bot1", "peer:ns/b");
    for (const [i, kind] of rows.entries()) {
      const what = kind === "q" ? {} : kind === "peer" ? { role: "peer", name: "a-peer" } : kind === "peer-answer" ? { role: "assistant", name: "a-peer" }
        : kind === "alert" ? { role: "assistant", source: "watcher:email" } : kind === "fail" ? FAILED : { role: "assistant" };
      const id = await message(`2026-12-25T09:00:0${i}Z`, { thread: t.id, ...what });
      if (kind === "fail") await asked(id);
    }
    await message("2026-12-25T09:00:09Z", { thread: other.id, role: "assistant" });
    const day = (await getTurnsPerDay(now, 2)).days[0]!;
    expect([day.turns, day.failed]).toEqual(counted);
  });

  test("the trace decides while it is kept; one whose first spans are gone does not", async () => {
    const t = await createThread("u1", "bot1", "a");
    const add = async (names: string[]) => {
      const traceId = crypto.randomUUID();
      const root = crypto.randomUUID();
      for (const name of names) await saveSpan({ id: name === "root" ? root : crypto.randomUUID(), parentId: name === "root" ? null : root, traceId, name, kind: name === "root" ? "root" : "span", startedAt: new Date() });
      await getDb()`UPDATE messages SET trace_id = ${traceId} WHERE id = ${await message("2026-12-25T09:00:05Z", { thread: t.id, ...FAILED })}`;
    };
    const failed = async () => (await getTurnsPerDay(now, 2)).days[0]!.failed;
    await add(["root", "db_save_user", "claude"]); // no question row says so
    expect(await failed()).toBe(1);
    await getDb()`DELETE FROM messages`;
    await message("2026-12-25T09:00:00Z", { thread: t.id });
    await add(["root", "claude"]); // muninn's own turn while the question waits
    expect(await failed()).toBe(0);
    await getDb()`DELETE FROM messages WHERE role = 'assistant'`;
    await add(["claude"]);
    expect(await failed()).toBe(1);
  });

  test("the day turns at midnight in Oslo for turns and failures, also where the clock changes", async () => {
    const both = async (iso: string) => { await message(iso); await message(iso, FAILED); };
    const read = async (iso: string) => (await getTurnsPerDay(at(iso), 2)).days.map((d) => [d.day, d.turns, d.failed, (d.endsAt - d.startsAt) / 3_600_000]);
    for (const iso of ["2027-03-27T22:59:59Z", "2027-03-27T23:00:00Z", "2027-03-28T21:59:59Z", "2027-03-28T22:00:00Z"]) await both(iso);
    expect(await read("2027-03-29T12:00:00Z")).toEqual([["2027-03-28", 2, 2, 23], ["2027-03-29", 1, 1, 24]]);
    for (const iso of ["2027-10-30T21:59:59Z", "2027-10-30T22:00:00Z", "2027-10-31T22:59:59Z", "2027-10-31T23:00:00Z"]) await both(iso);
    expect(await read("2027-11-01T12:00:00Z")).toEqual([["2027-10-31", 2, 2, 25], ["2027-11-01", 1, 1, 24]]);
  });

  describe("from when failures are known", () => {
    const applied = (at: string | null) => at === null
      ? getDb()`DELETE FROM schema_migrations WHERE version = '101'`
      : getDb()`INSERT INTO schema_migrations (version, name, applied_at) VALUES ('101', 'x', ${at}) ON CONFLICT (version) DO UPDATE SET applied_at = excluded.applied_at`;
    let row: Record<string, unknown>;
    beforeEach(async () => { row = (await getDb()`SELECT * FROM schema_migrations WHERE version = '101'`)[0]!; });
    afterEach(async () => { await applied(null); await getDb()`INSERT INTO schema_migrations ${getDb()(row)}`; });
    const read = async () => { const r = await getTurnsPerDay(now, 1); return [r.from, r.failedFrom]; };

    test("the first whole Oslo day after the upgrade; the oldest message when that is later", async () => {
      await applied("2026-12-22T22:59:00Z"); // 23:59 on the 22nd in Oslo
      expect(await read()).toEqual([null, null]);
      await message("2026-12-24T10:00:00Z");
      expect(await read()).toEqual(["2026-12-24", "2026-12-24"]);
      await message("2026-12-10T23:30:00Z"); // the 11th in Oslo
      expect(await read()).toEqual(["2026-12-11", "2026-12-23"]);
      await applied("2026-12-22T23:00:00Z");
      expect(await read()).toEqual(["2026-12-11", "2026-12-24"]);
    });

    test("an instance made after the upgrade knows them from its first message, also on the day it was made", async () => {
      await applied("2026-12-24T09:00:00Z");
      await message("2026-12-24T09:00:01Z");
      expect(await read()).toEqual(["2026-12-24", "2026-12-24"]);
      await message("2026-12-24T08:59:59Z");
      expect(await read()).toEqual(["2026-12-24", "2026-12-25"]);
    });

    test("a failure row before that day is earlier proof, from the next whole day; its own day keeps its count", async () => {
      await message("2026-12-10T10:00:00Z");
      await applied(null);
      expect(await read()).toEqual(["2026-12-10", null]);
      await message("2026-12-20T23:30:00Z", FAILED); // the 21st in Oslo
      expect(await read()).toEqual(["2026-12-10", "2026-12-22"]);
      await applied("2026-12-22T10:00:00Z");
      expect(await read()).toEqual(["2026-12-10", "2026-12-22"]);
      await applied("2026-12-21T12:00:00Z");
      expect(await read()).toEqual(["2026-12-10", "2026-12-22"]);
      expect((await getTurnsPerDay(now, 6)).days[0]).toMatchObject({ day: "2026-12-21", failed: 1 });
      await applied("2026-12-15T10:00:00Z");
      expect(await read()).toEqual(["2026-12-10", "2026-12-16"]);
    });
  });
});

const T0 = at("2026-12-25T10:00:00Z");
const sec = (s: number) => new Date(T0 + s * 1000);
/** A question at `s` seconds and its answer 5 s later. Returns the answer's id. */
async function turn(thread: string | null, s: number, user = "u1", bot = "bot1", answer = "A") {
  await message(sec(s), { user, bot, thread, text: "Q" });
  return message(sec(s + 5), { user, bot, thread, text: answer, role: "assistant" });
}
/** The id of the message a row of the report opens. */
async function opens(row: { threadId: string | null; answer: string }) {
  const linked = (await getRatedConversation(row.threadId!, { answer: row.answer }))!.messages.filter((m) => m.linked);
  const found = await getDb()`SELECT id FROM messages WHERE thread_id = ${row.threadId} AND created_at = ${new Date(linked[0]!.createdAt)}`;
  expect([linked.length, found.length]).toEqual([1, 1]);
  return found[0]!.id as string;
}

describe("answers with a thumbs-down", () => {
  test("the newest vote first: its day, its bot and what finds the answer, and nothing else", async () => {
    const a = await createThread("user-one", "bot1", "a person's case");
    const b = await createThread("user-two", "bot2", "b");
    const first = await turn(a.id, 0, "user-one");
    const second = await turn(a.id, 600, "user-one");
    const other = await turn(b.id, 300, "user-two", "bot2");
    await upsertFeedback({ messageId: first, userId: "user-one", source: "web", value: 1 }); // turned down last, below
    await down(second, "user-one");
    await down(other, "user-two");
    await down(first, "user-one");
    await upsertFeedback({ messageId: await turn(b.id, 1200, "user-two", "bot2"), userId: "user-two", source: "web", value: 1 });
    const votedOn = osloDay(Date.now());
    const votes = await getThumbsDownAnswers();
    expect(votes).toEqual({ total: 3, answers: [
      { botName: "bot1", votedOn, threadId: a.id, answer: expect.stringMatching(/^[0-9a-f]{32}$/) },
      { botName: "bot2", votedOn, threadId: b.id, answer: expect.stringMatching(/^[0-9a-f]{32}$/) },
      { botName: "bot1", votedOn, threadId: a.id, answer: expect.stringMatching(/^[0-9a-f]{32}$/) },
    ] });
    expect(await Promise.all(votes.answers.map(opens))).toEqual([first, other, second]);
  });

  test("the day of the vote is the day in Oslo", async () => {
    await getDb()`INSERT INTO message_feedback (message_id, user_id, source, value, updated_at)
      VALUES (${await turn(null, 0)}, 'u1', 'web', -1, '2026-12-15T23:30:00Z')`;
    expect((await getThumbsDownAnswers()).answers[0]!.votedOn).toBe("2026-12-16");
  });

  test("two votes on one answer are one row, and the limit keeps the total", async () => {
    const t = await createThread("u1", "bot1", "a");
    const one = await turn(t.id, 0);
    await down(one);
    const two = await turn(t.id, 60);
    await down(two);
    expect(await Promise.all((await getThumbsDownAnswers()).answers.map(opens))).toEqual([two, one]);
    await upsertFeedback({ messageId: one, userId: "u1", source: "telegram_reaction", value: -1, raw: "👎" }); // the newest of its two
    expect(await Promise.all((await getThumbsDownAnswers()).answers.map(opens))).toEqual([one, two]);
    await down(two);
    expect(await Promise.all((await getThumbsDownAnswers()).answers.map(opens))).toEqual([two, one]);
    const limited = await getThumbsDownAnswers(1);
    expect([limited.total, await Promise.all(limited.answers.map(opens))]).toEqual([2, [two]]);
  });

  test("the person's newest vote on an answer counts, wherever each was given", async () => {
    const t = await createThread("u1", "bot1", "a");
    const id = await turn(t.id, 0);
    const vote = (source: "web" | "telegram_reaction", value: 1 | -1, userId = "u1") => upsertFeedback({ messageId: id, userId, source, value });
    const seen = async () => { const r = await getThumbsDownAnswers(); return [r.total, r.answers.length, (await getRatedConversation(t.id))?.messages.filter((m) => m.thumbsDown).length ?? null]; };
    await vote("telegram_reaction", -1);
    await vote("web", 1, "bystander");
    expect(await seen()).toEqual([1, 1, 1]);
    await vote("web", 1);
    expect(await seen()).toEqual([0, 0, null]);
    await vote("telegram_reaction", -1);
    expect(await seen()).toEqual([1, 1, 1]);
    await vote("web", 1);
    await deleteFeedback(id, "u1", "web");
    expect(await seen()).toEqual([1, 1, 1]);
  });

  test("not a bystander's vote, not one on a question, and not one on a failed turn's message", async () => {
    const t = await createThread("u1", "bot1", "a");
    await down(await turn(t.id, 0), "bystander");
    await down(await message(sec(60), { thread: t.id }));
    await down(await message(sec(61), { thread: t.id, role: "assistant", source: "failure:busy" }));
    expect(await getThumbsDownAnswers()).toEqual({ total: 0, answers: [] });
    expect(await getRatedConversation(t.id)).toBeNull();
  });

  test("a deleted thread, a swept message and a vote taken back leave the list; an answer in no thread has none", async () => {
    const gone = await createThread("u1", "bot1", "gone");
    await down(await turn(gone.id, 0));
    await deleteThreadById(gone.id);
    await down(await message(new Date(Date.now() - 100 * DAY), { role: "assistant" }));
    await cleanupOldMessages(90);
    const back = await message(sec(0), { role: "assistant" });
    await down(back);
    await deleteFeedback(back, "u1", "web");
    expect((await getThumbsDownAnswers()).total).toBe(0);
    await down(await message(sec(1), { role: "assistant", source: "watcher:email" }));
    expect((await getThumbsDownAnswers()).answers).toMatchObject([{ threadId: null }]);
  });
});

describe("the conversation of a thumbs-down", () => {
  test("the whole thread, oldest first, with who wrote each message and the votes marked", async () => {
    const t = await createThread("u1", "bot1", "a");
    const other = await createThread("u1", "bot1", "b");
    await message(sec(1), { thread: other.id, text: "elsewhere" });
    // The question and its answer share a time: the question comes first, though its id does not.
    const rated = "00000000-0000-4000-8000-000000000001";
    await getDb()`UPDATE messages SET id = ${rated} WHERE id = ${await message(sec(0), { thread: t.id, role: "assistant", text: "first answer" })}`;
    await message(sec(0), { thread: t.id, text: "first question" });
    await message(sec(10), { thread: t.id, role: "assistant", source: "watcher:email", text: "an alert" });
    await message(sec(20), { thread: t.id, role: "peer", text: "from a peer" });
    const failed = await message(sec(30), { thread: t.id, role: "assistant", source: "failure:busy", text: "it failed" });
    await message(sec(40), { thread: t.id, role: "assistant", text: "last answer" });
    expect(await getRatedConversation(t.id)).toBeNull();
    await down(rated);
    await down(failed);
    const c = (await getRatedConversation(t.id))!;
    expect([c.botName, c.page, c.pages]).toEqual(["bot1", 1, 1]);
    expect(c.messages.map((m) => [m.position, m.sender, m.content, m.thumbsDown])).toEqual([
      [1, "user", "first question", false], [2, "bot", "first answer", true], [3, "proactive", "an alert", false],
      [4, "peer", "from a peer", false], [5, "failure", "it failed", false], [6, "bot", "last answer", false],
    ]);
    expect(c.messages[2]!.createdAt).toBe(T0 + 10_000);
    expect((await getThumbsDownAnswers()).answers).toHaveLength(1);
  });

  test("a long one comes in pages, and a page outside them is the nearest one", async () => {
    const t = await createThread("u1", "bot1", "a");
    await getDb()`INSERT INTO messages (user_id, bot_name, role, content, thread_id, created_at)
      SELECT 'u1', 'bot1', 'user', 'm' || n, ${t.id}, ${sec(0)}::timestamptz + n * interval '1 second' FROM generate_series(1, ${CONVERSATION_PAGE_SIZE + 1}::int) n`;
    await down(await message(sec(1000), { thread: t.id, role: "assistant", text: "rated" }));
    const read = async (page?: number) => {
      const c = (await getRatedConversation(t.id, { page }))!;
      return [c.page, c.pages, c.messages.length, c.messages[0]!.position, c.messages[0]!.content];
    };
    expect(await read()).toEqual([1, 2, CONVERSATION_PAGE_SIZE, 1, "m1"]);
    expect(await read(2)).toEqual([2, 2, 2, CONVERSATION_PAGE_SIZE + 1, `m${CONVERSATION_PAGE_SIZE + 1}`]);
    expect(await read(99)).toEqual(await read(2));
    expect(await read(-3)).toEqual(await read(1));
  });
});

describe("tool outcomes", () => {
  const span = (name: string, attributes: Record<string, unknown>, botName: string | undefined = "bot1") =>
    saveSpan({ id: crypto.randomUUID(), traceId: crypto.randomUUID(), parentId: crypto.randomUUID(), name, kind: "span", botName, startedAt: new Date(), attributes: { toolName: name, ...attributes } });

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
    const [search, asked] = ["knowledge-search_knowledge", "research_knowledge"];
    const results: Record<string, [raw: unknown, extra?: Partial<ToolCall>, capture?: boolean, tool?: string][]> = {
      failed: [
        [{ error: "Not connected to x" }], [{ error: { message: "tool execution failed" } }], [{ error: "" }],
        [text("research_knowledge failed: timeout")], [text(research([threw, threw])), {}, true, asked],
        [undefined, { output: undefined, unterminated: true }], ["<tool_use_error>File does not exist</tool_use_error>"],
      ],
      empty: [
        [text("")], [text(" []\n")], [{ content: [] }], [{ content: [], isError: false }], [undefined], [null],
        [text("No results found for 'x' (low confidence)."), {}, true, search], [text(research([ran, ran])), {}, true, asked], [text(research([ran, threw])), {}, true, asked],
      ],
      fine: [
        [text("The word error is in this answer, and no results found for it.")], [text("x".repeat(40_000))], [text('{"error":null}')], [text('{"error": null, "rows": 3}')], [text('{"error":false,"rows":3}')],
        // No other empty result is known: a write that answers with what it was sent looks the same.
        [text('{"title":"Kai 4","tags":[]}'), { input: '{"title":"Kai 4"}' }], [text('{"messages":[]}')], [text('{"results":[],"total":0}')], [{}], [text("null")], [text('""')],
        [text(`No results found for '${"x".repeat(1000)}'.`), {}, true, search],
      ],
      unknown: [[text("a result"), {}, false]],
    };
    for (const [name, list] of Object.entries(results)) for (const r of list) await span(r[3] ?? "t", { ...(await call(r[0], r[1], r[2])), toolName: r[3] ?? "t", offered: true }, name);
    const r = await getToolOutcomes(Date.now());
    const sums = Object.keys(results).map((name) => [name, (["calls", "failed", "empty", "unknown"] as const).map((k) => r.tools.reduce((n, t) => n + (t.botName === name ? t[k] : 0), 0))]);
    expect(Object.fromEntries(sums)).toEqual({ failed: [7, 7, 0, 0], empty: [9, 0, 9, 0], fine: [12, 0, 0, 0], unknown: [1, 0, 0, 1] });
  });

  test("muninn's own tools' words for nothing are empty, as those tools write them", async () => {
    const outputOf = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;
    // Git finds nothing: `grep` exits 1, `log` prints nothing.
    const git = async (_cwd: string, args: readonly string[]) => (args.includes("grep") ? { ok: false, exitCode: 1, stdout: "", stderr: "" } : { ok: true, exitCode: 0, stdout: "", stderr: "" });
    const wikis = [{ name: "harbour", root: "/nowhere" }] as never;
    await span("wiki_grep", { output: outputOf(await wikiGrepTool(wikis, { pattern: "x" }, { git } as never)) });
    await span("wiki_history", { output: outputOf(await wikiHistoryTool(wikis, { term: "x" }, { git } as never)) });
    const root = testTempDirSync(join(tmpdir(), "usage-wiki-"));
    writeFileSync(join(root, "empty.md"), "");
    writeFileSync(join(root, "short.md"), "one line\n");
    const tracked = { git: async () => ({ ok: true, exitCode: 0, stdout: "empty.md\0short.md\0", stderr: "" }) } as never;
    const read = async (args: { path: string; offset?: number }) => outputOf(await wikiReadTool([{ name: "harbour", root }], args, tracked));
    await span("wiki_read", { output: await read({ path: "empty.md" }) });
    await span("wiki_read", { output: await read({ path: "short.md", offset: 9 }) });
    await span("wiki_read", { output: await read({ path: "short.md" }) });
    const server = new HivemindMcpServer(0);
    server.registerBotClient("bot1", "ns", { botName: "bot1", namespace: "ns", listPeers: async () => [], sendMessage: () => true } as never);
    server.start();
    const { port } = (server as unknown as { httpServer: { port: number } }).httpServer; // `url` names the port asked for, 0
    const client = new Client({ name: "usage-test", version: "1.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp/bot1`)));
      await span("list_peers", { output: outputOf(await client.callTool({ name: "list_peers", arguments: {} })) });
    } finally {
      await client.close();
      await server.stop();
    }
    const r = await getToolOutcomes(Date.now());
    expect(Object.fromEntries(r.tools.map((t) => [t.tool, [t.calls, t.failed, t.empty]]))).toEqual({ wiki_grep: [1, 0, 1], wiki_history: [1, 0, 1], wiki_read: [3, 0, 2], list_peers: [1, 0, 1] });
  });

  test("a row is a bot and a tool; the name is shown only for a tool that was offered or has answered", async () => {
    await span("search", { output: "ok" });
    await span("search", { output: "ok" }, "bot2");
    await span("search", { output: '{"error":"x"}' }, "bot2");
    await span("nobody", { output: "ok" }, null as never);
    await span("offered", { isError: true, offered: true });
    await span("offered", { unterminated: true }, "bot2"); // known from the other bot's call
    await span("late", { isError: true, offered: false }); // its server connected later
    await span("late", { isError: false, offered: false });
    const r = await getToolOutcomes(Date.now());
    expect(r.tools.map((t) => [t.botName, t.tool, t.calls, t.failed]).sort()).toEqual([
      [null, "nobody", 1, 0], ["bot1", "late", 2, 1], ["bot1", "offered", 1, 1], ["bot1", "search", 1, 0], ["bot2", "offered", 1, 1], ["bot2", "search", 2, 1],
    ]);
    expect(r.total).toBe(6);
  });

  test("no error, and no missing result, shows the name the model gave", async () => {
    const said = (n: string) => `Tool '${n}' does not exist. Available tools that can be called are view.`;
    const name = "what is ola's case";
    const errors: Record<string, unknown>[] = [
      { output: `{"error":"Unknown tool: ${name}"}` }, { output: `{"error":{"message":"${said(name)}","code":"failure"}}` },
      { output: `{\n  "error": {\n    "message": "${said(name)}"\n  }\n}` }, { output: `{"error":[{"type":"text","text":"${said(name)}"}]}` },
      { output: `<tool_use_error>Error: No such tool available: ${name}</tool_use_error>` },
      { output: truncateOutput({ error: said(name) + "x".repeat(20_000) }) }, { output: truncateOutput(`<tool_use_error>${"x".repeat(20_000)}`) },
      { output: said(name), isError: true, offered: false }, { unterminated: true },
    ];
    for (const e of errors) await span(name, e);
    await span(name, {});
    expect((await getToolOutcomes(Date.now())).tools).toEqual([{ botName: "bot1", tool: null, calls: 10, failed: 9, empty: 0, unknown: 1, unjudged: 1 }]);
  });

  test("the connector's word goes before the text", async () => {
    await span("a", { output: '{"error":"in the answer itself"}', isError: false, offered: true });
    await span("a", { output: "it went wrong", isError: true, offered: true });
    await span("a", { output: "[]", isError: true, offered: true });
    await span("a", { output: "[]", isError: false, offered: true });
    await span("a", { isError: false, offered: true });
    expect((await getToolOutcomes(Date.now())).tools).toEqual([{ botName: "bot1", tool: "a", calls: 5, failed: 2, empty: 1, unknown: 1, unjudged: 0 }]);
  });

  test("other spans and older traces are out, the oldest day is a tool call's, and the worst tool comes first", async () => {
    const other = { traceId: crypto.randomUUID(), startedAt: new Date() };
    await saveSpan({ ...other, id: crypto.randomUUID(), name: "root", kind: "root", attributes: { toolName: "root" } });
    await saveSpan({ ...other, id: crypto.randomUUID(), parentId: crypto.randomUUID(), name: "claude", kind: "span", attributes: {} });
    await getDb()`UPDATE traces SET created_at = now() - interval '5 days'`;
    expect(await getToolOutcomes(Date.now())).toEqual({ from: null, total: 0, clean: 0, undecided: 0, tools: [] });
    for (let i = 0; i < 3; i++) await span("busy", { output: "ok" });
    await span("broken", { output: `{"error":"x"}`, offered: true });
    await getDb()`UPDATE traces SET created_at = now() - interval '2 days' WHERE name = 'broken'`;
    await span("old", { output: "ok" });
    await getDb()`UPDATE traces SET created_at = now() - interval '8 days' WHERE name = 'old'`;
    const r = await getToolOutcomes(Date.now());
    expect(r.tools.map((t) => t.tool)).toEqual(["broken", "busy"]);
    expect(r.from).toBe(osloDay(Date.now() - 2 * DAY));
    await span("quiet", { isError: false, offered: true });
    await span("quiet", { output: "ok" });
    await span("nothing", { output: "[]" });
    await span("broken", { isError: false, offered: true });
    // The rows past the limit are in the three counts.
    const limited = await getToolOutcomes(Date.now(), 7, 1);
    expect([limited.total, limited.clean, limited.undecided, limited.tools.length]).toEqual([4, 1, 1, 1]);
  });
});
