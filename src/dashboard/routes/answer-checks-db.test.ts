/**
 * The admins' page over the checks of chat answers, behind the real zone and
 * ownership guards with Entra users, on answers made by the real chat turn.
 *
 * Its own process: it mocks the embedding module.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { disconnectAll } from "../../ai/mcp-tool-caller.ts";
import { __resetAuditDedupForTest } from "../../auth/audit.ts";
import { parseAuthMode, type AuthConfig, type AuthMode } from "../../auth/mode.ts";
import { __setAuthPolicyForTest } from "../../auth/policy.ts";
import { createZoneMiddleware } from "../../auth/zone-middleware.ts";
import type { BotConfig } from "../../bots/config.ts";
import { chatState } from "../../chat/state.ts";
import type { Config } from "../../config.ts";
import { sourceCheckQueue } from "../../core/source-check.ts";
import { insertAnswerSourceCheck, type SourceCheckReport } from "../../db/answer-source-checks.ts";
import { getDb } from "../../db/client.ts";
import { saveMessage } from "../../db/messages.ts";
import { createThread } from "../../db/threads.ts";
import { ensureUser } from "../../db/users.ts";
import { activityLog } from "../../observability/activity-log.ts";
import { startSourceModel, type SourceModel } from "../../test/fake-source-model.ts";
import { LIBRARY, LIBRARY_TOOL, LOANS, ROOMS, writeLibrary } from "../../test/library-wiki.ts";
import { setupTestDb } from "../../test/setup-db.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../../wiki/registry-memo.ts";

mock.module("../../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));
const { createChatRoutes } = await import("../../chat/routes.ts");
const { createDashboardRoutes } = await import("../routes.ts");

setupTestDb();

const BOT = "librarian";
const [MATE, BOSS] = ["entra:mate", "entra:boss"];
const config = { profile: "nais", claudeModel: "m", claudeTimeoutMs: 20_000, knowledgeApiUrl: "http://127.0.0.1:1", dashboardPort: 0 } as unknown as Config;
let model: SourceModel;
let bot: BotConfig;
let root = "";

beforeAll(async () => {
  await getDb()`TRUNCATE activity_log`;
  await activityLog.loadFromDb(); // turns on its write to activity_log
  root = testTempDirSync(path.join(tmpdir(), "muninn-answer-checks-"));
  const { wiki, botDir } = writeLibrary(root, BOT);
  __setWikiRegistryForTest([{ name: LIBRARY, root: wiki, source: "extra" }]);
  __setAuthPolicyForTest({ mode: "entra", authenticating: true });
  model = await startSourceModel();
  model.rules = [LOANS, ROOMS];
  bot = { name: BOT, dir: botDir, persona: "p", telegramAllowedUserIds: [], slackAllowedUserIds: [], connector: "openai-compat", baseUrl: model.baseUrl, model: "m", prompts: {}, answerSources: { tools: [LIBRARY_TOOL] } } as unknown as BotConfig;
});
beforeEach(async () => {
  __resetAuditDedupForTest();
  for (const id of [MATE, BOSS]) await ensureUser({ id, username: id, platform: "entra" });
});
afterAll(async () => {
  await sourceCheckQueue.waitForPending(5_000);
  await disconnectAll();
  model.stop();
  __setAuthPolicyForTest(null);
  __resetWikiRegistryForTest();
  rmSync(root, { recursive: true, force: true });
});

function as(userId: string, role: "user" | "admin", mode: AuthMode = "entra"): Hono {
  const app = new Hono();
  // Without a login there is nobody on the request.
  if (mode !== "off") app.use("*", async (c, next) => {
    c.set("identity", { userId, displayName: userId, navIdent: null, oid: userId, provider: "entra", expiresAt: null });
    c.set("role", role);
    await next();
  });
  app.use("*", createZoneMiddleware({ mode } as AuthConfig));
  app.route("/chat", createChatRoutes([bot], config, {}));
  app.route("/", createDashboardRoutes(config));
  return app;
}
async function until(what: string, ok: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (await ok()) return;
    await Bun.sleep(5);
  }
  throw new Error(`never happened: ${what}`);
}
const report = async (app: Hono, days: number) => (await (await app.request(`/api/answer-checks?days=${days}`)).json()) as SourceCheckReport;
const trail = async () => (await getDb()`SELECT metadata FROM activity_log WHERE metadata ? 'audit' ORDER BY created_at`).map((r) => r.metadata as Record<string, string>);

test("an admin opens each red mark of a teammate's two answers that came at once; the trail names the teammate, who gets 403", async () => {
  const mate = as(MATE, "user");
  const conv = await chatState.findOrCreateBotConversation({ botName: BOT, userId: MATE, username: "Mate" });
  const thread = await createThread(MATE, BOT, "work");
  const { promise, resolve } = Promise.withResolvers<void>();
  model.gate = () => promise;
  for (const [i, rule] of [LOANS, ROOMS].entries()) {
    const sent = await mate.request(`/chat/conversations/${conv.id}/messages`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: rule.question, threadId: thread.id }),
    });
    expect(sent.status).toBe(202);
    await until("the model is asked", () => model.requests.length === i + 1);
  }
  resolve();
  await until("both are checked", async () => (await getDb()`SELECT 1 FROM answer_source_checks`).length === 2);

  const boss = as(BOSS, "admin");
  expect((await boss.request("/answer-checks")).status).toBe(200);
  const { reds, redCount } = await report(boss, 7);
  expect(redCount).toBe(2);
  const red = (claim: string) => reds.find((r) => r.claim.includes(claim))!;
  expect(red("50 kr")).toMatchObject({ claim: "A late book costs 50 kr a day.", title: "Loans at the library", heading: "Late fees", botName: BOT });
  expect(red("50 kr").sentence).toBe("Book · 5 kr");
  expect(red("A room is free").sentence).toBe("A room is free for two hours.");

  const open = async (claim: string) => (await boss.request(`/api/answer-checks/${red(claim).messageId}`)).json();
  expect(await open("50 kr")).toEqual({ question: LOANS.question, answer: LOANS.answer });
  expect(await open("A room is free")).toEqual({ question: ROOMS.question, earlier: LOANS.question, answer: ROOMS.answer });

  await until("the trail is written", async () => (await trail()).length === 3);
  expect(await trail()).toEqual([
    { audit: "admin-collection-read", reader: BOSS, route: "/api/answer-checks" },
    ...["50 kr", "A room is free"].map((c) => ({ audit: "admin-passthrough", reader: BOSS, owner: MATE, kind: "message", route: `/api/answer-checks/${red(c).messageId}` })),
  ]);

  // Also for the teammate's own answer: this page is the admins'.
  for (const url of ["/answer-checks", "/api/answer-checks", `/api/answer-checks/${red("50 kr").messageId}`]) {
    expect([url, (await mate.request(url)).status]).toEqual([url, 403]);
  }

  await getDb()`DELETE FROM messages WHERE content = ${LOANS.question}`;
  expect(await open("50 kr")).toEqual({ question: null, answer: LOANS.answer });
  expect(await open("A room is free")).toEqual({ question: ROOMS.question, earlier: null, answer: ROOMS.answer });
});

test("one answer by its id: an id that is not one, no such answer and an answer without a check are the same 404", async () => {
  const boss = as(BOSS, "admin");
  const unchecked = await saveMessage({ userId: MATE, botName: BOT, username: "m", role: "assistant", content: "Unchecked." });
  for (const id of ["nonsense", crypto.randomUUID(), unchecked]) {
    const res = await boss.request(`/api/answer-checks/${id}`);
    expect([res.status, await res.json()]).toEqual([404, { error: "Answer not found" }]);
  }
});

const place = { wiki: LIBRARY, relPath: "concepts/Loans.md", title: "Loans", heading: "Loans", sentence: "Three weeks.", missing: [], around: {} };
async function store(daysAgo: number, check: { marks?: string[]; failed?: string; leftOut?: string; ms: number }): Promise<void> {
  const messageId = await saveMessage({ userId: MATE, botName: BOT, username: "m", role: "assistant", content: "x" });
  await insertAnswerSourceCheck({
    messageId, questionId: null, earlierId: null, model: "m", ms: check.ms, claimsVersion: 1,
    state: check.marks ? "done" : check.failed ? "failed" : "left_out",
    reason: check.failed ?? check.leftOut ?? null,
    claims: check.marks?.map((mark, i) => ({ n: i + 1, text: `claim ${i + 1}`, mark, ...(mark === "red" || mark === "full" ? { place } : {}) })) ?? null,
  });
  await getDb()`UPDATE answer_source_checks SET created_at = now() - make_interval(days => ${daysAgo}) WHERE message_id = ${messageId}`;
}

test("the numbers of a period", async () => {
  await store(1, { marks: ["full", "red", "red"], ms: 2_000 });
  await store(2, { marks: [...Array(13).fill("full"), "unchecked"], ms: 4_000 });
  await store(3, { failed: "time_up", ms: 90_000 });
  await store(3, { failed: "queue", ms: 0 });
  await store(3, { failed: "time_up", ms: 0 }); // its time went by in the queue
  await store(3, { leftOut: "other_source", ms: 1 });
  await store(3, { leftOut: "other_source", ms: 1 });
  await store(10, { marks: ["red"], ms: 1_000 });
  await store(20, { marks: ["half"], ms: 1_000 });
  await store(31, { marks: ["red"], ms: 1_000 });

  const boss = as(BOSS, "admin");
  const week = await report(boss, 7);
  expect(week.outcomes.toSorted((a, b) => (a.reason ?? "").localeCompare(b.reason ?? ""))).toEqual([
    { state: "done", reason: null, count: 2 },
    { state: "left_out", reason: "other_source", count: 2 },
    { state: "failed", reason: "queue", count: 1 },
    { state: "failed", reason: "time_up", count: 2 },
  ]);
  // The time is of the checks that asked a model.
  expect(week).toMatchObject({ longAnswers: 1, medianMs: 4_000, slowestMs: 90_000, marks: { full: 14, red: 2, unchecked: 1 }, answersWithRed: 1, redCount: 2 });
  expect(week.reds.map((r) => [r.n, r.claim, r.sentence])).toEqual([[2, "claim 2", "Three weeks."], [3, "claim 3", "Three weeks."]]);
  expect([(await report(boss, 14)).redCount, (await report(boss, 30)).redCount]).toEqual([3, 3]);
  expect((await report(boss, 30)).marks.half).toBe(1);

  for (const days of ["8", "0", "7.0", "x", ""]) expect((await boss.request(`/api/answer-checks?days=${days}`)).status).toBe(400);
});

test("no check took time: there is no median and no slowest", async () => {
  await store(1, { failed: "queue", ms: 0 });
  await store(1, { leftOut: "other_source", ms: 3 });
  expect(await report(as(BOSS, "admin"), 7)).toMatchObject({ outcomes: [{ count: 1 }, { count: 1 }], medianMs: null, slowestMs: null });
});

test("more red marks than the page lists: the newest 300, and how many there are", async () => {
  await store(2, { marks: Array(299).fill("red"), ms: 1 });
  await store(1, { marks: ["red", "red"], ms: 1 });
  const { reds, redCount } = await report(as(BOSS, "admin"), 7);
  expect([reds.length, redCount]).toEqual([300, 301]);
  expect(reds.slice(0, 3).map((r) => r.n)).toEqual([1, 2, 1]);
});

test("no checks at all: empty numbers, and no share of nothing", async () => {
  expect(await report(as(BOSS, "admin"), 7)).toEqual({ outcomes: [], longAnswers: 0, medianMs: null, slowestMs: null, marks: {}, answersWithRed: 0, redCount: 0, reds: [] });
});

test.each([["not set", undefined, false], ["off", "off", false], ["local", "local", false], ["entra", "entra", true]])("MUNINN_AUTH %s: the page says that reading is logged exactly when a row is written", async (_what, setting, logged) => {
  const mode = parseAuthMode({ MUNINN_AUTH: setting });
  const messageId = await saveMessage({ userId: MATE, botName: BOT, username: "m", role: "assistant", content: "Three weeks." });
  await insertAnswerSourceCheck({ messageId, questionId: null, earlierId: null, model: "m", ms: 1, claimsVersion: 1, state: "done", reason: null, claims: [] });
  await getDb()`TRUNCATE activity_log`;
  __setAuthPolicyForTest({ mode, authenticating: mode !== "off" });
  const profile = process.env.MUNINN_PROFILE;
  try {
    const boss = as(BOSS, "admin", mode);
    for (const url of ["/api/answer-checks", `/api/answer-checks/${messageId}`]) expect((await boss.request(url)).status).toBe(200);
    if (logged) await until("the trail is written", async () => (await trail()).length === 2);
    else await Bun.sleep(50);
    expect(await trail()).toHaveLength(logged ? 2 : 0);
    for (const [name, sentence, intro] of [
      ["default", "Reading another person's answer is logged.", "This page says how that goes."],
      ["nais", "Å lese andres svar blir logget.", "Her ser du hvordan det går."],
    ] as const) {
      process.env.MUNINN_PROFILE = name;
      const html = await (await boss.request("/answer-checks")).text();
      expect([name, html.includes(sentence), html.includes(intro)]).toEqual([name, logged, true]);
    }
  } finally {
    if (profile === undefined) delete process.env.MUNINN_PROFILE;
    else process.env.MUNINN_PROFILE = profile;
    __setAuthPolicyForTest({ mode: "entra", authenticating: true });
  }
});
