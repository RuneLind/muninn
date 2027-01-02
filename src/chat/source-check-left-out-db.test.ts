/**
 * The answers that are not checked: what the line under them, the row and the
 * log say (`src/test/checked-chat.ts`).
 *
 * Its own process: it mocks the embedding module.
 */
import { expect, mock, spyOn, test } from "bun:test";
import { startSourceCheck } from "../core/source-check.ts";
import * as checksDb from "../db/answer-source-checks.ts";
import { saveMessage, type SaveMessageParams } from "../db/messages.ts";
import { renderAnswerChecksPage } from "../dashboard/views/answer-checks-page.ts";
import { BOT, bot, conversation, openThread, plainThread, until, USER, wikiThread, type Page } from "../test/chat-page.ts";
import { answerRows, ask, captureLog, checksOver, ended, hold, model, notes, noteText, read, rows, setupCheckedChat, shows, signs, states } from "../test/checked-chat.ts";
import { LOANS, LOANS_MARKS, pageLink, ROOMS } from "../test/library-wiki.ts";
import { __setModelWikiRootsForTest } from "../wiki/readonly.ts";
import { answerClaims } from "../web/answer-html.ts";
import { chatState } from "./state.ts";
import { sourceCheckTexts, sourceCheckTextScript } from "./views/components/source-checks.ts";
import { PANEL_TEXTS } from "./views/components/source-panel-texts.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupCheckedChat();

const NO_TEXT = "Not checked against the wiki: found no wiki text to check against.";
/** An answer that links to the page the bot read. */
const linked = (page: string, link: string) => ({ ...LOANS, read: [`concepts/${page}`], answer: `You book a room at the desk, see ${link}.` });
test.each<[string, typeof LOANS & { closed?: true }, string, string]>([
  ["another source", { ...LOANS, tools: ["code_search"], answer: `${LOANS.answer}\n\nThe code calls it \`lend\`.` }, "other_source", "Not checked against the wiki: the answer also uses other sources."],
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

test("an answer that shows nothing of what another tool gave is checked", async () => {
  model.rules = [{ ...LOANS, tools: ["code_search"] }];
  const thread = await plainThread();
  const page = await openThread(thread.id);
  await ask(LOANS.question, thread.id);
  await shows(page, "done");
  expect(await rows()).toMatchObject([{ state: "done", reason: null }]);
});

test("every text of the line, in both languages, and the page gets those of the instance it is on", () => {
  expect(sourceCheckTexts("nais")).toEqual({
    running: "Sjekker svaret mot wikien …",
    step1: "Sjekker, steg 1 av 2: finner hver påstand i wikien. Det kan ta et par minutter.",
    step2: "Sjekker, steg 2 av 2: sammenligner ordene i påstandene med wikien.",
    done: "Sjekket mot wikien. Det som ikke har merke, er ikke sjekket.",
    failed: "Fikk ikke sjekket svaret mot wikien.",
    other_source: "Ikke sjekket mot wikien: svaret bruker også andre kilder.",
    no_wiki_text: "Ikke sjekket mot wikien: fant ingen wikitekst å sjekke mot.",
    none: "Ikke sjekket mot wikien.",
  });
  expect(sourceCheckTexts("default")).toMatchObject({ running: "Checking the answer against the wiki …", failed: "Could not check the answer against the wiki.", none: "Not checked against the wiki." });
  // The panel's own words where no page opens by itself, and before the first answer.
  expect([PANEL_TEXTS.nb.refused, PANEL_TEXTS.en.refused]).toEqual(["Siden kan ikke vises her. Åpne den i en ny fane.", "The page cannot be shown here. Open it in a new tab."]);
  // A «?» says that a search found nothing, never that there is no source.
  expect([PANEL_TEXTS.nb.none, PANEL_TEXTS.nb.noSource, PANEL_TEXTS.nb.noSourceWhy]).toEqual(["fant ingen kilde", "Fant ingen kilde", "Sjekken fant ikke noe sted som sier dette, i det den kunne lese av sidene svaret lenker til."]);
  expect(PANEL_TEXTS.nb.comes).toBe("Her kommer stedene i wikien som svarene bygger på.");
  expect(PANEL_TEXTS.nb.notSoFar).toBe("Svarene så langt er ikke sjekket mot wikien. Kildene til nye svar kommer her.");
  const before = process.env.MUNINN_PROFILE;
  try {
    for (const profile of ["nais", "default"] as const) {
      process.env.MUNINN_PROFILE = profile;
      expect(JSON.parse(/^var SOURCE_CHECK_TEXT = (.*?); var SOURCE_LANGUAGE = /.exec(sourceCheckTextScript())![1]!)).toEqual(sourceCheckTexts(profile));
    }
  } finally {
    if (before === undefined) delete process.env.MUNINN_PROFILE;
    else process.env.MUNINN_PROFILE = before;
  }
});

test.each([
  ["nais", ["Median tid hos modellen", "tregeste"], { no_wiki_text: "Utelatt: ingen wikitekst å sjekke mot", internal: "Feilet: en feil hos oss" }, "betyr som regel at svaret ikke lenker til noen side boten har lest", ["relPath", "Markdown", "ikke kan sendes til modellen", "ikke fikk noen hel linje"]],
  ["default", ["Time at the model, median", "slowest"], { no_wiki_text: "Left out: no wiki text to check against", internal: "Failed: a fault of our own" }, "usually means that the answer links to no page the bot read", ["relPath", "Markdown", "may not be sent to the model", "no whole line"]],
] as const)("the admins' words on the %s instance for a reason, and what an answer with no wiki text can mean", (profile, labels, reasons, usual, others) => {
  const html = renderAnswerChecksPage(true, profile);
  const texts = JSON.parse(/id="acTexts">(.*?)<\/script>/s.exec(html)![1]!);
  expect(texts.reasons).toMatchObject(reasons);
  expect([texts.time, texts.slowest]).toEqual([...labels]);
  const intro = /<p class="ac-intro">(.*?)<\/p>/s.exec(html)![1]!;
  for (const words of [usual, ...others]) expect(intro).toContain(words);
});

const TABLE = "| Thing | Fee |\n|---|---|\n| Book | 500 kr |";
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
  await checksOver();
  expect(states()).toEqual(["none"]);
  expect(await rows()).toHaveLength(0);
  expect(model.requests.filter((r) => r.kind !== "answer")).toEqual([]);
  expect((await read(thread.id)).at(-1)!.sourceCheck).toEqual({ state: "none" });
  for (const page of [live, await openThread(thread.id)]) {
    expect([notes(page), noteText(page), signs(page)]).toEqual([["none"], "Not checked against the wiki.", []]);
  }
});

test("a misspelled tool in the setting: the log names the tool that was not on the list, once, and no text of the turn", async () => {
  bot.answerSources = { tools: ["library_reed"] };
  const lines = await captureLog("info", "answerSources.tools");
  const thread = await plainThread();
  await ask(LOANS.question, thread.id);
  await ended();
  await ask(LOANS.question, thread.id);
  await ended(2);
  expect((await rows()).map((r) => r.reason)).toEqual(["other_source", "other_source"]);
  expect(lines.map((l) => l.properties)).toEqual([{ botName: BOT, tools: "library_read" }]);
});

test("the log names a tool once for each bot, and never one that is no source", async () => {
  const thread = await plainThread();
  await ask(ROOMS.question, thread.id);
  await ended();
  const [message] = await answerRows(thread.id);
  const lines = await captureLog("info", "answerSources.tools");
  const run = async (name: string, ...tools: string[]) => {
    startSourceCheck({
      hook: { bot: { ...bot, name }, onUpdate: () => {} }, config: { claudeModel: "m" } as never, trace: { traceId: crypto.randomUUID(), parentId: null } as never,
      userId: USER, messageId: message!.id as string, question: { id: null, text: ROOMS.question }, earlier: null, answer: ROOMS.answer,
      toolCalls: [
        ...["report_intent", "ToolSearch", "tool_search_tool", "mcp__shelf__library_read", ...tools].map((t) => ({ name: t, output: "text" })),
        { name: "no_such_tool", output: '{"error":"Unknown tool"}' },
      ],
    });
    await checksOver();
  };
  await run("first", "code_search", "code_search");
  await run("first", "code_search");
  await run("second", "code_search");
  await run("first", "code_search", "web_search", "mail_search");
  await run("third");
  expect(lines.map((l) => [l.properties.botName, l.properties.tools])).toEqual([["first", "code_search"], ["second", "code_search"], ["first", "web_search, mail_search"]]);
});

const COMES = "The places in the wiki that the answers rest on will be shown here.";
const NOT_SO_FAR = "The answers so far are not checked against the wiki. The sources for new answers will be shown here.";
const CHECKING = "Checking the answer against the wiki …";
const panelOf = (page: Page) => page.$("#inspectorSources .src-head")!.textContent!.replace(/^Sources/, "");
test("what the source panel says of a check that has no numbers to show", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const panel = () => panelOf(page);
  expect(panel()).toBe(COMES);
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  expect(panel()).toBe(CHECKING);
  release();
  await shows(page, "done");
  // Every claim is checked, so nothing is said of it, not even an empty line.
  expect(page.all("#inspectorSources .src-head .src-line")).toHaveLength(0);
  const messageId = (await answerRows(thread.id)).at(-1)!.id as string;
  const tell = async (check: { state: string; reason?: string; marks?: object[]; claims?: object[] }) => {
    const [before, conv] = [page.$(".msg-source-note")!.textContent, await conversation()];
    chatState.publishSourceCheck(conv, { messageId, ...check } as Parameters<typeof chatState.publishSourceCheck>[1], thread.id);
    await until("the page heard it", () => page.$(".msg-source-note")!.textContent !== before);
    // The panel says it with the words of the line under the answer.
    if (check.state !== "done") expect(panel()).toBe(noteText(page)!);
    return panel();
  };
  expect(await tell({ state: "failed" })).toBe("Could not check the answer against the wiki.");
  expect(await tell({ state: "left-out", reason: "other_source" })).toBe("Not checked against the wiki: the answer also uses other sources.");
  expect(await tell({ state: "left-out", reason: "no_wiki_text" })).toBe(NO_TEXT);
  const claims = LOANS_MARKS.map(() => ({ text: "A claim." }));
  expect(await tell({ state: "done", marks: LOANS_MARKS.map((_, i) => ({ mark: i ? "unchecked" : "none" })), claims })).toStartWith("6 claims were not checked. They have no mark.");
  expect(page.all("#inspectorSources .src-without li").map((n) => n.textContent)).toEqual(["A claim."]);
  expect(page.$("#inspectorSources .src-without p")!.textContent).toBe("The check found no place that says this, in what it could read of the pages the answer links to.");
  const box = page.$("#inspectorSources .src-without")!;
  expect([box.querySelector("h4")!.textContent, box.getAttribute("aria-label"), page.all("#inspectorSources .src-key > span").at(-1)!.textContent]).toEqual(["Found no source", "Found no source", "found no source"]);
});

/** A message from before this page: what a thread read finds, with no check. */
const stored = (threadId: string, more: Partial<SaveMessageParams> = {}) =>
  saveMessage({ userId: USER, botName: BOT, role: "assistant", content: LOANS.answer, platform: "web", threadId, ...more });
const leftOut = async (threadId: string) =>
  checksDb.insertAnswerSourceCheck({ messageId: await stored(threadId), questionId: null, earlierId: null, state: "left_out", reason: "other_source", claims: null, model: "m", ms: 1, claimsVersion: 1 });

test.each<[string, string, (threadId: string) => Promise<unknown>]>([
  ["no answer yet", COMES, async (t) => stored(t, { role: "user", content: "Hi" })],
  ["an answer from before the check was turned on", NOT_SO_FAR, async (t) => stored(t)],
  ["an answer with nothing to check", NOT_SO_FAR, async (t) => stored(t, { content: "Yes." })],
  ["an answer from Telegram, which has no line", NOT_SO_FAR, async (t) => stored(t, { platform: "telegram" })],
  ["nothing but a turn that failed", COMES, async (t) => stored(t, { source: "failure:other" })],
  ["an unchecked answer, then a turn that failed", NOT_SO_FAR, async (t) => { await stored(t); await stored(t, { source: "failure:other" }); }],
  ["an unchecked answer, then one that was left out", "Not checked against the wiki: the answer also uses other sources.", async (t) => { await stored(t); await leftOut(t); }],
  ["an unchecked answer, then one whose check runs", CHECKING, async (t) => { await stored(t); chatState.publishSourceCheck(await conversation(), { messageId: await stored(t), state: "running" }, t); }],
])("the source panel of a conversation with %s", async (_what, says, fill) => {
  const thread = await plainThread();
  await conversation();
  await fill(thread.id);
  expect(panelOf(await openThread(thread.id))).toBe(says);
});

test("an old row that says done with every claim unchecked: the check failed, in the read, the line and the panel", async () => {
  const thread = await plainThread();
  await conversation();
  const claims = answerClaims(LOANS.answer).map(({ text }, i) => ({ n: i + 1, text, mark: "unchecked" }));
  await checksDb.insertAnswerSourceCheck({ messageId: await stored(thread.id), questionId: null, earlierId: null, state: "done", reason: null, claims, model: "m", ms: 1, claimsVersion: 1 });
  const page = await openThread(thread.id);
  expect((await read(thread.id)).at(-1)!.sourceCheck).toEqual({ state: "failed", reason: "first_call" });
  expect([noteText(page), panelOf(page)]).toEqual(Array(2).fill("Could not check the answer against the wiki."));
});

test("the source panel says that no answer is ever checked: a bot without the check, and a wiki page's thread", async () => {
  const NEVER = "The answers in this thread are not checked against the wiki.";
  const wiki = await wikiThread();
  await stored(wiki.id, { source: "wiki" });
  expect(panelOf(await openThread(wiki.id))).toBe(NEVER);
  bot.answerSources = undefined;
  const thread = await plainThread();
  await stored(thread.id);
  expect(panelOf(await openThread(thread.id))).toBe(NEVER);
});

test("the source panel does not call an answer unchecked when its check could not be read", async () => {
  const thread = await plainThread();
  await stored(thread.id);
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks").mockRejectedValue(new Error("connection lost"));
  try {
    expect(panelOf(await openThread(thread.id))).toBe(COMES);
  } finally {
    marksRead.mockRestore();
  }
});

test.each([["a new conversation", COMES], ["one with an unchecked answer", NOT_SO_FAR]])("the source panel from a question to its sources, in %s", async (_what, before) => {
  const thread = await plainThread();
  if (before === NOT_SO_FAR) await stored(thread.id);
  const page = await openThread(thread.id);
  expect(panelOf(page)).toBe(before);
  const answers = page.all(".msg-bot").length;
  const release = hold("answer");
  await ask(LOANS.question, thread.id);
  await until("the question is there", () => page.all(".msg-user").length === 1);
  expect(panelOf(page)).toBe(before);
  // The answer is there, and nothing is known of its check yet.
  page.holdFrame = (e) => e.type === "source_check";
  release();
  await until("the answer is there", () => page.all(".msg-bot").length > answers && page.heldFrames.length > 0);
  expect(panelOf(page)).toBe(COMES);
  await ended();
  page.heldFrames.shift()!();
  expect(panelOf(page)).toBe(CHECKING);
  page.holdFrame = null;
  page.heldFrames.splice(0).forEach((send) => send());
  expect(page.all("#inspectorSources .src-card").length).toBeGreaterThan(0);
});

test("the source panel says nothing of the answers of a thread that is left or deleted", async () => {
  const [empty, old] = [await plainThread("empty"), await plainThread("old")];
  await stored(old.id);
  const page = await openThread(old.id);
  expect(panelOf(page)).toBe(NOT_SO_FAR);
  // The old answers stand on the screen until the other thread's read lands.
  page.holdReads = true;
  page.pickThread(empty.id);
  await until("the read is held", () => page.heldReads.length === 1);
  expect([page.all(".msg-bot").length, panelOf(page)]).toEqual([1, COMES]);
  page.holdReads = false;
  page.heldReads.shift()!();
  await until("the empty thread is there", () => page.all(".msg-bot").length === 0);
  expect(panelOf(page)).toBe(COMES);
  page.pickThread(old.id);
  await until("the old thread is there", () => notes(page).length === 1 && page.all("[data-stale]").length === 0);
  expect(panelOf(page)).toBe(NOT_SO_FAR);
  page.$(`[data-delete-id="${old.id}"]`)!.click();
  await until("the thread is gone", () => page.all(".msg-bot").length === 0);
  expect(panelOf(page)).toBe(COMES);
});
