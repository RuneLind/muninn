/**
 * `POST /chat/questions`, which starts the conversation for a question from a
 * wiki's first page, against the real database, pipeline and chat page
 * (`src/test/chat-page.ts`), and the example buttons of an empty chat.
 *
 * Its own process: it mocks the embedding module.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { configure, reset } from "@logtape/logtape";
import { Hono } from "hono";
import { createOriginMiddleware } from "../auth/origin.ts";
import type { AuthRole } from "../auth/role.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import { retryClock } from "../ai/connectors/openai-compat-retry.ts";
import { failureSentence } from "../ai/failure-text.ts";
import { getDb } from "../db/client.ts";
import * as preferences from "../db/chat-preferences.ts";
import * as messagesDb from "../db/messages.ts";
import { getUsersSummary } from "../db/stats.ts";
import * as threadsDb from "../db/threads.ts";
import { ensureUser } from "../db/users.ts";
import { agentStatus } from "../observability/agent-status.ts";
import { BOT, USER, bot, holdInserts, modelTurns, openPage, openThread, plainThread, setupChatPage, sleep, until, wikiThread, type PageOptions } from "../test/chat-page.ts";
import { SCANNED_NUMBER, SCANNER_FIXTURE } from "../test/input-scanner-fixture.ts";
import { createChatRoutes } from "./routes.ts";
import { chatState } from "./state.ts";
import { startExamplesScript, startThreadName } from "./views/components/start-question.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();
const EXAMPLES = ["When is a book lost?", "What does the van bring?"];
const Q = "Where does the zeppelin land?";
const PORT = 3010;
let logged = "";
const realSleep = retryClock.sleep;
beforeAll(() => configure({
  sinks: { memory: (r) => void (logged += JSON.stringify([r.message, r.properties])) },
  loggers: [{ category: "muninn", sinks: ["memory"], lowestLevel: "info" }, { category: ["logtape", "meta"], sinks: [] }],
}));
afterAll(() => reset());
beforeEach(() => {
  logged = "";
  retryClock.sleep = async () => {};
  bot.startPage = { wiki: "library", folders: ["concepts"], heading: "Ask", examples: EXAMPLES };
});
afterEach(() => {
  retryClock.sleep = realSleep;
  bot.startPage = undefined;
  bot.welcome = undefined;
});

interface Who { role?: AuthRole | null; bots?: BotConfig[]; origin?: "authenticating" | "off" }
/** The chat routes as one instance has them: `role: null` is `MUNINN_AUTH=off`. */
function app({ role = "user", bots = [bot], origin }: Who = {}) {
  const config = {
    profile: "nais", claudeModel: "m", claudeTimeoutMs: 20_000, knowledgeApiUrl: "http://127.0.0.1:1",
    wikiAnswers: { wikis: new Set(), owner: null, scanner: SCANNER_FIXTURE, groups: new Map() },
  } as unknown as Config;
  const a = new Hono();
  if (origin) a.use("*", createOriginMiddleware([], PORT, origin));
  a.use("*", async (c, next) => {
    if (role) {
      c.set("identity", { userId: USER, displayName: "Kari Nes", navIdent: null, oid: null, provider: "entra", expiresAt: null });
      c.set("role", role);
    }
    await next();
  });
  return a.route("/chat", createChatRoutes(bots, config, {}));
}
const post = (a: Hono, body: unknown, headers: Record<string, string> = {}, path = "/chat/questions") =>
  a.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const ask = async (a: Hono, body: object = {}) => {
  const res = await post(a, { bot: BOT, text: Q, ...body });
  expect(res.status).toBe(202);
  return (await res.json()) as { threadId: string; userId?: string };
};
/** Waits for the turns of a test: one that asks the model later lands among the next test's. */
const reached = (n: number) => until(`${n} turns have asked the model`, () => modelTurns.length === n);
const asked = async () => [...(await getDb()`SELECT user_id, thread_id, content FROM messages WHERE role = 'user' ORDER BY created_at`)].map((r) => ({ ...r }));
const threadRows = () => getDb()`SELECT id, user_id, name, description, connector_id FROM threads ORDER BY created_at`;
/** A person the chat lists for the bot; `minutes` ago is when they were last here. */
const person = async (id: string, username: string, minutes = 0, botName = BOT) => {
  await ensureUser({ id, username, platform: "web" });
  await threadsDb.ensureDefaultThread(id, botName);
  await getDb()`UPDATE users SET last_seen_at = now() - ${minutes} * interval '1 minute' WHERE id = ${id}`;
};
/** Every table with a row in it, and what the process holds. */
const kept = async () => {
  const tables = await getDb()<{ t: string }[]>`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`;
  const counts = await Promise.all(tables.map(async ({ t }) => `${t} ${(await getDb()`SELECT count(*)::int AS n FROM ${getDb()(t)}`)[0]!.n}`));
  return [...counts, `conversations ${chatState.getConversations().length}`, `model turns ${modelTurns.length}`];
};

test.each<[string, number, string | undefined, unknown, Who]>([
  ["an unknown bot", 404, "no_bot", { bot: "nobody", text: Q }, {}],
  ["no text", 400, undefined, { bot: BOT }, {}],
  ["a blank text", 400, undefined, { bot: BOT, text: " \n " }, {}],
  ["a text that is none", 400, undefined, { bot: BOT, text: { a: 1 } }, {}],
  ["a body that is no JSON", 400, undefined, `{"bot": "${BOT}", ${Q}`, {}],
  ["a number the scanner stops", 422, "scanner_refused", { bot: BOT, text: `${Q} ${SCANNED_NUMBER}` }, {}],
  ["no login, and a bot with no user", 409, "no_user", { bot: BOT, text: Q, userId: USER }, { role: null }],
])("%s: %d, and nothing is written", async (_, status, code, body, who) => {
  const before = await kept();
  const res = await post(app(who), body);
  expect([res.status, ((await res.json()) as { code?: string }).code]).toEqual([status, code]);
  await sleep(50);
  expect(await kept()).toEqual(before);
  expect(logged).not.toContain("zeppelin");
});

test("the server's own refusal is its Norwegian sentence", async () => {
  const { error } = (await (await post(app(), { bot: BOT, text: SCANNED_NUMBER })).json()) as { error: string };
  expect(error).toContain("Teksten ble stoppet, og ingenting er lagret eller sendt.");
});

test.each<[AuthRole]>([["user"], ["admin"]])("with a login as %s, another person in the body changes nothing; a new conversation, whose row holds no word of the question", async (role) => {
  const [connector] = await getDb()`INSERT INTO connectors (name, connector_type) VALUES ('picked', 'openai-compat') RETURNING id`;
  await preferences.setPreferredConnector(USER, BOT, connector!.id);
  await person("per", "Per");
  const made = await ask(app({ role }), { userId: "per", username: "Per", name: "x", description: Q });
  const rows = (await threadRows()).filter((r) => r.name !== "main");
  expect(await asked()).toEqual([{ user_id: USER, thread_id: made.threadId, content: Q }]);
  expect(made).toEqual({ threadId: rows[0]!.id });
  expect(rows).toMatchObject([{ user_id: USER, description: null, connector_id: connector!.id }]);
  expect(rows[0]!.name).toMatch(/^\d\d[.:]\d\d, \d{1,2}\.? [a-z]{3} · (from the wiki|fra wikien) [a-z]{5}$/);
  expect(chatState.getConversations().map((c) => [c.userId, c.username])).toEqual([[USER, "Kari Nes"]]);
  expect(logged).not.toMatch(/zeppelin|land\?/);
  await reached(1);
});

/** Kari was here last, so she is the first in the chat's list; Ola is another bot's. */
const LISTED = [["per", "Per", 5], [USER, "Kari", 0]] as const;
// The route does not follow the page yet where the choice is not in the list: there the page opens as the default user.
test.each<[string, choice: unknown, standard: string | null, listed: readonly (typeof LISTED)[number][], who: string, page?: string]>([
  ["the browser's choice", "per", USER, LISTED, "per"],
  ["a choice that is nobody", "nobody", "per", LISTED, USER, "per"],
  ["a choice of another bot", "ola", "per", LISTED, USER, "per"],
  ["no choice", undefined, "per", LISTED, "per"],
  ["no choice, and a default of another bot", undefined, "ola", LISTED, USER],
  ["no choice and no default, two users", undefined, null, LISTED, USER],
  ["no choice and no default, one user", undefined, null, [LISTED[0]], "per"],
])("with auth off, %s: whose the question is, and whom the chat page opens as", async (_, choice, standard, listed, who, opens = who) => {
  await person("ola", "Ola", 0, "another");
  for (const [id, name, minutes] of listed) await person(id, name, minutes);
  if (standard) await preferences.setBotDefaultUser(BOT, standard);
  const storage: Record<string, string> = typeof choice === "string" ? { [`muninn-chat-user-${BOT}`]: choice } : {};
  const users = await getUsersSummary(BOT);
  const page = await openPage({ storage, answer: (call) => (call.url.startsWith("/api/users") ? Response.json({ users }) : undefined) });
  await until("the page has a user", () => page.all("#userSelector option").length === listed.length);
  const { threadId, userId } = await ask(app({ role: null }), { userId: choice });
  expect([userId, (page.$("#userSelector") as HTMLSelectElement).value]).toEqual([who, opens]);
  expect(await asked()).toEqual([{ user_id: who, thread_id: threadId, content: Q }]);
  expect(chatState.getConversations().find((c) => c.userId === who)?.username).toBe(who === USER ? "Kari" : "Per");
  await reached(1);
});

test("the answer waits for the question's row; the ordinary send does not", async () => {
  const { id: mine } = await plainThread();
  const release = await holdInserts();
  let answered = false;
  const sent = Promise.resolve(post(app(), { bot: BOT, text: Q })).finally(() => (answered = true));
  await until("the turn is started", () => chatState.getConversations()[0]?.messages.length === 1);
  const conv = chatState.getConversations()[0]!;
  expect((await post(app(), { text: "Hello", threadId: mine }, {}, `/chat/conversations/${conv.id}/messages`)).status).toBe(202);
  await sleep(50);
  expect([answered, await asked()]).toEqual([false, []]);
  await release();
  const res = await sent;
  const { threadId } = (await res.json()) as { threadId: string };
  expect([res.status, (await asked()).filter((r) => r.thread_id === threadId).map((r) => r.content)]).toEqual([202, [Q]]);
  await reached(2);
});

const boom = () => { throw new Error("broken"); };
test.each<[string, stop: () => { mockRestore(): void }, off: boolean]>([
  ["the row cannot be written", () => {
    const save = messagesDb.saveMessage;
    return spyOn(messagesDb, "saveMessage").mockImplementation(async (m) => (m.role === "user" ? boom() : save(m)));
  }, false],
  ["the turn throws before the write", () => spyOn(agentStatus, "startRequest").mockImplementation(boom), false],
  ["the conversation cannot be made", () => spyOn(threadsDb, "createThread").mockImplementation(async () => boom()), false],
  ["the live conversation cannot be made", () => spyOn(chatState, "findOrCreateBotConversation").mockImplementation(async () => boom()), false],
  ["the person cannot be read", () => spyOn(preferences, "getBotDefaultUser").mockImplementation(async () => boom()), true],
])("%s: the answer is that it was not sent, the log says why, and no conversation is left", async (_, stop, off) => {
  await person(USER, "Kari Nes");
  const before = await threadRows();
  const stopped = stop();
  let res: Response | undefined;
  try {
    res = await Promise.race([post(app({ role: off ? null : "user" }), { bot: BOT, text: Q }), sleep(3000).then(() => undefined)]);
    await sleep(50);
  } finally {
    stopped.mockRestore();
  }
  expect([res?.status, await res?.json()]).toEqual([503, { error: "The question was not sent.", code: "not_sent" }]);
  expect(await threadRows()).toEqual(before);
  expect((await getDb()`SELECT count(*)::int AS n FROM messages`)[0]!.n).toBe(0);
  expect(chatState.getConversations().flatMap((c) => [...c.messages, ...Object.keys(c.threadStatus ?? {})])).toEqual([]);
  expect([modelTurns.length, logged.includes("broken"), logged.includes("was not sent"), /zeppelin|land\?/.test(logged)]).toEqual([0, true, true, false]);
});

test("a conversation that cannot be deleted again: still an answer, and nothing of it is live", async () => {
  const save = spyOn(messagesDb, "saveMessage").mockImplementation(async () => boom());
  const remove = spyOn(threadsDb, "deleteThreadById").mockImplementation(async () => { throw new Error("no delete"); });
  try {
    expect((await post(app(), { bot: BOT, text: Q })).status).toBe(503);
  } finally {
    save.mockRestore();
    remove.mockRestore();
  }
  expect(chatState.getConversations().flatMap((c) => c.messages)).toEqual([]);
  expect(logged).toContain("no delete");
});

test("the write and the delete both fail for a while: the conversation that is left can be used afterwards", async () => {
  const sql = getDb();
  await sql`CREATE FUNCTION database_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'database fault'; END $$`;
  try {
    await sql`CREATE TRIGGER fault BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION database_fault()`;
    await sql`CREATE TRIGGER fault BEFORE DELETE ON threads FOR EACH ROW EXECUTE FUNCTION database_fault()`;
    expect((await post(app(), { bot: BOT, text: Q })).status).toBe(503);
  } finally {
    await sql`DROP FUNCTION database_fault() CASCADE`;
  }
  const conv = chatState.getConversations()[0]!;
  expect([conv.messages, Object.keys(conv.threadStatus ?? {}), Object.keys(conv.turnText ?? {})]).toEqual([[], [], []]);
  const [left] = (await threadRows()).filter((r) => r.name !== "main");
  const page = await openThread(left!.id);
  expect((await post(app(), { text: "Hello again", threadId: left!.id }, {}, `/chat/conversations/${conv.id}/messages`)).status).toBe(202);
  await reached(1);
  modelTurns[0]!.say("Hello to you.");
  modelTurns[0]!.end();
  await until("the answer is stored", async () => (await getDb()`SELECT 1 FROM messages WHERE role = 'assistant'`).length === 1);
  await sleep(60);
  expect(page.bubbles()).toEqual(["Hello again", "Hello to you."]);
  expect((await openThread(left!.id)).bubbles()).toEqual(["Hello again", "Hello to you."]);
  expect((await threadsDb.deleteThreadById(left!.id))?.id).toBe(left!.id);
});

test("the conversation is deleted before the question has its row: not sent, and nothing comes back", async () => {
  const release = await holdInserts();
  const sent = post(app(), { bot: BOT, text: Q });
  await until("the turn is started", () => chatState.getConversations()[0]?.messages.length === 1);
  await threadsDb.deleteThreadById((await threadRows())[0]!.id);
  await release();
  expect((await sent).status).toBe(503);
  expect([await threadRows(), await asked(), chatState.getConversations()[0]!.messages]).toEqual([[], [], []]);
});

test("a model choice that cannot be read: the question goes to the bot's own model, and the log says so", async () => {
  const read = spyOn(preferences, "getChatPreferences").mockRejectedValue(new Error("no such table"));
  try {
    await ask(app());
  } finally {
    read.mockRestore();
  }
  await reached(1);
  expect(await threadRows()).toMatchObject([{ connector_id: null }]);
  expect(logged).toContain("no such table");
  expect(logged).not.toContain("zeppelin");
});

test("the same question ten times at once: ten conversations and ten turns", async () => {
  const a = app();
  const made = await Promise.all(Array.from({ length: 10 }, () => ask(a)));
  await until("all are stored and asked", async () => (await asked()).length === 10 && modelTurns.length === 10);
  expect(new Set(made.map((m) => m.threadId)).size).toBe(10);
  expect((await asked()).map((r) => r.thread_id).sort()).toEqual(made.map((m) => m.threadId).sort());
  expect(await threadRows()).toHaveLength(10);
});

test("a model that is down: the conversation says so, and the log has no word of the question", async () => {
  const { threadId } = await ask(app({ bots: [{ ...bot, baseUrl: "http://127.0.0.1:1/v1" }] }));
  await until("the failure is stored", async () => (await getDb()`SELECT 1 FROM messages WHERE thread_id = ${threadId} AND source LIKE 'failure:%'`).length === 1);
  expect(await asked()).toMatchObject([{ content: Q }]);
  expect(logged).toContain("Error");
  expect(logged).not.toContain("zeppelin");
});

test("a turn that cannot start: an ordinary message's thread says so, and a question was not sent", async () => {
  // Read by the processor before it takes the question.
  const broken = Object.defineProperty({ ...bot }, "excludedTools", { get: boom });
  const a = app({ bots: [broken] });
  const text = "<!-- research:jira --> zeppelin";
  expect((await post(a, { bot: BOT, text })).status).toBe(503);
  const conv = chatState.getConversations()[0]!;
  expect([await threadRows(), conv.messages]).toEqual([[], []]);
  const { id: threadId } = await plainThread();
  expect((await post(a, { text, threadId }, {}, `/chat/conversations/${conv.id}/messages`)).status).toBe(202);
  await until("it is told", () => conv.messages.length === 1);
  expect(conv.messages).toMatchObject([{ sender: "bot", text: failureSentence("other", "nais"), failure: true, unstored: true, threadId }]);
  expect(logged).not.toContain("zeppelin");
});

test.each(["authenticating", "off"] as const)("a page on another site cannot ask (%s)", async (origin) => {
  await person(USER, "Kari");
  const a = app({ origin, role: origin === "off" ? null : "user" });
  const before = await kept();
  const evil: Record<string, string>[] = [{ origin: "https://evil.example" }, { origin: "https://evil.example", "content-type": "text/plain" }, { "sec-fetch-site": "cross-site" }];
  for (const headers of evil) {
    expect((await post(a, { bot: BOT, text: Q }, headers)).status).toBe(403);
  }
  expect(await kept()).toEqual(before);
  expect((await post(a, { bot: BOT, text: Q }, { origin: `http://localhost:${PORT}` })).status).toBe(202);
  await reached(1);
});

test("the chat opened in the middle of the answer shows the question and the rest of it; a reload sends nothing", async () => {
  await plainThread("main");
  const { threadId } = await ask(app());
  await reached(1);
  modelTurns[0]!.say("It lands ");
  const page = await openThread(threadId);
  expect(page.bubbles()[0]).toBe(Q);
  modelTurns[0]!.say("on the roof.");
  modelTurns[0]!.end();
  await until("the whole answer is there", () => page.bubbles().at(-1) === "It lands on the roof.");
  page.close();
  const again = await openThread(threadId);
  expect(again.bubbles()).toEqual([Q, "It lands on the roof."]);
  expect(again.calls.filter((c) => c.method === "POST" && c.url !== "/chat/conversations")).toEqual([]);
  expect(await asked()).toHaveLength(1);
});

/** The page once its first thread is open and nothing more is under way. */
const settled = async (opts: PageOptions = {}) => {
  await plainThread("main");
  const page = await openPage(opts);
  await until("a thread is open", () => !page.box().disabled && page.landed > 0);
  await sleep(60);
  return page;
};

test("an empty chat shows the examples under the welcome; a press fills the box and sends nothing", async () => {
  bot.welcome = "Hello from the library.";
  const page = await settled();
  const [first, second] = page.all(".chat-welcome .chat-examples button") as [HTMLElement, HTMLElement];
  expect([first.textContent, second.textContent]).toEqual(EXAMPLES);
  expect(page.$(".chat-welcome")!.textContent).toStartWith("Hello from the library.");
  let told = 0;
  page.box().addEventListener("input", () => told++);
  const press = (button: HTMLElement, text: string) => {
    page.box().value = text;
    page.$("#chatSend")!.focus();
    told = 0;
    button.click();
    // The page's own work on a typed text (its draft, the box's height) hangs on this event.
    expect(told).toBe(page.box().value === text ? 0 : 1);
    expect(page.$("#chatInput:focus") !== null).toBe(true);
    return page.box().value;
  };
  const [lost, van] = EXAMPLES as [string, string];
  expect(press(first, "")).toBe(lost);
  expect(press(second, lost)).toBe(van);
  expect(press(first, "My own words")).toBe(`My own words\n${lost}`);
  // Its words already stand there: only the focus moves.
  for (const text of [`${lost} `, `My own words\n${lost} `, `And: ${lost} I wonder`]) expect(press(first, text)).toBe(text);
  expect(press(second, `My own words\n${lost}`)).toBe(`My own words\n${lost}\n${van}`);
  expect(page.calls.filter((c) => c.url.endsWith("/messages") && c.method === "POST")).toEqual([]);
});

test("examples without a welcome show, and neither shows nothing", async () => {
  const page = await settled();
  expect(page.all(".chat-welcome button")).toHaveLength(2);
  expect(page.$(".chat-examples span")!.textContent).toBe("Try:");
  bot.startPage = undefined;
  expect((await settled()).all(".chat-welcome")).toHaveLength(0);
});

test.each<["nb" | "en", string]>([["nb", "Prøv:"], ["en", "Try:"]])("the word before the examples on a page in %s is «%s»", (lang, word) => {
  expect(startExamplesScript(lang)).toContain(`label.textContent = "${word}"`);
});

test("an empty wiki or peer conversation has no welcome and no examples; an ordinary one beside it has", async () => {
  bot.welcome = "Hello from the library.";
  const wiki = await wikiThread();
  const peer = await plainThread("peer:olga");
  const plain = await plainThread("fees");
  for (const [id, shown] of [[plain.id, 1], [wiki.id, 0], [peer.id, 0]] as const) {
    const page = await openThread(id);
    expect([id, page.all(".chat-welcome").length, page.all(".chat-examples").length]).toEqual([id, shown, shown]);
    page.close();
  }
});

test("the name in both languages, and the whole of it on hover in the list", async () => {
  const at = new Date(2026, 11, 25, 8, 14);
  const random = new Uint8Array([0, 1, 2, 3, 255]);
  expect(startThreadName(at, "nb", random)).toBe("08.14, 25. des · fra wikien bcdfm");
  expect(startThreadName(at, "en", random)).toBe("08:14, 25 dec · from the wiki bcdfm");
  await plainThread('late "fees" & loans');
  const page = await openPage();
  await until("it is listed", () => page.all(".thread-item-name").length === 1);
  expect(page.$(".thread-item-name")!.title).toBe('late "fees" & loans');
});
