/**
 * The turn that a question from a wiki's first page starts, and an ordinary
 * send beside it: which model is asked, whether what was said is read for
 * memories, who is asking under `MUNINN_AUTH=local`, and what the log holds.
 * `page-start-question-db.test.ts` has the route's answers and what it stores.
 *
 * Its own process: it mocks the embedding module.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { configure, reset } from "@logtape/logtape";
import { Hono, type MiddlewareHandler } from "hono";
import * as connector from "../ai/connector.ts";
import { retryClock } from "../ai/connectors/openai-compat-retry.ts";
import { createIntrospector } from "../auth/introspect.ts";
import { createAuthMiddleware, TOKEN_HEADER } from "../auth/middleware.ts";
import { resolveAuthConfig } from "../auth/mode.ts";
import { createZoneMiddleware } from "../auth/zone-middleware.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import { getDb } from "../db/client.ts";
import * as preferences from "../db/chat-preferences.ts";
import * as connectors from "../db/connectors.ts";
import { ensureUser } from "../db/users.ts";
import * as goals from "../goals/detector.ts";
import * as memories from "../memory/extractor.ts";
import { agentStatus } from "../observability/agent-status.ts";
import * as schedules from "../scheduler/detector.ts";
import { BOT, USER, bot, modelTurns, plainThread, setupChatPage, stored, until } from "../test/chat-page.ts";
import { SCANNED_NUMBER, SCANNER_FIXTURE } from "../test/input-scanner-fixture.ts";
import { createChatRoutes } from "./routes.ts";
import { chatState } from "./state.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();
const Q = "Where does the zeppelin land?";
/** Every line of the log, of every level. */
let lines: { level: string; text: string }[] = [];
const spies: { mockRestore(): void }[] = [];
const realSleep = retryClock.sleep;
/** The service of the model picked in the sidebar. */
let picked: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  picked = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "From the picked one." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }),
  });
  await configure({
    sinks: { all: (r) => void lines.push({ level: r.level, text: JSON.stringify([r.message, r.properties]) }) },
    loggers: [{ category: [], sinks: ["all"], lowestLevel: "trace" }],
  });
});
afterAll(async () => {
  void picked.stop(true);
  await reset();
});
beforeEach(() => {
  lines = [];
  retryClock.sleep = async () => {};
});
afterEach(() => {
  retryClock.sleep = realSleep;
  setSystemTime();
  for (const s of spies.splice(0)) s.mockRestore();
});

const SECRET = "a-sufficiently-long-secret";
const local = resolveAuthConfig({ MUNINN_AUTH: "local", MUNINN_LOCAL_TOKEN: SECRET, MUNINN_LOCAL_USER: USER, MUNINN_LOCAL_NAME: "Kari Nes", MUNINN_LOCAL_ROLE: "user", MUNINN_ADMIN_IDENTS: "A123456", MUNINN_ALLOWED_ORIGINS: "https://muninn.example" });
type Mode = "off" | "local" | "entra";
/** The chat routes behind what one mode mounts; an `entra` person is set by hand. */
function app(mode: Mode, { bots = [bot], name = "Kari Nes" }: { bots?: BotConfig[]; name?: string } = {}) {
  const config = {
    profile: "nais", claudeModel: "m", claudeTimeoutMs: 20_000, knowledgeApiUrl: "http://127.0.0.1:1",
    wikiAnswers: { wikis: new Set(), owner: null, scanner: SCANNER_FIXTURE, groups: new Map() },
  } as unknown as Config;
  const entra: MiddlewareHandler = async (c, next) => {
    c.set("identity", { userId: USER, displayName: name, navIdent: null, oid: "o", provider: "entra", expiresAt: null });
    c.set("role", "user");
    await next();
  };
  const a = new Hono();
  if (mode === "local") a.use("*", createAuthMiddleware(local, createIntrospector(local)), createZoneMiddleware(local, { wikiReadSlice: true }));
  if (mode === "entra") a.use("*", entra);
  return a.route("/chat", createChatRoutes(bots, config, {}));
}
const post = (a: Hono, path: string, body: object, headers: Record<string, string> = { [TOKEN_HEADER]: SECRET }) =>
  a.request(`/chat/${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
/** The two ways in; each answers with the thread its turn runs in. */
const WAYS = {
  "the question from a wiki's first page": async (a: Hono, body: object = {}) => {
    const res = await post(a, "questions", { bot: BOT, text: Q, ...body });
    expect(res.status).toBe(202);
    return ((await res.json()) as { threadId: string }).threadId;
  },
  "the ordinary send": async (a: Hono, body: object = {}) => {
    const { id: threadId } = await plainThread();
    const id = await chatState.botConversationId(USER, BOT);
    expect((await post(a, `conversations/${id}/messages`, { text: Q, threadId, ...body })).status).toBe(202);
    return threadId;
  },
};
const ways = Object.entries(WAYS);
const answers = async (threadId: string) => (await getDb()`SELECT content FROM messages WHERE thread_id = ${threadId} AND role = 'assistant' ORDER BY created_at`).map((r) => r.content as string);
const answered = (threadId: string, n = 1) => until("the answer is stored", async () => (await stored(threadId, "assistant")) === n);
/** Kari, known to the bot, as somebody who has been in the chat before. */
beforeEach(async () => {
  await plainThread("main");
  await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER });
});
const answerFromBot = async (threadId: string) => {
  await until("the bot's own model is asked", () => modelTurns.length === 1);
  modelTurns[0]!.say("From the bot's own.");
  modelTurns[0]!.end();
  await answered(threadId);
};

describe("which model is asked", () => {
  const pick = async () => {
    const [row] = await getDb()`INSERT INTO connectors (name, connector_type, base_url) VALUES ('picked', 'openai-compat', ${`http://127.0.0.1:${picked.port}/v1`}) RETURNING id`;
    await preferences.setPreferredConnector(USER, BOT, row!.id);
    return row!.id as string;
  };

  test("the one picked for the conversation, for the question and for the next message in it", async () => {
    await pick();
    const threadId = await WAYS["the question from a wiki's first page"](app("entra"));
    await answered(threadId);
    const conv = await chatState.botConversationId(USER, BOT);
    expect((await post(app("entra"), `conversations/${conv}/messages`, { text: "And then?", threadId })).status).toBe(202);
    await answered(threadId, 2);
    expect([await answers(threadId), modelTurns.length]).toEqual([["From the picked one.", "From the picked one."], 0]);
  });

  test("the bot's own when the picked one cannot run on the shared instance", async () => {
    const id = await pick();
    await getDb()`UPDATE connectors SET connector_type = 'claude-cli' WHERE id = ${id}`;
    const profile = process.env.MUNINN_PROFILE;
    process.env.MUNINN_PROFILE = "nais";
    try {
      const threadId = await WAYS["the question from a wiki's first page"](app("entra"));
      await answerFromBot(threadId);
      expect(await answers(threadId)).toEqual(["From the bot's own."]);
    } finally {
      if (profile === undefined) delete process.env.MUNINN_PROFILE;
      else process.env.MUNINN_PROFILE = profile;
    }
  });

  test("the picked one when the bot's own cannot run, for the question and for the next message", async () => {
    await pick();
    const profile = process.env.MUNINN_PROFILE;
    process.env.MUNINN_PROFILE = "nais";
    try {
      const a = app("entra", { bots: [{ ...bot, connector: "claude-cli" }] });
      const threadId = await WAYS["the question from a wiki's first page"](a);
      await answered(threadId);
      expect((await post(a, `conversations/${await chatState.botConversationId(USER, BOT)}/messages`, { text: "And then?", threadId })).status).toBe(202);
      await answered(threadId, 2);
      expect(await answers(threadId)).toEqual(["From the picked one.", "From the picked one."]);
    } finally {
      if (profile === undefined) delete process.env.MUNINN_PROFILE;
      else process.env.MUNINN_PROFILE = profile;
    }
  });

  test("the bot's own when the picked one cannot be read, and the log says so", async () => {
    await pick();
    spies.push(spyOn(connectors, "getConnector").mockRejectedValue(new Error("no such table")));
    const threadId = await WAYS["the question from a wiki's first page"](app("entra"));
    await answerFromBot(threadId);
    expect(await answers(threadId)).toEqual(["From the bot's own."]);
    expect(lines.filter((l) => l.level === "warning" && l.text.includes("no such table"))).toHaveLength(1);
  });

  test.each<[sent: unknown, used: string]>([["claude-cli", "claude-cli"], ["copilot-sdk", "copilot-sdk"], ["claude-sdk", "openai-compat"], [undefined, "openai-compat"]])(
    "an ordinary send that names %j goes to %s", async (sent, used) => {
      const seen: (string | undefined)[] = [];
      spies.push(spyOn(connector, "resolveConnector").mockImplementation((b) => (seen.push(b.connector), async () => { throw new Error("asked"); })));
      await WAYS["the ordinary send"](app("entra"), { connector: sent });
      await until("a model is asked", () => seen.length > 0);
      expect(seen).toEqual([used]);
    },
  );
});

test.each(ways)("the run of %s names the question, as the answer does", async (_way, send) => {
  const threadId = await send(app("entra"));
  await until("the bot's own model is asked", () => modelTurns.length === 1);
  const [asked] = await getDb()`SELECT id FROM messages WHERE thread_id = ${threadId} AND role = 'user'`;
  expect(agentStatus.getProgress(USER)!.turnId).toBe(asked!.id);
  await answerFromBot(threadId);
  const said = chatState.getConversations().flatMap((c) => c.messages).filter((m) => m.sender === "bot" && m.threadId === threadId);
  expect(said.map((m) => m.turnId)).toEqual([asked!.id]);
});

describe("whether what was said is read for memories, goals and tasks", () => {
  for (const [way, send] of ways) {
    test.each<[mode: Mode, asked: boolean | undefined, read: number]>([
      ["entra", undefined, 0], ["entra", false, 0], ["local", undefined, 1], ["off", undefined, 1],
    ])(`${way}, %s, skipExtractions %j: read %d time(s)`, async (mode, skipExtractions, read) => {
      const readings = [
        spyOn(memories, "extractMemoryAsync").mockImplementation(() => {}),
        spyOn(goals, "extractGoalAsync").mockImplementation(() => {}),
        spyOn(schedules, "extractScheduleAsync").mockImplementation(() => {}),
      ];
      spies.push(...readings);
      // With no login the bot's own user asks: one it has a row for.
      await ensureUser({ id: USER, username: "Kari", platform: "web" });
      await answerFromBot(await send(app(mode), { skipExtractions }));
      await until("the turn is over", () => chatState.getConversations().every((c) => Object.keys(c.threadStatus ?? {}).length === 0));
      expect(readings.map((r) => r.mock.calls.length)).toEqual([read, read, read]);
    });
  }
});

test("MUNINN_AUTH=local: nothing without the token, and with it the question is the pinned person's, whoever the body names", async () => {
  const a = app("local");
  const rows = async () => [...(await getDb()`SELECT user_id, thread_id FROM messages WHERE role = 'user'`)].map((r) => ({ ...r }));
  expect((await post(a, "questions", { bot: BOT, text: Q }, {})).status).toBe(401);
  expect([await rows(), await getDb()`SELECT 1 FROM threads WHERE name <> 'main'`]).toEqual([[], []] as never);
  const res = await post(a, "questions", { bot: BOT, text: Q, userId: "per" });
  const body = (await res.json()) as { threadId: string };
  // Somebody is logged in, so the page's link needs no name.
  expect([res.status, Object.keys(body)]).toEqual([202, ["threadId"]]);
  expect(await rows()).toEqual([{ user_id: USER, thread_id: body.threadId }]);
  await answerFromBot(body.threadId);
});

test("somebody whose login has no name is called by their id", async () => {
  await chatState.clear();
  await answerFromBot(await WAYS["the question from a wiki's first page"](app("entra", { name: "" })));
  expect(chatState.getConversations().map((c) => [c.userId, c.username])).toEqual([[USER, USER]]);
});

test("the conversation is named by the server's own clock when the question comes, whatever the request says", async () => {
  const { TZ } = process.env;
  // `bun test` runs in UTC, where the server's own clock and the world's are one.
  process.env.TZ = "Europe/Oslo";
  let threadId: string;
  try {
    // Not today's date, and one digit in each place that has two.
    setSystemTime(new Date(2027, 4, 7, 8, 9, 30));
    threadId = await WAYS["the question from a wiki's first page"](app("entra"), { name: Q, at: "2020-01-01T00:00:00Z", time: 0 });
  } finally {
    setSystemTime();
    process.env.TZ = TZ ?? "UTC";
  }
  const [row] = await getDb()`SELECT name FROM threads WHERE id = ${threadId}`;
  expect(row!.name).toMatch(/^08:09, 7 may · from the wiki [a-z]{5}$/);
  await answerFromBot(threadId);
});

describe("on the shared instance the log", () => {
  /** The lines with a word of the question, as their level and how they begin. */
  const told = () => lines.filter((l) => /zeppelin|land\?/i.test(l.text)).map((l) => `${l.level}: ${l.text.slice(0, 16)}`);
  /** Below what the pod writes (`src/core/message-processor.ts`). */
  const PREVIEW = 'debug: [["Message from ';

  test("has no word of a question that is answered, above the level the pod writes", async () => {
    await answerFromBot(await WAYS["the question from a wiki's first page"](app("entra")));
    expect(told()).toEqual([PREVIEW]);
  });

  test("has none of one that is refused, at any level", async () => {
    const a = app("entra");
    const refused = [{ text: `${Q} ${SCANNED_NUMBER}` }, { text: Q.repeat(1000) }, { bot: "nobody" }, { text: { zeppelin: 1 } }];
    const statuses: number[] = [];
    for (const body of refused) statuses.push((await post(a, "questions", { bot: BOT, text: Q, ...body })).status);
    expect(statuses).toEqual([422, 413, 404, 400]);
    expect(told()).toEqual([]);
  });

  test("has none of one whose model fails", async () => {
    const broken = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("no such model", { status: 400 }) });
    try {
      const threadId = await WAYS["the question from a wiki's first page"](app("entra", { bots: [{ ...bot, baseUrl: `http://127.0.0.1:${broken.port}/v1` }] }));
      await until("the failure is stored", async () => (await getDb()`SELECT 1 FROM messages WHERE thread_id = ${threadId} AND source LIKE 'failure:%'`).length === 1);
    } finally {
      void broken.stop(true);
    }
    expect(lines.filter((l) => l.level === "error" && l.text.includes("no such model"))).not.toEqual([]);
    expect(told()).toEqual([PREVIEW]);
  });
});
