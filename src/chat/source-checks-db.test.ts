/**
 * The check of a chat answer against the wiki, from the turn to the marks on
 * the page: the real pipeline, tool server, check, routes, page and database.
 * Only the model service is a stand-in.
 *
 * Its own process: it mocks the embedding module.
 */
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { runTrackedExtraction, waitForPendingExtractions } from "../ai/extraction-tracker.ts";
import { disconnectAll } from "../ai/mcp-tool-caller.ts";
import type { Identity } from "../auth/introspect.ts";
import { __setAuthPolicyForTest } from "../auth/policy.ts";
import { sourceCheckQueue, startSourceCheck, type SourceCheckUpdate } from "../core/source-check.ts";
import * as checksDb from "../db/answer-source-checks.ts";
import { cleanupOldMessages } from "../db/chat-text-retention.ts";
import { getDb } from "../db/client.ts";
import * as messagesDb from "../db/messages.ts";
import { createConnector } from "../db/connectors.ts";
import { setBotDefaultUser } from "../db/chat-preferences.ts";
import { birthDevRun, insertHandoff, updateDevRun } from "../db/dev-runs.ts";
import { createThread, getOrCreatePeerThread, updateThreadConnector } from "../db/threads.ts";
import { ensureUser } from "../db/users.ts";
import { renderAnswerChecksPage } from "../dashboard/views/answer-checks-page.ts";
import { shortRunId } from "../hivemind/mcp-server.ts";
import { HivemindRouter } from "../hivemind/router.ts";
import { ANSWERS } from "../test/bot-answers.ts";
import { BOT, bot, conversation, cutOff, openPage, openThread, plainThread, setupChatPage, sleep, until, USER, type Page } from "../test/chat-page.ts";
import { startSourceModel, type ModelRequest, type SourceModel } from "../test/fake-source-model.ts";
import { LIBRARY, LIBRARY_TOOL, LOANS, LOANS_MARKS, pageLink, ROOMS, ROOMS_MARKS, writeLibrary } from "../test/library-wiki.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { formatAnswerHtml, SOURCE_SLOT_HTML } from "../web/answer-html.ts";
import { __setModelWikiRootsForTest, __setReadonlyWikiRootsForTest } from "../wiki/readonly.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../wiki/registry-memo.ts";
import { __resetWikiCacheForTest } from "../wiki/store.ts";
import { processChatMessage } from "./processor.ts";
import { ChatState, chatState, type ChatEvent } from "./state.ts";
import { sourceCheckTexts } from "./views/components/source-checks.ts";
import { chatWebSocket, wsDataFor } from "./ws.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

const SETTING = { tools: [LIBRARY_TOOL] };
let model: SourceModel;
let root = "";
/** Everything the chat state sends, in order. */
let events: ChatEvent[] = [];
let unsubscribe = () => {};

setupChatPage(async () => {
  root = testTempDirSync(path.join(tmpdir(), "muninn-source-checks-"));
  const { wiki, botDir } = writeLibrary(root, BOT);
  writeFileSync(path.join(wiki, "concepts/Desk.html"), "<title>The desk</title>\n<p>The desk is open until five.</p>\n");
  writeFileSync(path.join(wiki, "concepts/Long.md"), `The desk is open until five. ${"All are welcome. ".repeat(1_200)}`);
  __setWikiRegistryForTest([{ name: LIBRARY, root: wiki, source: "extra" }]);
  // As on the pod: read-only, and open to the bot's own model only.
  __setReadonlyWikiRootsForTest([wiki]);
  __setModelWikiRootsForTest([wiki]);
  model = await startSourceModel();
  return { dir: botDir, baseUrl: model.baseUrl, model: "own-model", toolsDisabled: false, answerSources: SETTING };
});
beforeAll(() => void (unsubscribe = chatState.subscribe((e) => void events.push(e))));
beforeEach(() => {
  Object.assign(model, { requests: [], rules: [LOANS, ROOMS], gate: null, fail: null });
  bot.answerSources = SETTING;
  bot.hivemind = undefined;
  events = [];
});
/** Ends what `hold` holds. */
let letGo = () => {};
// A check of one test must not write into the tables of the next.
afterEach(async () => {
  letGo();
  await sourceCheckQueue.waitForPending(10_000);
  __setModelWikiRootsForTest([path.join(root, LIBRARY)]);
});
afterAll(async () => {
  unsubscribe();
  await disconnectAll();
  model.stop();
  __setReadonlyWikiRootsForTest();
  __setModelWikiRootsForTest();
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
  rmSync(root, { recursive: true, force: true });
});

const app = async (identity?: Identity) => {
  const { createChatRoutes } = await import("./routes.ts");
  const a = new Hono();
  if (identity) a.use("*", async (c, next) => {
    c.set("identity", identity);
    c.set("role", "user");
    await next();
  });
  return a.route("/chat", createChatRoutes([bot], { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000 } as never, {}));
};
async function ask(text: string, threadId: string, extra: object = {}): Promise<void> {
  const conv = await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER, username: "Kari" });
  const res = await (await app()).request(`/chat/conversations/${conv.id}/messages`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, threadId, skipExtractions: true, ...extra }),
  });
  expect(res.status).toBe(202);
}
const checks = () => events.filter((e): e is ChatEvent & { type: "source_check" } => e.type === "source_check");
const states = () => checks().map((e) => e.state);
const ended = (n = 1) => until(`${n} checks ended`, () => states().filter((s) => s !== "running").length >= n);
const rows = () => getDb()`SELECT * FROM answer_source_checks ORDER BY created_at`;
const answerRows = (threadId: string) => getDb()`SELECT id, content FROM messages WHERE thread_id = ${threadId} AND role = 'assistant' ORDER BY created_at`;
interface ReadRow { id: string; text: string; sender: string; failure?: boolean; sourceCheck?: Omit<SourceCheckUpdate, "messageId" | "state"> & { state: string; elapsedMs?: number } }
const read = async (threadId: string, query = ""): Promise<ReadRow[]> =>
  ((await (await (await app()).request(`/chat/conversations/${await conversation()}/messages?thread=${threadId}${query}`)).json()) as { messages: ReadRow[] }).messages;

/** Holds the requests of these kinds until the returned function is called. */
function hold(...kinds: ModelRequest["kind"][]): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  model.gate = (r) => (kinds.includes(r.kind) ? promise : undefined);
  return (letGo = resolve);
}

const LOANS_SIGNS = ["", "1", "1", "2", "!", "?", "3"];
const signs = (page: Page) => page.all("#chatMessages .src-slot").map((s) => s.dataset.sign ?? "");
const notes = (page: Page) => page.all("#chatMessages .msg-source-note").map((n) => n.dataset.state);
const noteText = (page: Page) => page.$("#chatMessages .msg-source-note")!.firstChild!.textContent;
const shows = (page: Page, ...want: string[]) => until(`the note says ${want}`, () => notes(page).join() === want.join());

test("an answer comes first, and then its marks: the events, the row, the page and the spoken words", async () => {
  const thread = await plainThread();
  // Without the memory readings, which would call the developer's own Haiku.
  const page = await openThread(thread.id, { storage: { "muninn-skip-extractions": "1" } });
  const release = hold("places", "words");
  page.send(LOANS.question);
  await shows(page, "running");
  // The turn is over and the answer readable while the check still waits for the model.
  expect(page.$("#chatStatus")!.textContent).toBe("");
  expect(signs(page)).toEqual(LOANS_SIGNS.map(() => ""));
  release();
  await shows(page, "done");

  expect(signs(page)).toEqual(LOANS_SIGNS);
  expect(page.all(".src-slot").map((s) => s.getAttribute("aria-label"))).toEqual([
    null, "source 1", "source 1", "source 2, says only a part of this", "does not match the page", "no source", "source 3",
  ]);
  expect(page.all(".src-slot").map((s) => s.textContent).join("")).toBe("");
  const answer = events.findIndex((e) => e.type === "message" && e.message.sender === "bot");
  expect(events.findIndex((e) => e.type === "source_check")).toBeGreaterThan(answer);

  const [row] = await rows();
  const [message] = await answerRows(thread.id);
  const [question] = await getDb()`SELECT id FROM messages WHERE role = 'user'`;
  expect(row).toMatchObject({ message_id: message!.id, question_id: question!.id, earlier_id: null, had_earlier: false, state: "done", reason: null, model: "own-model", claims_version: 1 });
  expect(row!.claims).toHaveLength(7);
  expect(row!.claims[3]).toMatchObject({ mark: "half", place: { wiki: LIBRARY, relPath: "concepts/Loans.md", heading: "Loans", missing: ["ask for more time"] } });
  expect(checks().at(-1)).toMatchObject({ messageId: message!.id, threadId: thread.id, state: "done", marks: LOANS_MARKS });
  // One read afterwards gives the same.
  expect((await read(thread.id)).at(-1)!.sourceCheck).toEqual({ state: "done", marks: LOANS_MARKS });
});

test("a reload before, during and after the check", async () => {
  const thread = await plainThread();
  const release = hold("answer", "places");
  await ask(LOANS.question, thread.id);
  const before = await openThread(thread.id);
  await until("the model is asked", () => model.requests.length > 0);
  release();
  await shows(before, "done");
  expect(signs(before)).toEqual(LOANS_SIGNS);

  const releaseCheck = hold("places");
  await ask(ROOMS.question, thread.id);
  await until("the second check runs", () => states().length === 3);
  const during = await openThread(thread.id);
  expect(notes(during)).toEqual(["done", "running"]);
  expect((await read(thread.id)).at(-1)!.sourceCheck!.elapsedMs).toBeNumber();
  releaseCheck();
  await shows(during, "done", "done");

  const after = await openThread(thread.id);
  for (const page of [during, after]) {
    expect(notes(page)).toEqual(["done", "done"]);
    expect(signs(page)).toEqual([...LOANS_SIGNS, "!", "1"]);
  }
});

test("two answers at once: each gets its own marks, and each row its own question and the one before it", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const release = hold("answer", "places");
  await ask(LOANS.question, thread.id);
  await until("the first question is stored", () => model.requests.length === 1);
  await ask(ROOMS.question, thread.id);
  await until("both are asked", () => model.requests.length === 2);
  release();
  await ended(2);
  await shows(page, "done", "done");

  const texts = await getDb()`
    SELECT a.content AS answer, q.content AS question, e.content AS earlier, c.claims
    FROM answer_source_checks c JOIN messages a ON a.id = c.message_id JOIN messages q ON q.id = c.question_id LEFT JOIN messages e ON e.id = c.earlier_id`;
  const of = (question: string) => texts.find((t) => t.question === question)!;
  expect(of(LOANS.question)).toMatchObject({ answer: LOANS.answer, earlier: null });
  expect(of(ROOMS.question)).toMatchObject({ answer: ROOMS.answer, earlier: LOANS.question });
  expect(of(ROOMS.question).claims).toHaveLength(ROOMS_MARKS.length);
  // The model was told the earlier question of the second answer only.
  const asked = model.requests.filter((r) => r.kind === "places").map((r) => r.prompt.includes(LOANS.question) && r.prompt.includes(ROOMS.question));
  expect(asked.toSorted()).toEqual([false, true]);
});

test("the earlier question is never taken from another thread", async () => {
  await ask(LOANS.question, (await plainThread("one")).id);
  await ended();
  await ask(ROOMS.question, (await plainThread("two")).id);
  await ended(2);
  expect((await rows()).map((r) => [r.earlier_id, r.had_earlier])).toEqual([[null, false], [null, false]]);
});

test("a full queue: stored and shown as failed, and the answer came as always", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const { promise, resolve } = Promise.withResolvers<void>();
  while (sourceCheckQueue.run(() => promise));
  try {
    expect(sourceCheckQueue.stats()).toEqual({ active: 4, queued: 20 });
    await ask(LOANS.question, thread.id);
    await shows(page, "failed");
    expect(states()).toEqual(["running", "failed"]);
    expect(await rows()).toMatchObject([{ state: "failed", reason: "queue", claims: null }]);
    expect((await read(thread.id)).at(-1)!.sourceCheck).toEqual({ state: "failed", reason: "queue" });
    expect(model.requests.map((r) => r.kind)).toEqual(["answer", "answer"]);
  } finally {
    resolve();
  }
});

test("the model fails the check: failed, with the reason in the row and no claims", async () => {
  model.fail = (r) => (r.kind === "places" ? 400 : undefined);
  const thread = await plainThread();
  const page = await openThread(thread.id);
  await ask(LOANS.question, thread.id);
  await shows(page, "failed");
  expect(await rows()).toMatchObject([{ state: "failed", reason: "first_call", claims: null }]);
  expect(signs(page).join("")).toBe("");
});

test("a result that could not be stored reads as not checked, on a page that was open, on one whose read was on its way, and on a new one", async () => {
  const spy = spyOn(checksDb, "insertAnswerSourceCheck").mockRejectedValue(Object.assign(new Error("Three weeks"), { code: "57P01" }));
  try {
    const thread = await plainThread();
    const open = await openThread(thread.id);
    const release = hold("places");
    await ask(LOANS.question, thread.id);
    await shows(open, "running");
    const late = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${thread.id}` });
    late.holdReads = true;
    await until("the read is held", () => late.heldReads.length === 1 && late.sockets[0]?.open === true);
    release();
    await ended();
    const [message] = await answerRows(thread.id);
    expect(checks().at(-1)).toEqual({ type: "source_check", conversationId: await conversation(), threadId: thread.id, messageId: message!.id, state: "none" });
    late.heldReads.shift()!();
    await until("the held read is drawn", () => notes(late).length === 1);
    expect((await read(thread.id)).at(-1)!.sourceCheck).toEqual({ state: "none" });
    for (const page of [open, late, await openThread(thread.id)]) expect(notes(page)).toEqual(["none"]);
  } finally {
    spy.mockRestore();
  }
});

test("a new page whose read of the marks failed has the answer with its rooms and no line", async () => {
  const thread = await plainThread();
  await ask(LOANS.question, thread.id);
  await ended();
  const { sourceCheck, ...answer } = (await read(thread.id)).at(-1)!;
  expect(sourceCheck?.state).toBe("done");
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks").mockRejectedValue(new Error("connection lost"));
  try {
    expect((await read(thread.id)).at(-1)!).toEqual(answer);
    const page = await openThread(thread.id);
    expect([notes(page), signs(page)]).toEqual([[], LOANS_SIGNS.map(() => "")]);
  } finally {
    marksRead.mockRestore();
  }
});

test("an open page whose read of the marks failed keeps what it knows, also of an answer it has from reads only", async () => {
  const other = await plainThread("other");
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks");
  const landing = async (act: () => unknown, on = page) => {
    const landed = on.landed;
    await act();
    await until("the read has landed", () => on.landed > landed);
    await sleep(30);
  };
  try {
    marksRead.mockRejectedValueOnce(new Error("connection lost"));
    await landing(() => cutOff(page, async () => {
      release();
      await ended();
    }));
    expect(marksRead).toHaveBeenCalledTimes(1);
    expect(notes(page)).toEqual(["running"]);
    await landing(() => cutOff(page, async () => {}));
    expect(notes(page)).toEqual(["done"]);

    // As when the server has let go of the messages of a conversation long unused.
    chatState.getConversation(await conversation())!.messages.length = 0;
    const later = await openThread(thread.id);
    await landing(() => later.pickThread(other.id), later);
    expect(notes(later)).toEqual([]);
    marksRead.mockRejectedValueOnce(new Error("connection lost"));
    await landing(() => later.pickThread(thread.id), later);
    expect([notes(later), signs(later)]).toEqual([["done"], LOANS_SIGNS]);
  } finally {
    marksRead.mockRestore();
  }
});

const NO_TEXT = "Not checked against the wiki: found no wiki text to check against.";
/** An answer that links to the page the bot read. */
const linked = (page: string, link: string) => ({ ...LOANS, read: [`concepts/${page}`], answer: `You book a room at the desk, see ${link}.` });
test.each<[string, typeof LOANS & { closed?: true }, string, string]>([
  ["another source", { ...LOANS, tools: ["code_search"] }, "other_source", "Not checked against the wiki: the answer also uses other sources."],
  ["no page", { ...LOANS, read: [] }, "no_wiki_text", NO_TEXT],
  ["a page it does not link to", { ...LOANS, answer: "You may keep a book for three weeks." }, "no_wiki_text", NO_TEXT],
  ["a page it links to that is HTML", linked("Desk.html", "[the desk](/wiki?wiki=library&relPath=concepts%2FDesk.html)"), "no_wiki_text", NO_TEXT],
  ["a page it links to by name", linked("Rooms.md", "[the rooms](/wiki?wiki=library&page=Rooms)"), "no_wiki_text", NO_TEXT],
  ["a page it links to with a relative link", linked("Rooms.md", "[the rooms](concepts/Rooms.md)"), "no_wiki_text", NO_TEXT],
  ["a page it links to that is one line of over 16 KB", linked("Long.md", pageLink("Long")), "no_wiki_text", NO_TEXT],
  ["a page it links to that may not go to the model", { ...linked("Rooms.md", pageLink("Rooms")), closed: true }, "no_wiki_text", NO_TEXT],
])("an answer from %s is left out, with the reason in the row, the event, the read and the line", async (_what, rule, reason, line) => {
  if (rule.closed) __setModelWikiRootsForTest([]);
  model.rules = [rule];
  const thread = await plainThread();
  const page = await openThread(thread.id);
  await ask(LOANS.question, thread.id);
  await shows(page, "left-out");
  expect(noteText(page)).toBe(line);
  expect(await rows()).toMatchObject([{ state: "left_out", reason, claims: null }]);
  expect((await read(thread.id)).at(-1)!.sourceCheck).toEqual({ state: "left-out", reason });
  expect(model.requests.some((r) => r.kind !== "answer")).toBe(false);
});

test("the texts of the line in Norwegian, and the admins' words for an answer with no wiki text", () => {
  const line = sourceCheckTexts("nais");
  expect(line.done).toBe("Sjekket mot wikien. Det som ikke har merke, er ikke sjekket.");
  expect(line.no_wiki_text).toBe("Ikke sjekket mot wikien: fant ingen wikitekst å sjekke mot.");
  for (const [profile, label, usual, others] of [
    ["nais", "Utelatt: ingen wikitekst å sjekke mot", "betyr som regel at svaret ikke lenker til noen side boten har lest", ["relPath", "Markdown", "ikke kan sendes til modellen", "ikke fikk noen hel linje"]],
    ["default", "Left out: no wiki text to check against", "usually means that the answer links to no page the bot read", ["relPath", "Markdown", "may not be sent to the model", "no whole line"]],
  ] as const) {
    const html = renderAnswerChecksPage(profile);
    expect(JSON.parse(/id="acTexts">(.*?)<\/script>/s.exec(html)![1]!).reasons.no_wiki_text).toBe(label);
    const intro = /<p class="ac-intro">(.*?)<\/p>/s.exec(html)![1]!;
    for (const words of [usual, ...others]) expect(intro).toContain(words);
  }
});

const TABLE = "| Thing | Fee |\n|---|---|\n| Book | 500 kr |";
const CHECKED = "Checked against the wiki. What has no mark is not checked.";
test.each([
  ["nothing but claims", ROOMS.answer],
  ["a box", `${ROOMS.answer}\n\n<Callout type="info">\nA room is free for a whole day in the summer.\n</Callout>`],
  ["more claims than a check reads", `${ROOMS.answer}\n\n${Array.from({ length: 13 }, (_, i) => `- Rule number ${i + 1}`).join("\n")}`],
])("the line under a checked answer with %s, live and after a reload", async (_what, answer) => {
  model.rules = [{ ...ROOMS, answer }];
  const thread = await plainThread();
  const live = await openThread(thread.id);
  await ask(ROOMS.question, thread.id);
  await shows(live, "done");
  for (const page of [live, await openThread(thread.id)]) expect(noteText(page)).toBe(CHECKED);
});

const FEE = `500 kr, see ${pageLink("Rooms")}.`;
test.each([
  ["nothing but «Yes.»", { answer: "Yes." }],
  ["a price and a link", { answer: FEE }],
  ["a price and a link, after another source", { answer: FEE, tools: ["code_search"] }],
  ["a price and a link to a page the bot did not read", { answer: FEE, read: [] }],
  ["a table and a link", { answer: `${TABLE}\n\nSources:\n- ${pageLink("Rooms")}` }],
  ["a box", { answer: `<Callout type="info">\nA room is free for two hours, says ${pageLink("Rooms")}, and then it costs 500 kr.\n</Callout>` }],
  ["code", { answer: "```\na room is free for two hours, and then it costs 500 kr\n```" }],
  ["headings", { answer: "## A room is free for two hours\n\n## Then it costs 500 kr an hour" }],
])("an answer with no claim, %s: no check, and the line says that it is not checked, live and after a reload", async (_what, rule) => {
  model.rules = [{ ...ROOMS, ...rule }];
  const thread = await plainThread();
  const live = await openThread(thread.id);
  await ask(ROOMS.question, thread.id);
  await until("the line is there", () => notes(live).length === 1 && notes(live)[0] !== "running");
  await sourceCheckQueue.waitForPending(10_000);
  expect(states()).toEqual(["none"]);
  expect(await rows()).toHaveLength(0);
  expect(model.requests.filter((r) => r.kind !== "answer")).toEqual([]);
  expect((await read(thread.id)).at(-1)!.sourceCheck).toEqual({ state: "none" });
  for (const page of [live, await openThread(thread.id)]) {
    expect([notes(page), noteText(page), signs(page)]).toEqual([["none"], "Not checked against the wiki.", []]);
  }
});

test("the claims are cut from the text the page shows: a short sum the bot wrote as a formula is checked", async () => {
  model.rules = [{ ...ROOMS, answer: `$25 \\approx 26$ ${pageLink("Rooms")}` }];
  await ask(ROOMS.question, (await plainThread()).id);
  await ended();
  expect(states()).toEqual(["running", "done"]);
  expect((await rows())[0]!.claims).toMatchObject([{ text: "25 ≈ 26 Rooms" }]);
});

/** The lines on answers left out for another tool, from here to `reset()`. */
async function leftOutLines(): Promise<LogRecord[]> {
  const lines: LogRecord[] = [];
  await configure({
    sinks: { lines: (r) => void (String(r.rawMessage).includes("answerSources.tools") && lines.push(r)) },
    loggers: [{ category: ["muninn"], sinks: ["lines"], lowestLevel: "info" }, { category: ["logtape", "meta"], sinks: [], lowestLevel: "fatal" }],
    reset: true,
  });
  return lines;
}

test("a misspelled tool in the setting: the log names the tool that was not on the list, once, and no text of the turn", async () => {
  bot.answerSources = { tools: ["library_reed"] };
  const lines = await leftOutLines();
  try {
    const thread = await plainThread();
    await ask(LOANS.question, thread.id);
    await ended();
    await ask(LOANS.question, thread.id);
    await ended(2);
    expect((await rows()).map((r) => r.reason)).toEqual(["other_source", "other_source"]);
    expect(lines.map((l) => l.properties)).toEqual([{ botName: BOT, tools: "library_read" }]);
  } finally {
    await reset();
  }
});

test("the log names a tool once for each bot, and never one that is no source", async () => {
  const thread = await plainThread();
  await ask(ROOMS.question, thread.id);
  await ended();
  const [message] = await answerRows(thread.id);
  const lines = await leftOutLines();
  const run = async (name: string, ...tools: string[]) => {
    startSourceCheck({
      hook: { bot: { ...bot, name }, onUpdate: () => {} }, config: { claudeModel: "m" } as never, trace: { traceId: crypto.randomUUID(), parentId: null } as never,
      userId: USER, messageId: message!.id as string, question: { id: null, text: ROOMS.question }, earlier: null, answer: ROOMS.answer,
      toolCalls: [
        ...["report_intent", "ToolSearch", "mcp__shelf__library_read", ...tools].map((t) => ({ name: t, output: "text" })),
        { name: "no_such_tool", output: '{"error":"Unknown tool"}' },
      ],
    });
    await sourceCheckQueue.waitForPending(10_000);
  };
  try {
    await run("first", "code_search", "code_search");
    await run("first", "code_search");
    await run("second", "code_search");
    await run("first", "code_search", "web_search", "mail_search");
    await run("third");
    expect(lines.map((l) => [l.properties.botName, l.properties.tools])).toEqual([["first", "code_search"], ["second", "code_search"], ["first", "web_search, mail_search"]]);
  } finally {
    await reset();
  }
});

test("a restart in the middle: the answer reads as not checked", async () => {
  const thread = await plainThread();
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await until("the check runs", () => states().length === 1);
  const page = await openThread(thread.id);
  expect(notes(page)).toEqual(["running"]);
  // What a new process has: the rows, and no memory of the check.
  await cutOff(page, async () => {
    chatState.clear();
    await chatState.hydrateFromDb(new Set([BOT]));
  });
  await page.reconnected(2);
  await shows(page, "none");
  expect((await read(thread.id)).at(-1)!.sourceCheck).toEqual({ state: "none" });
  release();
});

test("an event that comes while the connection is down is in the read that follows", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  await cutOff(page, async () => {
    release();
    await ended();
  });
  await shows(page, "done");
  expect(signs(page)).toEqual(LOANS_SIGNS);
});

test("a read taken before the check began does not undo what the event said", async () => {
  const thread = await plainThread();
  await ask(LOANS.question, thread.id);
  await ended();
  await getDb()`DELETE FROM answer_source_checks`;
  const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${thread.id}` });
  page.holdReads = true;
  await until("the read is held", () => page.heldReads.length === 1 && page.sockets[0]?.open === true);
  const [message] = await answerRows(thread.id);
  chatState.publishSourceCheck(await conversation(), { messageId: message!.id as string, state: "done", marks: LOANS_MARKS }, thread.id);
  page.heldReads.shift()!();
  await shows(page, "done");
  expect(signs(page)).toEqual(LOANS_SIGNS);
});

test("a read taken while the check ran does not undo its end", async () => {
  const thread = await plainThread();
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await until("the check runs", () => states().length === 1);
  const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${thread.id}` });
  page.holdReads = true;
  await until("the read is held", () => page.heldReads.length === 1 && page.sockets[0]?.open === true);
  release();
  await ended();
  page.heldReads.shift()!();
  await shows(page, "done");
  expect(signs(page)).toEqual(LOANS_SIGNS);
});

test.each([
  ["a little left: that is all it gets", 119_500, 1],
  ["nothing left: the model is not asked", 120_000, 0],
])("a check that waited for its turn, with %s", async (_what, waited, asked) => {
  const thread = await plainThread();
  const others = Promise.withResolvers<void>();
  while (sourceCheckQueue.stats().active < 4) sourceCheckQueue.run(() => others.promise);
  hold("places");
  await ask(LOANS.question, thread.id);
  await until("the check waits", () => states().length === 1 && sourceCheckQueue.stats().queued === 1);
  const now = performance.now.bind(performance);
  const clock = spyOn(performance, "now").mockImplementation(() => now() + waited);
  try {
    others.resolve();
    await ended();
    expect(await rows()).toMatchObject([{ state: "failed", reason: "time_up", claims: null }]);
    expect(model.requests.filter((r) => r.kind !== "answer")).toHaveLength(asked);
    // The admins' median leaves a check with 0 ms out.
    if (!asked) expect((await rows())[0]!.ms).toBe(0);
  } finally {
    clock.mockRestore();
  }
});

/** The states the first note goes through from now on, and how often its text is written. */
function watchNote(page: Page): { states: () => string[]; writes: () => number } {
  const note = page.$(".msg-source-note")!;
  const seen: MutationRecord[] = [];
  const { MutationObserver } = note.ownerDocument.defaultView as unknown as typeof globalThis;
  new MutationObserver((records) => void seen.push(...records)).observe(note, { attributes: true, attributeOldValue: true, childList: true, characterData: true, subtree: true });
  return {
    states: () => seen.filter((r) => r.attributeName === "data-state").map((r) => r.oldValue!),
    writes: () => seen.filter((r) => r.type !== "attributes").length,
  };
}

test("the page stops waiting a little after the check's own limit, stays with that on later reads, and draws a result that comes later", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const release = hold("places");
  let began = 0;
  const off = chatState.subscribe((e) => void (e.type === "source_check" && e.state === "running" && (began = performance.now())));
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  await shows(page, "failed");
  off();
  // The check may use 1200 ms of this clock, and its result has to get here too.
  expect(performance.now() - began).toBeGreaterThanOrEqual(1230);

  const note = watchNote(page);
  for (const socket of [2, 3]) {
    const landed = page.landed;
    await cutOff(page, async () => {});
    await page.reconnected(socket);
    await until("the read has landed", () => page.landed > landed);
    await sleep(30);
  }
  expect(notes(page)).toEqual(["failed"]);
  expect(note.states()).not.toContain("running");
  expect(note.writes()).toBe(0);

  release();
  await shows(page, "done");
  expect(signs(page)).toEqual(LOANS_SIGNS);
});

/** The end of the check is lost, and the read that follows says nothing of it. */
async function loseTheEnd(page: Page, release: () => void): Promise<void> {
  const landed = page.landed;
  await cutOff(page, async () => {
    release();
    await ended();
  });
  await until("the read has landed", () => page.landed > landed);
  await sleep(30);
  expect(notes(page)).toEqual(["running"]);
}

test("the end of a check is lost and the marks cannot be read: before the page gives up it reads the thread once more", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks").mockRejectedValueOnce(new Error("connection lost"));
  try {
    await loseTheEnd(page, release);
    const note = watchNote(page);
    await until("the page waits no more", () => notes(page).join() !== "running");
    expect([notes(page), signs(page)]).toEqual([["done"], LOANS_SIGNS]);
    expect(note.states()).not.toContain("failed");
    expect(marksRead).toHaveBeenCalledTimes(2);
  } finally {
    marksRead.mockRestore();
  }
});

test.each([["marks"], ["thread"]])("the last read before the page gives up cannot read the %s either: no line, until a read that can tell", async (what) => {
  const thread = await plainThread();
  let down = false;
  const page = await openThread(thread.id, { answer: (c) => (down && c.url.includes("/messages?thread=") ? new Response("down", { status: 503 }) : undefined) });
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks").mockRejectedValue(new Error("connection lost"));
  try {
    await loseTheEnd(page, release);
    down = what === "thread";
    await until("the page waits no more", () => notes(page).join() !== "running");
    expect([notes(page), signs(page)]).toEqual([[], LOANS_SIGNS.map(() => "")]);
  } finally {
    marksRead.mockRestore();
  }
  down = false;
  await cutOff(page, async () => {});
  await shows(page, "done");
  expect(signs(page)).toEqual(LOANS_SIGNS);
});

test.each([["a lost connection"], ["the thread was opened"]])("a read sent before the time ran out, after %s, does not decide: the one after it does", async (why) => {
  const other = await plainThread("other");
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  const line = page.$(".msg-source-note");
  const finish = async () => {
    release();
    await ended();
  };
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks");
  const failNextRead = () => marksRead.mockRejectedValueOnce(new Error("connection lost"));
  try {
    if (why === "a lost connection") {
      failNextRead();
      page.holdReads = true;
      await cutOff(page, finish);
    } else {
      const landed = page.landed;
      page.pickThread(other.id);
      await until("the other thread is read", () => page.landed > landed);
      page.holdFrame = (e) => e.type === "source_check";
      await finish();
      failNextRead();
      page.holdReads = true;
      page.pickThread(thread.id);
    }
    await until("the read is held", () => page.heldReads.length === 1);
    await sleep(1300);
    page.holdReads = false;
    page.heldReads.shift()!();
    await shows(page, "done");
    expect(signs(page)).toEqual(LOANS_SIGNS);
    // On a thread that stayed open the line was there all the time.
    if (why === "a lost connection") expect(page.$(".msg-source-note") === line).toBe(true);
  } finally {
    marksRead.mockRestore();
  }
});

test("the time runs out while another thread is open: no read for it, and no line when the thread is opened and its marks cannot be read", async () => {
  const other = await plainThread("other");
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks").mockRejectedValue(new Error("connection lost"));
  try {
    const landing = async (id: string) => {
      const landed = page.landed;
      page.pickThread(id);
      await until("the read has landed", () => page.landed > landed);
      await sleep(30);
    };
    await landing(other.id);
    page.holdFrame = (e) => e.type === "source_check";
    release();
    await ended();
    const reads = page.reads().length;
    await sleep(1300);
    expect(page.reads().length).toBe(reads);
    await landing(thread.id);
    expect([page.bubbles().length, notes(page)]).toEqual([2, []]);
  } finally {
    marksRead.mockRestore();
  }
});

test("a page opened when the check's time is over says so at once", async () => {
  const thread = await plainThread();
  hold("places");
  await ask(LOANS.question, thread.id);
  await until("the check runs", () => states().length === 1);
  const since = spyOn(chatState, "sourceCheckSince").mockImplementation(() => Date.now() - 130_000);
  try {
    const page = await openThread(thread.id);
    expect(notes(page)).toEqual(["failed"]);
    // A note gets the role only while it says «running».
    expect(page.$(".msg-source-note")!.getAttribute("role")).toBeNull();
  } finally {
    since.mockRestore();
  }
});

test("the answer is deleted while it is checked: nothing is stored, and a stored check goes with its answer", async () => {
  const thread = await plainThread();
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await until("the check runs", () => states().length === 1);
  await getDb()`DELETE FROM messages WHERE thread_id = ${thread.id}`;
  release();
  await ended();
  expect(states()).toEqual(["running", "none"]);
  expect(await rows()).toHaveLength(0);

  model.gate = null;
  await ask(LOANS.question, thread.id);
  await ended(2);
  await getDb()`DELETE FROM messages WHERE role = 'user'`;
  expect(await rows()).toMatchObject([{ question_id: null, state: "done" }]);
  await getDb()`DELETE FROM messages WHERE role = 'assistant'`;
  expect(await rows()).toHaveLength(0);
});

/** Four checks that wait for the model, so the next one waits for its turn. */
async function fourChecks(): Promise<{ release: () => void }> {
  const release = hold("places");
  const thread = await plainThread("busy");
  for (let n = 1; n <= 4; n++) {
    await ask(LOANS.question, thread.id);
    await until(`${n} checks run`, () => placesAsked().length === n);
  }
  return { release };
}
const placesAsked = () => model.requests.filter((r) => r.kind === "places");

test("four checks at work: a memory reading runs at once", async () => {
  await fourChecks();
  let read = false;
  runTrackedExtraction(async () => void (read = true));
  await sleep(30);
  expect(read).toBe(true);
});

test("four checks at work: a shutdown's wait for the memory readings is over at once", async () => {
  await fourChecks();
  const from = performance.now();
  await waitForPendingExtractions(2_000);
  expect(performance.now() - from).toBeLessThan(500);
});

test.each([
  ["with its thread", (threadId: string, app: Hono) => app.request(`/chat/threads/${threadId}`, { method: "DELETE" })],
  ["by the 90-day delete", async (threadId: string) => {
    await getDb()`UPDATE messages SET created_at = now() - interval '91 days' WHERE thread_id = ${threadId}`;
    await cleanupOldMessages(90);
  }],
  ["alone", (threadId: string) => getDb()`DELETE FROM messages WHERE thread_id = ${threadId} AND role = 'assistant'`],
])("an answer deleted %s while its check waits for its turn: the model gets nothing of it", async (_what, remove) => {
  const { release } = await fourChecks();
  const thread = await plainThread("gone");
  await ask(ROOMS.question, thread.id);
  await until("the fifth check waits", () => states().length === 5);
  await remove(thread.id, await app());
  expect(await answerRows(thread.id)).toHaveLength(0);
  release();
  await ended(5);
  expect(model.requests.filter((r) => r.kind !== "answer" && r.prompt.includes(ROOMS.question))).toEqual([]);
  expect(checks().filter((e) => e.threadId === thread.id).map((e) => e.state)).toEqual(["running", "none"]);
  expect(await rows()).toHaveLength(4);
});

test("the 90-day delete takes the check with its answer", async () => {
  await ask(LOANS.question, (await plainThread()).id);
  await ended();
  await getDb()`UPDATE messages SET created_at = now() - interval '91 days'`;
  await cleanupOldMessages(90);
  expect(await rows()).toHaveLength(0);
});

test("nobody gets the marks of another user's answer: not by its id, and not in the event stream", async () => {
  const socket = (userId: string) => {
    const got: { type: string }[] = [];
    const identity: Identity = { userId, displayName: userId, navIdent: null, oid: null, provider: "entra", expiresAt: null };
    const ws = { data: wsDataFor({ identity, role: "user" }), close: () => {}, send: (d: string) => void got.push(JSON.parse(d)) };
    chatWebSocket.open(ws as never);
    return { checks: () => got.filter((e) => e.type === "source_check").length, close: () => chatWebSocket.close(ws as never) };
  };
  const thread = await plainThread();
  await ask(ROOMS.question, thread.id);
  await ended();
  const [mine, theirs] = [socket(USER), socket("ola")];
  try {
    await ask(LOANS.question, thread.id);
    await ended(2);
    expect([mine.checks(), theirs.checks()]).toEqual([2, 0]);
  } finally {
    mine.close();
    theirs.close();
  }
  const ids = (await answerRows(thread.id)).map((r) => r.id as string);
  expect((await checksDb.getAnswerSourceMarks(USER, ids)).size).toBe(2);
  expect((await checksDb.getAnswerSourceMarks("ola", ids)).size).toBe(0);
});

test("another connector and model picked for the thread: the answer comes from that one, both check calls go to the bot's own", async () => {
  const other = await startSourceModel();
  other.rules = [LOANS];
  try {
    const thread = await plainThread();
    const picked = await createConnector({ name: "picked", connectorType: "openai-compat", model: "picked-model", baseUrl: other.baseUrl });
    await updateThreadConnector(thread.id, picked.id);
    await ask(LOANS.question, thread.id);
    await ended();
    expect(other.requests.map((r) => [r.kind, r.model])).toEqual([["answer", "picked-model"], ["answer", "picked-model"]]);
    expect(model.requests.map((r) => [r.kind, r.model])).toEqual([["places", "own-model"], ["words", "own-model"]]);
    expect(await rows()).toMatchObject([{ state: "done", model: "own-model" }]);
  } finally {
    other.stop();
  }
});

test("the setting's own model checks, and the bot's answers", async () => {
  bot.answerSources = { ...SETTING, model: "check-model" };
  await ask(LOANS.question, (await plainThread()).id);
  await ended();
  expect(model.requests.map((r) => r.model)).toEqual(["own-model", "own-model", "check-model", "check-model"]);
});

test("somebody signed in through Entra gets a check, although nothing may be remembered about them", async () => {
  __setAuthPolicyForTest({ mode: "entra", authenticating: true });
  try {
    const kari: Identity = { userId: "entra:kari", displayName: "Kari", navIdent: "K1", oid: "o", provider: "entra", expiresAt: null };
    await ensureUser({ id: kari.userId, username: "Kari", platform: "entra" });
    const a = await app(kari);
    const conv = await chatState.findOrCreateBotConversation({ botName: BOT, userId: kari.userId, username: "Kari" });
    const thread = await createThread(kari.userId, BOT, "mine");
    // The box is not ticked: the server turns the memory readings off by itself.
    const sent = await a.request(`/chat/conversations/${conv.id}/messages`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: LOANS.question, threadId: thread.id, skipExtractions: false }),
    });
    expect(sent.status).toBe(202);
    await ended();
    expect(await rows()).toMatchObject([{ state: "done" }]);
    const got = (await (await a.request(`/chat/conversations/${conv.id}/messages?thread=${thread.id}`)).json()) as { messages: ReadRow[] };
    expect(got.messages.at(-1)!.sourceCheck).toEqual({ state: "done", marks: LOANS_MARKS });
    expect(model.requests.map((r) => r.kind)).toEqual(["answer", "answer", "places", "words"]);
  } finally {
    __setAuthPolicyForTest(null);
  }
});

test("a turn that failed has no room for marks, no row, no event and no note, live and on a read", async () => {
  model.fail = () => 400;
  const thread = await plainThread();
  const page = await openThread(thread.id);
  await ask(LOANS.question, thread.id);
  await until("the failure is shown", () => page.all(".msg-bot").length === 1);
  const again = await openThread(thread.id);
  for (const p of [page, again]) expect([p.all(".src-slot").length, p.all(".msg-source-note").length]).toEqual([0, 0]);
  expect(states()).toEqual([]);
  expect(await rows()).toHaveLength(0);
  const failed = (await read(thread.id)).at(-1)!;
  expect([failed.failure, failed.sourceCheck, failed.text.includes("src-slot")]).toEqual([true, undefined, false]);
});

/** Runs the turn that `peer` starts, through the router's own code and the real pipeline. */
async function hivemindTurn(peer: string, text: string): Promise<void> {
  bot.hivemind = { enabled: true, namespaces: ["private"], autoRespondPeers: ["harbour"], devLoop: { autoOrchestrate: true, autoReengageOnRed: true } };
  const router = new HivemindRouter(chatState, {
    getBotConfig: () => bot, getClient: () => null, config: { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000 } as never,
  });
  await router.route(BOT, { fromId: `${peer}-id`, fromSummary: peer, fromCwd: `/work/${peer}`, text, sentAt: new Date().toISOString(), namespace: "private" });
  await router.pendingAutorespond;
  await router.pendingHandoffInterpret;
  await router.pendingAdvanceRun;
}
/** A development run on `threadId` that waits for its last peer. */
async function devRun(threadId: string, handoffs: [peerName: string, role: "build" | "test" | "orchestrate", status: "done" | "sent"][], status?: "verifying"): Promise<string> {
  const run = await birthDevRun({ botName: BOT, userId: USER, issueKey: "LIB-1", threadId });
  await updateDevRun(run.id, { specPath: "specs/LIB-1.md", ...(status ? { status } : {}) });
  for (const [peerName, role, state] of handoffs) await insertHandoff({ runId: run.id, peerName, role, status: state });
  return shortRunId(run.id);
}
const HIVEMIND_TURNS: [what: string, start: (threadId: string) => Promise<void>][] = [
  ["a reply to a peer", () => hivemindTurn("harbour", LOANS.question)],
  ["the turn that starts the end-to-end test by itself", async (threadId) => {
    const run = await devRun(threadId, [["builder", "build", "done"], ["tester", "test", "sent"]]);
    await hivemindTurn("tester", `done\n<!-- status: done run:${run} -->`);
  }],
  ["the turn that starts the build again by itself", async (threadId) => {
    const run = await devRun(threadId, [["builder", "build", "done"], ["tester", "test", "done"], ["runner", "orchestrate", "sent"]], "verifying");
    await hivemindTurn("runner", `failed\n<!-- e2e: red run:${run} -->`);
  }],
];
const OWN_TURNS: typeof HIVEMIND_TURNS = [
  ["a button's prompt", (threadId) => ask(`<!-- prompt:deep -->${LOANS.question}`, threadId)],
  ["a machine's prompt", (threadId) => ask(`<!-- research:jira -->${LOANS.question}`, threadId)],
  ["a turn with an instruction of its own", async (threadId) => {
    await processChatMessage(await conversation(), LOANS.question, bot, { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000 } as never,
      threadId, undefined, undefined, true, { turnInstruction: "Write a draft." });
  }],
];
/** What the page has of its one answer. */
const drawn = (page: Page) => page.all("#chatMessages .msg-bot").map((m) => [m.querySelector(".msg-body")!.innerHTML, m.querySelector(".msg-source-note")?.outerHTML]);

test.each([...HIVEMIND_TURNS, ...OWN_TURNS])("%s: the server says that it is not checked, and a reload changes nothing", async (_what, start) => {
  model.rules = [{ ...LOANS, question: "" }];
  await setBotDefaultUser(BOT, USER);
  const thread = await getOrCreatePeerThread(USER, BOT, "private/harbour");
  const page = await openThread(thread.id);
  page.holdFrame = (e) => e.type === "source_check";
  await start(thread.id);
  await until("the server has said it", () => states().length > 0 && page.heldFrames.length > 0);
  await until("the turn is over", () => Object.keys(chatState.getConversations().find((c) => c.botName === BOT)?.threadStatus ?? {}).length === 0);
  await sleep(30);
  // The page does not guess it.
  expect([page.all(".msg-bot").length, notes(page).length]).toEqual([1, 0]);
  page.heldFrames.shift()!();

  expect(notes(page)).toEqual(["none"]);
  expect(signs(page)).toHaveLength(LOANS_MARKS.length);
  expect(drawn(page)).toEqual(drawn(await openThread(thread.id)));
  expect(states()).toEqual(["none"]);
  expect(events.findIndex((e) => e.type === "source_check")).toBeGreaterThan(events.findIndex((e) => e.type === "message" && e.message.sender === "bot"));
  await sourceCheckQueue.waitForPending(10_000);
  expect(model.requests.filter((r) => r.kind !== "answer")).toEqual([]);
  expect(await rows()).toHaveLength(0);
});

test.each([...HIVEMIND_TURNS, ...OWN_TURNS])("%s, for a bot without the setting: no event, no query and the same HTML as before", async (_what, start) => {
  bot.answerSources = undefined;
  model.rules = [{ ...LOANS, question: "" }];
  await setBotDefaultUser(BOT, USER);
  const thread = await getOrCreatePeerThread(USER, BOT, "private/harbour");
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks");
  try {
    const page = await openThread(thread.id);
    await start(thread.id);
    await until("the answer is there", () => page.all(".msg-bot").length === 1);
    await sleep(30);
    expect(events.flatMap((e) => (e.type === "message" && e.message.sender === "bot" ? [e.message.text] : []))).toEqual([formatAnswerHtml(LOANS.answer)]);
    expect((await read(thread.id)).at(-1)!.text).toBe(formatAnswerHtml(LOANS.answer));
    expect([states(), notes(page), marksRead.mock.calls]).toEqual([[], [], []]);
  } finally {
    marksRead.mockRestore();
  }
});

test("an answer from before the setting is not checked, and says so; so does one whose claims are cut in another way now", async () => {
  const thread = await plainThread();
  bot.answerSources = undefined;
  await ask(LOANS.question, thread.id);
  await until("the answer is stored", async () => (await answerRows(thread.id)).length === 1);
  bot.answerSources = SETTING;
  await ask(ROOMS.question, thread.id);
  await ended();
  await getDb()`UPDATE answer_source_checks SET claims = claims - 0`;
  const page = await openThread(thread.id);
  expect(notes(page)).toEqual(["none", "none"]);
  expect(signs(page).join("")).toBe("");
});

test("a bot without the setting: the same HTML, events, rows and reads as ever, for twenty answers", async () => {
  bot.answerSources = undefined;
  model.rules = ANSWERS.map((answer, i) => ({ question: `Question ${i + 1}.`, answer }));
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks");
  const stored = spyOn(checksDb, "insertAnswerSourceCheck");
  try {
    const thread = await plainThread();
    const page = await openThread(thread.id);
    for (const [i, rule] of model.rules.entries()) {
      await ask(rule.question, thread.id);
      await until("the answer is there", async () => (await answerRows(thread.id)).length === i + 1);
    }
    const plain = ANSWERS.map((answer) => formatAnswerHtml(answer));
    const live = () => events.flatMap((e) => (e.type === "message" && e.message.sender === "bot" ? [e.message.text] : []));
    await until("all are sent", () => live().length === ANSWERS.length);
    expect(live()).toEqual(plain);
    const got = (await read(thread.id)).filter((m) => m.sender === "bot");
    expect(got.map((m) => m.text)).toEqual(plain);
    expect(got.some((m) => "sourceCheck" in m)).toBe(false);
    expect(states()).toEqual([]);
    expect([marksRead.mock.calls.length, stored.mock.calls.length]).toEqual([0, 0]);
    expect(page.all(".src-slot, .msg-source-note")).toHaveLength(0);
    const { bots } = (await (await (await app()).request("/chat/bots")).json()) as { bots: object[] };
    expect("answerSources" in bots[0]!).toBe(false);
  } finally {
    marksRead.mockRestore();
    stored.mockRestore();
  }
});

test("the first load from the database leaves room for marks only for the bots it is told of", async () => {
  const thread = await plainThread();
  await ask(ROOMS.question, thread.id);
  await ended();
  const texts = async (bots?: ReadonlySet<string>) => {
    const fresh = new ChatState();
    await fresh.hydrateFromDb(bots);
    return fresh.getConversation(await conversation())!.messages.filter((m) => m.sender === "bot").map((m) => m.text);
  };
  expect(await texts()).toEqual([formatAnswerHtml(ROOMS.answer)]);
  const slotted = formatAnswerHtml(ROOMS.answer, { sourceSlots: true });
  expect(slotted.split(SOURCE_SLOT_HTML)).toHaveLength(3);
  expect(await texts(new Set([BOT]))).toEqual([slotted]);
  expect((await read(thread.id)).at(-1)!.text).toBe(slotted);
  // `raw=true` is the text the copy button and the export take.
  expect((await read(thread.id, "&raw=true")).at(-1)).toMatchObject({ text: ROOMS.answer });
  expect("sourceCheck" in (await read(thread.id, "&raw=true")).at(-1)!).toBe(false);
});

test("the answer cannot be looked up when the check's turn comes: the model is not asked, and the answer reads as not checked", async () => {
  const lookup = spyOn(messagesDb, "getMessageById").mockRejectedValue(new Error("connection lost"));
  try {
    await ask(LOANS.question, (await plainThread()).id);
    await ended();
    expect(states()).toEqual(["running", "none"]);
    expect(model.requests.filter((r) => r.kind !== "answer")).toEqual([]);
    expect(await rows()).toHaveLength(0);
  } finally {
    lookup.mockRestore();
  }
});

// Last: a stopped queue stays stopped.
test("a shutdown: the check that waits never starts, a new answer is not checked, and a result that comes too late leaves no error in the log", async () => {
  const errors: LogRecord[] = [];
  await configure({ sinks: { errors: (r) => void errors.push(r) }, loggers: [{ category: ["muninn"], sinks: ["errors"], lowestLevel: "error" }, { category: ["logtape", "meta"], sinks: [], lowestLevel: "fatal" }], reset: true });
  const stored = spyOn(checksDb, "insertAnswerSourceCheck").mockRejectedValue(Object.assign(new Error("closed"), { code: "CONNECTION_ENDED" }));
  try {
    const { release } = await fourChecks();
    const thread = await plainThread("late");
    await ask(ROOMS.question, thread.id);
    await until("the fifth check waits", () => sourceCheckQueue.stats().queued === 1);
    sourceCheckQueue.stop();
    release();
    await until("the four have ended", () => sourceCheckQueue.stats().active === 0);
    expect(stored).toHaveBeenCalledTimes(4);
    expect(placesAsked()).toHaveLength(4);

    await ask(ROOMS.question, thread.id);
    await ended(5);
    expect(states().slice(5)).toEqual(["none", "none", "none", "none", "none"]);
    expect(placesAsked()).toHaveLength(4);
    expect(stored).toHaveBeenCalledTimes(4);
    expect(errors.map((e) => e.rawMessage)).toEqual([]);
  } finally {
    stored.mockRestore();
    await reset();
  }
});
