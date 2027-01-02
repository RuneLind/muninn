/**
 * The admins' page over the checks of chat answers, behind the real zone and
 * ownership guards with Entra users, on answers made by the real chat turn.
 *
 * Its own process: it mocks the embedding module.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Window } from "happy-dom";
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
async function store(daysAgo: number, check: { marks?: string[]; unread?: boolean[]; failed?: string; leftOut?: string; ms: number }): Promise<void> {
  const messageId = await saveMessage({ userId: MATE, botName: BOT, username: "m", role: "assistant", content: "x" });
  await insertAnswerSourceCheck({
    messageId, questionId: null, earlierId: null, model: "m", ms: check.ms, claimsVersion: 1,
    state: check.marks ? "done" : check.failed ? "failed" : "left_out",
    reason: check.failed ?? check.leftOut ?? null,
    claims: check.marks?.map((mark, i) => ({ n: i + 1, text: `claim ${i + 1}`, mark, ...(mark === "red" || mark === "full" ? { place } : {}), ...(check.unread && i in check.unread ? { unread: check.unread[i] } : {}) })) ?? null,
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
  expect(await report(as(BOSS, "admin"), 7)).toEqual({ outcomes: [], longAnswers: 0, medianMs: null, slowestMs: null, marks: {}, secondReading: { without: 0, known: 0, unknown: 0 }, answersWithRed: 0, redCount: 0, reds: [] });
});

test("the second reading of every claim is refused: the page says how many, a row that does not say counts as neither, and the chat is not told", async () => {
  const mate = as(MATE, "user");
  const conv = await chatState.findOrCreateBotConversation({ botName: BOT, userId: MATE, username: "Mate" });
  const thread = await createThread(MATE, BOT, "unread");
  const check = async (n: number) => {
    const sent = await mate.request(`/chat/conversations/${conv.id}/messages`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: LOANS.question, threadId: thread.id }),
    });
    expect(sent.status).toBe(202);
    await until("it is checked", async () => (await getDb()`SELECT 1 FROM answer_source_checks`).length === n);
  };
  // From before it was stored: two claims with a place, and nothing on the second reading.
  await store(1, { marks: ["full", "half", "red", "none"], ms: 1 });
  let page = await openedPage(CHECKED);
  expect(page.reading()).toBeNull();
  expect(page.numbers()).toContain("Found no source1");

  model.gate = null;
  model.fail = (r) => (r.kind === "words" ? 400 : undefined);
  try {
    await check(2);
  } finally {
    model.fail = null;
  }
  const boss = as(BOSS, "admin");
  const first = await report(boss, 7);
  expect(first.secondReading).toEqual({ without: 4, known: 4, unknown: 2 });
  expect(first.outcomes).toEqual([{ state: "done", reason: null, count: 2 }]);
  page = await openedPage(CHECKED);
  expect(page.reading()).toBe(`${READS_TWICE} For <b>4 of 4</b> claims the words were not compared. They count as “The page says a part”, also when the page may say all of it. 2 older claims are not counted.`);

  await check(3);
  expect((await report(boss, 7)).secondReading).toEqual({ without: 4, known: 8, unknown: 2 });

  const told = await (await mate.request(`/chat/conversations/${conv.id}/messages?thread=${thread.id}`)).text();
  expect(told).toContain('"mark":"half"');
  expect(told).not.toContain("unread");
});

const READS_TWICE = "The check reads twice: first it finds the place, then it compares the words of the claim with it.";
const LESER_TO = "Sjekken leser to ganger: først finner den stedet, så sammenligner den ordene i påstanden med det.";
const PART = "count as “The page says a part”, also when the page may say all of it.";
const DEL = "står som «Siden sier en del», også når siden kan si alt.";
/** What the page says with `without` of `known` claims not compared, and `older` ones that do not say. */
test.each<[number, number, number, string | null, string | null]>([
  [4, 16, 3, `${READS_TWICE} For <b>4 of 16</b> claims the words were not compared. They ${PART} 3 older claims are not counted.`, `${LESER_TO} For <b>4 av 16</b> påstander ble ordene ikke sammenlignet. De ${DEL} 3 eldre påstander er ikke talt med.`],
  [1, 2, 1, `${READS_TWICE} For <b>1 of 2</b> claims the words were not compared. It counts as “The page says a part”, also when the page may say all of it. 1 older claim is not counted.`, `${LESER_TO} For <b>1 av 2</b> påstander ble ordene ikke sammenlignet. Den ${DEL} 1 eldre påstand er ikke talt med.`],
  [1, 1, 0, `${READS_TWICE} For <b>1 of 1</b> claim the words were not compared. It counts as “The page says a part”, also when the page may say all of it.`, `${LESER_TO} For <b>1 av 1</b> påstand ble ordene ikke sammenlignet. Den ${DEL}`],
  [0, 16, 0, `${READS_TWICE} The words were compared for all <b>16</b> claims.`, `${LESER_TO} Ordene ble sammenlignet for alle <b>16</b> påstandene.`],
  [0, 16, 2, `${READS_TWICE} The words were compared for all <b>16</b> claims. 2 older claims are not counted.`, `${LESER_TO} Ordene ble sammenlignet for alle <b>16</b> påstandene. 2 eldre påstander er ikke talt med.`],
  [0, 1, 0, `${READS_TWICE} The words were compared for <b>1</b> claim.`, `${LESER_TO} Ordene ble sammenlignet for <b>1</b> påstand.`],
  [0, 0, 3, null, null],
])("under the marks: %i of %i claims not compared, %i older", async (without, known, older, en, nb) => {
  if (known) await store(1, { marks: Array(known).fill("half"), unread: Array.from({ length: known }, (_, i) => i < without), ms: 1 });
  if (older) await store(1, { marks: Array(older).fill("half"), ms: 1 });
  const before = process.env.MUNINN_PROFILE;
  try {
    for (const [profile, says] of [["default", en], ["nais", nb]] as const) {
      process.env.MUNINN_PROFILE = profile;
      const page = await openedPage(CHECKED);
      expect(page.reading()).toBe(says);
      expect(page.tiles()).toBe(6);
    }
  } finally {
    if (before === undefined) delete process.env.MUNINN_PROFILE;
    else process.env.MUNINN_PROFILE = before;
  }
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

/** The page an admin gets, with its script run against the real routes. `config` is the bot's config.json, `second` that of another bot. */
async function openedPage(config: object, second?: object) {
  const { bots, botDir } = writeLibrary(root, BOT);
  writeFileSync(path.join(botDir, "config.json"), JSON.stringify(config));
  const secondDir = path.join(bots, "second");
  if (second) {
    mkdirSync(secondDir);
    writeFileSync(path.join(secondDir, "CLAUDE.md"), "You are another bot.\n");
    writeFileSync(path.join(secondDir, "config.json"), JSON.stringify(second));
  }
  const before = process.env.MUNINN_BOTS_DIR;
  process.env.MUNINN_BOTS_DIR = bots;
  const boss = as(BOSS, "admin");
  let html = "";
  try {
    html = await (await boss.request("/answer-checks")).text();
  } finally {
    if (before === undefined) delete process.env.MUNINN_BOTS_DIR;
    else process.env.MUNINN_BOTS_DIR = before;
    rmSync(secondDir, { recursive: true, force: true });
  }
  const { document } = new Window({ settings: { disableJavaScriptEvaluation: true } });
  document.write(html.replace(/<style>[\s\S]*?<\/style>|<script(?! type="application\/json")[^>]*>[\s\S]*?<\/script>/g, ""));
  let landed = 0;
  let broken = false;
  let held: Promise<void> | null = null;
  const get = async (url: string) => {
    const wait = held;
    held = null;
    await wait;
    return broken ? new Response("{}", { status: 500 }) : await boss.request(url);
  };
  const script = /<script type="application\/json" id="acTexts">[\s\S]*?<\/script>\s*<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  const shown = async (act: () => unknown) => {
    const want = landed + 1;
    act();
    await until("the numbers are there", () => landed === want);
    await Bun.sleep(5);
    const intro = document.querySelector(".ac-intro")!.cloneNode(true);
    intro.querySelectorAll("[hidden]").forEach((n) => n.remove());
    return intro.textContent;
  };
  const press = (n: number) => (document.querySelector(`[data-days="${n}"]`) as unknown as HTMLButtonElement).click();
  return {
    first: await shown(() => new Function("window", "document", "fetch", script)({}, document, (url: string) => get(url).finally(() => void landed++))),
    days: (n: number) => shown(() => press(n)),
    /** Asks for a period whose read stays out until the returned function lets it land, or fail. */
    slow(n: number) {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      held = promise;
      press(n);
      return (fails: boolean) => shown(() => (fails ? reject(new TypeError("fetch failed")) : resolve()));
    },
    numbers: () => document.querySelector("#acBody")!.textContent,
    /** What stands right under the table of the marks. */
    reading: () => document.querySelectorAll(".ac-tables section")[1]!.querySelector("table + p")?.innerHTML ?? null,
    tiles: () => document.querySelectorAll(".s-tile").length,
    breakReads: () => void (broken = true),
  };
}
const CHECKED = { connector: "openai-compat", answerSources: { tools: [LIBRARY_TOOL] } };
const LOGGED = " Reading another person's answer is logged.";
const OFF = "The check is off now: no bot checks its answers against the wiki.";
const WAS_ON = `${OFF} The numbers below are from when it was on. “No wiki text to check against” usually means`;

test("no bot has the check: the page says that it is off, and speaks of numbers from before only while it shows some", async () => {
  await store(10, { marks: ["full"], ms: 1 });
  const page = await openedPage({ connector: "openai-compat" });
  expect(page.first).toBe(OFF + LOGGED);
  const month = await page.days(30);
  expect(month).toStartWith(WAS_ON);
  expect(month).toEndWith(LOGGED);
  expect(await page.days(7)).toBe(OFF + LOGGED);
  expect(await page.days(14)).toStartWith(WAS_ON);
  page.breakReads();
  expect(await page.days(30)).toBe(OFF + LOGGED);
});

test("a setting that is refused is no check, and on the pod the page says it in Norwegian", async () => {
  await store(1, { leftOut: "no_wiki_text", ms: 1 });
  const before = process.env.MUNINN_PROFILE;
  process.env.MUNINN_PROFILE = "nais";
  try {
    const { first, numbers } = await openedPage({ ...CHECKED, answerSources: { tools: [] } });
    expect(numbers()).toContain("Fant ingen kilde0");
    expect(first).toStartWith("Sjekken er av nå: ingen bot sjekker svarene sine mot wikien. Tallene under er fra da den var på. «Ingen wikitekst å sjekke mot» betyr som regel");
  } finally {
    if (before === undefined) delete process.env.MUNINN_PROFILE;
    else process.env.MUNINN_PROFILE = before;
  }
});

test("a bot with the check and no Telegram or Slack token: the check is on, as the chat has that bot too", async () => {
  const { first } = await openedPage(CHECKED);
  expect(first).toStartWith("Chat answers are checked against the wiki after they are shown. This page says how that goes. “No wiki text to check against” usually means");
});

test("one bot with the check beside one without it: the check is on", async () => {
  expect((await openedPage(CHECKED, { connector: "openai-compat" })).first).toStartWith("Chat answers are checked against the wiki");
});

test.each([
  ["answers, and has numbers where the newer has none", 30, 7, false],
  ["fails, and the newer has numbers", 7, 30, true],
])("the read of an older choice of period comes after the newer one's and %s: the page stays with the newer", async (_what, older, newer, fails) => {
  await store(10, { marks: ["full"], ms: 1 });
  const page = await openedPage({ connector: "openai-compat" });
  const land = page.slow(older);
  const says = await page.days(newer);
  const numbers = page.numbers();
  if (newer === 30) expect(says).toStartWith(WAS_ON);
  else expect(says).toBe(OFF + LOGGED);
  expect([await land(fails), page.numbers()]).toEqual([says, numbers]);
});
