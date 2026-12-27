import { beforeEach, expect, test } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { getAnswerSourceMarks, getCheckedAnswerTexts, insertAnswerSourceCheck, type SourceCheckToStore } from "./answer-source-checks.ts";
import { getDb } from "./client.ts";
import { saveMessage } from "./messages.ts";

setupTestDb();

let check: SourceCheckToStore;
const say = (userId: string, role: "user" | "assistant", content: string) => saveMessage({ userId, botName: "ivar", username: userId, role, content });
beforeEach(async () => {
  const earlierId = await say("kari", "user", "How long?");
  const questionId = await say("kari", "user", "And a film?");
  const messageId = await say("kari", "assistant", "One week.");
  check = { messageId, questionId, earlierId, state: "done", reason: null, claims: [{ n: 1, text: "One week.", mark: "none" }], model: "m", ms: 5, claimsVersion: 1 };
});

test("page text that Postgres refuses in jsonb is stored without the bad characters", async () => {
  const place = { wiki: "w", relPath: "p.md", title: "T", heading: "H", sentence: "one\0 week \ud83d", missing: ["\0"], around: { sentence: "a\0b" } };
  expect(await insertAnswerSourceCheck({ ...check, claims: [{ n: 1, text: "a\0b", mark: "full", place }] })).toBe(true);
  const [claim] = (await getAnswerSourceMarks("kari", [check.messageId])).get(check.messageId)!.claims;
  expect(claim).toMatchObject({ text: "ab", place: { sentence: "one week \ufffd", missing: [""], around: { sentence: "ab" } } });
});

test("false, and no row, when the answer is gone; a question that is gone only empties its own column", async () => {
  await getDb()`DELETE FROM messages WHERE id = ${check.questionId}`;
  expect(await insertAnswerSourceCheck(check)).toBe(true);
  expect(await getCheckedAnswerTexts(check.messageId)).toEqual({ question: null, earlier: "How long?", answer: "One week." });
  await getDb()`DELETE FROM messages WHERE id = ${check.messageId}`;
  expect(await insertAnswerSourceCheck(check)).toBe(false);
  expect(await getDb()`SELECT 1 FROM answer_source_checks`).toHaveLength(0);
});

test("a question of another user never comes with an answer", async () => {
  const theirs = await say("ola", "user", "Mine alone");
  await insertAnswerSourceCheck({ ...check, questionId: theirs, earlierId: theirs });
  expect(await getCheckedAnswerTexts(check.messageId)).toEqual({ question: null, earlier: null, answer: "One week." });
});

test.each([
  ["done without claims", { claims: null }],
  ["done with a reason", { reason: "queue" }],
  ["failed without a reason", { state: "failed", claims: null }],
  ["left out with claims", { state: "left_out", reason: "other_source" }],
] as [string, Partial<SourceCheckToStore>][])("the table refuses a row that is %s", async (_what, over) => {
  await expect(insertAnswerSourceCheck({ ...check, ...over })).rejects.toThrow(/check constraint/);
});

test("the messages are locked from the oldest on, so the write holds none of them while it waits for the oldest", async () => {
  // The oldest here is the last one by id and, once it is written again, in the table.
  const ids = [check.earlierId!, check.questionId!, check.messageId].toSorted();
  const oldest = ids.at(-1)!;
  await getDb()`UPDATE messages SET created_at = created_at - interval '1 hour' WHERE id = ${oldest}`;
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const holder = getDb().begin(async (tx) => {
    await tx`SELECT 1 FROM messages WHERE id = ${oldest} FOR UPDATE`;
    locked.resolve();
    await release.promise;
  });
  await locked.promise;
  const write = insertAnswerSourceCheck(check);
  try {
    for (let i = 0; ; i++) {
      const [row] = await getDb()`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (row!.n > 0) break;
      if (i > 300) throw new Error("the write never waited");
      await Bun.sleep(10);
    }
    const free = await getDb()`SELECT id FROM messages FOR UPDATE SKIP LOCKED`;
    expect(free.map((r) => r.id).toSorted()).toEqual(ids.slice(0, 2));
  } finally {
    release.resolve();
    await holder;
  }
  expect(await write).toBe(true);
});
